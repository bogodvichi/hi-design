import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { configureOpenCodeCompactionPlugin, openCodeCompactionPlugin } from '../../src/runtimes/opencode-compaction.js';

import { taskProcessPrompt, taskProcessRuntimeFact } from '../../src/runtimes/task-process-context.js';

const checkpointName = '.hidesign-vision-test.md';
it('publishes live text for ordinary assistant parts only', () => {
  const hook = openCodeCompactionPlugin().event;
  const publish = (type: string, properties: Record<string, unknown>) => hook({ event: { type, properties } });
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  try {
    for (const [id, role, summary] of [['answer', 'assistant', false], ['user', 'user', false], ['summary', 'assistant', true]]) {
      publish('message.updated', { info: { id, role, summary, sessionID: 'root' } });
    }
    for (const [id, messageID, type, synthetic] of [
      ['text', 'answer', 'text', false], ['reasoning', 'answer', 'reasoning', false],
      ['user-text', 'user', 'text', false], ['summary-text', 'summary', 'text', false],
      ['continuation', 'answer', 'text', true],
    ]) {
      publish('message.part.updated', { part: { id, messageID, type, synthetic, sessionID: 'root', text: '' } });
      publish('message.part.delta', { partID: id, messageID, sessionID: 'root', field: 'text', delta: '你好' });
    }
    publish('message.part.delta', { partID: 'text', messageID: 'answer', sessionID: 'root', field: 'text', delta: '！' });
    const frames = write.mock.calls.map(([line]) => JSON.parse(String(line))).filter((event) => event.type === 'od_text_delta');
    expect(frames).toEqual([
      { type: 'od_text_delta', sessionID: 'root', part: { id: 'text', messageID: 'answer' }, offset: 0, delta: '你好' },
      { type: 'od_text_delta', sessionID: 'root', part: { id: 'text', messageID: 'answer' }, offset: 2, delta: '！' },
    ]);
  } finally {
    write.mockRestore();
  }
});

it('keeps host protocols after compaction and redirects cross-task reads and detached Vite launches', () => {
  const root = path.resolve('projects');
  const task = path.join(root, 'alarm');
  const other = path.join(root, 'attendance', 'src');
  const hooks = openCodeCompactionPlugin(undefined, undefined, {
    taskDirectory: task, currentUserRequest: 'A', hostInstructions: '<question-form> managed preview',
    projectsDirectory: root, linkedDirectories: [path.join(root, 'selected')],
  });
  const system = { system: [] as string[] };
  hooks['experimental.chat.system.transform']!({}, system);
  expect(system.system).toContain('<question-form> managed preview');
  const call = (tool: string, args: Record<string, unknown>) => hooks['tool.execute.before']!({ tool }, { args });
  expect(() => call('read', { filePath: other })).toThrow(/managed task/);
  expect(() => call('bash', { command: 'Get-ChildItem -LiteralPath "' + other + '"' })).toThrow(/managed task/);
  expect(() => call('read', { filePath: '../selected/page.md' })).not.toThrow();
  expect(() => call('bash', { command: "if ($entry.FullName.EndsWith('/')) { Write-Output $entry }; Get-ChildItem -LiteralPath $dest -Recurse" })).not.toThrow();
  expect(() => call('bash', { command: 'Get-ChildItem -Path "' + path.dirname(root) + '" -Recurse -Filter release-manifest.json' })).toThrow(/managed task/);
  const failedDownload = { output: '[SSL: CERTIFICATE_VERIFY_FAILED] Missing Authority Key Identifier' };
  hooks['tool.execute.after']!({ tool: 'bash' }, failedDownload);
  expect(failedDownload.output).toContain('release-pack');
  expect(() => call('bash', { command: 'if ($free) { $p=Start-Process node -ArgumentList vite.js }' })).toThrow(/dev-tools/);
  expect(() => call('bash', { command: 'node node_modules/vite/bin/vite.js build' })).not.toThrow();
});
const checkpoint = {
  type: 'tool', id: 'checkpoint', sessionID: 'root', tool: 'write',
  state: { status: 'completed', input: { filePath: `C:/project/${checkpointName}` } },
};

describe('OpenCode vision batching', () => {
  it('loads the generated plugin independently of the Dev transpiler and supplies the HiDesign assistant name without task facts', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'od-vision-plugin-'));
    const env: NodeJS.ProcessEnv = {};
    let dispose = () => {};
    try {
      const original = '按“名称｜描述｜示例”输出。\n不要把工作笔记放入成品。';
      dispose = configureOpenCodeCompactionPlugin(directory, env, checkpointName, original, undefined, true);
      const [pluginUrl] = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}').plugin;
      const source = await readFile(fileURLToPath(pluginUrl), 'utf8');
      const { compaction } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
      const summary = { context: [] as string[] };
      const hooks = compaction();
      hooks['experimental.session.compacting']({}, summary);
      expect(summary.context[0]).toContain(JSON.stringify(original));
      const system = { system: ['You are opencode, a coding assistant.\nSee the OpenCode documentation for CLI options.'] };
      hooks['experimental.chat.system.transform']({}, system);
      expect(system.system[0]).toBe('You are hicode, a coding assistant.\nSee the OpenCode documentation for CLI options.');
      expect(system.system[1]).toContain('hicode');
    } finally {
      dispose();
      await rmdir(directory);
    }
  });

  it('keeps the original file and current crop while retiring saved crop images from request history', () => {
    const plugin = openCodeCompactionPlugin(checkpointName);
    const attachments = [{ mime: 'image/jpeg' }, { mime: 'application/pdf' }];
    const source = { type: 'file', id: 'source', sessionID: 'root', mime: 'image/jpeg' };
    const crop = {
      type: 'tool', id: 'old', sessionID: 'root', tool: 'read',
      state: { status: 'completed', attachments, output: 'Crop read' },
    };
    const nextCrop = { ...crop, id: 'next' };
    const output = { messages: [{ parts: [source, crop, checkpoint, nextCrop] }] };
    plugin['experimental.chat.messages.transform']!({}, output);
    expect(output.messages[0]?.parts).toEqual([
      source,
      { ...crop, state: { ...crop.state, attachments: [{ mime: 'application/pdf' }] } },
      checkpoint,
      nextCrop,
    ]);
    expect(crop.state.attachments).toEqual(attachments);
  });

  it('anchors an automatic continuation to the original request even before the first checkpoint exists', () => {
    const original = '按原图顺序整理成中文表格，保留名称、描述和示例。';
    const plugin = openCodeCompactionPlugin(checkpointName, original);
    const summary = { context: [] as string[] };
    plugin['experimental.session.compacting']!({}, summary);
    expect(summary.context[0]).toContain(original);
    const legacyPrompt = 'Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed.';
    const part = { id: 'continue', sessionID: 'root', type: 'text', text: legacyPrompt, synthetic: true };
    const older = { info: { role: 'user' }, parts: [{ ...part, id: 'older', metadata: { compaction_continue: true } }] };
    const latest = { info: { role: 'user' }, parts: [part] };
    const output = { messages: [older, latest] };
    plugin['experimental.chat.messages.transform']!({}, output);
    expect(output.messages[0]).toBe(older);
    expect(output.messages[1]?.parts[0]?.text).toContain(original);
    expect(output.messages[1]?.parts[0]?.text).toContain('.hidesign-vision-result-test.md');
    expect(part.text).toBe(legacyPrompt);

    // A real user message must remain authoritative even if it quotes the
    // runtime's continuation instruction or follows an older auto-resume.
    const newTurn = { info: { role: 'user' }, parts: [{ ...part, synthetic: false }] };
    const resumed = { messages: [older, latest, newTurn] };
    plugin['experimental.chat.messages.transform']!({}, resumed);
    expect(resumed.messages).toEqual([older, latest, newTurn]);
  });

  it('stops repeating request overflows without progress and keeps context compaction available', () => {
    const plugin = openCodeCompactionPlugin(checkpointName);
    const error = { type: 'session.error', properties: { sessionID: 'root', error: { message: 'Request Entity Too Large' } } };
    const shouldContinue = (overflow: boolean, sessionID = 'root') => {
      const output = { enabled: true };
      plugin['experimental.compaction.autocontinue']!({ sessionID, overflow }, output);
      return output.enabled;
    };
    plugin.event({ event: error });
    expect(shouldContinue(true)).toBe(true);
    plugin.event({ event: error });
    expect(shouldContinue(true)).toBe(false);
    expect(shouldContinue(true, 'child')).toBe(true);
    expect(shouldContinue(false)).toBe(true);
    plugin.event({ event: { type: 'message.part.updated', properties: { part: checkpoint } } });
    expect(shouldContinue(true)).toBe(true);
  });
});

it('retains the platform process destination after native compaction, including Skill-mandated manifests', async () => {
  const processContext = `${taskProcessPrompt()}\n${taskProcessRuntimeFact('/fixture/task', 'run-1')}`;
  const hooks = openCodeCompactionPlugin(undefined, undefined, { taskDirectory: '/fixture/task', currentUserRequest: '生成页面', processContext }) as Record<string, (...args: any[]) => any>;
  const compacting = { context: [] as string[] };
  await hooks['experimental.session.compacting']!({}, compacting);
  const restored = JSON.parse(compacting.context[0]!.split('\n').at(-1)!);
  const freshHooks = openCodeCompactionPlugin(undefined, undefined, restored) as typeof hooks;
  const system = { system: [] as string[] };
  await freshHooks['experimental.chat.system.transform']!({}, system);
  expect(system.system.join('\n')).toContain(processContext);
  expect(system.system.join('\n')).toContain('Do not write a second copy into business folders');
  expect(system.system.join('\n')).toContain('User-requested JSON, test suites and audit reports remain deliverables');
});

it('retains the original task request during compaction and keeps native tools in the task directory', async () => {
  const facts = { taskDirectory: '/fixture/task', currentUserRequest: '生成一个监控设备抓拍报警详情页面' };
  const hooks = openCodeCompactionPlugin(undefined, undefined, facts) as Record<string, (...args: any[]) => any>;
  const compacting = { context: [] as string[] };
  await hooks['experimental.session.compacting']!({}, compacting);
  expect(compacting.context.join('\n')).toContain(facts.currentUserRequest);
  expect(compacting.context.join('\n')).toContain(facts.taskDirectory);
  expect(compacting.context.join('\n')).toContain('explicit user choices and unresolved decisions');
  const system = { system: ['Native worktree: /fixture/ancestor'] };
  await hooks['experimental.chat.system.transform']!({}, system);
  expect(system.system.at(-1)).toContain('/fixture/task');
  const bash = { args: { command: 'pwd' } as Record<string, unknown> };
  await hooks['tool.execute.before']!({ tool: 'bash' }, bash);
  expect(bash.args.workdir).toBe('/fixture/task');
  const explicit = { args: { command: 'pwd', workdir: '/fixture/linked-code' } };
  await hooks['tool.execute.before']!({ tool: 'bash' }, explicit);
  expect(explicit.args.workdir).toBe('/fixture/linked-code');
});

it('requires pinned runtime references for Skill HTML writes without blocking ordinary text, process files or local resource references', async () => {
  const hooks = openCodeCompactionPlugin(undefined, undefined, { taskDirectory: '/fixture/task', currentUserRequest: '生成页面', staticOrigins: ['https://cdn.jsdelivr.net'] }) as Record<string, (...args: any[]) => any>;
  const check = (content: string, filePath = '/fixture/task/index.html') => hooks['tool.execute.before']!({ tool: 'write' }, { args: { filePath, content } });
  expect(() => check('<script src="https://cdn.jsdelivr.net/vue.js"></script>')).toThrow('UNPINNED_RUNTIME_RESOURCE');
  expect(() => check('<link rel="stylesheet" href="https://cdn.jsdelivr.net/ui.css">')).toThrow('UNPINNED_RUNTIME_RESOURCE');
  expect(() => check('<script src=".od-resources/web-fixed/vue.js"></script>')).not.toThrow();
  expect(() => check('<!-- <script src="https://cdn.jsdelivr.net/example.js"></script> -->')).not.toThrow();
  expect(() => check('<a href="https://cdn.jsdelivr.net/docs">Documentation</a>')).not.toThrow();
  expect(() => check('<script src="https://cdn.jsdelivr.net/vue.js"></script>', '/fixture/task/.od-process/run/report.html')).not.toThrow();
});

it('loads the materialized native plugin in a fresh process without parent transpiler globals', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'od-native-hook-'));
  try {
    // tools-dev loads source through tsx, which can add keepNames helpers to
    // function.toString(). The native plugin has no access to that parent scope.
    const materialized = await promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '--eval',
      'const m=await import(process.argv[1]);const env={};m.configureOpenCodeCompactionPlugin(process.argv[2],env,undefined,undefined,{taskDirectory:"/fixture/task",currentUserRequest:"生成报警详情页面",staticOrigins:["https://cdn.jsdelivr.net"]});console.log(env.OPENCODE_CONFIG_CONTENT)',
      pathToFileURL(path.resolve('src/runtimes/opencode-compaction.ts')).href, root]);
    const file = JSON.parse(materialized.stdout).plugin[0];
    const nativeSource = await readFile(fileURLToPath(file), 'utf8');
    const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(nativeSource).toString('base64');
    const result = await promisify(execFile)(process.execPath, ['--permission', '--input-type=module', '--eval',
      'const m=await import(process.argv[1]);const h=await m.compaction();const out={context:[]};await h["experimental.session.compacting"]({},out);try{await h["tool.execute.before"]({tool:"write"},{args:{filePath:"/fixture/task/index.html",content:"<script src=\\"https://cdn.jsdelivr.net/vue.js\\"></script>"}})}catch(e){out.policyBlocked=e.message.includes("UNPINNED_RUNTIME_RESOURCE")}console.log(JSON.stringify(out))', moduleUrl]);
    expect(JSON.parse(result.stdout).context.join('')).toContain('生成报警详情页面');
    expect(JSON.parse(result.stdout).policyBlocked).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
});
