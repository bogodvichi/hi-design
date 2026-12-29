import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isRequestBodySizeError } from '@open-design/contracts';

type OpenCodeEvent = { type: string; properties: Record<string, unknown> };
interface TaskFacts {
  taskDirectory: string;
  currentUserRequest: string;
  processContext?: string;
  staticOrigins?: readonly string[];
  hostInstructions?: string;
  projectsDirectory?: string;
  linkedDirectories?: readonly string[];
  /** Platform process storage, which lives beside `.worktree` in the task root. */
  processDirectory?: string;
}
type VisionToolPart = {
  id: string;
  sessionID: string;
  type: string;
  tool?: string;
  synthetic?: boolean;
  metadata?: { compaction_continue?: boolean };
  text?: string;
  state?: {
    status: string;
    input?: { filePath?: string; file_path?: string };
    attachments?: { mime: string }[];
  };
};

export function openCodeVisionResultDraftName(runId: string): string {
  return `.hidesign-vision-result-${runId}.md`;
}

export function formatOpenCodeVisionBatchingHint(checkpointName: string, resultDraftName: string): string {
  return [
    '## Internal guidance for image inputs',
    'The user request determines the content, organization, language and format of the final answer. For structured extraction without a specified schema, use the source’s natural categories and consistent fields. Preserve meaningful source order and notes. Include cropping or handoff details only when the user requests them.',
    `If the task needs multiple crops, process one readable crop at a time and save evidence and progress to \`${checkpointName}\` before reading more. After a handoff, resume from unfinished work. Keep the source image intact.`,
    `Deliver the requested content itself in the reply or in the requested project file. For a long Markdown result, you can write the complete reader-facing document to \`${resultDraftName}\` for automatic publication. Keep that document separate from the working checkpoint.`,
  ].join('\n');
}

// Loaded inside OpenCode, where the event bus still has the owner message of
// each text part. The CLI's JSONL stream can flatten this into ordinary text
// or omit it entirely, depending on the OpenCode release.
export function openCodeCompactionPlugin(checkpointName?: string, originalRequest?: string, facts?: TaskFacts, useHiDesignIdentity = false, paths = path) {
  const resultDraftName = checkpointName?.replace('.hidesign-vision-', '.hidesign-vision-result-');
  const pending = new Map<string, Map<string, string>>();
  const assistantMessages = new Set<string>();
  const liveTextParts = new Map<string, { sessionID: string; messageID: string; offset: number }>();
  const activeShellCalls = new Set<string>();
  const visionProgress = new Map<string, { checkpoint?: string; reportedCheckpoint?: string; consecutiveSizeErrors: number }>();
  const getProgress = (sessionId: string) => {
    let progress = visionProgress.get(sessionId);
    if (!progress) {
      progress = { consecutiveSizeErrors: 0 };
      visionProgress.set(sessionId, progress);
    }
    return progress;
  };
  const isCheckpoint = (part: VisionToolPart) => {
    if (!checkpointName || part?.type !== 'tool' || part.state?.status !== 'completed' ||
      (part.tool !== 'write' && part.tool !== 'edit')) return false;
    const file = part.state.input?.filePath ?? part.state.input?.file_path;
    return file?.split(/[/\\]/).at(-1) === checkpointName;
  };
  const isContinuation = (part: VisionToolPart) => {
    if (part.type !== 'text' || part.synthetic !== true) return false;
    if (part.metadata?.compaction_continue === true) return true;
    const legacy = 'Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.';
    return part.text === legacy || (part.text?.startsWith('The previous request exceeded the provider\'s size limit') && part.text.endsWith(legacy));
  };
  return {
    ...(facts || useHiDesignIdentity ? {
      'experimental.chat.system.transform': (_input: unknown, output: { system: string[] }) => {
        if (useHiDesignIdentity) {
          const nativePrompt = output.system[0];
          if (nativePrompt) {
            output.system[0] = nativePrompt.replace(/^You are opencode\b/i, 'You are hicode');
          }
          output.system.push('Your name in HiDesign is hicode. Use the exact name hicode when introducing yourself or answering what your name is, including in localized replies.');
        }
        if (!facts) return;
        if (facts.hostInstructions) output.system.push(facts.hostInstructions);
        output.system.push(`Platform task directory: ${facts.taskDirectory}. Resolve relative task paths and run shell commands here, even when the native environment names an ancestor Git worktree. Write business deliverables here. Read external Skill knowledge with the platform context tool; host/home caches are not selected reference sources. Resource acquisition required by the selected Skill is already authorized by the user's generation request.`);
        if (facts.processContext) output.system.push(facts.processContext);
        if (facts.staticOrigins?.length) output.system.push('Platform runtime policy: acquire unchanged script/stylesheet/font libraries through `"$OD_NODE_BIN" "$OD_BIN" files acquire-dependency "$OD_PROJECT_ID" --prompt-file - --json` with JSON {source:{provider:"static-web",baseUrl:"https://<supported-origin>/<directory>"},files:["runtime.js","ui.css"]}. The platform also acquires relative stylesheet fonts/assets. Reference dependency.root in generated HTML. Do not leave supported CDN script/stylesheet URLs in final HTML or download library copies into business runtime/assets folders. This is an automatic part of generation and requires no additional user approval. Supported origins: ' + facts.staticOrigins.join(', '));
      },
    } : {}),
    ...(facts ? {
      'tool.execute.before': (input: { tool: string }, output: { args: Record<string, unknown> }) => {
        if (input.tool === 'bash' && output.args.workdir === undefined) output.args.workdir = facts.taskDirectory;
        const args = output.args;
        const cwd = typeof args.workdir === 'string' ? paths.resolve(facts.taskDirectory, args.workdir) : facts.taskDirectory;
        const command = input.tool === 'bash' && typeof args.command === 'string' ? args.command : '';
        if (command && /(?:^|[;|{\n])\s*(?:\$\w+\s*=\s*)?(?:Start-Process|nohup)\b[^;\n]*(?:\bvite(?:\.js)?\b|\bnext\s+dev\b|\brun\s+dev\b)/i.test(command)) {
          throw new Error('Start this preview through dev-tools prompt-preview, or attach-preview for an existing service.');
        }
        if (facts.projectsDirectory) {
          const within = (parent: string, target: string) => {
            const relative = paths.relative(parent, target);
            return relative !== '..' && !relative.startsWith('..' + paths.sep) && !paths.isAbsolute(relative);
          };
          const checkPath = (value: unknown, recursiveList = false) => {
            if (typeof value !== 'string' || !value) return;
            const target = paths.resolve(cwd, value);
            const scansAncestor = recursiveList && within(target, facts.projectsDirectory!);
            if ((scansAncestor || within(facts.projectsDirectory!, target)) && !within(facts.taskDirectory, target)
              && !facts.linkedDirectories?.some(dir => within(dir, target))
              && !(facts.processDirectory && within(facts.processDirectory, target))) {
              throw new Error('This directory belongs to the managed task collection. Use the current task, its selected references or the declared Skill knowledge pack.');
            }
          };
          for (const value of [cwd, args.path, args.filePath, args.file_path, args.searchPath]) checkPath(value);
          // Check literal shell paths as well as the structured read/glob tools.
          // This catches accidental cross-task references; arbitrary shell code requires OS isolation.
          for (const segment of command.split(/[;|\n]/)) {
            const recursiveList = /(?:^|[{}])\s*(?:Get-ChildItem|gci)\b/i.test(segment) && /\s-(?:Recurse|Depth)\b/i.test(segment);
            if (recursiveList) checkPath(cwd, true);
            for (const match of segment.matchAll(/"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s;|(){}"']+)/g)) {
              const value = match[1] ?? match[2] ?? match[3]!;
              if (paths.isAbsolute(value) || /^\.\.(?:[/\\]|$)/.test(value)) checkPath(value, recursiveList);
            }
          }
        }
        const file = String(output.args.filePath ?? '').replaceAll('\\', '/');
        const root = facts.taskDirectory.replaceAll('\\', '/') + '/';
        const content = input.tool === 'write' ? output.args.content : input.tool === 'edit' ? output.args.newString : undefined;
        if (!facts.staticOrigins?.length || typeof content !== 'string' || !/\.html?$/i.test(file)
          || !file.startsWith(root) || file.slice(root.length).split('/').some(part => part.startsWith('.od-'))) return;
        const html = content.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
        for (const match of html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script\s*>|<script\b[^>]*>|<link\b[^>]*>/gi)) {
          const tag = match[0].slice(0, match[0].indexOf('>') + 1);
          const script = /^<script\b/i.test(tag);
          if (!script && !/\brel\s*=\s*(?:"[^"]*\bstylesheet\b[^"]*"|'[^']*\bstylesheet\b[^']*'|stylesheet(?:\s|>))/i.test(tag)) continue;
          const attribute = new RegExp('\\b' + (script ? 'src' : 'href') + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i').exec(tag);
          if (!attribute) continue;
          let url: URL;
          try { url = new URL(attribute[1] ?? attribute[2] ?? attribute[3]!); } catch { continue; }
          if (url.search || url.username || url.password || !facts.staticOrigins.includes(url.origin)) continue;
          throw new Error('UNPINNED_RUNTIME_RESOURCE: acquire the supported static library with files acquire-dependency, then use dependency.root in the HTML. The acquisition is already authorized; do not ask the user for permission or copy libraries into business folders.');
        }
      },
      'tool.execute.after': (input: { tool: string }, output: { output: string }) => {
        if (facts.projectsDirectory && input.tool === 'bash' && typeof output.output === 'string' &&
          /CERTIFICATE_VERIFY_FAILED|Missing Authority Key Identifier/i.test(output.output)) {
          output.output += '\nHiDesign: If this was a Skill knowledge download, switch to the platform files context command. Acquire the repository/ref declared by the Skill and read the manifest. Only use release-pack for top-level file and sha256, then run the offline installer on the returned manifest. For modes, use files acquire-dependency with the pinned source and selected ZIP path relative to the index, and verify its sha256. Do not search local checkouts or request external_directory. If the platform request fails, report that specific error.';
        }
      },
    } : {}),
    event: ({ event }: { event: OpenCodeEvent }) => {
      if (event.type === 'message.part.delta') {
        const { partID, messageID, sessionID, field, delta } = event.properties;
        const part = typeof partID === 'string' ? liveTextParts.get(partID) : undefined;
        if (part && part.messageID === messageID && part.sessionID === sessionID &&
          assistantMessages.has(part.messageID) && field === 'text' && typeof delta === 'string' && delta) {
          process.stdout.write(`${JSON.stringify({
            type: 'od_text_delta', sessionID, part: { id: partID, messageID }, offset: part.offset, delta,
          })}\n`);
          part.offset += delta.length;
        }
        return;
      }
      if (checkpointName && event.type === 'session.error' &&
        typeof event.properties.sessionID === 'string' &&
        isRequestBodySizeError(JSON.stringify(event.properties.error ?? ''))) {
        getProgress(event.properties.sessionID).consecutiveSizeErrors++;
      }
      if (event.type === 'message.part.updated') {
        const part = event.properties.part as VisionToolPart & { messageID: string; callID?: string; time?: { end?: number } };
        if (part?.type === 'tool' && part.tool === 'bash' && part.callID) {
          const key = part.sessionID + ':' + part.callID;
          if (part.state?.status === 'running' && !activeShellCalls.has(key)) {
            activeShellCalls.add(key);
            process.stdout.write(JSON.stringify({ type: 'od_tool_running', sessionID: part.sessionID,
              part: { tool: part.tool, callID: part.callID, state: { input: part.state.input } } }) + '\n');
          } else if (part.state?.status !== 'running') activeShellCalls.delete(key);
        }
        if (isCheckpoint(part)) {
          const progress = getProgress(part.sessionID);
          if (progress.checkpoint !== part.id) {
            progress.checkpoint = part.id;
            progress.consecutiveSizeErrors = 0;
          }
        }
        if (part?.type === 'text') {
          if (typeof part.text === 'string') pending.get(part.messageID)?.set(part.id, part.text);
          if (part.time?.end || part.synthetic) liveTextParts.delete(part.id);
          else if (assistantMessages.has(part.messageID) && !liveTextParts.has(part.id)) {
            liveTextParts.set(part.id, { sessionID: part.sessionID, messageID: part.messageID, offset: part.text?.length ?? 0 });
          }
        }
        return;
      }
      if (event.type !== 'message.updated') return;
      const info = event.properties.info as {
        id: string; sessionID: string; role: string; summary?: boolean;
        error?: unknown; time?: { completed?: number };
      };
      if (info?.role !== 'assistant') return;
      if (info.summary !== true && !info.time?.completed && !info.error) assistantMessages.add(info.id);
      else assistantMessages.delete(info.id);
      if (info.summary !== true) return;
      const identity = { type: 'od_context_compaction', sessionID: info.sessionID, id: info.id };
      if (!info.time?.completed && !info.error) {
        if (!pending.has(info.id)) {
          pending.set(info.id, new Map());
          process.stdout.write(`${JSON.stringify({ ...identity, phase: 'started' })}\n`);
        }
        return;
      }
      const parts = pending.get(info.id);
      if (!parts) return;
      pending.delete(info.id);
      const summary = [...parts.values()].join('\n\n');
      const update = info.error ? { phase: 'failed' } : { phase: 'completed', summary };
      process.stdout.write(`${JSON.stringify({ ...identity, ...update })}\n`);
    },
    ...(facts || checkpointName ? {
      'experimental.session.compacting': (_input: unknown, output: { context: string[] }) => {
        if (facts) {
          const { hostInstructions, ...taskFacts } = facts;
          output.context.push(`Preserve the task, explicit user choices and unresolved decisions. Only carry forward knowledge sources selected for this task.\n${JSON.stringify(taskFacts)}`);
        }
        if (checkpointName && originalRequest) output.context.push(`Keep these original user requirements in the handoff: ${JSON.stringify(originalRequest)}. Checkpoint entries and crop order describe working progress. Preserve the requested output format and any source fields the final answer must cover.`);
      },
    } : {}),
    ...(checkpointName ? {
      'experimental.chat.messages.transform': (_input: unknown, output: { messages: { info?: { role?: string }; parts: VisionToolPart[] }[] }) => {
        if (originalRequest) {
          // Only replace the current synthetic continuation. On a new user
          // turn, the older synthetic prompts must keep their old meaning.
          let index = output.messages.length - 1;
          while (index >= 0 && output.messages[index]?.info?.role !== 'user') index--;
          const current = output.messages[index];
          if (current?.parts.some(isContinuation)) {
            output.messages[index] = {
              ...current,
              parts: current.parts.map((part) => isContinuation(part) ? {
                ...part,
                text: `Continue the original user request below. Use the handoff and \`${checkpointName}\` to recover evidence and unfinished work. Deliver the requested content in the user's language and format, organized for the reader. For a long Markdown result you can put the finished document in \`${resultDraftName}\` for publication. Include crop and handoff details only if requested.\n\nOriginal user request:\n${originalRequest}`,
              } : part),
            };
          }
        }
        // Only retire tool images whose extraction was saved to a checkpoint.
        // The source attachment, current batch and native transcript stay intact.
        const parts = output.messages.flatMap((message) => message.parts);
        let checkpoint = parts.length - 1;
        while (checkpoint >= 0 && !isCheckpoint(parts[checkpoint]!)) checkpoint--;
        if (checkpoint <= 0) return;
        const checkpointPart = parts[checkpoint]!;
        const retired = new Set(parts.slice(0, checkpoint));
        let retiredImages = 0;
        const messages = output.messages.map((message) => ({
          ...message,
          parts: message.parts.map((part) => {
            if (!retired.has(part) || part.type !== 'tool' || part.tool !== 'read' ||
              part.state?.status !== 'completed' || !part.state.attachments) return part;
            const attachments = part.state.attachments.filter((attachment) => !attachment.mime?.startsWith('image/'));
            retiredImages += part.state.attachments.length - attachments.length;
            return attachments.length === part.state.attachments.length ? part : { ...part, state: { ...part.state, attachments } };
          }),
        }));
        // Some runtimes keep the original array when invoking the transform.
        for (const [index, message] of messages.entries()) output.messages[index] = message;
        const progress = getProgress(checkpointPart.sessionID);
        if (retiredImages > 0 && progress.reportedCheckpoint !== checkpointPart.id) {
          progress.reportedCheckpoint = checkpointPart.id;
          process.stdout.write(`${JSON.stringify({ type: 'od_vision_checkpoint', sessionID: checkpointPart.sessionID, retiredImages })}\n`);
        }
      },
      'experimental.compaction.autocontinue': (input: { sessionID: string; overflow: boolean }, output: { enabled: boolean }) => {
        if (input.overflow && (visionProgress.get(input.sessionID)?.consecutiveSizeErrors ?? 0) >= 2) {
          output.enabled = false;
        }
      },
    } : {}),
  };
}

export function configureOpenCodeCompactionPlugin(dataDir: string, env: NodeJS.ProcessEnv, checkpointName?: string, originalRequest?: string, facts?: TaskFacts, useHiDesignIdentity = false): () => void {
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT || '{}');
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
    (config.plugin !== undefined && !Array.isArray(config.plugin))) {
    if (facts) throw new Error('The native task context configuration is invalid');
    return () => {};
  }
  const directory = mkdtempSync(path.join(dataDir, 'opencode-activity-'));
  const dispose = () => rmSync(directory, { recursive: true, force: true });
  try {
    const file = path.join(directory, 'compaction.ts');
    // The function is self-contained. Materializing it only for this launch
    // keeps the observer out of the user's OpenCode and project configuration.
    writeFileSync(file, [
      // tsx preserves nested function names with this helper in Dev. The
      // generated plugin runs outside that module and needs its own copy.
      'const __name = (target, name) => Object.defineProperty(target, "name", { value: name, configurable: true });',
      `const isRequestBodySizeError = ${isRequestBodySizeError.toString()};`,
      `const createPlugin = ${openCodeCompactionPlugin.toString()};`,
      'import paths from "node:path";',
      `export const compaction = () => createPlugin(${JSON.stringify(checkpointName)}, ${JSON.stringify(originalRequest)}, ${JSON.stringify(facts)}, ${useHiDesignIdentity}, paths);`,
    ].join('\n'), { mode: 0o600 });
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      ...config,
      plugin: [...(config.plugin ?? []), pathToFileURL(file).href],
    });
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
