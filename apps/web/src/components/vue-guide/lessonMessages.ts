import type { DeveloperToolsStatus } from '@open-design/contracts';
import type { useT } from '../../i18n';
import type { ChatMessage } from '../../types';

type Operation = [name: string, input: Record<string, string>, narration?: string];

function response(id: string, plan: string, operations: Operation[], active: number,
  summary: string, result?: NonNullable<ChatMessage['developmentResults']>[number]): ChatMessage {
  const events: NonNullable<ChatMessage['events']> = [{ kind: 'thinking', text: plan }];
  operations.forEach(([name, input, narration], index) => {
    if (!result && index > active) return;
    if (narration) events.push({ kind: 'text', text: narration });
    const toolId = id + '-' + index;
    events.push({ kind: 'tool_use', id: toolId, name, input });
    if (result || index < active) {
      events.push({ kind: 'tool_result', toolUseId: toolId, content: '', isError: false });
    }
  });
  if (result) events.push({ kind: 'text', text: summary });
  return {
    id, role: 'assistant', events, content: result ? summary : '',
    runStatus: result ? 'succeeded' : 'running',
    developmentResults: result ? [result] : undefined,
  };
}

// Replay the same chat events as a Vue task without sending a prompt or running commands.
export function lessonMessages(t: ReturnType<typeof useT>, status: DeveloperToolsStatus, active: number): ChatMessage[] {
  const { preview, build } = status;
  const messages: ChatMessage[] = [
    { id: 'sample-request', role: 'user', content: t('vueGuide.example') },
    response('design', t('vueGuide.plan'), [
      ['Read', { file_path: 'src/App.vue' }],
      ['Edit', { file_path: 'src/App.vue' }, t('vueGuide.layout')],
      ['Edit', { file_path: 'src/components/ChargingMonitor.vue' }],
      ['Edit', { file_path: 'src/components/BayEditor.vue' }],
      ['Bash', { command: 'pnpm dev --host localhost' }, t('vueGuide.launch')],
    ], active, t('vueGuide.generated'), preview.url ? {
      kind: 'preview', url: preview.url, generation: preview.generation, ownership: 'managed',
    } : undefined),
  ];
  if (build) {
    messages.push(
      { id: 'compile-request', role: 'user', developmentAction: 'build', content: t('vueGuide.compileRequest') },
      response('compile', t('vueGuide.compilePlan'), [
        ['Read', { file_path: 'package.json' }],
        ['Bash', { command: 'pnpm build --outDir preview-dist' }, t('vueGuide.bundle')],
        ['Read', { file_path: build.outputFile }, t('vueGuide.verify')],
      ], active, t('vueGuide.delivered'), build.status === 'ready' ? { kind: 'build', build } : undefined),
    );
  }
  return messages;
}
