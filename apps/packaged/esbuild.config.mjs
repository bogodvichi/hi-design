import { build } from "esbuild";

await build({
  bundle: true,
  format: "esm",
  packages: "external",
  platform: "node",
  target: "node24",
  entryPoints: ["./src/index.ts"],
  outfile: "./dist/index.mjs",
});
