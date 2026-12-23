import { expect, it } from 'vitest';

import { sourceSyncDirective, sourceSyncPrompt } from '../../src/prompts/source-sync.js';

const files = [{
  file: 'preview-dist/index.html',
  diff: {
    changed: true,
    diff: '- old\n+ new',
    truncated: false,
    addedLines: 1,
    removedLines: 1,
  },
}];

it('keeps the task worktree authoritative in the hidden source-sync prompt', () => {
  const prompt = sourceSyncPrompt({
    taskRoot: 'task-root',
    runtimeRoot: 'runtime-root',
    files,
  });

  expect(prompt).toContain('任务目录是最终代码状态的唯一权威；运行目录是平台管理的运行时 worktree');
  expect(prompt).toContain('可由平台更新到仓库和任务目录的最新状态，但不能通过它提交代码或执行 Git 写操作');
  expect(prompt).toContain('Git 状态判断、冲突落定和提交以 git-object-cache 和任务工作树为准');
  expect(prompt).toContain('在任务目录中读取和修改源码');
  expect(prompt).toContain('最终任务代码状态确定后，平台会及时把最新任务代码同步到运行目录');
  expect(prompt).not.toContain('最终源码状态由平台在运行完成后结算并同步回任务目录');
  expect(prompt).not.toContain('严禁读写任务目录');
});

it('directs visible source sync into the task directory and leaves runtime sync to the platform', () => {
  const directive = sourceSyncDirective(files);

  expect(directive).toContain('任务目录是最终代码状态的唯一权威；运行目录是平台管理的运行时 worktree');
  expect(directive).toContain('不能通过它提交代码或执行 Git 写操作');
  expect(directive).toContain('Git 状态判断、冲突落定和提交以 git-object-cache 和任务工作树为准');
  expect(directive).toContain('请在任务目录中修改源码，最终任务代码状态确定后由平台及时同步到运行目录');
  expect(directive).toContain('不要检查、比较或编辑运行目录，也不要手动写回');
});
