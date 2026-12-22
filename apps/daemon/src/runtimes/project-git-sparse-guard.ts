/**
 * Managed task worktrees must stay sparse: agents may inspect repository
 * objects, but they must not materialize the repository into the task
 * directory. Git reads command-scoped configuration from `GIT_CONFIG_*`
 * entries, so disabling sparse checkout in the agent environment makes the
 * common `git sparse-checkout add|set|reapply` path fail before it can write
 * repository files.
 *
 * This is deliberately an execution-layer guard, not the only protection.
 * A command can still override it with `git -c core.sparseCheckout=true`, so
 * the daemon also normalizes the worktree after the agent exits.
 */
export function withGitSparseCheckoutDisabled(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = { ...env };
  const findKey = (name: string): string => Object.keys(result)
    .find((key) => key.toUpperCase() === name) ?? name;
  const countKey = findKey('GIT_CONFIG_COUNT');
  const configuredCount = Number.parseInt(result[countKey] ?? '', 10);
  let nextIndex = Number.isSafeInteger(configuredCount) && configuredCount >= 0
    ? configuredCount
    : 0;

  // Preserve every existing command-scoped entry. A malformed count must not
  // make the daemon drop user/agent Git configuration, so the next free key
  // index also accounts for entries that are already present.
  for (const key of Object.keys(result)) {
    const match = /^GIT_CONFIG_KEY_(\d+)$/iu.exec(key);
    if (!match) continue;
    const index = Number.parseInt(match[1]!, 10);
    if (Number.isSafeInteger(index) && index >= 0) {
      nextIndex = Math.max(nextIndex, index + 1);
    }
  }

  result[countKey] = String(nextIndex + 1);
  result[`GIT_CONFIG_KEY_${nextIndex}`] = 'core.sparseCheckout';
  result[`GIT_CONFIG_VALUE_${nextIndex}`] = 'false';
  return result;
}
