import { readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import {
  getProject,
  updateProject,
  type SqliteDb,
} from '../db.js';
import {
  readVueRepositoryCache,
  writeVueRepositoryCache,
  type VueRepositoryCacheInput,
} from './vue-repository-cache.js';
import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from '../artifact-output-dirs.js';

export const VUE_ARTIFACT_SCAN_MAX_ENTRIES = 20_000;
export const VUE_ARTIFACT_SCAN_TIMEOUT_MS = 1_500;

/**
 * These names are the complete cloud-transfer whitelist. They may occur at
 * any depth under the task root and transfer with their task-relative paths.
 */
export const VUE_ARTIFACT_DIRECTORY_NAMES = ARTIFACT_OUTPUT_DIRECTORY_NAMES;

const IGNORED_DIRECTORY_NAMES = new Set([
  ...VUE_ARTIFACT_DIRECTORY_NAMES,
  '.git',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'coverage',
  'node_modules',
  'vendor',
]);

const CONFIG_FILE_NAMES = new Set([
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.cts',
  'vue.config.js',
  'vue.config.mjs',
  'vue.config.cjs',
  'vue.config.ts',
  'nuxt.config.js',
  'nuxt.config.mjs',
  'nuxt.config.cjs',
  'nuxt.config.ts',
]);

const VUE_PACKAGE_NAME_RE = /^(?:vue|nuxt)$/;
const VUE_PACKAGE_SCOPE_RE = /^@(?:vue|nuxt)\//;
const VUE_PACKAGE_PLUGIN_RE = /^(?:@vitejs\/plugin-vue(?:-jsx)?|vite-plugin-vue[\w-]*)$/;

export type VueArtifactDetectionStatus =
  | 'pending'
  | 'confirmed'
  | 'not-applicable'
  | 'unresolved';

export interface VueArtifactDetection {
  framework: 'vue' | 'other' | null;
  status: VueArtifactDetectionStatus;
  scanComplete: boolean;
  message?: string;
}

export interface DetectVueArtifactOutputInput {
  projectRoot: string;
  contextRoot?: string;
  requireContextRoot?: boolean;
  maxEntries?: number;
  timeoutMs?: number;
}

export interface InspectProjectVueArtifactsInput {
  db: SqliteDb;
  projectId: string;
  projectRoot: string;
  contextRoot?: string;
  repositoryUrl?: string;
  branch?: string;
  dataDir?: string;
  gitBacked?: boolean;
  force?: boolean;
  maxEntries?: number;
  timeoutMs?: number;
}

export interface InspectProjectVueArtifactsResult {
  project: NonNullable<ReturnType<typeof getProject>>;
  detection: VueArtifactDetection;
  inspected: boolean;
  wasComplete: boolean;
}

interface ScanBudget {
  entries: number;
  maxEntries: number;
  deadline: number;
  exhausted: boolean;
  timedOut: boolean;
  errors: string[];
}

interface RootScanResult {
  hasVueEvidence: boolean;
  scanComplete: boolean;
}

function metadataRecord(metadata: unknown): Record<string, unknown> | null {
  return typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
    ? metadata as Record<string, unknown>
    : null;
}

function checkRecord(metadata: unknown): Record<string, unknown> | null {
  const source = metadataRecord(metadata);
  return metadataRecord(source?.vueArtifactCheck)
    ?? metadataRecord(source?.vueArtifactDirCheck);
}

function frameworkOf(metadata: unknown): 'vue' | 'other' | null {
  const framework = metadataRecord(metadata)?.framework;
  return framework === 'vue' || framework === 'other' ? framework : null;
}

export function isVueArtifactCheckComplete(metadata: unknown): boolean {
  const status = checkRecord(metadata)?.status;
  return frameworkOf(metadata) !== null
    && (status === 'confirmed' || status === 'not-applicable');
}

export function isConfirmedVueProjectMetadata(metadata: unknown): boolean {
  return frameworkOf(metadata) === 'vue'
    && checkRecord(metadata)?.status === 'confirmed';
}

export function copyVueArtifactMetadata(metadata: unknown): Record<string, unknown> {
  if (!isVueArtifactCheckComplete(metadata)) return {};
  const source = metadataRecord(metadata)!;
  const check = checkRecord(source)!;
  return {
    framework: frameworkOf(source),
    vueArtifactCheck: {
      status: check.status,
      ...(typeof check.checkedAt === 'number' ? { checkedAt: check.checkedAt } : {}),
      source: 'daemon',
      ...(typeof check.message === 'string' && check.message
        ? { message: check.message }
        : {}),
    },
  };
}

export function withoutVueArtifactMetadata(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(metadata).filter(([key]) => (
      key !== 'framework'
      && key !== 'vueArtifactCheck'
      && key !== 'vueArtifactDir'
      && key !== 'vueArtifactDirCheck'
    )),
  );
}

function packageHasVueDependency(packageJson: unknown): boolean {
  const root = metadataRecord(packageJson);
  if (!root) return false;
  for (const section of [
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
  ]) {
    const dependencies = metadataRecord(root[section]);
    if (!dependencies) continue;
    for (const dependencyName of Object.keys(dependencies)) {
      if (
        VUE_PACKAGE_NAME_RE.test(dependencyName)
        || VUE_PACKAGE_SCOPE_RE.test(dependencyName)
        || VUE_PACKAGE_PLUGIN_RE.test(dependencyName)
      ) {
        return true;
      }
    }
  }
  return false;
}

function budgetExhausted(budget: ScanBudget): boolean {
  if (budget.exhausted || budget.timedOut) return true;
  if (Date.now() >= budget.deadline) {
    budget.timedOut = true;
    return true;
  }
  return false;
}

async function withinBudget<T>(promise: Promise<T>, budget: ScanBudget): Promise<T> {
  const remaining = budget.deadline - Date.now();
  if (remaining <= 0) {
    budget.timedOut = true;
    throw new Error('timeout');
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          budget.timedOut = true;
          reject(new Error('timeout'));
        }, remaining);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function scanRoot(
  root: string,
  budget: ScanBudget,
): Promise<RootScanResult> {
  const queue = [{ absolute: root, relative: '' }];
  let hasVueEvidence = false;

  while (queue.length > 0 && !budgetExhausted(budget) && !hasVueEvidence) {
    const current = queue.shift();
    if (!current) break;
    let entries;
    try {
      entries = await withinBudget(
        readdir(current.absolute, { withFileTypes: true }),
        budget,
      );
    } catch (error) {
      if (!budget.timedOut) {
        budget.errors.push(
          `${current.relative || '.'}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      continue;
    }

    for (const entry of entries) {
      if (budgetExhausted(budget)) break;
      const relative = current.relative
        ? `${current.relative}/${entry.name}`
        : entry.name;
      const absolute = path.join(current.absolute, entry.name);
      const lowerName = entry.name.toLowerCase();

      if (entry.isDirectory() && IGNORED_DIRECTORY_NAMES.has(lowerName)) {
        continue;
      }
      if (entry.isSymbolicLink()) {
        budget.errors.push(`${relative}: symbolic links are not inspected`);
        continue;
      }
      budget.entries += 1;
      if (budget.entries > budget.maxEntries) {
        budget.exhausted = true;
        break;
      }
      if (entry.isDirectory()) {
        queue.push({ absolute, relative });
        continue;
      }
      if (!entry.isFile()) continue;
      if (CONFIG_FILE_NAMES.has(lowerName)) {
        hasVueEvidence = true;
        break;
      }
      if (lowerName !== 'package.json') continue;

      try {
        const text = await withinBudget(readFile(absolute, 'utf8'), budget);
        const packageJson = JSON.parse(text) as unknown;
        if (packageHasVueDependency(packageJson)) {
          hasVueEvidence = true;
          break;
        }
      } catch (error) {
        budget.errors.push(
          `${relative}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    if (hasVueEvidence) break;
  }

  return {
    hasVueEvidence,
    scanComplete: !budget.timedOut
      && !budget.exhausted
      && budget.errors.length === 0,
  };
}

function unavailableDetection(message: string): VueArtifactDetection {
  return {
    framework: null,
    status: 'unresolved',
    scanComplete: false,
    message,
  };
}

export async function detectVueArtifactOutput(
  input: DetectVueArtifactOutputInput,
): Promise<VueArtifactDetection> {
  if (input.requireContextRoot && !input.contextRoot) {
    return {
      framework: null,
      status: 'pending',
      scanComplete: false,
      message: 'Git context checkout is not ready for Vue project inspection.',
    };
  }

  const budget: ScanBudget = {
    entries: 0,
    maxEntries: input.maxEntries ?? VUE_ARTIFACT_SCAN_MAX_ENTRIES,
    deadline: Date.now() + (input.timeoutMs ?? VUE_ARTIFACT_SCAN_TIMEOUT_MS),
    exhausted: false,
    timedOut: false,
    errors: [],
  };

  const projectScan = await scanRoot(input.projectRoot, budget);
  let contextScan: RootScanResult | null = null;
  if (input.contextRoot) {
    const projectResolved = await realpath(input.projectRoot).catch(() => null);
    const contextResolved = await realpath(input.contextRoot).catch(() => null);
    if (!projectResolved || !contextResolved || projectResolved !== contextResolved) {
      contextScan = await scanRoot(input.contextRoot, budget);
    }
  }

  const hasVueEvidence = projectScan.hasVueEvidence
    || contextScan?.hasVueEvidence === true;
  const scanComplete = projectScan.scanComplete
    && (!input.contextRoot || contextScan === null || contextScan.scanComplete);

  if (hasVueEvidence) {
    return { framework: 'vue', status: 'confirmed', scanComplete };
  }
  if (scanComplete) {
    return { framework: 'other', status: 'not-applicable', scanComplete: true };
  }
  return unavailableDetection(
    budget.timedOut
      ? 'Vue project inspection timed out before the project could be scanned completely.'
      : 'Vue project inspection could not scan the project completely.',
  );
}

export function completeVueArtifactDetectionFromMetadata(
  metadata: unknown,
): VueArtifactDetection | null {
  if (!isVueArtifactCheckComplete(metadata)) return null;
  const framework = frameworkOf(metadata);
  return {
    framework,
    status: framework === 'vue' ? 'confirmed' : 'not-applicable',
    scanComplete: true,
  };
}

export async function inspectProjectVueArtifacts(
  input: InspectProjectVueArtifactsInput,
): Promise<InspectProjectVueArtifactsResult> {
  const existing = getProject(input.db, input.projectId);
  if (!existing) throw new Error(`Project ${input.projectId} not found`);
  const wasComplete = isVueArtifactCheckComplete(existing.metadata);
  if (wasComplete && input.force !== true) {
    if (input.repositoryUrl && input.branch && input.dataDir) {
      await writeVueRepositoryCache(
        {
          dataDir: input.dataDir,
          repositoryUrl: input.repositoryUrl,
          branch: input.branch,
        },
        completeVueArtifactDetectionFromMetadata(existing.metadata)!,
      ).catch(() => undefined);
    }
    return {
      project: existing,
      detection: completeVueArtifactDetectionFromMetadata(existing.metadata)!,
      inspected: false,
      wasComplete: true,
    };
  }

  let repositoryCache: VueRepositoryCacheInput | null = null;
  if (input.repositoryUrl && input.branch && input.dataDir) {
    repositoryCache = {
      dataDir: input.dataDir,
      repositoryUrl: input.repositoryUrl,
      branch: input.branch,
    };
  }

  let detection: VueArtifactDetection | null = null;
  let source = 'daemon';
  if (repositoryCache && input.force !== true) {
    detection = await readVueRepositoryCache(repositoryCache);
    if (detection) source = 'repository-cache';
  }
  if (!detection) {
    detection = await detectVueArtifactOutput({
      projectRoot: input.projectRoot,
      ...(input.contextRoot ? { contextRoot: input.contextRoot } : {}),
      ...(input.gitBacked ? { requireContextRoot: true } : {}),
      ...(input.maxEntries === undefined ? {} : { maxEntries: input.maxEntries }),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    });
  }

  const latest = getProject(input.db, input.projectId);
  if (!latest) throw new Error(`Project ${input.projectId} not found`);
  const nextMetadata: Record<string, unknown> = {
    ...(metadataRecord(latest.metadata) ?? {}),
  };
  delete nextMetadata.vueArtifactDir;
  delete nextMetadata.vueArtifactDirCheck;

  if (detection.framework) nextMetadata.framework = detection.framework;
  else delete nextMetadata.framework;

  nextMetadata.vueArtifactCheck = {
    status: detection.status,
    checkedAt: Date.now(),
    source,
    ...(detection.message ? { message: detection.message } : {}),
  };

  const project = updateProject(input.db, input.projectId, {
    metadata: nextMetadata,
  });
  if (!project) throw new Error(`Project ${input.projectId} not found`);
  if (
    repositoryCache
    && detection.framework
    && (detection.status === 'confirmed' || detection.status === 'not-applicable')
  ) {
    await writeVueRepositoryCache(repositoryCache, detection).catch(() => undefined);
  }
  return {
    project,
    detection,
    inspected: true,
    wasComplete,
  };
}
