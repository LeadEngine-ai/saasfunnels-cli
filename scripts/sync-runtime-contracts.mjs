// Rebuilds src/runtime-contracts.js from the private app's reviewed entry,
// lib/developer-tools/cli-runtime.ts. Pass the app checkout:
//   npm run sync:contracts -- ../prevenue-app
// Add --check to compare the two without changing anything. It exits 1 when
// they differ. This public repository can't read the app, so run it before a release.
// Never edit the generated file by hand. See docs/extraction-boundary.md.
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const [appPath] = args.filter((arg) => arg !== "--check");
if (!appPath) throw new Error("Pass the app checkout: npm run sync:contracts -- <path> [--check]");
const appRoot = resolve(appPath);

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
const target = resolve(repositoryRoot, "src/runtime-contracts.js");
if (checkOnly) {
  const same = (await readFile(target, "utf8")) === source;
  console.log(same ? "src/runtime-contracts.js matches the app." : "src/runtime-contracts.js doesn't match the app. Run npm run sync:contracts -- <app checkout>.");
  if (!same) process.exitCode = 1;
} else {
  await writeFile(target, source, "utf8");
  console.log(`Synced ${source.split("\n").length} lines from:\n${inputs.map((path) => `  ${path}`).join("\n")}`);
}
