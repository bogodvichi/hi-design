import { join } from "node:path";

// esbuild cannot discover new Worker(URL) through the daemon entry points.
// The worker is self-contained. Paper's optional DOM adapters are unused.
export const SVG_WORKER_BUNDLE = {
  entry: "apps/daemon/dist/services/svg-path-worker.js",
  output: "svg-path-worker.cjs",
  flags: ["--bundle", "--platform=node", "--format=cjs", "--external:jsdom", "--external:canvas"],
} as const;

export function svgWorkerArgs(workspace: string, destination: string): string[] {
  return [
    join(workspace, SVG_WORKER_BUNDLE.entry),
    ...SVG_WORKER_BUNDLE.flags,
    "--outfile=" + join(destination, SVG_WORKER_BUNDLE.output),
  ];
}
