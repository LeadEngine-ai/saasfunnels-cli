/* `saasfunnels ci catalog-sync` (LEA-2401): one command that turns on
   automatic catalog sync for the merchant's GitHub repository. It writes a
   workflow that runs `catalog sync` on pull requests (difference only) and on
   the default branch (a Catalog draft), gets a catalog sync key through
   browser approval, and saves it as a GitHub secret through `gh` on stdin.
   The key is never printed, logged or saved on this computer. */

import { join, relative, resolve, sep } from "node:path";

import type { AgentCommandRunner } from "./agent-mcp.js";
import { deviceLogin, LOGIN_SCHEMA_VERSION, type LoginOptions } from "./login.js";
import {
  discoverPlanSourceCandidates,
  maxPlanSourceFiles,
  planSourceApprovalPath,
  readApprovedPlanSources,
} from "./plan-sources.js";

export const CATALOG_SYNC_WORKFLOW_PATH = ".github/workflows/saasfunnels-catalog-sync.yml";
export const CATALOG_SYNC_SECRET_NAME = "SAASFUNNELS_CATALOG_SYNC_KEY";

type Env = Record<string, string | undefined>;

type FileSystem = {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, contents: string, encoding: "utf8"): Promise<void>;
};

export type CiCatalogSyncOptions = {
  apiBaseUrl: string;
  /** Added to the workflow's command only when it isn't the default host. */
  apiBaseUrlInWorkflow?: string;
  cliVersion: string;
  cwd: string;
  dryRun: boolean;
  env: Env;
  fetch?: typeof fetch;
  force: boolean;
  fs: FileSystem;
  freePlans?: string[];
  json: boolean;
  keepPrices: string[];
  noBrowser: boolean;
  openBrowser?: (url: string) => Promise<void>;
  /** Prints a line as it happens; without it, lines are returned in stdout. */
  progress?: (line: string) => void;
  /** Present only when a person is at the terminal. */
  prompt?: (message: string) => Promise<string>;
  run: AgentCommandRunner;
  sleep?: (ms: number) => Promise<void>;
  sources: string[];
  yes: boolean;
};

export type CiCatalogSyncResult = { exitCode: number; stderr: string; stdout: string };

/** owner/name from a github.com remote (https, ssh or scp-like), else null. */
export function parseGitHubRemote(remote: string): string | null {
  const value = remote.trim();
  const match =
    /^(?:https?:\/\/|ssh:\/\/|git:\/\/)(?:[^@/]+@)?(?:www\.)?github\.com(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(value) ??
    /^(?:[^@/]+@)?github\.com:([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(value);
  if (!match) return null;
  const [, owner, name] = match;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner!) || !/^[A-Za-z0-9_.-]+$/.test(name!)) return null;
  return `${owner}/${name}`;
}

const yamlString = (value: string) => JSON.stringify(value);
const shellWord = (value: string) => (/^[A-Za-z0-9_./,:@=+-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);

export function renderCatalogSyncWorkflow(input: {
  apiBaseUrl?: string;
  cliVersion: string;
  defaultBranch: string;
  freePlans?: string[];
  keepPrices?: string[];
  sources: string[];
}) {
  const paths = `[${input.sources.map(yamlString).join(", ")}]`;
  const command = [
    `npx --yes saasfunnels@${input.cliVersion} catalog sync`,
    `--source ${shellWord(input.sources.join(","))}`,
    ...(input.keepPrices?.length ? [`--keep-prices ${shellWord(input.keepPrices.join(","))}`] : []),
    ...(input.freePlans?.length ? [`--free-plan ${shellWord(input.freePlans.join(","))}`] : []),
    ...(input.apiBaseUrl ? [`--api-base-url ${shellWord(input.apiBaseUrl)}`] : []),
    `"\${MODE}"`,
  ].join(" ");
  return `name: SaaSFunnels catalog sync
# Keeps your SaaSFunnels Catalog in step with your pricing code. A pull request shows the
# difference in its summary; the default branch saves it as a Catalog draft to review and
# publish in Catalog. Nothing is published from here. Set up by \`npx saasfunnels ci catalog-sync\`.
on:
  pull_request:
    paths: ${paths}
  push:
    branches: [${yamlString(input.defaultBranch)}]
    paths: ${paths}
  workflow_dispatch:
permissions:
  contents: read
concurrency:
  group: saasfunnels-catalog-sync-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  catalog-sync:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@de0fac2e4500dabe0009e67214ff5f5447ce83dd # v6.0.2
        with: { persist-credentials: false }
      - uses: actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0
        with: { node-version: 22, package-manager-cache: false }
      - name: Compare Catalog with your pricing code
        env:
          SAASFUNNELS_API_KEY: \${{ secrets.${CATALOG_SYNC_SECRET_NAME} }}
        run: |
          set -euo pipefail
          if [ -z "\${SAASFUNNELS_API_KEY}" ]; then echo "${CATALOG_SYNC_SECRET_NAME} isn't set. Run npx saasfunnels ci catalog-sync." | tee -a "\${GITHUB_STEP_SUMMARY}"; exit 1; fi
          if [ "\${GITHUB_EVENT_NAME}" = "pull_request" ]; then MODE=--dry-run; else MODE=--send; fi
          ${command} | tee "\${RUNNER_TEMP}/catalog-sync.txt"
          { echo "### SaaSFunnels Catalog"; echo '\`\`\`'; cat "\${RUNNER_TEMP}/catalog-sync.txt"; echo '\`\`\`'; } >> "\${GITHUB_STEP_SUMMARY}"
`;
}

const toPosix = (path: string) => path.split(sep).join("/");

/** --source, then .saasfunnels/plan-sources.json, then `plans discover`. */
async function findSources(options: CiCatalogSyncOptions) {
  if (options.sources.length) return { from: "source" as const, files: options.sources };
  const approved = await readApprovedPlanSources(options.cwd);
  if (approved.length) return { from: "approved" as const, files: approved };
  const candidates = await discoverPlanSourceCandidates({ cwd: options.cwd });
  /* Files that name a Stripe Price are near-certain; guesses by name only
     count when there's nothing better. */
  const evidence = candidates.filter((candidate) => candidate.hasStripePriceId);
  const files = (evidence.length ? evidence : candidates).slice(0, maxPlanSourceFiles).map((candidate) => candidate.path);
  return { from: "discovered" as const, files };
}

async function readText(fs: FileSystem, path: string) {
  try {
    return await fs.readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function setUpCiCatalogSync(options: CiCatalogSyncOptions): Promise<CiCatalogSyncResult> {
  const lines: string[] = [];
  const emit = options.progress ?? ((line: string) => void lines.push(line));
  const say = (text: string) => {
    if (!options.json) emit(text);
  };
  const out = (exitCode: number, stdout: string, stderr = "") => ({ exitCode, stderr, stdout: `${lines.length ? `${lines.join("\n")}\n` : ""}${stdout}` });
  const stop = (exitCode: number, code: string, message: string) =>
    options.json
      ? out(exitCode, `${JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: "error", code, message, ok: false })}\n`)
      : out(exitCode, "", `${message}\n`);

  /* 1. Pricing files. */
  const found = await findSources(options);
  if (!found.files.length)
    return stop(
      2,
      "no_pricing_files",
      `No pricing files found. Looked for ${planSourceApprovalPath} and for files named like pricing, plans, prices, billing, subscriptions or tiers (.ts, .js, .json, .yaml). Run this again with --source and the files that define your plans and prices, such as --source lib/pricing.ts.`,
    );
  const missing: string[] = [];
  for (const file of found.files) if ((await readText(options.fs, resolve(options.cwd, file))) === null) missing.push(file);
  if (missing.length) return stop(2, "source_missing", `Couldn't find ${missing.join(", ")}. Check the --source paths.`);

  /* 2. The GitHub repository. */
  const remote = await options.run("git", ["remote", "get-url", "origin"], { cwd: options.cwd });
  if (!remote)
    return stop(2, "git_missing", "Git isn't installed, so the GitHub repository couldn't be found. Install git and run this again in your app's repository.");
  if (remote.exitCode !== 0)
    return stop(2, "no_github_remote", "This folder has no git remote named origin. Run this in a repository you push to GitHub.");
  const repository = parseGitHubRemote(remote.stdout);
  if (!repository)
    return stop(
      2,
      "not_github",
      `The origin remote (${remote.stdout.trim()}) isn't on github.com. Automatic catalog sync runs as a GitHub Actions workflow, so it needs a GitHub repository.`,
    );
  const top = await options.run("git", ["rev-parse", "--show-toplevel"], { cwd: options.cwd });
  const root = top?.exitCode === 0 && top.stdout.trim() ? top.stdout.trim() : options.cwd;
  /* The workflow runs from the repository root, so paths are root-relative. */
  const sources = found.files.map((file) => toPosix(relative(root, resolve(options.cwd, file))));
  const outside = sources.find((file) => file.startsWith("../") || file === ".." || /^[A-Za-z]:/.test(file));
  if (outside) return stop(2, "source_outside_repository", `${outside} isn't inside this repository.`);
  say(`Pricing files: ${sources.join(", ")}`);
  say(`GitHub repository: ${repository}`);

  /* 3. GitHub CLI, before any key is asked for. */
  const ghVersion = options.dryRun ? null : await options.run("gh", ["--version"], { cwd: options.cwd });
  if (!options.dryRun) {
    const auth = ghVersion ? await options.run("gh", ["auth", "status"], { cwd: options.cwd }) : null;
    if (!ghVersion || !auth || auth.exitCode !== 0)
      return stop(
        2,
        ghVersion ? "gh_signed_out" : "gh_missing",
        `${ghVersion ? "GitHub CLI isn't signed in." : "GitHub CLI isn't installed."} Install GitHub CLI (https://cli.github.com) and run gh auth login, then run this again.`,
      );
  }

  /* 4. The workflow file. */
  const branch = await options.run("gh", ["repo", "view", repository, "--json", "defaultBranchRef", "--jq", ".defaultBranchRef.name"], {
    cwd: options.cwd,
  });
  const defaultBranch = branch?.exitCode === 0 && /^[^\s~^:?*[\\]+$/.test(branch.stdout.trim()) ? branch.stdout.trim() : "main";
  const workflow = renderCatalogSyncWorkflow({
    apiBaseUrl: options.apiBaseUrlInWorkflow,
    cliVersion: options.cliVersion,
    defaultBranch,
    freePlans: options.freePlans,
    keepPrices: options.keepPrices,
    sources,
  });
  if (options.dryRun)
    return options.json
      ? out(0, `${JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: "catalog_sync_dry_run", ok: true, repository, default_branch: defaultBranch, sources, workflow: { path: CATALOG_SYNC_WORKFLOW_PATH, contents: workflow } })}\n`)
      : out(0, `\nDry run: this is the workflow it would write to ${CATALOG_SYNC_WORKFLOW_PATH}. Nothing was changed.\n\n${workflow}`);
  const workflowPath = join(root, CATALOG_SYNC_WORKFLOW_PATH);
  const existing = await readText(options.fs, workflowPath);
  let workflowStatus: "already_set_up" | "replaced" | "written";
  if (existing === workflow) {
    workflowStatus = "already_set_up";
    say(`${CATALOG_SYNC_WORKFLOW_PATH} is already set up.`);
  } else if (existing !== null && !options.force) {
    return stop(
      2,
      "workflow_exists",
      `${CATALOG_SYNC_WORKFLOW_PATH} already exists and is different. Add --force to replace it.`,
    );
  } else {
    await options.fs.mkdir(join(root, ".github", "workflows"), { recursive: true });
    await options.fs.writeFile(workflowPath, workflow, "utf8");
    workflowStatus = existing === null ? "written" : "replaced";
    say(`${existing === null ? "Wrote" : "Replaced"} ${CATALOG_SYNC_WORKFLOW_PATH}`);
  }

  /* 6 (asked before 5, so no key is made that won't be saved). */
  const question = `Save it as the GitHub secret ${CATALOG_SYNC_SECRET_NAME} in ${repository}? [Y/n] `;
  if (!options.yes) {
    if (!options.prompt)
      return stop(
        2,
        "needs_yes",
        `Next, a workspace owner or admin approves a catalog sync key in the browser, and it's saved as the GitHub secret ${CATALOG_SYNC_SECRET_NAME} in ${repository}. Run npx saasfunnels ci catalog-sync --yes to do that.`,
      );
    const preface = lines.length ? `${lines.join("\n")}\n\n` : "\n";
    lines.length = 0;
    const answer = await options.prompt(
      `${preface}Next, a workspace owner or admin approves a catalog sync key in the browser.\n${question}`,
    );
    if (/^n(?:o)?$/i.test(answer.trim()))
      return out(2, "", `Nothing was saved to GitHub. Run this again when you're ready to save the key.\n`);
  }

  /* 5. A catalog sync key, in memory only. */
  const login = await deviceLogin({
    apiBaseUrl: options.apiBaseUrl,
    cwd: options.cwd,
    env: options.env,
    fetch: options.fetch,
    interactive: Boolean(options.prompt) && !options.json,
    json: options.json,
    noBrowser: options.noBrowser,
    openBrowser: options.openBrowser,
    progress: emit,
    purpose: { name: "catalog_sync", repository },
    sleep: options.sleep,
  } satisfies LoginOptions);
  if (!login.ok) {
    if (login.pending) return stop(2, "approval_pending", login.message);
    return stop(1, login.code, `${login.message} ${login.nextAction}`);
  }

  /* 6. The GitHub secret, through stdin so the key is never an argument. */
  const secret = await options.run("gh", ["secret", "set", CATALOG_SYNC_SECRET_NAME, "--repo", repository], {
    cwd: options.cwd,
    input: login.key,
  });
  if (!secret || secret.exitCode !== 0)
    return stop(
      1,
      "secret_not_saved",
      `Couldn't save the GitHub secret ${CATALOG_SYNC_SECRET_NAME} in ${repository}. You need admin access to the repository's secrets. Run this again once you have it.`,
    );
  say(`Saved the GitHub secret ${CATALOG_SYNC_SECRET_NAME} in ${repository}.`);

  /* 7. Summary. */
  if (options.json)
    return out(
      0,
      `${JSON.stringify({
        schema_version: LOGIN_SCHEMA_VERSION,
        event: "catalog_sync_ready",
        ok: true,
        default_branch: defaultBranch,
        repository,
        secret: { name: CATALOG_SYNC_SECRET_NAME, saved: true },
        sources,
        workflow: { path: CATALOG_SYNC_WORKFLOW_PATH, status: workflowStatus },
        workspace: { name: login.workspaceName },
        next_action: `Commit and push ${CATALOG_SYNC_WORKFLOW_PATH} to turn it on.`,
      })}\n`,
    );
  say("");
  say("Automatic catalog sync is set up.");
  say(`Commit and push ${CATALOG_SYNC_WORKFLOW_PATH} to turn it on.`);
  say(
    `Pull requests that change your pricing files show how your Catalog differs in their summary, and ${defaultBranch} saves the difference as a Catalog draft. Nothing is published; you review and publish drafts in Catalog.`,
  );
  return out(0, "");
}
