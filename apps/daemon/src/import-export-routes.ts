import { registerCommunityDesignRoutes, validAnalysisId } from './routes/community-design.js';
import type { DesignEvidence } from './services/community-design.js';
import type { Express, Response } from 'express';
import { resolveCompiledDelivery } from './artifacts/compiled-artifact.js';
import {
  PROJECT_EXPORT_MANIFEST_SCHEMA,
  TASK_RUNTIME_ARCHIVE_PATH,
  isExportFormat,
  type StandaloneHtmlExportRequest,
  type ProjectMetadata,
  type ProjectPublishCommunityRequest,
} from '@open-design/contracts';
import nodePath from 'node:path';
import os from 'node:os';
import type { Readable } from 'node:stream';
import { isBlocked as isBlockedSystemDir } from './linked-dirs.js';
import type { RouteDeps } from './server-context.js';
import type {
  AuthorizedProjectToolRequest,
  AuthorizeProjectRequest,
  AuthorizeProjectToolRequest,
} from './collab/project-request-authority.js';
import { enforceLocalProjectDataPlaneRequest } from './collab/project-request-authority.js';
import { isWorkspaceResourceLocked, workspaceResourceContextFromRequest } from './collab/workspace-resource-mutation.js';
import { prepareApplicationBuild } from './artifacts/application-build.js';
import { resolveBuiltPreviewDocument } from './artifacts/built-preview.js';
import { resolveProjectDir } from './projects.js';
import { prepareApplicationExport, type ApplicationExport } from './artifacts/application-export.js';
import { PROJECT_EXPORT_TOOL_ENDPOINT } from './tool-tokens.js';
import {
  InlineAssetsLimitError,
  MAX_INLINE_OWNER_BYTES,
  inlineRelativeAssets,
  type InlineAssetReader,
} from './inline-assets.js';
import {
  MAX_STANDALONE_ENTRY_BYTES,
  StandaloneHtmlExportError,
  bundleStandaloneHtml,
  type StandaloneAssetReader,
} from './artifacts/standalone-html.js';
import {
  buildDeckRenderInput,
  buildScreenshotPdf,
  buildScreenshotPptx,
  decodeSlideDataUrls,
  readSlideFiles,
  type BuildDeckRenderInputOptions,
} from './deck-export.js';
import { readProjectFileVersion } from './project-file-versions.js';
import { authorizeReasoningEgress, sendReasoningEgressDenial } from './reasoning-egress.js';
import { sandboxImportedProjectRootUnavailableReason } from './sandbox-mode.js';
import { parseOrchestratorWorkspace } from './workspace-contract.js';
import {
  authorizeCreatedProjectWorkspace,
  bindCreatedProjectToWorkspace,
  sendCreatedProjectWorkspaceError,
} from './collab/created-project-workspace.js';
import type { WorkspaceDirectoryFetchResult } from './collab/vela-workspace-context.js';
import type { BoundWorkspaceResourceMutationGate } from './collab/workspace-resource-mutation.js';
import {
  listProjectUsedMcpIds,
  listProjectUsedSkillIds,
  mergeManifestUsedIds,
} from './community-used-ids.js';
import { resolveSkillCatalogScope } from './skill-catalog-scope.js';
import { findSkillById } from './skills.js';
import {
  isLikelyBlankCover,
  renderProjectCover,
  selectProjectCoverEntry,
} from './artifacts/project-cover.js';
import { readProjectCover } from './artifacts/project-cover-storage.js';
import { kindFor, mimeFor } from './projects.js';
import { sendDependencyAccessFailure } from './routes/project/dependencies.js';
import { restoreTaskRuntimeArchive } from './artifacts/task-dependency-archive.js';

export interface RegisterImportRoutesDeps extends RouteDeps<'db' | 'http' | 'uploads' | 'node' | 'ids' | 'paths' | 'imports' | 'auth' | 'projectStore' | 'conversations' | 'projectFiles' | 'validation'> {
  fetchProjectCreationWorkspaceDirectory?: () => Promise<WorkspaceDirectoryFetchResult>;
  enforceWorkspaceProjectMutation?: BoundWorkspaceResourceMutationGate;
}

export function registerImportRoutes(app: Express, ctx: RegisterImportRoutesDeps) {
  const { db } = ctx;
  const { sendApiError } = ctx.http;
  const { importUpload } = ctx.uploads;
  const { fs, path } = ctx.node;
  const { randomId } = ctx.ids;
  const { PROJECTS_DIR, RUNTIME_DATA_DIR_CANONICAL } = ctx.paths;

  // A project root (imported folder OR a working-dir rebind) must not point at a
  // system directory or a credential store. Binding it at $HOME / ~/.ssh / etc.
  // would let the project file API read or delete the user's private keys and
  // credentials. `isBlockedSystemDir` covers /etc, /proc, …; credential dirs use
  // a prefix match; the home ROOT only exact-matches so legitimate subfolders
  // (e.g. ~/Projects) stay usable. Shared by both entry points so neither can
  // be used to bypass the other. Returns a rejection reason, or null if allowed.
  async function blockedProjectRootReason(normalizedPath: string): Promise<string | null> {
    let homeReal = os.homedir();
    try { homeReal = await fs.promises.realpath(homeReal); } catch { /* keep as-is */ }
    const credentialDirs = ['.ssh', '.aws', '.gnupg', '.kube', '.docker'].map((d) =>
      path.join(homeReal, d),
    );
    const inCredentialDir = credentialDirs.some(
      (dir) => normalizedPath === dir || normalizedPath.startsWith(dir + path.sep),
    );
    if (isBlockedSystemDir(normalizedPath) || normalizedPath === homeReal || inCredentialDir) {
      return 'cannot use a system or credential directory as a project root';
    }
    return null;
  }
  const { importClaudeDesignZip, projectDir, detectEntryFile } = ctx.imports;
  const {
    consumedImportNonces,
    desktopAuthSecret,
    isDesktopAuthGateActive,
    pruneExpiredImportNonces,
    verifyDesktopImportToken,
  } = ctx.auth;
  const {
    getProject,
    getWorkspaceProject,
    getWorkspaceProjectByProjectId,
    insertProject,
    updateProject,
    ensureWorkspaceProject,
  } = ctx.projectStore;
  const { insertConversation } = ctx.conversations;
  const { setTabs } = ctx.projectFiles;
  const {
    validateProjectDesignSystemId,
    validateProjectSkillId,
  } = ctx.validation;
  app.post(
    '/api/import/claude-design',
    importUpload.single('file'),
    async (req, res) => {
      let importedProjectDir: string | null = null;
      try {
        if (!req.file)
          return res.status(400).json({ error: 'zip file required' });
        const createWorkspace = await authorizeCreatedProjectWorkspace(
          req,
          ctx.fetchProjectCreationWorkspaceDirectory,
        );
        if (!createWorkspace.ok) {
          fs.promises.unlink(req.file.path).catch(() => {});
          return sendCreatedProjectWorkspaceError(res, createWorkspace);
        }
        const originalName =
          req.file.originalname || 'Claude Design export.zip';
        if (!/\.zip$/i.test(originalName)) {
          fs.promises.unlink(req.file.path).catch(() => {});
          return res.status(400).json({ error: 'expected a .zip file' });
        }
        const id = randomId();
        const now = Date.now();
        const baseName =
          originalName.replace(/\.zip$/i, '').trim() || 'Claude Design import';
        importedProjectDir = projectDir(PROJECTS_DIR, id);
        const imported = await importClaudeDesignZip(
          req.file.path,
          importedProjectDir,
        );
        fs.promises.unlink(req.file.path).catch(() => {});

        const cid = randomId();
        const project = db.transaction(() => {
          const createdProject = insertProject(db, {
            id,
            name: baseName,
            skillId: null,
            designSystemId: null,
            pendingPrompt: `Imported from Claude Design ZIP: ${originalName}. Continue editing ${imported.entryFile}.`,
            metadata: {
              kind: 'prototype',
              importedFrom: 'claude-design',
              entryFile: imported.entryFile,
              sourceFileName: originalName,
            },
            createdAt: now,
            updatedAt: now,
          });
          insertConversation(db, {
            id: cid,
            projectId: id,
            title: 'Imported Claude Design project',
            createdAt: now,
            updatedAt: now,
          });
          setTabs(db, id, [imported.entryFile], imported.entryFile);
          bindCreatedProjectToWorkspace(
            (input) => ensureWorkspaceProject(db, input),
            createWorkspace.context,
            id,
            now,
          );
          return createdProject;
        })();
        res.json({
          project,
          conversationId: cid,
          entryFile: imported.entryFile,
          files: imported.files,
        });
      } catch (err: any) {
        if (req.file?.path) fs.promises.unlink(req.file.path).catch(() => {});
        if (importedProjectDir) {
          await fs.promises.rm(importedProjectDir, { recursive: true, force: true }).catch(() => {});
        }
        res.status(400).json({ error: String(err) });
      }
    },
  );

  // Import a staged set of project files into OD-managed storage. The
  // renderer only calls this after the user presses the publish confirmation
  // button; selecting a folder merely caches the bytes client-side.
  app.post(
    '/api/import/project-files',
    importUpload.array('files', 2000),
    async (req, res) => {
      let importedProjectDir: string | null = null;
      const uploadedFiles = Array.isArray(req.files) ? req.files as Express.Multer.File[] : [];
      try {
        if (uploadedFiles.length === 0) return res.status(400).json({ error: 'project files required' });
        const createWorkspace = await authorizeCreatedProjectWorkspace(
          req,
          ctx.fetchProjectCreationWorkspaceDirectory,
        );
        if (!createWorkspace.ok) {
          for (const file of uploadedFiles) fs.promises.unlink(file.path).catch(() => {});
          return sendCreatedProjectWorkspaceError(res, createWorkspace);
        }

        let paths: string[] = [];
        const rawPaths = req.body?.paths;
        if (typeof rawPaths === 'string') {
          try { paths = JSON.parse(rawPaths); } catch { paths = []; }
        } else if (Array.isArray(rawPaths)) {
          paths = rawPaths.map(String);
        }
        if (paths.length !== uploadedFiles.length) {
          throw new Error('project paths do not match uploaded files');
        }

        const projectName = typeof req.body?.name === 'string' && req.body.name.trim()
          ? req.body.name.trim()
          : 'Imported project';
        const id = randomId();
        const now = Date.now();
        const projectRoot = projectDir(PROJECTS_DIR, id);
        importedProjectDir = projectRoot;
        await fs.promises.mkdir(projectRoot, { recursive: true });

        let totalBytes = 0;
        const writtenFiles: string[] = [];
        for (let index = 0; index < uploadedFiles.length; index += 1) {
          const uploaded = uploadedFiles[index]!;
          const relativePath = String(paths[index] ?? '')
            .replace(/\\/g, '/')
            .replace(/^\.\//, '');
          const segments = relativePath.split('/').filter(Boolean);
          if (
            !relativePath
            || relativePath.startsWith('/')
            || segments.length === 0
            || segments.some((segment) => segment === '..')
          ) {
            throw new Error('project contains an unsafe file path');
          }
          const outputPath = path.resolve(projectRoot, ...segments);
          const rootPrefix = projectRoot.endsWith(path.sep)
            ? projectRoot
            : projectRoot + path.sep;
          if (!outputPath.startsWith(rootPrefix)) throw new Error('project path escapes project root');
          totalBytes += uploaded.size;
          if (totalBytes > 100 * 1024 * 1024) throw new Error('project exceeds 100 MB');
          await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
          await fs.promises.copyFile(uploaded.path, outputPath);
          writtenFiles.push(relativePath);
        }

        const entryFile = await detectEntryFile(projectRoot);
        const cid = randomId();
        const project = db.transaction(() => {
          const createdProject = insertProject(db, {
            id,
            name: projectName,
            skillId: null,
            designSystemId: null,
            pendingPrompt: null,
            metadata: {
              kind: 'prototype',
              importedFrom: 'files',
              entryFile: entryFile ?? undefined,
            },
            createdAt: now,
            updatedAt: now,
          });
          insertConversation(db, {
            id: cid,
            projectId: id,
            title: `Imported from ${projectName}`,
            createdAt: now,
            updatedAt: now,
          });
          setTabs(db, id, entryFile ? [entryFile] : [], entryFile ?? null);
          bindCreatedProjectToWorkspace(
            (input) => ensureWorkspaceProject(db, input),
            createWorkspace.context,
            id,
            now,
          );
          return createdProject;
        })();

        res.json({
          project,
          conversationId: cid,
          entryFile: entryFile ?? null,
          files: writtenFiles,
        });
      } catch (err: any) {
        if (importedProjectDir) {
          await fs.promises.rm(importedProjectDir, { recursive: true, force: true }).catch(() => {});
        }
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      } finally {
        for (const file of uploadedFiles) fs.promises.unlink(file.path).catch(() => {});
      }
    },
  );

  // Import a generic project ZIP into OD-managed project storage. Unlike
  // Claude Design import, this accepts an ordinary source tree and preserves
  // its relative file layout without requiring a vendor-specific manifest.
  app.post(
    '/api/import/project-zip',
    importUpload.single('file'),
    async (req, res) => {
      let importedProjectDir: string | null = null;
      try {
        if (!req.file) return res.status(400).json({ error: 'zip file required' });
        const createWorkspace = await authorizeCreatedProjectWorkspace(
          req,
          ctx.fetchProjectCreationWorkspaceDirectory,
        );
        if (!createWorkspace.ok) {
          fs.promises.unlink(req.file.path).catch(() => {});
          return sendCreatedProjectWorkspaceError(res, createWorkspace);
        }

        const originalName = req.file.originalname || 'project.zip';
        if (!/\.zip$/i.test(originalName)) {
          fs.promises.unlink(req.file.path).catch(() => {});
          return res.status(400).json({ error: 'expected a .zip file' });
        }

        const JSZip = (await import('jszip')).default;
        const archive = await fs.promises.readFile(req.file.path);
        const zip = await JSZip.loadAsync(archive);
        const fileEntries = Object.values(zip.files).filter((entry) => (
          !entry.dir && !entry.name.replace(/\\/g, '/').startsWith('__MACOSX/')
        ));
        if (fileEntries.length === 0) throw new Error('zip does not contain project files');
        if (fileEntries.length > 2000) throw new Error('zip contains too many files');

        const normalizedNames = fileEntries.map((entry) => {
          const name = entry.name.replace(/\\/g, '/').replace(/^\.\//, '');
          const segments = name.split('/').filter(Boolean);
          if (
            !name
            || name.startsWith('/')
            || segments.length === 0
            || segments.some((segment) => segment === '..')
          ) {
            throw new Error('zip contains an unsafe file path');
          }
          return { entry, segments };
        });
        const commonRoot = normalizedNames.every(({ segments }) => (
          segments.length > 1 && segments[0] === normalizedNames[0]!.segments[0]
        ))
          ? normalizedNames[0]!.segments[0]
          : null;

        const id = randomId();
        const now = Date.now();
        const projectName = originalName.replace(/\.zip$/i, '').trim() || 'Imported project';
        const projectRoot = projectDir(PROJECTS_DIR, id);
        importedProjectDir = projectRoot;
        await fs.promises.mkdir(projectRoot, { recursive: true });

        let totalBytes = 0;
        const writtenFiles: string[] = [];
        let runtimeManifest: unknown;
        for (const { entry, segments } of normalizedNames) {
          const relativeSegments = commonRoot ? segments.slice(1) : segments;
          if (relativeSegments.length === 0) continue;
          const relativePath = relativeSegments.join('/');
          const outputPath = path.resolve(projectRoot, ...relativeSegments);
          const rootPrefix = projectRoot.endsWith(path.sep)
            ? projectRoot
            : projectRoot + path.sep;
          if (!outputPath.startsWith(rootPrefix)) throw new Error('zip path escapes project root');
          const body = await entry.async('nodebuffer');
          totalBytes += body.length;
          if (totalBytes > 100 * 1024 * 1024) throw new Error('zip expands beyond 100 MB');
          if (relativePath === TASK_RUNTIME_ARCHIVE_PATH) {
            let candidate: unknown;
            try { candidate = JSON.parse(body.toString('utf8')); } catch { /* Preserve unrelated legacy files. */ }
            if (candidate && typeof candidate === 'object' && 'schema' in candidate
              && typeof candidate.schema === 'string' && candidate.schema.startsWith('open-design.task-runtime.')) {
              if (runtimeManifest !== undefined || body.length > 2 * 1024 * 1024) throw new Error('Invalid runtime archive manifest');
              runtimeManifest = candidate;
              continue;
            }
          }
          await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
          await fs.promises.writeFile(outputPath, body);
          writtenFiles.push(relativePath);
        }
        if (writtenFiles.length === 0) throw new Error('zip does not contain project files');

        fs.promises.unlink(req.file.path).catch(() => {});
        const entryFile = await detectEntryFile(projectRoot);
        const runtime = runtimeManifest === undefined ? undefined : await restoreTaskRuntimeArchive(projectRoot, runtimeManifest);
        const authority = runtime ? await ctx.projectFiles.checkTaskDependencyAccess({ runtimeDependencies: runtime.dependencies }) : undefined;
        const cid = randomId();
        const project = db.transaction(() => {
          authority?.assertIdentity();
          const createdProject = insertProject(db, {
            id,
            name: projectName,
            skillId: null,
            designSystemId: null,
            pendingPrompt: null,
            metadata: {
              kind: 'prototype',
              importedFrom: 'zip',
              entryFile: entryFile ?? undefined,
              sourceFileName: originalName,
              ...(runtime ? { runtimeDependencies: runtime.dependencies,
                ...(runtime.applicationPreviewVersion === 1 ? { applicationPreviewVersion: 1 } : {}) } : {}),
            },
            createdAt: now,
            updatedAt: now,
          });
          insertConversation(db, {
            id: cid,
            projectId: id,
            title: `Imported from ${projectName}`,
            createdAt: now,
            updatedAt: now,
          });
          setTabs(db, id, entryFile ? [entryFile] : [], entryFile ?? null);
          bindCreatedProjectToWorkspace(
            (input) => ensureWorkspaceProject(db, input),
            createWorkspace.context,
            id,
            now,
          );
          return createdProject;
        })();

        res.json({
          project,
          conversationId: cid,
          entryFile: entryFile ?? null,
          files: writtenFiles,
        });
      } catch (err: any) {
        if (req.file?.path) fs.promises.unlink(req.file.path).catch(() => {});
        if (importedProjectDir) {
          await fs.promises.rm(importedProjectDir, { recursive: true, force: true }).catch(() => {});
        }
        if (sendDependencyAccessFailure(err, res, sendApiError)) return;
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // Import an existing local folder as a project. The user picks a folder
  // and OD works inside it directly: every write goes to metadata.baseDir.
  // No copy, no shadow tree — the user owns the workspace and is
  // responsible for their own version control (git, time machine, etc.),
  // mirroring how Cursor / Claude Code / Aider behave.
  // Replace an existing project's working directory in-place. Mirrors
  // the same trust-gate, realpath, and data-dir checks as folder import,
  // but updates metadata.baseDir on an existing project record.
  app.post('/api/projects/:id/working-dir', async (req, res) => {
    try {
      const projectId = req.params.id;
      const existing = getProject(db, projectId);
      if (!existing) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (
        ctx.enforceWorkspaceProjectMutation
        && !(await ctx.enforceWorkspaceProjectMutation(
          req,
          res,
          sendApiError,
          getWorkspaceProject,
          getWorkspaceProjectByProjectId,
          db,
          projectId,
          'writeFiles',
        ))
      ) {
        return;
      }
      const { baseDir, orchestratorWorkspace } = req.body || {};
      if (typeof baseDir !== 'string' || !baseDir.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'baseDir required');
      }
      const parsedOrchestratorWorkspace =
        parseOrchestratorWorkspace(orchestratorWorkspace);
      if (!parsedOrchestratorWorkspace.ok) {
        return sendApiError(
          res,
          400,
          'BAD_REQUEST',
          parsedOrchestratorWorkspace.message,
        );
      }
      const normalizedOrchestratorWorkspace = parsedOrchestratorWorkspace.value;
      let trustedPickerImport = false;
      if (isDesktopAuthGateActive()) {
        const secret = desktopAuthSecret();
        if (secret == null) {
          return sendApiError(
            res,
            503,
            'DESKTOP_AUTH_PENDING',
            'desktop auth required but secret not yet registered',
            {
              details: { hint: 'restart desktop or wait for sidecar registration' },
              retryable: true,
            },
          );
        }
        const headerValue = req.get('x-od-desktop-import-token');
        const token = typeof headerValue === 'string' ? headerValue : '';
        const now = Date.now();
        pruneExpiredImportNonces(now);
        const verification = verifyDesktopImportToken(
          secret,
          baseDir,
          token,
          now,
          consumedImportNonces,
        );
        if (!verification.ok) {
          return sendApiError(
            res,
            403,
            'FORBIDDEN',
            'desktop import token rejected',
            { details: { reason: verification.reason } },
          );
        }
        consumedImportNonces.set(verification.nonce, verification.exp);
        trustedPickerImport = true;
      }

      const trimmedInput = baseDir.trim();
      if (!path.isAbsolute(path.normalize(trimmedInput))) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'baseDir must be absolute');
      }
      let normalizedPath: string;
      try {
        normalizedPath = await fs.promises.realpath(trimmedInput);
      } catch {
        return sendApiError(res, 400, 'BAD_REQUEST', 'folder not found');
      }
      let dirStat;
      try {
        dirStat = await fs.promises.lstat(normalizedPath);
      } catch {
        return sendApiError(res, 400, 'BAD_REQUEST', 'folder not found');
      }
      if (!dirStat.isDirectory()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'path must be a directory');
      }
      if (path.parse(normalizedPath).root === normalizedPath) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'cannot point at the filesystem root');
      }
      if (
        normalizedPath === RUNTIME_DATA_DIR_CANONICAL ||
        normalizedPath.startsWith(RUNTIME_DATA_DIR_CANONICAL + path.sep)
      ) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'cannot point at the data directory');
      }
      const workingDirBlockReason = await blockedProjectRootReason(normalizedPath);
      if (workingDirBlockReason) {
        return sendApiError(res, 400, 'BAD_REQUEST', workingDirBlockReason);
      }
      const sandboxReason = normalizedOrchestratorWorkspace && trustedPickerImport
        ? null
        : sandboxImportedProjectRootUnavailableReason(normalizedPath);
      if (sandboxReason) {
        return sendApiError(res, 400, 'BAD_REQUEST', sandboxReason);
      }

      const entryFile = await detectEntryFile(normalizedPath);
      const existingMeta = existing.metadata ?? {};
      const { orchestratorWorkspace: _existingOrchestratorWorkspace, ...preservedMeta } =
        existingMeta;
      const nextMeta = {
        ...preservedMeta,
        kind: existingMeta.kind ?? 'prototype',
        baseDir: normalizedPath,
        importedFrom: 'folder' as const,
        entryFile,
        ...(normalizedOrchestratorWorkspace
          ? { orchestratorWorkspace: normalizedOrchestratorWorkspace }
          : {}),
        ...(trustedPickerImport ? { fromTrustedPicker: true as const } : {}),
      };
      const updated = updateProject(db, projectId, { metadata: nextMeta });
      if (!updated) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      // Folder imports should land on Design Files so users can choose from
      // the imported folder's artifacts. Persist an empty saved tab state so
      // ProjectView does not auto-open the detected primary file on hydration.
      setTabs(db, projectId, [], null);
      /** @type {import('@open-design/contracts').ReplaceProjectWorkingDirResponse} */
      const body = { project: updated, baseDir: normalizedPath, entryFile };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err?.message || err));
    }
  });

  app.post('/api/import/folder', async (req, res) => {
    try {
      const createWorkspace = await authorizeCreatedProjectWorkspace(
        req,
        ctx.fetchProjectCreationWorkspaceDirectory,
      );
      if (!createWorkspace.ok) {
        return sendCreatedProjectWorkspaceError(res, createWorkspace);
      }
      const { baseDir, name, skillId, designSystemId, orchestratorWorkspace } = req.body || {};
      if (typeof baseDir !== 'string' || !baseDir.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'baseDir required');
      }
      const parsedOrchestratorWorkspace =
        parseOrchestratorWorkspace(orchestratorWorkspace);
      if (!parsedOrchestratorWorkspace.ok) {
        return sendApiError(
          res,
          400,
          'BAD_REQUEST',
          parsedOrchestratorWorkspace.message,
        );
      }
      const normalizedOrchestratorWorkspace = parsedOrchestratorWorkspace.value;
      let trustedPickerImport = false;
      if (isDesktopAuthGateActive()) {
        const secret = desktopAuthSecret();
        if (secret == null) {
          return sendApiError(
            res,
            503,
            'DESKTOP_AUTH_PENDING',
            'desktop auth required but secret not yet registered',
            {
              details: { hint: 'restart desktop or wait for sidecar registration' },
              retryable: true,
            },
          );
        }
        const headerValue = req.get('x-od-desktop-import-token');
        const token = typeof headerValue === 'string' ? headerValue : '';
        const now = Date.now();
        pruneExpiredImportNonces(now);
        const verification = verifyDesktopImportToken(
          secret,
          baseDir,
          token,
          now,
          consumedImportNonces,
        );
        if (!verification.ok) {
          return sendApiError(
            res,
            403,
            'FORBIDDEN',
            'desktop import token rejected',
            { details: { reason: verification.reason } },
          );
        }
        consumedImportNonces.set(verification.nonce, verification.exp);
        trustedPickerImport = true;
      }
      const trimmedInput = baseDir.trim();
      if (!path.isAbsolute(path.normalize(trimmedInput))) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'baseDir must be absolute');
      }
      // Resolve symlinks once at import and persist the canonical path.
      // Without this, a user-controlled symlink (e.g. ~/sneaky → /etc) at
      // baseDir would let writeProjectFile escape the project sandbox at
      // every later call: resolveSafe checks the *literal* baseDir, but
      // the OS follows the symlink at write time. realpath() collapses
      // the chain so the stored baseDir == what the kernel will write to.
      let normalizedPath: string;
      try {
        normalizedPath = await fs.promises.realpath(trimmedInput);
      } catch {
        return sendApiError(res, 400, 'BAD_REQUEST', 'folder not found');
      }
      // realpath resolved → lstat the canonical path to ensure it's a
      // real directory, not another symlink (defense-in-depth).
      let dirStat;
      try {
        dirStat = await fs.promises.lstat(normalizedPath);
      } catch {
        return sendApiError(res, 400, 'BAD_REQUEST', 'folder not found');
      }
      if (!dirStat.isDirectory()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'path must be a directory');
      }
      if (path.parse(normalizedPath).root === normalizedPath) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'cannot import the filesystem root');
      }
      // Prevent importing the data directory into itself (post-realpath so
      // a symlink pointing into RUNTIME_DATA_DIR is also caught). Compare
      // against the canonical alias because `normalizedPath` is the import
      // folder's realpath; on macOS the data dir at /var/... resolves to
      // /private/var/... and would never start-with the user-shaped path.
      if (
        normalizedPath === RUNTIME_DATA_DIR_CANONICAL ||
        normalizedPath.startsWith(RUNTIME_DATA_DIR_CANONICAL + path.sep)
      ) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'cannot import the data directory');
      }
      const importBlockReason = await blockedProjectRootReason(normalizedPath);
      if (importBlockReason) {
        return sendApiError(res, 400, 'BAD_REQUEST', importBlockReason);
      }
      const sandboxReason = normalizedOrchestratorWorkspace && trustedPickerImport
        ? null
        : sandboxImportedProjectRootUnavailableReason(normalizedPath);
      if (sandboxReason) {
        return sendApiError(res, 400, 'BAD_REQUEST', sandboxReason);
      }

      const id = randomId();
      const now = Date.now();
      const projectName =
        typeof name === 'string' && name.trim()
          ? name.trim()
          : path.basename(normalizedPath);
      const entryFile = await detectEntryFile(normalizedPath);
      const designSystemValidation = await validateProjectDesignSystemId(
        designSystemId,
        { workspaceId: createWorkspace.context?.workspaceId ?? null },
      );
      if (!designSystemValidation.ok) {
        return sendApiError(
          res,
          400,
          designSystemValidation.code,
          designSystemValidation.message,
        );
      }
      const skillValidation = await validateProjectSkillId(
        skillId,
        { workspaceId: createWorkspace.context?.workspaceId ?? null },
      );
      if (!skillValidation.ok) {
        return sendApiError(
          res,
          400,
          skillValidation.code,
          skillValidation.message,
        );
      }
      const cid = randomId();
      const project = db.transaction(() => {
        const createdProject = insertProject(db, {
          id,
          name: projectName,
          skillId: skillValidation.id,
          designSystemId: designSystemValidation.id,
          pendingPrompt: null,
          metadata: {
            kind: 'prototype',
            baseDir: normalizedPath,
            importedFrom: 'folder',
            entryFile,
            ...(normalizedOrchestratorWorkspace
              ? { orchestratorWorkspace: normalizedOrchestratorWorkspace }
              : {}),
            ...(trustedPickerImport ? { fromTrustedPicker: true as const } : {}),
          },
          createdAt: now,
          updatedAt: now,
        });
        insertConversation(db, {
          id: cid,
          projectId: id,
          title: `Imported from ${projectName}`,
          createdAt: now,
          updatedAt: now,
        });
        // Folder imports should land on Design Files so users can choose from
        // the imported folder's artifacts. Persist an empty saved tab state so
        // ProjectView does not auto-open the detected primary file on hydration.
        setTabs(db, id, [], null);
        bindCreatedProjectToWorkspace(
          (input) => ensureWorkspaceProject(db, input),
          createWorkspace.context,
          id,
          now,
        );
        return createdProject;
      })();
      /** @type {import('@open-design/contracts').ImportFolderResponse} */
      const body = { project, conversationId: cid, entryFile };
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err?.message || err));
    }
  });

}

const DESKTOP_RENDERER_IPC_TIMEOUT_MS = 600_000;
const RENDERER_PREVIEW_SCOPE_SETUP_MARGIN_MS = 10_000;
const SCREENSHOT_RENDER_PREVIEW_SCOPE_TTL_MS =
  DESKTOP_RENDERER_IPC_TIMEOUT_MS + RENDERER_PREVIEW_SCOPE_SETUP_MARGIN_MS;

type AuthorizedExportRead = {
  readonly previewWorkspace: AuthorizedProjectToolRequest['workspace'];
};

type ScreenshotExportBody = {
  readonly deck?: unknown;
  readonly editable?: unknown;
  readonly fileName?: unknown;
  readonly height?: unknown;
  readonly imageFormat?: unknown;
  readonly index?: unknown;
  readonly title?: unknown;
  readonly versionId?: unknown;
  readonly width?: unknown;
};

type ScreenshotExportRequest = {
  readonly authority: AuthorizedExportRead;
  readonly body: ScreenshotExportBody | null | undefined;
};

export interface RegisterProjectExportRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'node' | 'ids' | 'projectStore' | 'exports' | 'projectFiles' | 'validation' | 'auth' | 'projectPreviewScopes' | 'resources'> {
  analyzeCommunityDesign?: (input: DesignEvidence) => Promise<string>;
  authorizeProjectRequest: AuthorizeProjectRequest;
  authorizeProjectToolRequest: AuthorizeProjectToolRequest;
  isApiTokenAuthorization: (authorization: string | undefined) => boolean;
}

export function registerProjectExportRoutes(app: Express, ctx: RegisterProjectExportRoutesDeps) {
  const { db } = ctx;
  const { sendApiError } = ctx.http;
  const { PROJECTS_DIR, RUNTIME_DATA_DIR_CANONICAL } = ctx.paths;
  const { fs, path } = ctx.node;
  const { randomId } = ctx.ids;
  const { getProject } = ctx.projectStore;
  const { getWorkspaceProjectByProjectId } = ctx.projectStore;
  const { listAllSkillLikeEntries } = ctx.resources;
  const { listFiles, readProjectFile, resolveProjectFilePath } = ctx.projectFiles;
  const { isSafeId } = ctx.validation;
  const {
    createProjectArchiveStream,
    createBatchArchiveStream,
    buildDesktopPdfExportInput,
    buildDesktopArtifactExportInput,
    desktopPdfExporter,
    desktopSlideRenderer,
    desktopArtifactExporter,
    daemonUrlRef,
    sanitizeArchiveFilename,
  } = ctx.exports;
  const pipeArchiveDownload = (res: Response, stream: Readable) => {
    stream.once('error', (error: unknown) => {
      if (!res.headersSent) {
        sendApiError(res, 400, 'BAD_REQUEST', String((error as Error)?.message || error));
      } else {
        res.destroy(error as Error);
      }
    });
    res.once('close', () => stream.destroy());
    stream.pipe(res);
  };
  async function authorizeExportRead(
    req: any,
    res: any,
    options: {
      allowNavigationQuery?: boolean;
      deriveWorkspaceFromProject?: boolean;
      toolEndpoint?: string;
    } = {},
  ): Promise<AuthorizedExportRead | null> {
    const authorization = req.get('authorization');
    if (
      typeof authorization === 'string'
      && !ctx.isApiTokenAuthorization(authorization)
    ) {
      const grant = ctx.auth.authorizeToolRequest(
        req,
        res,
        'project:export',
        { endpoint: options.toolEndpoint ?? req.path },
      );
      if (!grant) return null;
      if (ctx.auth.requestProjectOverride(req.params.id, grant.projectId)) {
        sendApiError(res, 403, 'FORBIDDEN', 'tool token belongs to a different project');
        return null;
      }
      const authority = await ctx.authorizeProjectToolRequest(
        res,
        grant.projectId,
        { mode: 'read' },
      );
      return authority ? { previewWorkspace: authority.workspace } : null;
    }
    if (options.deriveWorkspaceFromProject) {
      const authority = await ctx.authorizeProjectToolRequest(
        res,
        req.params.id,
        { mode: 'read' },
      );
      return authority ? { previewWorkspace: authority.workspace } : null;
    }
    const authorized = await ctx.authorizeProjectRequest(
      req,
      res,
      req.params.id,
      options.allowNavigationQuery
        ? { mode: 'read', allowNavigationQuery: true }
        : { mode: 'read' },
    );
    if (!authorized) return null;
    const requestWorkspace = workspaceResourceContextFromRequest(req);
    return {
      previewWorkspace: requestWorkspace === null || requestWorkspace === 'missing'
        ? null
        : {
            workspaceId: requestWorkspace.workspaceId,
            workspaceMemberId: requestWorkspace.workspaceMemberId,
          },
    };
  }

  function isNoSlideDeckRenderError(rendered: { ok: boolean; error?: string }): boolean {
    return !rendered.ok && typeof rendered.error === 'string' && /no slide surfaces found/i.test(rendered.error);
  }

  function scopedProjectPreviewBaseHref(
    projectId: string,
    fileName: string,
    scope: string,
  ): string {
    const previewDir = nodePath.posix.dirname(fileName.replace(/^\/+/, ''));
    const previewRoot = `${daemonUrlRef.current.replace(/\/+$/, '')}/api/projects/${encodeURIComponent(projectId)}/preview/${encodeURIComponent(scope)}/`;
    return !previewDir || previewDir === '.'
      ? previewRoot
      : `${previewRoot}${previewDir.split('/').filter(Boolean).map(encodeURIComponent).join('/')}/`;
  }

  function normalizeExportVersionId(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const value = raw.trim();
    return value.length > 0 ? value : undefined;
  }

  async function readExportVersionSource(
    projectId: string,
    fileName: string,
    versionId: string | undefined,
    metadata: unknown,
  ): Promise<string | undefined> {
    if (!versionId) return undefined;
    const result = await readProjectFileVersion(
      PROJECTS_DIR,
      projectId,
      fileName,
      versionId,
      metadata,
    );
    return result.content;
  }

  function screenshotRenderClientError(
    rendered: { ok: boolean; error?: string; errorCode?: string },
    format: 'pptx' | 'pdf' | 'image',
  ): { message: string; status: 400 | 422 } | null {
    if (rendered.ok) return null;
    if (rendered.errorCode === 'NO_SLIDES' || (format === 'pptx' && isNoSlideDeckRenderError(rendered))) {
      return {
        status: 422,
        message: 'this artifact is not a slide deck — export it as PDF or an image instead',
      };
    }
    if (rendered.errorCode === 'SLIDE_INDEX_OUT_OF_RANGE') {
      return {
        status: 422,
        message: rendered.error || 'slide index is out of range',
      };
    }
    if (rendered.errorCode === 'PAGE_TOO_TALL') {
      return {
        status: 422,
        message: rendered.error || 'page is too tall to export as one image',
      };
    }
    return null;
  }

  async function handleStandaloneHtmlExport(
    res: Response,
    projectId: string,
    body: StandaloneHtmlExportRequest | null | undefined,
  ) {
    try {
      if (!isSafeId(projectId)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid project id');
      }
      const fileName = typeof body?.fileName === 'string' ? body.fileName.trim() : '';
      if (!fileName) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'fileName required');
      }
      if (typeof body?.versionId === 'string' && body.versionId.trim()) {
        return sendApiError(
          res,
          409,
          'CONFLICT',
          'standalone HTML cannot export a historical entry with current project dependencies',
          { details: { kind: 'historical-dependency-snapshot-unavailable' } },
        );
      }

      const project = getProject(db, projectId);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }

      const dependencyAuthority = await ctx.projectFiles.checkTaskDependencyAccess?.(project.metadata);

      let ownerMeta;
      try {
        ownerMeta = await resolveProjectFilePath(
          PROJECTS_DIR,
          projectId,
          fileName,
          project.metadata,
        );
      } catch (error: any) {
        const missing = error?.code === 'ENOENT';
        return sendApiError(
          res,
          missing ? 404 : 400,
          missing ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
          missing ? `HTML entry not found: ${fileName}` : String(error?.message || error),
        );
      }
      if (ownerMeta.size > MAX_STANDALONE_ENTRY_BYTES) {
        return sendApiError(
          res,
          413,
          'PAYLOAD_TOO_LARGE',
          `owner html ${ownerMeta.size} bytes exceeds ${MAX_STANDALONE_ENTRY_BYTES}`,
          { details: { kind: 'limit-exceeded', limit: 'entryBytes' } },
        );
      }
      if (!ownerMeta.mime.startsWith('text/html')) {
        return sendApiError(
          res,
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'standalone export only supports HTML entry files',
        );
      }

      const ownerFile = await readProjectFile(
        PROJECTS_DIR,
        projectId,
        fileName,
        project.metadata,
      );
      const exportSource = await resolveHtmlExportSource({
        projectId,
        projectsRoot: PROJECTS_DIR,
        relPath: fileName,
        html: ownerFile.buffer.toString('utf8'),
        metadata: project.metadata,
        readProjectFile,
        resolveProjectFilePath,
      });
      const assetReader: StandaloneAssetReader = async (projectPath) => {
        let meta;
        try {
          meta = await resolveProjectFilePath(
            PROJECTS_DIR,
            projectId,
            projectPath,
            project.metadata,
          );
        } catch (error: any) {
          if (error?.code === 'ENOENT') return null;
          throw error;
        }
        return {
          mime: meta.mime,
          size: meta.size,
          read: async () => {
            const file = await readProjectFile(
              PROJECTS_DIR,
              projectId,
              projectPath,
              project.metadata,
            );
            return file.buffer;
          },
        };
      };
      const bundled = await bundleStandaloneHtml({
        entryPath: exportSource.relPath,
        html: exportSource.html,
        readAsset: assetReader,
      });
      await dependencyAuthority?.recheck();

      const titleBase = typeof body?.title === 'string' && body.title.trim()
        ? body.title.trim()
        : path.basename(fileName, path.extname(fileName)) || 'artifact';
      const filename = `${sanitizeArchiveFilename(titleBase) || 'artifact'}.html`;
      const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_');
      res.setHeader('Content-Security-Policy', 'sandbox allow-scripts');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      res.setHeader(
        'X-Open-Design-External-Dependencies',
        String(bundled.externalDependencies.length),
      );
      return res.type('text/html').send(bundled.html);
    } catch (error: any) {
      if (error instanceof StandaloneHtmlExportError || error?.name === 'StandaloneHtmlExportError') {
        const standaloneError = error as StandaloneHtmlExportError;
        const details = {
          kind: standaloneError.kind,
          ...(standaloneError.dependency ? { dependency: standaloneError.dependency } : {}),
          ...(standaloneError.chain.length > 0 ? { chain: standaloneError.chain } : {}),
          ...(standaloneError.limit ? { limit: standaloneError.limit } : {}),
        };
        if (standaloneError.kind === 'limit-exceeded') {
          return sendApiError(res, 413, 'PAYLOAD_TOO_LARGE', standaloneError.message, { details });
        }
        const status = standaloneError.kind === 'missing-local-dependency'
          || standaloneError.kind === 'invalid-source'
          ? 422
          : 400;
        const code = status === 422 ? 'VALIDATION_FAILED' : 'BAD_REQUEST';
        return sendApiError(res, status, code, standaloneError.message, { details });
      }
      if (sendDependencyAccessFailure(error, res, sendApiError)) return;
      return sendApiError(res, 400, 'BAD_REQUEST', String(error?.message || error));
    }
  }

  // Shared screenshot-export flow: render the deck to one PNG per slide via the
  // desktop's Electron Chromium, then assemble the requested binary. Both the
  // .pptx and raster-.pdf routes funnel through here. Like the PDF route, it
  // requires the desktop runtime — there is no headless renderer in a bare
  // daemon yet, so a web-only deployment gets a clear 501.
  async function handleScreenshotExport(
    res: Response,
    format: 'pptx' | 'pdf' | 'image',
    projectId: string,
    request: ScreenshotExportRequest,
  ) {
    const { authority, body } = request;
    let renderOutputDir: string | null = null;
    let renderPreviewScope: string | null = null;
    let applicationExport: ApplicationExport | null = null;
    try {
      const { fileName, title, index, imageFormat, width, height } = body || {};
      if (typeof fileName !== 'string' || fileName.length === 0) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'fileName required');
      }
      const project = getProject(db, projectId);
      const metadata = project?.metadata ?? null;
      const dependencyAuthority = await ctx.projectFiles.checkTaskDependencyAccess?.(metadata);
      const versionId = normalizeExportVersionId(body?.versionId);
      const sourceHtml = await readExportVersionSource(projectId, fileName, versionId, metadata);
      if (format === 'image' && imageFormat != null && imageFormat !== 'png' && imageFormat !== 'jpeg') {
        return sendApiError(res, 400, 'BAD_REQUEST', 'imageFormat must be png or jpeg');
      }
      if (width != null && (typeof width !== 'number' || !Number.isFinite(width) || width <= 0)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'width must be a positive number');
      }
      if (height != null && (typeof height !== 'number' || !Number.isFinite(height) || height <= 0)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'height must be a positive number');
      }
      if (format !== 'pptx' && body?.deck !== true && !versionId
        && metadata?.applicationPreviewVersion === 1 && !metadata.baseDir
        && /\.html?$/i.test(fileName) && typeof desktopArtifactExporter === 'function') {
        applicationExport = await prepareApplicationExport({ daemonUrl: daemonUrlRef.current,
          taskId: projectId, file: fileName, workspace: authority.previewWorkspace, scopes: ctx.projectPreviewScopes });
      }
      if (typeof desktopSlideRenderer !== 'function' || applicationExport) {
        if ((format === 'image' || format === 'pdf' && applicationExport) && typeof desktopArtifactExporter === 'function') {
          renderPreviewScope = ctx.projectPreviewScopes.mint(
            projectId,
            authority.previewWorkspace,
            { ttlMs: SCREENSHOT_RENDER_PREVIEW_SCOPE_TTL_MS },
          );
          const input = await buildDesktopArtifactExportInput({
            baseHref: scopedProjectPreviewBaseHref(projectId, fileName, renderPreviewScope),
            daemonUrl: daemonUrlRef.current,
            fileName,
            format,
            metadata,
            projectId,
            projectsRoot: PROJECTS_DIR,
            ...(sourceHtml !== undefined ? { sourceHtml } : {}),
            ...(typeof title === 'string' ? { title } : {}),
            ...(typeof body?.deck === 'boolean' ? { deck: body.deck } : {}),
            ...(format === 'image' && imageFormat === 'jpeg' ? { imageFormat: 'jpeg' } : {}),
            ...(typeof width === 'number' ? { width } : {}),
            ...(typeof height === 'number' ? { height } : {}),
          });
          if (applicationExport) Object.assign(input, { sourceUrl: applicationExport.sourceUrl, html: applicationExport.html, deck: false });
          let result;
          try {
            result = await desktopArtifactExporter(input);
          } catch (err: any) {
            return sendApiError(
              res,
              502,
              'UPSTREAM_UNAVAILABLE',
              `desktop renderer unavailable: ${err?.message || String(err)}`,
            );
          } finally {
            if (renderPreviewScope) {
              ctx.projectPreviewScopes.revoke(renderPreviewScope);
              renderPreviewScope = null;
            }
          }
          if (!result.ok || typeof result.path !== 'string') {
            return sendApiError(
              res,
              502,
              'UPSTREAM_UNAVAILABLE',
              result.error || 'desktop renderer returned no artifact',
            );
          }
          try {
            const buffer = await fs.promises.readFile(result.path);
            await dependencyAuthority?.recheck();
            const contentType =
              result.mime || (format === 'pdf' ? 'application/pdf' : imageFormat === 'jpeg' ? 'image/jpeg' : 'image/png');
            const ext = contentType === 'application/pdf' ? 'pdf' : contentType.includes('jpeg') || contentType.includes('jpg') ? 'jpg' : 'png';
            const titleBase =
              typeof title === 'string' && title.trim().length > 0
                ? title.trim()
                : path.basename(fileName, path.extname(fileName)) || 'artifact';
            const filename = `${sanitizeArchiveFilename(titleBase) || 'artifact'}.${ext}`;
            const asciiFallback =
              filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_') || `artifact.${ext}`;
            res.setHeader('Content-Type', contentType);
            res.setHeader(
              'Content-Disposition',
              `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
            );
            return res.send(buffer);
          } finally {
            await fs.promises.rm(result.path, { force: true }).catch(() => {});
          }
        }
        return sendApiError(
          res,
          501,
          'UPSTREAM_UNAVAILABLE',
          'screenshot export is only available in the desktop runtime',
        );
      }
      // Scratch dir under the daemon data root: the desktop renderer writes the
      // rendered images here and returns their file paths, so large images never
      // cross the JSON IPC channel as base64. The daemon owns it and deletes it in
      // the finally below. Derived from RUNTIME_DATA_DIR per the data-dir contract.
      const outputDir = path.join(RUNTIME_DATA_DIR_CANONICAL, 'export-render', randomId());
      renderOutputDir = outputDir;
      const renderOptions: BuildDeckRenderInputOptions = {
        daemonUrl: daemonUrlRef.current,
        fileName,
        // Imported-folder projects keep their workspace under metadata.baseDir;
        // thread it through so readProjectFile resolves the real file instead of
        // 404ing on <data>/projects/:id.
        metadata,
        outputDir,
        projectId,
        projectsRoot: PROJECTS_DIR,
      };
      renderPreviewScope = ctx.projectPreviewScopes.mint(
        projectId,
        authority.previewWorkspace,
        { ttlMs: SCREENSHOT_RENDER_PREVIEW_SCOPE_TTL_MS },
      );
      renderOptions.baseHref = scopedProjectPreviewBaseHref(
        projectId,
        fileName,
        renderPreviewScope,
      );
      if (sourceHtml !== undefined) renderOptions.sourceHtml = sourceHtml;
      if (typeof title === 'string') renderOptions.title = title;
      if (typeof width === 'number') renderOptions.width = width;
      if (typeof height === 'number') renderOptions.height = height;
      // Page-vs-deck is the caller's call, not a `.slide`-count guess: PPTX is
      // deck-only; image/PDF take the web's `effectiveDeck` signal so an ordinary
      // page that happens to contain `.slide` markup is still captured full-page.
      if (format === 'pptx') {
        renderOptions.deck = true;
        // Editable PPTX (native shapes/text via dom-to-pptx) vs the default
        // screenshot PPTX (one image per slide).
        if (body?.editable === true) renderOptions.editable = true;
      } else if (typeof body?.deck === 'boolean') {
        renderOptions.deck = body.deck;
      }
      // Image export = "the whole artifact as one picture": a deck becomes all
      // slides stitched into one tall image; an ordinary page is its full-page
      // capture. (A specific slide index is still honored if explicitly given.)
      if (format === 'image') {
        if (typeof index === 'number' && Number.isInteger(index) && index >= 0) {
          renderOptions.index = index;
        } else {
          renderOptions.stitch = true;
        }
      }
      // A non-deck page exported to PDF paginates into one PDF page per viewport
      // (a long scrolling site becomes a readable multi-page PDF instead of one
      // giant page). The desktop renderer uses JPEG only after it has decided
      // page mode; auto-detected decks stay PNG for crisp slide text.
      if (format === 'pdf' && body?.deck !== true) renderOptions.paginate = true;
      // Image export defaults to PNG unless the caller explicitly asks for JPEG
      // (CLI --image-format).
      if (format === 'image' && imageFormat === 'jpeg') renderOptions.pageImageFormat = 'jpeg';
      const tStart = Date.now();
      const { input, title: resolvedTitle, defaultFilename } =
        await buildDeckRenderInput(renderOptions);
      // The renderer call is a cross-process IPC (requestJsonIpc, 600s). A
      // missing desktop process, broken socket, or timeout is an upstream
      // renderer outage — surface it as 502 UPSTREAM_UNAVAILABLE (matching the
      // `!rendered.ok` branch below), not the outer 400 BAD_REQUEST which is for
      // genuine request-validation / assembly errors.
      let rendered;
      try {
        rendered = await desktopSlideRenderer(input);
      } catch (err: any) {
        return sendApiError(
          res,
          502,
          'UPSTREAM_UNAVAILABLE',
          `desktop renderer unavailable: ${err?.message || String(err)}`,
        );
      } finally {
        if (renderPreviewScope) {
          ctx.projectPreviewScopes.revoke(renderPreviewScope);
          renderPreviewScope = null;
        }
      }
      const tRendered = Date.now();

      const clientError = screenshotRenderClientError(rendered, format);
      if (clientError) {
        return sendApiError(res, clientError.status, 'BAD_REQUEST', clientError.message);
      }

      // Editable PPTX: the renderer wrote a finished .pptx (native shapes/text)
      // to the scratch dir. Stream it directly — no image assembly. Confine the
      // path to the scratch dir, same defense as the image handoff.
      if (renderOptions.editable) {
        if (!rendered.ok || typeof rendered.pptxFile !== 'string') {
          return sendApiError(
            res,
            502,
            'UPSTREAM_UNAVAILABLE',
            rendered.error || 'editable PPTX renderer returned no file',
          );
        }
        const canonicalDir = await fs.promises.realpath(renderOutputDir).catch(() => renderOutputDir);
        const realPptx = await fs.promises.realpath(rendered.pptxFile).catch(() => null);
        if (!realPptx || (realPptx !== canonicalDir && !realPptx.startsWith(canonicalDir + path.sep))) {
          return sendApiError(
            res,
            502,
            'UPSTREAM_UNAVAILABLE',
            'renderer returned a pptx path outside the export scratch directory',
          );
        }
        const pptxBuffer = await fs.promises.readFile(realPptx);
        // eslint-disable-next-line no-console
        console.info('[od-export] assemble', {
          format: 'pptx-editable',
          via: 'file',
          bytes: pptxBuffer.length,
          rendererMs: tRendered - tStart,
          totalMs: Date.now() - tStart,
        });
        const editableName = `${defaultFilename}.pptx`;
        const editableAscii =
          editableName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_') || 'deck.pptx';
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${editableAscii}"; filename*=UTF-8''${encodeURIComponent(editableName)}`,
        );
        return res.send(pptxBuffer);
      }

      const hasFiles = Array.isArray(rendered.slideFiles) && rendered.slideFiles.length > 0;
      const hasDataUrls = Array.isArray(rendered.slides) && rendered.slides.length > 0;
      if (!rendered.ok || (!hasFiles && !hasDataUrls)) {
        return sendApiError(
          res,
          502,
          'UPSTREAM_UNAVAILABLE',
          rendered.error || 'desktop renderer returned no slides',
        );
      }
      // PPTX is slide-based: an ordinary page (no `.slide` sections) has no
      // slide model, so refuse rather than emit a one-giant-slide deck.
      if (format === 'pptx' && rendered.mode === 'page') {
        return sendApiError(
          res,
          422,
          'BAD_REQUEST',
          'this artifact is not a slide deck — export it as PDF or an image instead',
        );
      }
      // Prefer the on-disk file handoff; fall back to base64 data URLs for older
      // desktop builds that don't honor outputDir. Confine the handoff files to
      // the canonical scratch dir before reading — a malformed renderer response
      // must not make the daemon read & stream back arbitrary files (path
      // traversal / symlink escape), since cleanup only removes renderOutputDir.
      let images: Awaited<ReturnType<typeof readSlideFiles>>;
      if (hasFiles) {
        const canonicalDir = await fs.promises.realpath(renderOutputDir).catch(() => renderOutputDir);
        const safeFiles: string[] = [];
        for (const candidate of rendered.slideFiles as string[]) {
          const real =
            typeof candidate === 'string'
              ? await fs.promises.realpath(candidate).catch(() => null)
              : null;
          if (!real || (real !== canonicalDir && !real.startsWith(canonicalDir + path.sep))) {
            return sendApiError(
              res,
              502,
              'UPSTREAM_UNAVAILABLE',
              'renderer returned a slide path outside the export scratch directory',
            );
          }
          safeFiles.push(real);
        }
        images = await readSlideFiles(safeFiles);
      } else {
        images = decodeSlideDataUrls(rendered.slides as string[]);
      }
      const tRead = Date.now();
      let buffer: Buffer;
      let contentType: string;
      let ext: string;
      if (format === 'pptx') {
        // Derive the slide aspect from the rendered pixel dims so non-16:9 decks
        // get a correctly-proportioned PPTX layout instead of a forced 16:9 one.
        const aspect =
          typeof rendered.width === 'number' &&
          typeof rendered.height === 'number' &&
          rendered.height > 0
            ? rendered.width / rendered.height
            : undefined;
        buffer = await buildScreenshotPptx(images, {
          title: resolvedTitle,
          ...(aspect ? { aspect } : {}),
        });
        contentType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
        ext = 'pptx';
      } else if (format === 'pdf') {
        buffer = await buildScreenshotPdf(images);
        contentType = 'application/pdf';
        ext = 'pdf';
      } else {
        // image: exactly one image (the requested slide, stitched deck, or whole
        // page). A multi-image renderer result is a contract violation; never
        // silently stream images[0], which would truncate a too-tall JPEG page to
        // its first chunk.
        if (images.length !== 1) {
          return sendApiError(
            res,
            502,
            'UPSTREAM_UNAVAILABLE',
            `image renderer returned ${images.length} images for a single-image export`,
          );
        }
        const first = images[0]!;
        buffer = first.buffer;
        contentType = first.jpeg ? 'image/jpeg' : 'image/png';
        ext = first.jpeg ? 'jpg' : 'png';
      }
      // One-line export timing: renderer (desktop capture+encode+IPC) vs read
      // (file handoff / base64 decode) vs assemble (pptx/pdf build). Pair with
      // the desktop `[od-export] render` line for the full picture.
      // eslint-disable-next-line no-console
      console.info('[od-export] assemble', {
        format,
        via: hasFiles ? 'file' : 'dataurl',
        slides: images.length,
        bytes: buffer.length,
        rendererMs: tRendered - tStart,
        readMs: tRead - tRendered,
        assembleMs: Date.now() - tRead,
        totalMs: Date.now() - tStart,
      });
      const filename = `${defaultFilename}.${ext}`;
      await dependencyAuthority?.recheck();
      const asciiFallback =
        filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_') || `deck.${ext}`;
      res.setHeader('Content-Type', contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      res.send(buffer);
    } catch (err: any) {
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    } finally {
      applicationExport?.dispose();
      if (renderPreviewScope) {
        ctx.projectPreviewScopes.revoke(renderPreviewScope);
        renderPreviewScope = null;
      }
      // Remove the scratch render dir regardless of success — these files are
      // pure transient handoff, never served or persisted.
      if (renderOutputDir) {
        await fs.promises.rm(renderOutputDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  // Streams a ZIP of the project's on-disk tree so the "Download as .zip"
  // share menu can hand the user the actual files they uploaded — e.g. the
  // imported `ui-design/` folder — instead of a one-file snapshot of the
  // rendered HTML. `root` scopes the archive to a subdirectory; without
  // it, the whole project is packed.
  app.get('/api/projects/:id/archive', async (req, res) => {
    try {
      const root = typeof req.query?.root === 'string' ? req.query.root : '';
      const format = req.query?.format;
      const reviewFormat = format === 'html-review' || format === 'interaction-review' ? format : undefined;
      if (format !== undefined && !reviewFormat) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'unsupported project archive format');
      }
      const entryFile = typeof req.query?.entryFile === 'string' ? req.query.entryFile : '';
      if (entryFile && !reviewFormat) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'entryFile requires a review archive format');
      }
      if (!await authorizeExportRead(req, res, { allowNavigationQuery: true })) return;
      const project = getProject(db, req.params.id);
      const { stream, baseName } = await createProjectArchiveStream(
        PROJECTS_DIR,
        req.params.id,
        root,
        project?.metadata,
        { ...(reviewFormat ? { format: reviewFormat, entryFile } : {}),
          allowApplicationBuild: await enforceLocalProjectDataPlaneRequest({ req,
            projectId: req.params.id, options: { mode: 'write', capability: 'writeFiles' }, db,
            getWorkspaceProject: ctx.projectStore.getWorkspaceProject, getWorkspaceProjectByProjectId }),
        },
      );
      const fallbackName = project?.name || req.params.id;
      const fileSlug = sanitizeArchiveFilename(baseName || fallbackName) || 'project';
      const filename = `${fileSlug}.zip`;
      // RFC 5987 dance: legacy `filename=` carries an ASCII fallback, while
      // `filename*=UTF-8''…` lets modern browsers pick up project names
      // with non-ASCII characters (accents, CJK, etc.) without mojibake.
      const asciiFallback =
        filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_') || 'project.zip';
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      pipeArchiveDownload(res, stream);
    } catch (err: any) {
      if (sendDependencyAccessFailure(err, res, sendApiError)) return;
      const code = err && err.code;
      const status = code === 'ENOENT' || code === 'ENOTDIR' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

  // Batch archive: accepts a list of file names and returns a ZIP of just
  // those files. Used by the Design Files panel multi-select download.
  app.post('/api/projects/:id/archive/batch', async (req, res) => {
    try {
      const { files } = req.body || {};
      if (!Array.isArray(files) || files.length === 0) {
        sendApiError(res, 400, 'BAD_REQUEST', 'files must be a non-empty array');
        return;
      }
      if (!await authorizeExportRead(req, res)) return;
      const project = getProject(db, req.params.id);
      const { stream } = await createBatchArchiveStream(
        PROJECTS_DIR,
        req.params.id,
        files,
        project?.metadata,
      );
      const fileSlug = sanitizeArchiveFilename(project?.name || req.params.id) || 'project';
      const filename = `${fileSlug}.zip`;
      const asciiFallback =
        filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '_') || 'project.zip';
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      pipeArchiveDownload(res, stream);
    } catch (err: any) {
      const code = err && err.code;
      const status = code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

  app.get('/api/projects/:id/export/manifest', async (req, res) => {
    try {
      if (!isSafeId(req.params.id)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid project id');
      }
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }

      if (!await ctx.authorizeProjectRequest(req, res, project.id, { mode: 'read' })) return;
      const files = await listFiles(PROJECTS_DIR, req.params.id, {
        metadata: project.metadata,
      });
      /** @type {import('@open-design/contracts').ProjectExportManifestResponse} */
      const body = buildProjectExportManifestResponse({
        project,
        projectId: req.params.id,
        files,
      });
      res.json(body);
    } catch (err: any) {
      sendApiError(res, 400, 'BAD_REQUEST', String(err?.message || err));
    }
  });

  app.post('/api/projects/:id/export/pdf', async (req, res) => {
    if (typeof desktopPdfExporter !== 'function') {
      return sendApiError(
        res,
        501,
        'UPSTREAM_UNAVAILABLE',
        'desktop PDF export is only available in the desktop runtime',
      );
    }
    try {
      const { fileName, title, deck } = req.body || {};
      if (typeof fileName !== 'string' || fileName.length === 0) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'fileName required');
      }
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }

      if (!await ctx.authorizeProjectRequest(req, res, project.id, { mode: 'read' })) return;
      const metadata = project?.metadata ?? null;
      const versionId = normalizeExportVersionId(req.body?.versionId);
      const sourceHtml = await readExportVersionSource(req.params.id, fileName, versionId, metadata);
      const input = await buildDesktopPdfExportInput({
        daemonUrl: daemonUrlRef.current,
        deck: deck === true,
        fileName,
        metadata,
        projectId: req.params.id,
        projectsRoot: PROJECTS_DIR,
        ...(sourceHtml !== undefined ? { sourceHtml } : {}),
        title: typeof title === 'string' ? title : undefined,
      });
      const result = await desktopPdfExporter(input);
      res.json(result);
    } catch (err: any) {
      const status = err && err.code === 'ENOENT' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

  // Programmatic screenshot-based PPTX: render each deck slide to a pixel-perfect
  // PNG and assemble a one-image-per-slide .pptx. Replaces the old "send a prompt
  // to the agent and hope it runs python-pptx" path with a deterministic export.
  app.post('/api/projects/:id/export/pptx', async (req, res) => {
    const authority = await authorizeExportRead(req, res, {
      deriveWorkspaceFromProject: true,
      toolEndpoint: PROJECT_EXPORT_TOOL_ENDPOINT,
    });
    if (!authority) return;
    await handleScreenshotExport(res, 'pptx', req.params.id, { authority, body: req.body });
  });

  // Programmatic screenshot-based (raster) PDF: one pixel-perfect page per slide.
  // The print-ready vector PDF stays on POST /export/pdf; this is the "exactly
  // what you see" counterpart that shares the slide renderer with PPTX.
  app.post('/api/projects/:id/export/pdf-image', async (req, res) => {
    const authority = await authorizeExportRead(req, res, {
      deriveWorkspaceFromProject: true,
      toolEndpoint: PROJECT_EXPORT_TOOL_ENDPOINT,
    });
    if (!authority) return;
    await handleScreenshotExport(res, 'pdf', req.params.id, { authority, body: req.body });
  });

  // Programmatic image export: a single pixel-perfect PNG. For a deck it renders
  // the requested slide (`index`) at 1920x1080; for an ordinary page it renders
  // the whole document at natural size. Viewport-independent — unlike the
  // host-compositor snapshot, the size never depends on the preview pane.
  app.post('/api/projects/:id/export/image', async (req, res) => {
    const authority = await authorizeExportRead(req, res, {
      deriveWorkspaceFromProject: true,
      toolEndpoint: PROJECT_EXPORT_TOOL_ENDPOINT,
    });
    if (!authority) return;
    await handleScreenshotExport(res, 'image', req.params.id, { authority, body: req.body });
  });

  // A true one-file HTML export: every required same-project dependency is
  // embedded by the daemon. Remote HTTP(S) dependencies remain external and
  // are listed in a machine-readable manifest inside the output.
  app.post('/api/projects/:id/export/html', async (req, res) => {
    const authority = await authorizeExportRead(req, res, {
      deriveWorkspaceFromProject: true,
      toolEndpoint: PROJECT_EXPORT_TOOL_ENDPOINT,
    });
    if (!authority) return;
    await handleStandaloneHtmlExport(res, req.params.id, req.body);
  });

  // Generic programmatic export (HTML / PDF / image / PPTX) for callers using
  // the shared `ExportRequest` contract. HTML uses the headless standalone
  // bundler above. Visual formats use the dedicated screenshot renderer paths;
  // there is deliberately no vector printToPDF fallback because it drops CJK
  // glyphs in the packaged runtime.
  app.post('/api/projects/:id/export', async (req, res) => {
    const { fileName, title, deck, format, imageFormat, width, height, versionId } = req.body || {};
    if (typeof fileName !== 'string' || fileName.length === 0) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'fileName required');
    }
    if (!isExportFormat(format)) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'invalid export format');
    }
    const authority = await authorizeExportRead(req, res, {
      deriveWorkspaceFromProject: true,
      toolEndpoint: PROJECT_EXPORT_TOOL_ENDPOINT,
    });
    if (!authority) return;
    if (format === 'html') {
      return handleStandaloneHtmlExport(res, req.params.id, {
        fileName,
        ...(typeof title === 'string' ? { title } : {}),
        ...(typeof versionId === 'string' ? { versionId } : {}),
      });
    }
    await handleScreenshotExport(res, format, req.params.id, {
      authority,
      body: {
        fileName,
        // pptx is deck-only (handleScreenshotExport forces it); pdf/image honor the
        // caller's deck flag when one is supplied. Omitted stays omitted so the
        // renderer can auto-detect deck artifacts.
        ...(typeof deck === 'boolean' ? { deck } : {}),
        ...(typeof imageFormat === 'string' ? { imageFormat } : {}),
        ...(width != null ? { width } : {}),
        ...(height != null ? { height } : {}),
        ...(typeof title === 'string' ? { title } : {}),
        ...(typeof versionId === 'string' ? { versionId } : {}),
      },
    });
  });

  // Export endpoint: serves an HTML body with every same-project
  // top-level `<link rel=stylesheet>` / `<script src>` inlined.
  // Counterpart to GET /api/projects/:id/raw/* — that route stays
  // URL-load (one request per asset; FileViewer's default since
  // PR #384). This route exists for explicit "Inline top-level
  // CSS/JS" exports + the screenshot path where the headless browser
  // fetches the response and renders it.
  //
  // Scope is intentionally narrow: only `<link rel=stylesheet>` and
  // `<script src>` are rewritten. `<img src>`, CSS `url(...)` refs,
  // `@import`, ES module imports, font sources, and similar remain
  // external in the response — see the docstring on
  // `apps/daemon/src/inline-assets.ts` for the full not-rewritten list
  // and rationale. A fully offline "self-contained" export with image
  // and font bundling would be a follow-up issue.
  //
  // Null-origin (sandboxed iframe srcdoc) callers are intentionally
  // NOT supported — the only consumers are the daemon UI (same-origin)
  // and server-side screenshot tooling (no Origin header). The
  // response also carries `Content-Security-Policy: sandbox
  // allow-scripts` so top-level browser navigation (no Origin header,
  // would otherwise pass the daemon middleware) cannot escalate to
  // daemon-origin privileges through script execution.
  //
  // See nexu-io/open-design#368 and the architecture lock at
  // https://github.com/nexu-io/open-design/issues/368#issuecomment-4366243218.
  app.get('/api/projects/:id/export/*splat', async (req, res) => {
    try {
      if (!isSafeId(req.params.id)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid project id');
      }

      const inlineRaw =
        typeof req.query.inline === 'string' ? req.query.inline.trim().toLowerCase() : '';
      if (!['1', 'true', 'yes', 'on'].includes(inlineRaw)) {
        return sendApiError(
          res,
          400,
          'BAD_REQUEST',
          "query parameter 'inline=1' is required",
        );
      }

      if (!await authorizeExportRead(req, res, { allowNavigationQuery: true })) return;
      const project = getProject(db, req.params.id);
      const splatParam = (req.params as { splat?: string | string[] }).splat;
      const relPath = Array.isArray(splatParam) ? splatParam.join('/') : String(splatParam ?? '');
      const versionId = normalizeExportVersionId(req.query.versionId);

      // PR #1312 round-5 (lefarcen P2): stat the owner file BEFORE
      // readProjectFile so a 100 MiB owner HTML is rejected after a
      // cheap stat() call, not after a 100 MiB readFile() into memory.
      // The size check + mime check both run pre-buffer here, mirroring
      // the sibling-asset stat-then-read contract round 4 already
      // applied via AssetHandle. Size fires before mime so an oversize
      // non-HTML file returns 413 (not 415) — that ordering is the
      // observable Red→Green for this round.
      //
      // The helper's ownerBytes check (inline-assets.ts:127-133) stays
      // as defense-in-depth: it still catches direct in-process callers
      // that skip the route and any future drift in the size reported
      // by stat vs the bytes actually returned by readFile.
      let ownerHtml: string;
      if (versionId) {
        try {
          ownerHtml = await readExportVersionSource(
            req.params.id,
            relPath,
            versionId,
            project?.metadata,
          ) ?? '';
        } catch (err: any) {
          const status = err && err.code === 'ENOENT' ? 404 : 400;
          return sendApiError(
            res,
            status,
            status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
            String(err),
          );
        }
        const ownerBytes = Buffer.byteLength(ownerHtml, 'utf8');
        if (ownerBytes > MAX_INLINE_OWNER_BYTES) {
          return sendApiError(
            res,
            413,
            'PAYLOAD_TOO_LARGE',
            `owner html ${ownerBytes} bytes exceeds MAX_INLINE_OWNER_BYTES ${MAX_INLINE_OWNER_BYTES}`,
          );
        }
      } else {
        let ownerMeta;
        try {
          ownerMeta = await resolveProjectFilePath(
            PROJECTS_DIR,
            req.params.id,
            relPath,
            project?.metadata,
          );
        } catch (err: any) {
          const status = err && err.code === 'ENOENT' ? 404 : 400;
          return sendApiError(
            res,
            status,
            status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
            String(err),
          );
        }

        if (ownerMeta.size > MAX_INLINE_OWNER_BYTES) {
          return sendApiError(
            res,
            413,
            'PAYLOAD_TOO_LARGE',
            `owner html ${ownerMeta.size} bytes exceeds MAX_INLINE_OWNER_BYTES ${MAX_INLINE_OWNER_BYTES}`,
          );
        }

        if (!ownerMeta.mime.startsWith('text/html')) {
          return sendApiError(
            res,
            415,
            'UNSUPPORTED_MEDIA_TYPE',
            'export endpoint only supports HTML files',
          );
        }

        try {
          const file = await readProjectFile(PROJECTS_DIR, req.params.id, relPath, project?.metadata);
          ownerHtml = file.buffer.toString('utf8');
        } catch (err: any) {
          const status = err && err.code === 'ENOENT' ? 404 : 400;
          return sendApiError(
            res,
            status,
            status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
            String(err),
          );
        }
      }

      // PR #1312 round-4 (lefarcen P2): stat first, then read. This
      // lets the helper short-circuit on maxAssetBytes / maxTotalBytes
      // BEFORE the buffer is materialized into memory. A 100 MiB
      // sibling file is rejected after the cheap stat call, not after
      // a 100 MiB readFile.
      const fileReader: InlineAssetReader = async (sibling) => {
        let meta;
        try {
          meta = await resolveProjectFilePath(
            PROJECTS_DIR,
            req.params.id,
            sibling,
            project?.metadata,
          );
        } catch {
          return null;
        }
        return {
          size: meta.size,
          read: async () => {
            try {
              const siblingFile = await readProjectFile(
                PROJECTS_DIR,
                req.params.id,
                sibling,
                project?.metadata,
              );
              return siblingFile.buffer.toString('utf8');
            } catch {
              return null;
            }
          },
        };
      };

      const exportSource = await resolveHtmlExportSource({
        projectId: req.params.id,
        projectsRoot: PROJECTS_DIR,
        relPath,
        html: ownerHtml,
        metadata: project?.metadata,
        readProjectFile,
        resolveProjectFilePath,
      });
      const rendered = await inlineRelativeAssets(
        exportSource.html,
        exportSource.relPath,
        fileReader,
      );
      // PR #1312 round-2 (lefarcen P2): top-level browser navigation to
      // this URL sends no Origin header, so the /api middleware lets it
      // through. Without a CSP, any JS in the exported document would
      // run at daemon origin with access to /api/, cookies, localStorage,
      // etc. `sandbox allow-scripts` treats the response like a sandboxed
      // iframe with an opaque origin — scripts execute (that's the point
      // of inlining JS for screenshot tooling), but cannot read cookies,
      // hit /api/, or escalate to daemon-origin privileges.
      res.setHeader('Content-Security-Policy', 'sandbox allow-scripts');
      res.type('text/html').send(rendered);
    } catch (err: any) {
      // PR #1312 round-3 (lefarcen P2): the inliner's cap-enforcement
      // throws InlineAssetsLimitError when the owner HTML, candidate
      // count, or assembled output exceeds the module-level limits.
      // Map every such throw to a 413 PAYLOAD_TOO_LARGE envelope so
      // callers see a structured error rather than a generic 400.
      if (err instanceof InlineAssetsLimitError || err?.name === 'InlineAssetsLimitError') {
        return sendApiError(res, 413, 'PAYLOAD_TOO_LARGE', String(err));
      }
     sendApiError(res, 400, 'BAD_REQUEST', String(err));
   }
 });

  const design = registerCommunityDesignRoutes(app, ctx, (req, res) =>
    authorizeExportRead(req, res, { deriveWorkspaceFromProject: true }));

  // Publish a project to the HDW community marketplace. Packages the
  // project's on-disk tree as a ZIP archive, uploads it as a community
  // blob, then registers metadata (title, description, publisher) via
  // the HDW community plugins endpoint. Returns the plugin id/version
  // and a community URL the user can share.
  app.post('/api/projects/:id/publish-community', async (req, res) => {
    try {
      if (!isSafeId(req.params.id)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid project id');
      }
      const body = (req.body ?? {}) as ProjectPublishCommunityRequest;
      if ([body.designNotes, body.designNotesFallback].some(value =>
        value !== undefined && (typeof value !== 'string' || value.length > 8000))
        || (body.designAnalysisId !== undefined && !validAnalysisId(body.designAnalysisId))) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid design notes');
      }
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const description = typeof body.description === 'string' ? body.description.trim() : '';
      if (!title) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'title is required');
      }
      const requestedAttemptId = typeof body.publishAttemptId === 'string'
        ? body.publishAttemptId.trim()
        : '';
      if (requestedAttemptId && !/^[A-Za-z0-9_-]{8,128}$/.test(requestedAttemptId)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'publishAttemptId is invalid');
      }
      const publishAttemptId = requestedAttemptId || randomId();
      const requestedPublishedAt = typeof body.publishedAt === 'string'
        ? body.publishedAt.trim()
        : '';
      const publishedAt = requestedPublishedAt && Number.isFinite(Date.parse(requestedPublishedAt))
        ? new Date(requestedPublishedAt).toISOString()
        : new Date().toISOString();
      const publicationDate = new Date(publishedAt);

      if (!await authorizeExportRead(req, res, { deriveWorkspaceFromProject: true })) return;
      // Export can derive the creator for reads. Publishing needs the caller's own write authority.
      if (!await ctx.authorizeProjectRequest(req, res, req.params.id, { mode: 'write', capability: 'writeFiles' })) return;
      const caller = workspaceResourceContextFromRequest(req);
      if (caller === 'missing' || (caller && (caller.role === 'guest' || caller.memberStatus !== 'active'
        || !caller.canWriteSyncedFiles || isWorkspaceResourceLocked(caller)))) {
        return sendApiError(res, 403, 'WORKSPACE_PROJECT_PERMISSION_DENIED', 'Publishing requires edit access');
      }
      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }

      // Resolve against the same project-scoped catalog that runs use, so
      // stale or workspace-invisible skill ids are not published as context.
      const skillCatalog = await listAllSkillLikeEntries(
        resolveSkillCatalogScope({
          metadata: project.metadata,
          workspaceBinding: getWorkspaceProjectByProjectId(db, req.params.id),
        }) ?? undefined,
      );
      const usedSkillIds = listProjectUsedSkillIds(db, req.params.id)
        .filter((id) => findSkillById(skillCatalog, id) !== undefined);
      const usedMcpIds = listProjectUsedMcpIds(db, req.params.id);

      const { stream } = await createProjectArchiveStream(
        PROJECTS_DIR,
        req.params.id,
        '',
        project.metadata,
        { omitModuleHtml: true },
      );
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        stream.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
        stream.once('error', reject);
        stream.once('end', resolve);
        stream.resume();
      });
      const archiveBuffer = Buffer.concat(chunks);
      if (archiveBuffer.length === 0) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'project archive is empty');
      }

      const tmpDir = path.join(RUNTIME_DATA_DIR_CANONICAL, 'tmp');
      await fs.promises.mkdir(tmpDir, { recursive: true }).catch(() => {});
      const tmpArchivePath = path.join(tmpDir, `community-${req.params.id}-${Date.now()}.zip`);

      try {
        const {
          uploadHdwCommunityBlob,
          publishHdwCommunityPluginDetailed,
          createHdwCommunityPublicationName,
          HDW_COMMUNITY_PUBLICATION_VERSION,
        } =
          await import('./http/hdw.js');
        const { writeCoverDigest, removeHdwCommunityDeletion, fetchHdwMarketplaceManifestText,
          HDW_MARKETPLACE_ID, HDW_MARKETPLACE_URL } = await import('./http/hdw.js');
        const { readSsoConfigFile } = await import('./http/hik_logins/hicoo.js');
        const { getSharedSpaceMemberId } = await import('./ids.js');
        const { createHash } = await import('node:crypto');
        const JSZip = (await import('jszip')).default;

        const dataDir = RUNTIME_DATA_DIR_CANONICAL;

        // Every explicit project publish is a new immutable community card.
        // Only retries of the same attempt reuse an identity.
        const derivedName = createHdwCommunityPublicationName(req.params.id, publishAttemptId);
        const publishVersion = HDW_COMMUNITY_PUBLICATION_VERSION;

        const session = readSsoConfigFile(dataDir);
        const publisherUsername = String(session?.username ?? 'unknown').trim();
        const publisherDisplayname = typeof session?.userInfo?.displayName === 'string'
          ? session.userInfo.displayName.trim()
          : publisherUsername;

        const projectFiles = await listFiles(PROJECTS_DIR, req.params.id, { metadata: project.metadata });
        const preferredEntry = typeof body.entryFile === 'string' && body.entryFile.trim()
          ? body.entryFile.trim()
          : typeof project.metadata?.entryFile === 'string' ? project.metadata.entryFile : null;
        const entryFile = selectProjectCoverEntry(projectFiles, preferredEntry) ?? '';
        const previewType = entryFile
          ? /\.md(?:own)?$/i.test(entryFile) ? 'markdown' : mimeFor(entryFile).startsWith('image/') ? 'image' : kindFor(entryFile)
          : undefined;

        // Inject open-design.json and SKILL.md into the archive so the
        // remix endpoint can find plugin manifests. Mirrors the CLI
        // publish-hdw flow which auto-generates these files.
        const pluginManifestBase = {
          $schema: 'https://open-design.ai/schemas/plugin.v1.json',
          specVersion: '1.0.0',
          name: derivedName,
          version: publishVersion,
          title,
          description: description || 'Shared from ' + title,
          license: 'MIT',
          publishedAt,
          author: { name: publisherDisplayname },
          tags: ['project', 'community', `project-id:${req.params.id}`, `project-name:${encodeURIComponent(project.name || title)}`],
          compat: { agentSkills: [{ path: './SKILL.md' }] },
          od: {
            kind: 'scenario',
            taskKind: 'new-generation',
            scenario: 'web-design',
            mode: 'prototype',
            platform: 'desktop',
            surface: 'web',
            ...(entryFile && previewType ? { preview: { type: previewType, entry: entryFile } } : {}),
            pipeline: { stages: [{ id: 'generate', atoms: ['file-write', 'live-artifact'] }] },
            capabilities: ['prompt:inject', 'fs:write'],
          },
        };
        const pluginManifest = mergeManifestUsedIds(
          pluginManifestBase,
          { skillIds: usedSkillIds, mcpIds: usedMcpIds },
        );
        const manifestJson = JSON.stringify(pluginManifest, null, 2) + '\n';

        const skillFrontmatter = [
          '---',
          'name: ' + derivedName,
          'description: ' + (description || 'Shared from ' + title).replace(/\n/g, ' '),
          'od:',
          '  mode: prototype',
          '  scenario: web-design',
          ...(entryFile && previewType ? ['  preview:', '    type: ' + previewType, '    entry: ' + entryFile] : []),
          '---',
          '',
        ].join('\n');
        const skillContent = skillFrontmatter
          + '# ' + title + '\n\n'
          + (description || 'Shared from ' + title) + '\n\n'
          + '## What this template is\n\n'
          + 'A project shared from the HiDesign community. '
          + 'Open the entry file to view the design, then customize content, colors, and layout for your needs.\n\n'
          + '## Workflow\n\n'
          + '1. Open ' + (entryFile ? '`' + entryFile + '`' : 'the HTML file') + ' to view the design.\n'
          + '2. Customize the content, colors, and layout for your needs.\n'
          + '3. All assets are bundled \u2014 no external dependencies required.\n'
        const skillMd = skillContent;

        // Load the ZIP, inject both files, regenerate the buffer.
        const zip = await JSZip.loadAsync(archiveBuffer);
        const existingManifestFile = zip.file('open-design.json');
        if (existingManifestFile) {
          try {
            const existingManifest = JSON.parse(
              await existingManifestFile.async('string'),
            ) as Record<string, unknown>;
            const mergedManifest = mergeManifestUsedIds(existingManifest, {
              skillIds: usedSkillIds,
              mcpIds: usedMcpIds,
            });
            zip.file('open-design.json', JSON.stringify(mergedManifest, null, 2) + '\n', { date: publicationDate });
          } catch {
            // A malformed existing manifest must not block publishing. The
            // generated manifest below remains the fallback.
          }
        } else {
          zip.file('open-design.json', manifestJson, { date: publicationDate });
        }
        if (!zip.file('SKILL.md')) {
          zip.file('SKILL.md', skillMd, { date: publicationDate });
        }
        const modifiedBuffer = await zip.generateAsync({
          type: 'nodebuffer',
          compression: 'DEFLATE',
          compressionOptions: { level: 6 },
        });
        await fs.promises.writeFile(tmpArchivePath, modifiedBuffer);

        const manifestDigest = createHash('sha256').update(manifestJson).digest('hex');

        const blob = await uploadHdwCommunityBlob(tmpArchivePath, dataDir);
        if (!blob) {
          return sendApiError(res, 502, 'UPSTREAM_UNAVAILABLE', 'failed to upload archive to community storage');
        }

        // The task cover is authoritative once it exists: upload it instead
        // of re-rendering an entry and overwriting the user-visible thumbnail.
        let coverDigest: string | null = null;
        const taskCover = await readProjectCover(
          PROJECTS_DIR,
          req.params.id,
          project.metadata,
        );
        if (taskCover
          && taskCover.buffer.length > 0
          && !await isLikelyBlankCover(taskCover.buffer)) {
          try {
            const { normalizeProjectCover } = await import('./artifacts/project-cover.js');
            const coverBuffer = await normalizeProjectCover(taskCover.buffer);
            const tmpCoverPath = path.join(tmpDir, `cover-${req.params.id}-${Date.now()}.png`);
            try {
              await fs.promises.writeFile(tmpCoverPath, coverBuffer);
              const coverBlob = await uploadHdwCommunityBlob(tmpCoverPath, dataDir);
              if (coverBlob) coverDigest = coverBlob.digest;
            } finally { await fs.promises.unlink(tmpCoverPath).catch(() => {}); }
          } catch (error) { console.warn('[community] cover generation failed:', (error as Error).message); }
        }
        if (!coverDigest && entryFile && typeof desktopArtifactExporter === 'function') {
          try {
            const fileResult = await readProjectFile(PROJECTS_DIR, req.params.id, entryFile, project.metadata);
            const baseInput = await buildDesktopArtifactExportInput({
              daemonUrl: daemonUrlRef.current, fileName: entryFile,
              format: 'image', sourceHtml: '', projectId: req.params.id, projectsRoot: PROJECTS_DIR,
            });
            const coverBuffer = await renderProjectCover({
              file: { name: entryFile, buffer: fileResult.buffer },
              title: project.name || entryFile,
              ...(baseInput.baseHref ? { baseHref: baseInput.baseHref } : {}),
              exporter: desktopArtifactExporter,
            });
            const tmpCoverPath = path.join(tmpDir, `cover-${req.params.id}-${Date.now()}.png`);
            try {
              await fs.promises.writeFile(tmpCoverPath, coverBuffer);
              const coverBlob = await uploadHdwCommunityBlob(tmpCoverPath, dataDir);
              if (coverBlob) coverDigest = coverBlob.digest;
            } finally { await fs.promises.unlink(tmpCoverPath).catch(() => {}); }
          } catch (error) { console.warn('[community] cover generation failed:', (error as Error).message); }
        }
        if (!coverDigest && typeof body.coverImage === 'string' && body.coverImage.startsWith('data:image/')) {
          try {
            const { normalizeProjectCover } = await import('./artifacts/project-cover.js');
            const base64Match = body.coverImage.match(/^data:image\/[\w+]+;base64,(.+)$/);
            if (base64Match) {
              const rawCoverBuffer = Buffer.from(base64Match[1]!, 'base64');
              const coverBuffer = await normalizeProjectCover(rawCoverBuffer);
              const tmpCoverPath = path.join(tmpDir, `cover-${req.params.id}-${Date.now()}.png`);
              await fs.promises.writeFile(tmpCoverPath, coverBuffer);
              const coverBlob = await uploadHdwCommunityBlob(tmpCoverPath, dataDir);
              await fs.promises.unlink(tmpCoverPath).catch(() => {});
              if (coverBlob) coverDigest = coverBlob.digest;
            }
          } catch { /* best-effort: publish without cover */ }
        }

        const notes = design.jobs.publication(req.params.id, body, signal => design.generate(req.params.id, entryFile, undefined, body, signal));
        const publishInput = {
          ...notes.fields,
          name: derivedName,
          version: publishVersion,
          archiveDigest: blob.digest,
          archiveSize: blob.size,
          archiveIntegrity: `sha256-${blob.digest}`,
          manifestDigest,
          prompt: skillMd,
          title,
          description: description || `Shared from ${title}`,
          tags: ['project', 'community', `project-id:${req.params.id}`, `project-name:${encodeURIComponent(project.name || title)}`],
          license: 'MIT',
          capabilitiesSummary: pluginManifestBase.od.capabilities,
          publisherUsername,
          publisherDisplayname,
          ...(coverDigest ? { coverDigest } : {}),
          ...(getSharedSpaceMemberId(publisherUsername) || undefined
          ? { publisherMemberId: getSharedSpaceMemberId(publisherUsername) }
          : {}),
        };
        const detail = await publishHdwCommunityPluginDetailed(publishInput, dataDir);
        if (!detail.ok) {
          return sendApiError(
            res,
            502,
            'UPSTREAM_UNAVAILABLE',
            detail.errorMsg || 'failed to publish to community marketplace',
          );
        }

        const result = detail.result!;
        const communityUrl = `/api/hdw/api/community/plugins/${encodeURIComponent(result.name)}`;
        // A retry of one publish attempt reuses its name, so clear a local
        // tombstone before making that newly created snapshot visible.
        removeHdwCommunityDeletion(dataDir, result.name);

        // Persist the cover mapping when one exists. Refresh the marketplace
        // cache after every successful publish, even for projects without a
        // coverDigest, so immediate publish → delete/unpublish actions can
        // resolve the freshly created entry from the local manifest.
        if (coverDigest) {
          try { writeCoverDigest(dataDir, result.name, coverDigest); } catch {}
        }
        const refresh = async () => {
          try {
            const { ensureMarketplaceManifest } = await import('./plugins/marketplaces.js');
            const manifestText = await fetchHdwMarketplaceManifestText(HDW_MARKETPLACE_URL, dataDir);
            if (manifestText) {
              ensureMarketplaceManifest(db, {
                id: HDW_MARKETPLACE_ID,
                url: HDW_MARKETPLACE_URL,
                trust: 'trusted',
                manifestText,
              });
            }
          } catch {}
        };
        await refresh();
        if (notes.complete) {
          void notes.complete(result.versionId).then(updated => {
            if (updated) return refresh();
            console.warn('[community] Design notes unavailable for published template');
          }).catch(() => console.warn('[community] Failed to save design notes'));
        }
        res.json({
          status: 'created',
          publicationId: result.name,
          pluginId: result.pluginId,
          versionId: result.versionId,
          name: result.name,
          version: result.version,
          publishedAt,
          url: communityUrl,
        });
      } finally {
        await fs.promises.unlink(tmpArchivePath).catch(() => {});
      }
    } catch (err: any) {
      const code = err && err.code;
      const status = code === 'ENOENT' || code === 'ENOTDIR' ? 404 : 400;
      sendApiError(
        res,
        status,
        status === 404 ? 'FILE_NOT_FOUND' : 'BAD_REQUEST',
        String(err?.message || err),
      );
    }
  });

}

async function resolveHtmlExportSource({
  projectId,
  projectsRoot,
  relPath,
  html,
  metadata,
  readProjectFile,
  resolveProjectFilePath,
}: {
  projectId: string;
  projectsRoot: string;
  relPath: string;
  html: string;
  metadata: unknown;
  readProjectFile: (projectsRoot: string, projectId: string, relPath: string, metadata?: unknown) => Promise<{ buffer: Buffer }>;
  resolveProjectFilePath: (projectsRoot: string, projectId: string, relPath: string, metadata?: unknown) => Promise<{ size: number; mime: string }>;
}): Promise<{ html: string; relPath: string }> {
  const managed = metadata as ProjectMetadata | null;
  const compiled = await resolveCompiledDelivery(resolveProjectDir(projectsRoot, projectId, metadata), relPath);
  if (compiled) return { html: compiled.buffer.toString('utf8'), relPath: compiled.file };
  if (managed?.applicationPreviewVersion === 1 && !managed.baseDir) {
    const built = await resolveBuiltPreviewDocument(relPath, html, async name =>
      (await readProjectFile(projectsRoot, projectId, name, metadata)).buffer.toString('utf8'),
    (appRoot, entry) => prepareApplicationBuild({ taskRoot: resolveProjectDir(projectsRoot, projectId, metadata),
      appRoot, entry, dependencies: managed.runtimeDependencies ?? [], allowCompile: false }));
    if (built?.html) return { html: rewriteViteDistRootAssetUrls(built.html), relPath: built.entry };
  }
  if (!isViteDevHtmlEntry(html)) return { html, relPath };

  const ownerDir = nodePath.posix.dirname(relPath);
  const distRelPath = ownerDir === '.' ? 'dist/index.html' : `${ownerDir}/dist/index.html`;
  try {
    const distMeta = await resolveProjectFilePath(projectsRoot, projectId, distRelPath, metadata);
    if (distMeta.size > MAX_INLINE_OWNER_BYTES || !distMeta.mime.startsWith('text/html')) {
      return { html, relPath };
    }
    const distFile = await readProjectFile(projectsRoot, projectId, distRelPath, metadata);
    return {
      html: rewriteViteDistRootAssetUrls(distFile.buffer.toString('utf8')),
      relPath: distRelPath,
    };
  } catch (error: any) {
    if (error?.code === 'ENOENT') return { html, relPath };
    throw error;
  }
}

function isViteDevHtmlEntry(html: string): boolean {
  return /<script\b[^>]*\btype\s*=\s*["']module["'][^>]*\bsrc\s*=\s*["']\/src\/[^"']+["'][^>]*>\s*<\/script>/i.test(html);
}

function rewriteViteDistRootAssetUrls(html: string): string {
  return html.replace(
    /\b(href|src)\s*=\s*(["'])\/assets\//gi,
    (_match, attr: string, quote: string) => `${attr}=${quote}assets/`,
  );
}

function buildProjectExportManifestResponse({
  project,
  projectId,
  files,
}: {
  project: any;
  projectId: string;
  files: any[];
}) {
  const sortedFiles = [...files].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const filesByName = new Map(sortedFiles.map((file) => [file.name, file]));
  const reasons = new Map<string, Set<string>>();
  const supportingNames = new Set<string>();
  const artifactNames = new Set<string>();
  const artifacts = [];

  const note = (name: unknown, reason: string) => {
    if (typeof name !== 'string' || !filesByName.has(name)) return;
    if (!reasons.has(name)) reasons.set(name, new Set());
    reasons.get(name)?.add(reason);
  };

  for (const file of sortedFiles) {
    const manifest = file.artifactManifest && typeof file.artifactManifest === 'object'
      ? file.artifactManifest
      : null;
    if (!manifest) continue;
    if (isInferredArtifactManifest(manifest)) continue;
    artifactNames.add(file.name);
    note(file.name, 'artifact-manifest');

    const artifactSupporting = new Set<string>();
    const addManifestRef = (
      ref: unknown,
      reason: string,
      options: { allowProjectRootFallback?: boolean; preferProjectRoot?: boolean } = {},
    ) => {
      const ownerRelative = normalizeManifestProjectRef(ref, file.name);
      const projectRoot = normalizeManifestProjectRootRef(ref);
      const candidates = options.preferProjectRoot
        ? [projectRoot, ownerRelative]
        : [
            ownerRelative,
            ...(options.allowProjectRootFallback ? [projectRoot] : []),
          ];
      const normalized = candidates.find((candidate) => candidate && filesByName.has(candidate));
      if (!normalized) return;
      if (normalized === file.name) return;
      supportingNames.add(normalized);
      artifactSupporting.add(normalized);
      note(normalized, reason);
    };
    addManifestRef(manifest.entry, 'artifact-entry', { preferProjectRoot: true });
    if (typeof manifest.primary === 'string') {
      addManifestRef(manifest.primary, 'artifact-primary', { preferProjectRoot: true });
    }
    if (Array.isArray(manifest.supportingFiles)) {
      for (const ref of manifest.supportingFiles) {
        addManifestRef(ref, 'artifact-supporting-file', { allowProjectRootFallback: true });
      }
    }

    artifacts.push({
      file: file.name,
      title: typeof manifest.title === 'string' && manifest.title.trim()
        ? manifest.title
        : file.name,
      kind: typeof manifest.kind === 'string' ? manifest.kind : (file.artifactKind ?? null),
      renderer: typeof manifest.renderer === 'string' ? manifest.renderer : null,
      status: typeof manifest.status === 'string' ? manifest.status : null,
      exports: Array.isArray(manifest.exports)
        ? manifest.exports.filter((value: unknown): value is string => typeof value === 'string')
        : [],
      supportingFiles: Array.from(artifactSupporting).sort((a, b) => a.localeCompare(b)),
      updatedAt: typeof manifest.updatedAt === 'string' ? manifest.updatedAt : null,
    });
  }

  const entryFile = chooseExportManifestEntryFile(project, sortedFiles, filesByName);
  note(entryFile, 'project-entry-file');

  return {
    schema: PROJECT_EXPORT_MANIFEST_SCHEMA,
    projectId,
    projectName: typeof project?.name === 'string' ? project.name : null,
    generatedAt: new Date().toISOString(),
    entryFile,
    files: sortedFiles.map((file) => ({
      ...file,
      included: true,
      role: roleForExportManifestFile(file, {
        entryFile,
        artifactNames,
        supportingNames,
      }),
      reasons: Array.from(reasons.get(file.name) ?? ['visible-project-file']).sort((a, b) => a.localeCompare(b)),
    })),
    artifacts,
  };
}

function isInferredArtifactManifest(manifest: any): boolean {
  return manifest?.metadata &&
    typeof manifest.metadata === 'object' &&
    manifest.metadata.inferred === true;
}

function chooseExportManifestEntryFile(
  project: any,
  files: any[],
  filesByName: Map<string, any>,
): string | null {
  const metadataEntry = typeof project?.metadata?.entryFile === 'string'
    ? project.metadata.entryFile
    : null;
  if (metadataEntry && filesByName.has(metadataEntry)) return metadataEntry;
  for (const file of files) {
    const manifest = file.artifactManifest;
    if (!manifest || typeof manifest !== 'object') continue;
    if (isInferredArtifactManifest(manifest)) continue;
    if (manifest.primary === true) return file.name;
    if (typeof manifest.primary === 'string') {
      const rootPrimary = normalizeManifestProjectRootRef(manifest.primary);
      if (rootPrimary && filesByName.has(rootPrimary)) return rootPrimary;
      const ownerRelativePrimary = normalizeManifestProjectRef(manifest.primary, file.name);
      if (ownerRelativePrimary && filesByName.has(ownerRelativePrimary)) return ownerRelativePrimary;
    }
    const rootEntry = normalizeManifestProjectRootRef(manifest.entry);
    if (rootEntry && filesByName.has(rootEntry)) return rootEntry;
    const ownerRelativeEntry = normalizeManifestProjectRef(manifest.entry, file.name);
    if (ownerRelativeEntry && filesByName.has(ownerRelativeEntry)) return ownerRelativeEntry;
  }
  return files.find((file) => /(^|\/)index\.html?$/i.test(file.name))?.name
    ?? files.find((file) => file.kind === 'html')?.name
    ?? files[0]?.name
    ?? null;
}

function normalizeManifestProjectRootRef(ref: unknown): string | null {
  return normalizeManifestProjectRef(ref, '');
}

function normalizeManifestProjectRef(ref: unknown, ownerFile: string): string | null {
  if (typeof ref !== 'string' || !ref.trim()) return null;
  const value = ref.trim();
  if (value.includes('\0') || value.startsWith('/')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  const ownerDir = nodePath.posix.dirname(ownerFile);
  const joined = ownerDir === '.' ? value : `${ownerDir}/${value}`;
  const normalized = nodePath.posix.normalize(joined).replace(/^\.\//, '');
  if (!normalized || normalized === '.' || normalized.startsWith('../')) return null;
  if (normalized.split('/').some((segment) => segment === '..' || segment === '.')) return null;
  return normalized;
}

function roleForExportManifestFile(
  file: any,
  refs: {
    entryFile: string | null;
    artifactNames: Set<string>;
    supportingNames: Set<string>;
  },
) {
  if (file.name === refs.entryFile) return 'entry';
  if (refs.artifactNames.has(file.name)) return 'artifact';
  if (refs.supportingNames.has(file.name)) return 'supporting';
  if (file.kind === 'image' || file.kind === 'video' || file.kind === 'audio') return 'asset';
  if (file.kind === 'vue' || file.kind === 'code' || file.kind === 'text') return 'source';
  return 'other';
}

export interface RegisterFinalizeRoutesDeps extends RouteDeps<'db' | 'http' | 'paths' | 'projectStore' | 'validation' | 'finalize'> {
  authorizeProjectRequest: AuthorizeProjectRequest;
}

export function registerFinalizeRoutes(app: Express, ctx: RegisterFinalizeRoutesDeps) {
  const { db } = ctx;
  const { sendApiError } = ctx.http;
  const { PROJECTS_DIR, DESIGN_SYSTEMS_DIR } = ctx.paths;
  const { getProject } = ctx.projectStore;
  const { isSafeId, validateExternalApiBaseUrl } = ctx.validation;
  const {
    defaultBaseUrlForFinalizeProtocol,
    finalizeDesignPackage,
    FinalizePackageLockedError,
    FinalizeUpstreamError,
    isFinalizeProviderProtocol,
    redactSecrets,
  } = ctx.finalize;
  app.post('/api/projects/:id/finalize/:provider', async (req, res) => {
    const { apiKey, baseUrl, model, maxTokens, apiVersion, protocol: bodyProtocol, reasoningExecution } = req.body || {};
    try {
      // Centralized path-traversal guard. `isSafeId` (apps/daemon/src/projects.ts)
      // rejects pure-dot ids (`.`, `..`, etc.) which would otherwise pass
      // the char-class regex and resolve to the parent directory under
      // path.join. Express decodes percent-encoded `%2e%2e` to `..` before
      // we see it, so this check covers both URL-supplied and stored-row
      // attack vectors.
      if (!isSafeId(req.params.id)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'invalid project id');
      }

      const protocol = req.params.provider;
      if (!isFinalizeProviderProtocol(protocol)) {
        return sendApiError(
          res,
          400,
          'BAD_REQUEST',
          'provider must be one of anthropic|openai|azure|google|ollama',
        );
      }
      if (bodyProtocol !== undefined && bodyProtocol !== protocol) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'body protocol must match route provider');
      }

      if (typeof apiKey !== 'string' || !apiKey.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'apiKey is required');
      }
      if (typeof model !== 'string' || !model.trim()) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'model is required');
      }
      let effectiveBaseUrl = defaultBaseUrlForFinalizeProtocol(protocol);
      if (baseUrl !== undefined) {
        if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'baseUrl must be a non-empty string when provided');
        }
        effectiveBaseUrl = baseUrl.trim();
      }
      if (!effectiveBaseUrl) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'baseUrl is required for this provider');
      }
      const validated = await validateExternalApiBaseUrl(effectiveBaseUrl);
      if (validated.error) {
        return sendApiError(
          res,
          validated.forbidden ? 403 : 400,
          validated.forbidden ? 'FORBIDDEN' : 'BAD_REQUEST',
          validated.error,
        );
      }
      const reasoningDenial = authorizeReasoningEgress({
        policy: reasoningExecution,
        routeKind: 'finalize',
        provider: protocol,
        resolvedBaseUrl: effectiveBaseUrl,
        model,
      });
      if (reasoningDenial) return sendReasoningEgressDenial(res, reasoningDenial);
      if (maxTokens !== undefined && (typeof maxTokens !== 'number' || maxTokens <= 0)) {
        return sendApiError(res, 400, 'BAD_REQUEST', 'maxTokens must be a positive number when provided');
      }
      if (apiVersion !== undefined && typeof apiVersion !== 'string') {
        return sendApiError(res, 400, 'BAD_REQUEST', 'apiVersion must be a string when provided');
      }

      const project = getProject(db, req.params.id);
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'project not found');
      }
      if (!await ctx.authorizeProjectRequest(
        req,
        res,
        project.id,
        { mode: 'write', capability: 'writeFiles' },
      )) return;

      const finalizeAbort = new AbortController();
      const abortFromRequest = (): void => {
        if (!finalizeAbort.signal.aborted) finalizeAbort.abort();
      };
      res.on('close', abortFromRequest);

      let result;
      try {
        result = await finalizeDesignPackage(
          db,
          PROJECTS_DIR,
          DESIGN_SYSTEMS_DIR,
          req.params.id,
          {
            protocol,
            apiKey,
            baseUrl: effectiveBaseUrl,
            model,
            maxTokens,
            ...(typeof apiVersion === 'string' && apiVersion.trim()
              ? { apiVersion: apiVersion.trim() }
              : {}),
            signal: finalizeAbort.signal,
          },
        );
      } finally {
        res.off('close', abortFromRequest);
      }
      res.json(result);
    } catch (err: any) {
      // Concurrent finalize - the lockfile was already held by another
      // call. Caller can retry after a short wait; not a client error.
      // Maps to the shared CONFLICT code per @lefarcen P2 on PR #832.
      if (err instanceof FinalizePackageLockedError) {
        return sendApiError(res, 409, 'CONFLICT', err.message);
      }

      // Upstream provider error - status-aware mapping using shared
      // ApiErrorCode values. Run the raw upstream body through
      // redactSecrets so the API key cannot leak even if the provider
      // echoes the inbound headers. Codes per @lefarcen P2 on PR #832:
      // 401 -> UNAUTHORIZED, 429 -> RATE_LIMITED, others -> UPSTREAM_UNAVAILABLE.
      if (err instanceof FinalizeUpstreamError) {
        const safeDetails = redactSecrets(err.rawText || '', [apiKey]);
        const init = safeDetails ? { details: safeDetails } : {};
        if (err.status === 401) {
          return sendApiError(res, 401, 'UNAUTHORIZED', err.message, init);
        }
        if (err.status === 429) {
          return sendApiError(res, 429, 'RATE_LIMITED', err.message, init);
        }
        return sendApiError(res, 502, 'UPSTREAM_UNAVAILABLE', err.message, init);
      }

      // The blocking call hit our 120s AbortController timeout - or the
      // caller passed an already-aborted signal. Either way, surface as
      // 503 with the shared UPSTREAM_UNAVAILABLE code (no dedicated
      // TIMEOUT code in the contracts ApiErrorCode union).
      const errName =
        err && typeof err === 'object' && 'name' in err ? (err as { name?: unknown }).name : '';
      if (errName === 'AbortError') {
        return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'finalize timed out');
      }

      // Unexpected runtime failure (file IO, db access, prompt build).
      // Log via console.error per the daemon convention; client sees a
      // generic 500 with the shared INTERNAL_ERROR code. Run the message
      // through redactSecrets defensively.
      console.error('[finalize]', err);
      const safeMsg = redactSecrets(String(err?.message || err), [apiKey]);
      return sendApiError(res, 500, 'INTERNAL_ERROR', safeMsg);
    }
  });

}
