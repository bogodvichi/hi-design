import { mkdtemp, readFile, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { configureOpenCodeCompactionPlugin, openCodeCompactionPlugin } from '../../src/runtimes/opencode-compaction.js';

const checkpointName = '.hidesign-vision-test.md';
const checkpoint = {
  type: 'tool', id: 'checkpoint', sessionID: 'root', tool: 'write',
  state: { status: 'completed', input: { filePath: `C:/project/${checkpointName}` } },
};

describe('OpenCode vision batching', () => {
  it('loads the generated plugin independently of the Dev transpiler', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'od-vision-plugin-'));
    const env: NodeJS.ProcessEnv = {};
    let dispose = () => {};
    try {
      const original = '按“名称｜描述｜示例”输出。\n不要把工作笔记放入成品。';
      dispose = configureOpenCodeCompactionPlugin(directory, env, checkpointName, original);
      const [pluginUrl] = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}').plugin;
      const source = await readFile(fileURLToPath(pluginUrl), 'utf8');
      const { compaction } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
      const summary = { context: [] as string[] };
      compaction()['experimental.session.compacting']({}, summary);
      expect(summary.context[0]).toContain(JSON.stringify(original));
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
