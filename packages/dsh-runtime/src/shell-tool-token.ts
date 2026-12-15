type ToolExecution = { agent?: unknown };
type ToolEnvironmentContributor = {
  name: string;
  variables: Record<string, { description: string }>;
  resolve(execution: ToolExecution): Record<string, string>;
};
type ShellEnvironment = { register(contributor: ToolEnvironmentContributor): () => void };

/** Older Harness releases can keep using their original shell environment. */
export function registerRunToolToken(
  shellEnv: ShellEnvironment | undefined,
  token: string | undefined,
  activeAgent: () => unknown,
): () => void {
  if (!token || typeof shellEnv?.register !== 'function') return () => {};
  const name = 'DSH_OD_TOOL_TOKEN';
  return shellEnv.register({
    name: 'open-design-run',
    variables: { [name]: { description: 'HiDesign authorization for the current Run. Use through task wrappers without printing it.' } },
    resolve({ agent }) {
      return agent && agent === activeAgent() ? { [name]: token } : {};
    },
  });
}
