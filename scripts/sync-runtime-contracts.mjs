// Rebuilds src/runtime-contracts.js from the private app's reviewed entry,
// lib/developer-tools/cli-runtime.ts. Pass the app checkout:
//   npm run sync:contracts -- ../prevenue-app
// Never edit the generated file by hand. See docs/extraction-boundary.md.
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appRoot = process.argv[2] && resolve(process.argv[2]);
if (!appRoot) throw new Error("Pass the app checkout: npm run sync:contracts -- <path>");

const { outputFiles, metafile } = await build({
  absWorkingDir: appRoot,
  alias: { "@": appRoot },
  bundle: true,
  entryPoints: ["lib/developer-tools/cli-runtime.ts"],
  external: ["zod"],
  format: "esm",
  legalComments: "none",
  metafile: true,
  platform: "node",
  target: "node22",
  write: false,
});

/* The app's services must not cross into this public package. */
const inputs = Object.keys(metafile.inputs);
const unexpected = inputs.filter((path) => !/^lib\/(analytics|developer-tools|funnels\/catalog|growth|integrations|onboarding|signals)[/.]/.test(path));
if (unexpected.length) throw new Error(`Unexpected app modules in the bundle:\n${unexpected.join("\n")}`);

const source = outputFiles[0].text.replace(/^\/\/ lib\/.*\n/gm, "");
await writeFile(resolve(repositoryRoot, "src/runtime-contracts.js"), source, "utf8");
console.log(`Synced ${source.split("\n").length} lines from:\n${inputs.map((path) => `  ${path}`).join("\n")}`);
