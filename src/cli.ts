import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveSetupAccess } from "./setup-access.js";
import {
  LOGIN_SCHEMA_VERSION,
  deviceLogin,
  logout,
  readStoredCredential,
  saveKeyToEnvFile,
} from "./login.js";
import { dirname, join, resolve } from "node:path";
import { extractSetupPricing, PricingExtractionError } from "./setup-pricing.js";
import { buildCatalogSyncPlan, catalogPricesFromDrift, parseFreePlan, type CatalogDrift } from "./catalog-sync.js";
import { runGuidedSetup, submitApprovedSetupPlans, safeRepositoryKey } from "./setup-run.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
  exampleExportEvents,
  getDeveloperToolAgentHandoffArtifacts,
  getDeveloperToolSourceContract,
  validateDeveloperToolEventPayload,
  type DeveloperToolEventSource,
} from "./runtime-contracts.js";
import {
  buildFeatureInstrumentationHandoff,
  featureSdkVersionsFromPackageJson,
  featureSetupSummary,
  isFeatureKey,
  parseFeatureManifestSource,
  parseFeatureMappings,
  runFeatureRuntimeCheck,
  runFeatureSetup,
} from "./feature-setup.js";
import {
  SAASFUNNELS_CLI_NAME,
  SAASFUNNELS_CLI_VERSION,
  SAASFUNNELS_DEFAULT_API_BASE_URL,
  SAASFUNNELS_ENV,
  SAASFUNNELS_PRODUCT_NAME,
  saasFunnelsPublicText,
} from "./identity.js";
import {
  formatFeatureDriftCheckSummary,
  type FeatureDriftEntry,
  type FeatureDriftRejection,
} from "./check-summary.js";
import { clusterPlanBranches, discoverPlanBranches } from "./plan-branches.js";
import {
  buildPlanMappingHandoff,
  discoverPlanSourceCandidates,
  maxPlanSourceFiles,
  planMappingRequestKey,
  planSourceApprovalPath,
  readApprovedPlanSources,
  writeApprovedPlanSources,
} from "./plan-sources.js";
import { serveSaaSFunnelsMcp } from "./mcp.js";
import { funnelPlaybookFile } from "./funnel-playbooks.js";
import {
  SAASFUNNELS_HOSTED_MCP_URL,
  connectAgentMcp,
  defaultAgentCommandRunner,
  type AgentCommandRunner,
} from "./agent-mcp.js";
import { checkFunnelBinding, funnelTypesSource } from "./funnel-types.js";
import { setUpCiCatalogSync } from "./ci-catalog-sync.js";
import { approveMeasurement, checkMeasurement, MEASUREMENT_LIST_PATH, measurementCheckWorkflow, MeasurementListError } from "./ci-measurement-check.js";
import { checkEventSequence, SequenceFileError } from "./event-sequence.js";
import { actionPattern, discoverMeasurement, type MeasurementScan } from "./measurement-scan.js";
import { compareMeasurement, coverageRequest, MeasurementCheckError, measurementExitCode } from "./measurement-check.js";
import { type CheckEnvironment, checkInstallation, environmentNames, type InstallationCheck, installationNotChecked, siteAddress, withInstallation } from "./measurement-installation.js";
import { buildTestJourney, readExpectation, TestJourneyError } from "./test-journey.js";

type CliEnv = Record<string, string | undefined>;

type CliFileSystem = {
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, contents: string, encoding: "utf8"): Promise<void>;
};

export type SaaSFunnelsCliOptions = {
  cwd?: string;
  env?: CliEnv;
  fetch?: typeof fetch;
  fs?: CliFileSystem;
  prompt?: (message: string) => Promise<string>;
  progress?: (message: string) => void;
  /** Runs another program, such as `claude mcp add`; tests replace it. */
  runCommand?: AgentCommandRunner;
  /** Test hooks for browser login. */
  openBrowser?: (url: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
};

export type SaaSFunnelsCliResult = {
  exitCode: number;
  stderr: string;
  stdout: string;
};

type ParsedArgs = {
  args: string[];
  flags: Record<string, string | boolean>;
};

const cliSchemaVersion = "2026-07-02.1";
const targetNames = new Set(["codex", "claude-code", "cursor", "markdown"]);
const sourceNames = new Set(["direct", "posthog", "segment"]);
// The prefixed forms are exact. The generic form is a guess about entropy, and
// it used to be `[A-Za-z0-9_-]{32,}` — which matches any long identifier, so
// `SettingsBillingTrialNoPaymentMethodBanner` (41 characters, a real filename)
// was redacted as a secret. Requiring a digit keeps the opaque tokens people
// actually leak (base64, hex, nanoid, UUIDs) and lets prose-shaped names alone.
const tokenPattern =
  /\b((?:pv|sk|pk|rk|whsec|xox[baprs]|gh[pousr])_[A-Za-z0-9_=-]{8,}|(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,})\b/g;

// Keys whose values are file paths. Redacting a path does not protect anything
// — discovery never reads a sensitive path in the first place — and it destroys
// the one thing a consumer needs to reopen the file.
const pathValuedKeys = new Set([
  "approvalPath",
  "file",
  "files",
  "location",
  "path",
  "repositoryPath",
]);

// Workspace, Funnel and version IDs aren't secrets, and a saved report is
// compared by them. Only a real UUID is kept; anything else is redacted.
const idValuedKeys = new Set(["funnel_id", "funnel_version_id", "workspace_id"]);
// Step and action keys are matched the same way, and Studio makes long ones.
const journeyKeys = new Set(["action_key", "step_key"]);
const journeyKeyPattern = /^(?!(?:pv|sk|pk|rk|whsec|xox[baprs]|gh[pousr])_)[a-z][a-z0-9_-]{0,127}$/;
// A site's own address, or a link that opens a workspace after signing in.
const addressKeys = new Set(["address", "link", "studio_url"]);
const addressPattern = /^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:\/api\/workspaces\/open\?next=%2Fapp%2F[^&\s]+&workspace=[0-9a-f-]{36})?$/i;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Flags that never take a value, so `--json setup` keeps `setup` as a word.
const booleanFlags = new Set(["json", "help", "version", "no-browser", "no-mcp", "non-interactive", "resume", "send", "dry-run", "yes", "force", "coverage", "approve", "remove", "print-workflow"]);

function parseArgs(argv: string[]): ParsedArgs {
  const args: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith("--")) {
      args.push(value);
      continue;
    }

    const [rawName, inlineValue] = value.slice(2).split(/=(.*)/s, 2);
    const next = argv[index + 1];
    if (inlineValue === undefined && booleanFlags.has(rawName)) {
      flags[rawName] = true;
    } else if (inlineValue !== undefined) {
      flags[rawName] = inlineValue;
    } else if (next && !next.startsWith("--")) {
      flags[rawName] = next;
      index += 1;
    } else {
      flags[rawName] = true;
    }
  }

  return { args, flags };
}

function flagString(flags: ParsedArgs["flags"], name: string) {
  const value = flags[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function hasFlag(flags: ParsedArgs["flags"], name: string) {
  return flags[name] === true;
}

function jsonMode(flags: ParsedArgs["flags"]) {
  return hasFlag(flags, "json");
}

function redactOutput(value: string) {
  return value.replace(tokenPattern, (candidate) =>
    /^[A-Z0-9_]+$/.test(candidate) ? candidate : "[redacted-token]",
  );
}

function result(exitCode: number, stdout = "", stderr = ""): SaaSFunnelsCliResult {
  return {
    exitCode,
    stderr: redactOutput(stderr),
    stdout: redactOutput(stdout),
  };
}

/**
 * Redacts string leaves of a structured payload, leaving path-valued keys
 * intact. Redacting the serialized JSON instead corrupts the data: a mangled
 * path still parses, so the consumer gets a plausible file name that does not
 * exist rather than an error it can act on.
 */
function redactStructured(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    return key && (pathValuedKeys.has(key) || (addressKeys.has(key) && addressPattern.test(value)) || (idValuedKeys.has(key) && uuidPattern.test(value)) || (journeyKeys.has(key) && (uuidPattern.test(value) || journeyKeyPattern.test(value))))
      ? value
      : redactOutput(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactStructured(item, key));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [
        name,
        redactStructured(item, name),
      ]),
    );
  }
  return value;
}

function jsonResult(exitCode: number, data: unknown) {
  // Already redacted structurally, so the serialized form must not be redacted
  // again — that is what mangled the paths.
  return {
    exitCode,
    stderr: "",
    stdout: `${JSON.stringify(redactStructured(data), null, 2)}\n`,
  };
}

function usage() {
  return `${SAASFUNNELS_PRODUCT_NAME} CLI

Usage:
  ${SAASFUNNELS_CLI_NAME} login [--no-browser] [--save-env .env.local] [--json]
  ${SAASFUNNELS_CLI_NAME} logout
  ${SAASFUNNELS_CLI_NAME} whoami [--json]
  ${SAASFUNNELS_CLI_NAME} setup [--resume] [--env-file <path>]
  ${SAASFUNNELS_CLI_NAME} setup run [--resume] [--send] [--non-interactive]
  ${SAASFUNNELS_CLI_NAME} init [--api-base-url <url>] [--force]
  ${SAASFUNNELS_CLI_NAME} agent install --target codex|claude-code|cursor|markdown [--endpoint <url>] [--no-mcp]
  ${SAASFUNNELS_CLI_NAME} events validate <file> [--source direct|posthog|segment] [--json]
  ${SAASFUNNELS_CLI_NAME} events validate --sequence <file> [--json]
  ${SAASFUNNELS_CLI_NAME} events sample [--source direct|posthog|segment] [--json]
  ${SAASFUNNELS_CLI_NAME} events sample --sequence [--json]
  ${SAASFUNNELS_CLI_NAME} events discover --action <name> [--json]
  ${SAASFUNNELS_CLI_NAME} events send-test [--file <file>] [--json]
  ${SAASFUNNELS_CLI_NAME} features setup [--root <paths>] [--exclude <paths>] [--accept <ids|all>] [--reject <ids>] [--map <id=key>] [--manifest-only] [--apply] [--json]
  ${SAASFUNNELS_CLI_NAME} features check --feature <key> --account-id <uuid> [--environment test] [--json]
  ${SAASFUNNELS_CLI_NAME} features handoff [--file <path>] --repository-revision <revision> --repository-key <key> [--discovery-roots <paths>] [--scan-role series|candidate] [--producer cli|github_action|github_app] [--send] [--json]
  ${SAASFUNNELS_CLI_NAME} plans discover [--root <paths>] [--exclude <paths>] [--apply] [--json]
  ${SAASFUNNELS_CLI_NAME} plans branches --plans <names> [--root <paths>] [--json]
  ${SAASFUNNELS_CLI_NAME} plans branches --plans <names> --repository-key <repo> --repository-revision <sha> --send
  ${SAASFUNNELS_CLI_NAME} plans handoff --repository-key <key> --repository-revision <rev> --integration-id <uuid> [--send] [--json]
  ${SAASFUNNELS_CLI_NAME} catalog discover [feature setup options]
  ${SAASFUNNELS_CLI_NAME} catalog validate [file] [--json]
  ${SAASFUNNELS_CLI_NAME} catalog sync [--source <paths>] [--keep-prices <plan keys>] [--free-plan <source=target:price_key>] [--dry-run] [--send] [--json]
  ${SAASFUNNELS_CLI_NAME} catalog diff [feature setup options]
  ${SAASFUNNELS_CLI_NAME} ci catalog-sync [--source <paths>] [--keep-prices <plan keys>] [--free-plan <source=target:price_key>] [--yes] [--force] [--dry-run] [--no-browser] [--non-interactive] [--json]
  ${SAASFUNNELS_CLI_NAME} ci measurement-check [--base <branch>] [--json] | --approve --action <name> [--used-by <names>] | --remove --action <name> | --print-workflow
  ${SAASFUNNELS_CLI_NAME} doctor [--events] [--mappings] [--destinations] [--signals] [--json]
  ${SAASFUNNELS_CLI_NAME} doctor --coverage --action <name> [--feature <key>] [--label <text>] [--workspace-id <id>] [--funnel-id <id> [--site <url>] [--environment test|production]] [--json]
  ${SAASFUNNELS_CLI_NAME} readiness [--json]
  ${SAASFUNNELS_CLI_NAME} verify [--event <file>] [--catalog <file>] [--live] [--json]
  ${SAASFUNNELS_CLI_NAME} funnels types <funnel_id> [--out <path> | --check <installed-types-path> [--json]]
  ${SAASFUNNELS_CLI_NAME} funnels verify <funnel_id> --environment test [--version-id <id>] [--expect <file>] [--since <saved.json>] [--workspace-id <id>] [--json]
  ${SAASFUNNELS_CLI_NAME} mcp serve [--enable-send-test-event]

Environment:
  SAASFUNNELS_API_KEY          developer:read key for doctor/readiness/live verify; overrides saasfunnels login
  SAASFUNNELS_INGEST_API_KEY   direct:write or events:write key for send-test
  SAASFUNNELS_FUNNELS_SERVER_KEY  Test server key for Feature decisions; never expose it to a browser
  SAASFUNNELS_API_BASE_URL     defaults to ${SAASFUNNELS_DEFAULT_API_BASE_URL}; override for localhost, previews, or rollback
`;
}

/* The lines of the full help for one command. Written once, so an option
   can't be in one and missing from the other. */
function usageFor(command: string) {
  const start = `  ${SAASFUNNELS_CLI_NAME} ${command}`;
  const lines = usage().split("\n").filter((line) => line === start || line.startsWith(`${start} `));
  return `Usage: ${lines.map((line) => line.trim()).join("\n       ")}\n`;
}

function flagList(flags: ParsedArgs["flags"], name: string) {
  return (flagString(flags, name) ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

function filesystem(options: SaaSFunnelsCliOptions): CliFileSystem {
  return (
    options.fs ?? {
      mkdir: async (path, mkdirOptions) => {
        await mkdir(path, mkdirOptions);
      },
      readFile,
      writeFile,
    }
  );
}

function cwd(options: SaaSFunnelsCliOptions) {
  return options.cwd ?? process.cwd();
}

function env(options: SaaSFunnelsCliOptions): CliEnv {
  return options.env ?? process.env;
}

/* Nobody is there to read a link or approve a change. */
function automated(options: SaaSFunnelsCliOptions) {
  const { CI, GITHUB_ACTIONS } = env(options);
  return [CI, GITHUB_ACTIONS].some((value) => value && value !== "false");
}

function envValue(options: SaaSFunnelsCliOptions, names: readonly string[]) {
  const values = env(options);
  for (const name of names) {
    const value = values[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function apiBaseUrl(options: SaaSFunnelsCliOptions, flags: ParsedArgs["flags"]) {
  const value =
    flagString(flags, "api-base-url") ??
    envValue(options, SAASFUNNELS_ENV.apiBaseUrl) ??
    SAASFUNNELS_DEFAULT_API_BASE_URL;
  return value.replace(/\/+$/, "");
}

function sourceFlag(flags: ParsedArgs["flags"]): DeveloperToolEventSource {
  const source = flagString(flags, "source") ?? "direct";
  if (sourceNames.has(source)) return source as DeveloperToolEventSource;
  throw new Error(
    `Unknown source "${source}". Use direct, posthog, or segment.`,
  );
}

async function readJsonFile(filePath: string, options: SaaSFunnelsCliOptions) {
  const raw = await filesystem(options).readFile(
    resolve(cwd(options), filePath),
    "utf8",
  );
  return JSON.parse(raw) as Record<string, unknown>;
}

async function commandInit(
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const fs = filesystem(options);
  const configPath = join(cwd(options), ".saasfunnels", "config.json");
  const config = {
    api_base_url: apiBaseUrl(options, flags),
    schema_version: cliSchemaVersion,
  };

  await fs.mkdir(dirname(configPath), { recursive: true });
  await fs.writeFile(
    configPath,
    `${JSON.stringify(config, null, 2)}\n`,
    "utf8",
  );

  if (jsonMode(flags)) {
    return jsonResult(0, {
      config_path: ".saasfunnels/config.json",
      ok: true,
      schema_version: cliSchemaVersion,
    });
  }

  return result(0, "Created .saasfunnels/config.json\n");
}

async function commandAgentInstall(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  if (args[0] !== "install")
    return result(
      2,
      "",
      usageFor("agent install"),
    );
  const target = flagString(flags, "target");
  if (!target || !targetNames.has(target))
    return result(
      2,
      "",
      "Missing --target codex|claude-code|cursor|markdown\n",
    );

  const endpoint =
    flagString(flags, "endpoint") ??
    `${apiBaseUrl(options, flags)}/api/events/ingest`;
  const artifacts = getDeveloperToolAgentHandoffArtifacts({ endpoint });
  const artifact = artifacts[target as keyof typeof artifacts];
  const targetPath =
    flagString(flags, "path") ?? saasFunnelsPublicText(artifact.target_path);
  const absoluteTarget = join(cwd(options), targetPath);
  const fs = filesystem(options);

  await fs.mkdir(dirname(absoluteTarget), { recursive: true });
  await fs.writeFile(
    absoluteTarget,
    saasFunnelsPublicText(artifact.file_contents),
    "utf8",
  );
  /* The Funnel playbooks (LEA-2263): a skill or rules file the agent reads
     when asked to add, change or improve a Funnel. */
  const playbook = funnelPlaybookFile(target as Parameters<typeof funnelPlaybookFile>[0]);
  const playbookTarget = join(cwd(options), playbook.path);
  await fs.mkdir(dirname(playbookTarget), { recursive: true });
  await fs.writeFile(playbookTarget, playbook.contents, "utf8");

  /* Connect the hosted MCP server too (LEA-2320), unless --no-mcp. */
  const mcp =
    target === "markdown" || hasFlag(flags, "no-mcp")
      ? null
      : await connectAgentMcp({
          cwd: cwd(options),
          fs,
          run: options.runCommand ?? defaultAgentCommandRunner,
          target: target as "claude-code" | "codex" | "cursor",
        });

  if (jsonMode(flags)) {
    return jsonResult(0, {
      mcp,
      ok: true,
      playbook_path: playbook.path,
      target,
      target_path: targetPath,
      version: artifact.version,
    });
  }

  return result(
    0,
    `Installed ${artifact.label} handoff at ${targetPath}\nInstalled Funnel playbooks at ${playbook.path}\n${mcp ? `${mcp.message}\n` : ""}`,
  );
}

async function commandEvents(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const action = args[0];
  if (action === "validate")
    return commandEventsValidate(args.slice(1), flags, options);
  if (action === "sample") return commandEventsSample(flags);
  if (action === "send-test")
    return commandEventsSendTest(args.slice(1), flags, options);
  if (action === "discover") return commandEventsDiscover(flags, options);
  return result(
    2,
    "",
    usageFor("events"),
  );
}

async function commandFeaturesSetup(
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const environment = flagString(flags, "environment") ?? "test";
  if (environment !== "test" && environment !== "production") {
    return result(2, "", "--environment must be test or production.\n");
  }
  const interactive =
    !jsonMode(flags) && !hasFlag(flags, "non-interactive")
      ? options.prompt
      : undefined;
  const setup = await runFeatureSetup({
    accept: flagList(flags, "accept"),
    accountId: flagString(flags, "account-id"),
    apiBaseUrl: apiBaseUrl(options, flags),
    apply: hasFlag(flags, "apply"),
    cwd: cwd(options),
    environment,
    exclude: flagList(flags, "exclude"),
    fetch: options.fetch,
    include: flagList(flags, "root"),
    manifestOnly: hasFlag(flags, "manifest-only"),
    mappings: parseFeatureMappings(flagList(flags, "map")),
    prompt: interactive,
    reject: flagList(flags, "reject"),
    serverKey: envValue(options, SAASFUNNELS_ENV.funnelsServerKey),
  });
  if (jsonMode(flags)) return jsonResult(setup.ok ? 0 : 1, setup);
  return result(setup.ok ? 0 : 1, `${featureSetupSummary(setup)}\n`);
}

async function commandFeatures(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  if (args[0] === "setup") return commandFeaturesSetup(flags, options);
  if (args[0] === "check") {
    const environment = flagString(flags, "environment") ?? "test";
    const featureKey = flagString(flags, "feature");
    const accountId = flagString(flags, "account-id");
    if (environment !== "test")
      return result(
        2,
        "",
        "Feature diagnostics are Test-only. Promote separately after verification.\n",
      );
    if (!featureKey || !isFeatureKey(featureKey))
      return result(2, "", "Provide a valid --feature key.\n");
    if (
      !accountId ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        accountId,
      )
    )
      return result(
        2,
        "",
        "Provide the UUID of a Test account with --account-id.\n",
      );
    const serverKey = envValue(options, SAASFUNNELS_ENV.funnelsServerKey);
    if (!serverKey)
      return result(
        2,
        "",
        "Set SAASFUNNELS_FUNNELS_SERVER_KEY to a Test server key with funnels:entitlements:check scope.\n",
      );
    const checked = await runFeatureRuntimeCheck({
      accountId,
      apiBaseUrl: apiBaseUrl(options, flags),
      featureKey,
      fetch: options.fetch,
      serverKey,
    });
    if (jsonMode(flags))
      return jsonResult(checked.state === "passed" ? 0 : 1, checked);
    if (checked.state !== "passed" || !checked.decision)
      return result(1, "", `${checked.reason ?? "Test decision failed."}\n`);
    return result(
      0,
      [
        `Test decision: ${checked.decision.allowed ? "allowed" : "denied"}`,
        `Feature: ${featureKey}`,
        `Reason: ${checked.decision.reasonCode}`,
        `Source: ${checked.decision.source}`,
      ].join("\n") + "\n",
    );
  }
  if (args[0] === "handoff") {
    const path = flagString(flags, "file") ?? ".saasfunnels/catalog.yaml";
    const gitValue = async (...args: string[]) => {
      try { return (await promisify(execFile)("git", args, { cwd: cwd(options), timeout: 5000, maxBuffer: 8192 })).stdout.trim(); }
      catch { return ""; }
    };
    const repositoryRevision = flagString(flags, "repository-revision") ?? await gitValue("rev-parse", "HEAD");
    if (!repositoryRevision) {
      return result(
        2,
        "",
        "Missing --repository-revision for the structured Feature handoff.\n",
      );
    }
    // The repository and its discovery roots identify the drift lineage, so a
    // scan of one repository can never become the baseline for another.
    let repositoryKey = flagString(flags, "repository-key");
    if (!repositoryKey) {
      const remote = await gitValue("remote", "get-url", "origin");
      if (remote) { try { repositoryKey = safeRepositoryKey(remote); } catch {} }
    }
    if (!repositoryKey) {
      return result(
        2,
        "",
        "Missing --repository-key for the structured Feature handoff.\n",
      );
    }
    // A pull request reports a candidate scan: compared against the series head
    // for the check summary, never appended to the lineage.
    const scanRole = flagString(flags, "scan-role") ?? "series";
    if (scanRole !== "series" && scanRole !== "candidate") {
      return result(2, "", "Use --scan-role series or --scan-role candidate.\n");
    }
    // Attribution is what lets two producers scanning one commit collapse into a
    // single manifest credited to both, so a wrapper must be able to name itself.
    const producer = flagString(flags, "producer") ?? "cli";
    if (
      producer !== "cli" &&
      producer !== "github_action" &&
      producer !== "github_app"
    ) {
      return result(
        2,
        "",
        "Use --producer cli, --producer github_action, or --producer github_app.\n",
      );
    }
    const discoveryRoots = (flagString(flags, "discovery-roots") ?? "")
      .split(",")
      .map((root) => root.trim())
      .filter(Boolean);
    let source: string;
    try { source = await filesystem(options).readFile(resolve(cwd(options), path), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const key = envValue(options, SAASFUNNELS_ENV.apiKey);
      if (key && !flagString(flags, "file")) {
        const query = new URLSearchParams({ repositoryKey, repositoryRevision, environment: flagString(flags, "environment") ?? "production", ...(flagString(flags, "discovery-roots") ? { discoveryRoots: JSON.stringify([...discoveryRoots].sort()) } : {}) });
        try {
          const response = await (options.fetch ?? fetch)(`${apiBaseUrl(options, flags)}/api/developer-tools/features/instrumentation?${query}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
          if (response.ok) {
            const evidence = await response.json() as { reused?: boolean; currentRevision?: boolean; manifestFingerprint?: string; validatedAt?: string };
            if (evidence.reused === true) return jsonMode(flags) ? jsonResult(0, { reused: true, currentRevision: evidence.currentRevision === true, manifestFingerprint: evidence.manifestFingerprint, validatedAt: evidence.validatedAt }) : result(0,
              `Reused the existing workspace Feature evidence. No catalog was uploaded.${evidence.currentRevision ? "" : " This is the previous scan, not verification of this checkout; Setup shows any remaining review."} Open Setup to continue.\n`);
          } else if (response.status !== 404) {
            return result(2, "", "Workspace Feature evidence could not be checked. Open Setup to check the connection and resume; your existing catalog has not changed.\n");
          }
        } catch {
          return result(2, "", "Workspace Feature evidence could not be checked. Open Setup to check the connection and resume; your existing catalog has not changed.\n");
        }
      }
      return result(2, "", "No local discovery file was found. Open Setup to reuse your workspace catalog and finish any missing connection steps. Do not recreate the catalog.\n");
    }
    const validation = parseFeatureManifestSource(source);
    if (!validation.ok || !validation.manifest) {
      return jsonMode(flags)
        ? jsonResult(1, validation)
        : result(
            1,
            "",
            `Feature catalog validation failed:\n${validation.errors.map((error) => `- ${error}`).join("\n")}\n`,
          );
    }
    let sdkVersions: string[] = [];
    try {
      const packageSource = await filesystem(options).readFile(
        resolve(cwd(options), "package.json"),
        "utf8",
      );
      sdkVersions = featureSdkVersionsFromPackageJson(
        JSON.parse(packageSource),
      );
    } catch {
      // The readiness view will identify missing SDK evidence after handoff.
    }
    const handoff = buildFeatureInstrumentationHandoff({
      discoveryRoots,
      manifest: validation.manifest,
      producer,
      repositoryKey,
      repositoryRevision,
      scanRole,
      sdkVersions,
    });
    if (hasFlag(flags, "send")) {
      const key = envValue(options, SAASFUNNELS_ENV.apiKey);
      if (!key)
        return result(
          2,
          "",
          "Missing SAASFUNNELS_API_KEY with features:write scope for --send.\n",
        );
      // A candidate scan is compared against the series head and discarded, so
      // it must not reach the ingest endpoint, which only appends series scans.
      const endpoint =
        scanRole === "candidate"
          ? "/api/developer-tools/features/instrumentation/preview"
          : "/api/developer-tools/features/instrumentation";
      const response = await (options.fetch ?? fetch)(
        `${apiBaseUrl(options, flags)}${endpoint}`,
        {
          body: JSON.stringify(handoff),
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          method: "POST",
        },
      );
      const body = (await response.json()) as {
        data?: {
          drift?: FeatureDriftEntry[];
          rejectedBindings?: FeatureDriftRejection[];
        };
      };
      // The summary is built here rather than by the caller so a CI wrapper
      // needs nothing but Node built-ins to render it.
      const reported = response.ok
        ? {
            ...body,
            checkSummary: formatFeatureDriftCheckSummary({
              drift: body?.data?.drift ?? [],
              rejectedBindings: body?.data?.rejectedBindings ?? [],
            }),
          }
        : body;
      return jsonMode(flags)
        ? jsonResult(response.ok ? 0 : 1, reported)
        : response.ok
          ? result(
              0,
              "Feature instrumentation handoff accepted. Open the Features review link returned by SaaSFunnels.\n",
            )
          : result(1, "", "Feature instrumentation handoff was rejected.\n");
    }
    return jsonMode(flags)
      ? jsonResult(0, handoff)
      : jsonResult(0, handoff);
  }
  return result(
    2,
    "",
    usageFor("features"),
  );
}

/* Catalog sync (LEA-2383): pricing in code → a catalog draft. Reads the
   approved plan sources (or --source) with the static reader; only the
   resulting plan, price and Feature changes are sent, never file contents. */
async function commandCatalogSync(
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const json = jsonMode(flags);
  const sourceFlag = flagList(flags, "source");
  const files = sourceFlag.length ? sourceFlag : await readApprovedPlanSources(cwd(options));
  if (!files.length)
    return result(
      2,
      "",
      `No pricing files to read. Pass --source lib/pricing.ts, or run "${SAASFUNNELS_CLI_NAME} plans discover --apply" and commit ${planSourceApprovalPath}.\n`,
    );
  const key = envValue(options, SAASFUNNELS_ENV.apiKey);
  if (!key)
    return result(2, "", "Missing SAASFUNNELS_API_KEY. Run saasfunnels login, or set a key with developer:read (and funnels:author to save a draft).\n");
  let inputs: Awaited<ReturnType<typeof buildPlanMappingHandoff>>["inputs"];
  try {
    ({ inputs } = await buildPlanMappingHandoff({ cwd: cwd(options), files }));
  } catch (error) {
    return result(2, "", `${error instanceof Error ? error.message : "Pricing files couldn't be read."}\n`);
  }
  const base = apiBaseUrl(options, flags);
  const request = async (path: string, init?: RequestInit) => {
    const response = await (options.fetch ?? fetch)(`${base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${key}`, ...(init?.body ? { "content-type": "application/json" } : {}) },
    });
    const body = (await response.json().catch(() => ({}))) as { data?: Record<string, unknown>; error?: string; ok?: boolean } & Record<string, unknown>;
    return { body, ok: response.ok && body.ok !== false, status: response.status };
  };
  const read = await request("/api/developer-tools/catalog/drift");
  if (!read.ok || !read.body.data)
    return result(1, "", `The catalog couldn't be read: ${read.body.error ?? `HTTP ${read.status}`}\n`);
  const drift = read.body.data as unknown as CatalogDrift;
  let codePlans;
  try {
    const catalogPrices = catalogPricesFromDrift(drift);
    codePlans = inputs.flatMap((entry) => extractSetupPricing(entry.content, entry.kind, catalogPrices));
  } catch (error) {
    return result(
      1,
      "",
      `${error instanceof PricingExtractionError ? error.message : "Pricing couldn't be read."} Nothing was sent.\n`,
    );
  }
  let plan;
  try {
    plan = buildCatalogSyncPlan(codePlans, drift, {
      keepPrices: flagList(flags, "keep-prices"), freePlans: freePlanFlags(flags),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Review the free plan mapping.";
    return json ? jsonResult(2, { ok: false, error: message, saved: false }) : result(2, "", message + " Nothing was saved.\n");
  }
  const summary = [
    plan.lines.length ? `Changes from ${files.join(", ")}:\n${plan.lines.map((line) => `  ${line}`).join("\n")}` : "Catalog matches your pricing code.",
    plan.notes.length ? `\nNot changed:\n${plan.notes.map((note) => `  ${note}`).join("\n")}` : "",
  ].join("\n");
  const report = (saved: boolean, extra: Record<string, unknown> = {}, text = "") =>
    json
      ? jsonResult(0, { catalog_url: drift.catalog_url, changes: plan.changes, lines: plan.lines, notes: plan.notes, ok: true, saved, ...extra })
      : result(0, `${summary}\n${text}`);
  if (!plan.changes.length) return report(false);
  if (hasFlag(flags, "dry-run")) return report(false, {}, "\nDry run: nothing was saved.\n");
  let approved = hasFlag(flags, "send");
  if (!approved && options.prompt && !json) {
    const answer = await options.prompt(`${summary}\n\nSave these changes as a catalog draft? Nothing is published. [y/N] `);
    approved = /^y(?:es)?$/i.test(answer.trim());
    if (!approved) return result(2, "", "Nothing was saved.\n");
  }
  if (!approved) return report(false, {}, "\nAdd --send to save them as a catalog draft. Nothing is published.\n");
  const write = await request("/api/developer-tools/catalog/changes", {
    body: JSON.stringify({ changes: plan.changes }),
    method: "POST",
  });
  if (!write.ok) {
    const blockers = Array.isArray(write.body.blockers)
      ? (write.body.blockers as Array<{ message?: string }>).map((blocker) => `  ${blocker.message}`).join("\n")
      : "";
    return json
      ? jsonResult(1, { error: write.body.error, blockers: write.body.blockers, ok: false })
      : result(1, "", `The catalog draft wasn't saved: ${write.body.error ?? `HTTP ${write.status}`}\n${blockers ? `${blockers}\n` : ""}`);
  }
  const saved = (write.body.data ?? {}) as { catalog_url?: string; changes?: string[] };
  return report(
    true,
    { draft_changes: saved.changes ?? [] },
    `\nCatalog draft waiting. Review and publish it in Catalog: ${saved.catalog_url ?? drift.catalog_url}\n`,
  );
}

function freePlanFlags(flags: ParsedArgs["flags"]) {
  if (flags["free-plan"] === undefined) return [];
  const mappings = (flagString(flags, "free-plan") ?? "").split(",").map(value => value.trim());
  mappings.forEach(parseFreePlan);
  return mappings;
}

/* Automatic catalog sync (LEA-2401): a GitHub workflow plus a catalog sync
   key saved as a GitHub secret, in one command. */
async function commandCi(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  if (args[0] === "measurement-check") return commandMeasurementCheck(flags, options);
  if (args[0] !== "catalog-sync")
    return result(2, "", usageFor("ci"));
  const json = jsonMode(flags);
  const base = apiBaseUrl(options, flags);
  const interactive = !json && !hasFlag(flags, "non-interactive");
  let freePlans;
  try {
    freePlans = freePlanFlags(flags);
  } catch (error) {
    return result(2, "", (error instanceof Error ? error.message : "Review --free-plan.") + "\n");
  }
  const outcome = await setUpCiCatalogSync({
    apiBaseUrl: base,
    apiBaseUrlInWorkflow: base === SAASFUNNELS_DEFAULT_API_BASE_URL ? undefined : base,
    cliVersion: SAASFUNNELS_CLI_VERSION,
    cwd: cwd(options),
    dryRun: hasFlag(flags, "dry-run"),
    env: env(options),
    fetch: options.fetch,
    force: hasFlag(flags, "force"),
    fs: filesystem(options),
    freePlans,
    json,
    keepPrices: flagList(flags, "keep-prices"),
    noBrowser: hasFlag(flags, "no-browser"),
    openBrowser: options.openBrowser,
    progress: options.progress,
    prompt: interactive ? options.prompt : undefined,
    run: options.runCommand ?? defaultAgentCommandRunner,
    sleep: options.sleep,
    sources: flagList(flags, "source"),
    yes: hasFlag(flags, "yes"),
  });
  /* The printed workflow pins actions by commit hash, which the token
     redaction would mangle; it holds no key (the key never reaches output). */
  return hasFlag(flags, "dry-run") ? outcome : result(outcome.exitCode, outcome.stdout, outcome.stderr);
}

/* Whether a code change may stop events the team relies on (LEA-3005). It
   advises: findings exit 0, and only a check that couldn't run exits 2. */
async function commandMeasurementCheck(flags: ParsedArgs["flags"], options: SaaSFunnelsCliOptions) {
  const stop = (message: string) =>
    jsonMode(flags) ? jsonResult(2, { error: message, ok: false }) : result(2, "", `${message}\n`);
  /* Not through result(): redaction would mangle the pinned action commits. */
  if (hasFlag(flags, "print-workflow"))
    return { exitCode: 0, stderr: "", stdout: measurementCheckWorkflow(SAASFUNNELS_CLI_VERSION) };
  const input = { cwd: cwd(options), fs: filesystem(options), run: options.runCommand ?? defaultAgentCommandRunner };
  const approve = hasFlag(flags, "approve");
  const remove = hasFlag(flags, "remove");
  try {
    if (approve || remove) {
      if (approve && remove) return stop("Use --approve or --remove, not both.");
      if (automated(options))
        return stop("Approve events on your own computer and commit the file. An automated run never changes the list.");
      const action = flagString(flags, "action");
      if (!action || action.length > 80 || !actionPattern.test(action)) return stop("Add --action with the customer action, such as --action report.export.");
      const saved = await approveMeasurement({ ...input, action, remove, usedBy: flagList(flags, "used-by") });
      if (jsonMode(flags)) return jsonResult(0, saved);
      return result(0, [
        remove ? `Removed ${action} from ${saved.path}.` : `Saved the events for ${action} in ${saved.path}:`,
        ...saved.events.map((event) => `- ${event.step}: ${event.event_name}`),
        "Commit the file. Later changes are compared with it.",
        "",
      ].join("\n"));
    }
    if (flags.base === true) return stop("--base needs a branch, such as origin/main.");
    const base = flagString(flags, "base");
    const check = await checkMeasurement({ ...input, base });
    if (check.verdict === "nothing_approved" && !base)
      return stop("No approved events yet. Run ci measurement-check --approve --action report.export, then commit the file.");
    if (jsonMode(flags)) return jsonResult(0, check);
    const warnings = check.changes.filter((item) => item.warning);
    const list = (items: typeof check.changes) => items.flatMap((item) => [
      `- ${item.event_name} (${item.action}, ${item.step}): ${item.detail} ${item.files.join(", ")}`,
      ...(item.used_by.length ? [`  Used by: ${item.used_by.join(", ")}`] : []),
    ]);
    const unclear = check.changes.filter((item) => item.kind === "unclear");
    const moved = check.changes.filter((item) => item.kind === "moved");
    return result(0, [
      check.verdict === "nothing_approved" ? `There are no approved events on ${base} yet, so there's nothing to compare.`
        : check.verdict === "needs_a_look" ? `This change may stop ${warnings.length === 1 ? "an event" : `${warnings.length} events`} you rely on.`
        : check.verdict === "unclear" ? "Couldn't tell whether every approved event is still sent."
        : `Every approved event is still in the code: ${check.checked.join(", ") || "none on the list"}.`,
      ...list(warnings),
      ...(unclear.length ? ["", "Check by hand:", ...list(unclear)] : []),
      ...(moved.length ? ["", "Moved, nothing to do:", ...list(moved)] : []),
      ...(check.list_edited ? ["", `This change also edits ${MEASUREMENT_LIST_PATH}. It was compared with the list on ${base}. Review the edit: merging it approves it.`] : []),
      ...(warnings.length ? ["", "If this is a mistake, put the event back. If you meant it, approve the new events on your computer and commit the file. Use --remove instead when customers can no longer do this:",
        ...[...new Set(warnings.map((item) => item.action))].map((action) => `  npx saasfunnels ci measurement-check --approve --action ${action}`)] : []),
      "",
    ].join("\n"));
  } catch (error) {
    if (error instanceof MeasurementListError) return stop(error.message);
    const message = error instanceof Error ? error.message : "";
    return stop(/^(?:Feature discovery needs|Unsupported source)/.test(message) ? message : "Couldn't read this app's code. Run this inside its Git repository.");
  }
}

async function commandCatalog(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const action = args[0];
  if (action === "discover") return commandFeaturesSetup(flags, options);
  if (action === "sync") return commandCatalogSync(flags, options);
  if (action === "diff") {
    const diffFlags = { ...flags };
    if (!flagString(diffFlags, "accept")) diffFlags.accept = "all";
    delete diffFlags.apply;
    return commandFeaturesSetup(diffFlags, options);
  }
  if (action === "validate") {
    const path = args[1] ?? ".saasfunnels/catalog.yaml";
    const source = await filesystem(options).readFile(
      resolve(cwd(options), path),
      "utf8",
    );
    const validation = parseFeatureManifestSource(source);
    if (jsonMode(flags)) return jsonResult(validation.ok ? 0 : 1, validation);
    return validation.ok
      ? result(0, `OK: ${path} is a valid Feature catalog manifest.\n`)
      : result(
          1,
          `Feature catalog validation failed:\n${validation.errors.map((error) => `- ${error}`).join("\n")}\n`,
        );
  }
  return result(
    2,
    "",
    usageFor("catalog"),
  );
}

async function commandEventsValidate(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  if ("sequence" in flags) return commandEventSequence(args, flags, options);
  const filePath = args[0];
  if (!filePath)
    return result(
      2,
      "",
      usageFor("events validate"),
    );

  const source = sourceFlag(flags);
  const payload = await readJsonFile(filePath, options);
  const validation = validateDeveloperToolEventPayload({ payload, source });
  const exitCode = validation.errors.length > 0 ? 1 : 0;

  if (jsonMode(flags)) return jsonResult(exitCode, validation);

  const issueLines = [...validation.errors, ...validation.warnings].map(
    (issue) =>
      `- ${issue.code}${issue.path ? ` (${issue.path})` : ""}: ${issue.message}`,
  );
  const header = validation.ok
    ? `OK: ${source} event payload is valid.`
    : `Validation failed for ${source} event payload.`;
  return result(
    exitCode,
    `${header}\n${issueLines.length ? `${issueLines.join("\n")}\n` : ""}`,
  );
}

/* Several events for one action, checked on this computer (LEA-2999). */
async function commandEventSequence(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const path = flagString(flags, "sequence");
  if (!path || args.length)
    return result(2, "", usageFor("events validate"));
  let report: ReturnType<typeof checkEventSequence>;
  try {
    report = checkEventSequence(await readJsonFile(path, options));
  } catch (error) {
    const message = error instanceof SequenceFileError ? error.message : `Couldn't read ${path} as JSON.`;
    return jsonMode(flags) ? jsonResult(2, { error: message, ok: false }) : result(2, "", `${message}\n`);
  }
  if (jsonMode(flags)) return jsonResult(report.ok ? 0 : 1, report);
  return result(report.ok ? 0 : 1, checkText(
    report.ok ? `OK: ${report.events.length} events checked.` : "This sequence needs fixing.",
    report.results,
    report.issues.map((issue) => `${issue.event_index === undefined ? "" : `Event ${issue.event_index + 1}: `}${issue.message}`),
    report.next_check,
  ));
}

function checkText(header: string, results: Record<string, { detail: string; state: string }>, notes: string[], next: string) {
  const words = (value: string) => value.replace(/_/g, " ");
  return [
    header,
    ...Object.entries(results).map(([name, check]) => `- ${words(name)}: ${words(check.state)}. ${check.detail}`),
    ...(notes.length ? ["", ...notes.map((note) => `- ${note}`)] : []),
    "",
    `Next: ${next}`,
    "",
  ].join("\n");
}

function commandEventsSample(flags: ParsedArgs["flags"]) {
  if ("sequence" in flags) {
    const sample = { action: "report.export", expect: { recovered: 1, total: 1 }, events: exampleExportEvents() };
    return result(0, `${JSON.stringify(sample, null, 2)}\n`);
  }
  const source = sourceFlag(flags);
  const contract = getDeveloperToolSourceContract(source);

  if (jsonMode(flags)) return jsonResult(0, contract);

  return result(
    0,
    [
      `${contract.name} sample`,
      `Endpoint: ${contract.endpoint}`,
      `Scope: ${contract.scope}`,
      "Auth: Authorization: Bearer <SAASFUNNELS_INGEST_KEY>",
      "",
      JSON.stringify(contract.sample_payload, null, 2),
      "",
    ].join("\n"),
  );
}

async function commandEventsSendTest(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const key =
    envValue(options, SAASFUNNELS_ENV.ingestApiKey) ??
    flagString(flags, "api-key");
  if (!key)
    return result(2, "", "Missing SAASFUNNELS_INGEST_API_KEY for send-test.\n");

  const filePath = flagString(flags, "file") ?? args[0];
  const payload = filePath
    ? await readJsonFile(filePath, options)
    : getDeveloperToolSourceContract("direct").sample_payload;
  const fetchImpl = options.fetch ?? fetch;
  const response = await fetchImpl(
    `${apiBaseUrl(options, flags)}/api/events/ingest`,
    {
      body: JSON.stringify(payload),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    },
  );
  const body = (await response.json()) as {
    data?: Record<string, unknown>;
    error?: string;
    ok?: boolean;
  };
  const data = body.data ?? {};
  const exitCode =
    response.ok && body.ok !== false && !data.rejected_reason ? 0 : 1;

  if (jsonMode(flags)) return jsonResult(exitCode, body);

  if (!response.ok || body.ok === false)
    return result(exitCode, "", `${body.error ?? `HTTP ${response.status}`}\n`);
  return result(
    exitCode,
    [
      data.rejected_reason
        ? "Test event was received but rejected."
        : "Test event sent.",
      `persisted: ${String(data.persisted ?? false)}`,
      `duplicate: ${String(data.duplicate ?? false)}`,
      `workflow_enqueued: ${String(data.workflow_enqueued ?? false)}`,
      data.rejected_reason
        ? `rejected_reason: ${String(data.rejected_reason)}`
        : undefined,
      "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

/* Reads only. A body is for a read whose question shouldn't sit in a URL. */
async function developerGet(
  path: string,
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
  question?: unknown,
) {
  const key =
    envValue(options, SAASFUNNELS_ENV.apiKey) ??
    flagString(flags, "api-key") ??
    (await readStoredCredential(env(options), apiBaseUrl(options, flags)))?.api_key;
  if (!key)
    throw new Error(
      "Missing SAASFUNNELS_API_KEY for live developer diagnostics. Run saasfunnels login to sign in.",
    );

  const response = await (options.fetch ?? fetch)(
    `${apiBaseUrl(options, flags)}${path}`,
    {
      headers: {
        authorization: `Bearer ${key}`,
        ...(question === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(question === undefined ? { method: "GET" } : { body: JSON.stringify(question), method: "POST" }),
    },
  );
  const body = await response.json();
  if (!response.ok) {
    const message =
      typeof body === "object" && body && "error" in body
        ? String((body as { error?: unknown }).error)
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body as { data?: Record<string, unknown>; ok?: boolean };
}

/* What a published version really recorded in Test (LEA-2999). */
async function commandFunnelVerify(
  funnelId: string | undefined,
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const stop = (message: string) =>
    jsonMode(flags) ? jsonResult(2, { error: message, ok: false }) : result(2, "", `${message}\n`);
  if (!funnelId || !uuidPattern.test(funnelId)) return stop("Pass a Funnel ID. Copy it from the Funnel's Studio link.");
  if (flagString(flags, "environment") !== "test") return stop("Add --environment test. This check reads Test only.");
  const versionId = flagString(flags, "version-id");
  if ("version-id" in flags && (!versionId || !uuidPattern.test(versionId))) return stop("--version-id needs a published version's ID.");
  const file = async (name: string) => {
    if (!(name in flags)) return undefined;
    const path = flagString(flags, name);
    if (!path) throw new TestJourneyError(`--${name} needs a file.`);
    return readJsonFile(path, options).catch(() => {
      throw new TestJourneyError(`Couldn't read ${path} as JSON.`);
    });
  };
  try {
    const expected = await file("expect");
    const expect = expected === undefined ? undefined : readExpectation(expected);
    const since = await file("since");
    const workspace = await developerGet("/api/developer-tools/workspace", flags, options);
    const workspaceId = workspace.data?.workspace_id;
    if (typeof workspaceId !== "string" || !workspaceId) return stop("SaaSFunnels didn't confirm the workspace for this key.");
    const wanted = flagString(flags, "workspace-id");
    if (wanted && wanted !== workspaceId) return stop("This key belongs to another workspace.");
    const query = new URLSearchParams({ environment: "test", ...(versionId ? { funnel_version_id: versionId } : {}) });
    const body = await developerGet(`/api/developer-tools/funnels/${funnelId}/test-journey?${query}`, flags, options);
    const report = buildTestJourney({ body, expect, funnelId, now: new Date(), since, versionId, workspaceId });
    const code = report.ok ? 0 : 1;
    if (jsonMode(flags)) return jsonResult(code, report);
    const release = report.release ? `version ${report.release.version_number}` : "no published version";
    return result(code, checkText(
      `${report.funnel.name ?? "Funnel"}, ${release}, Test: ${report.ok ? "OK" : "not confirmed"}`,
      report.results,
      [
        ...(report.newer_release ? [`Version ${report.newer_release} is newer than the one you checked.`] : []),
        ...(report.expected?.differences ?? []),
      ],
      report.next_check,
    ));
  } catch (error) {
    return stop(error instanceof Error ? error.message : "The Test check couldn't run.");
  }
}

/* Types for a Funnel the app draws itself (LEA-2328). */
async function commandFunnels(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const [subcommand, funnelId] = args;
  if (subcommand === "verify") return commandFunnelVerify(funnelId, flags, options);
  const check = flagString(flags, "check");
  if (subcommand !== "types" || !funnelId || ("check" in flags && (!check || "out" in flags)))
    return result(1, "", usageFor("funnels"));
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(funnelId))
    return result(1, "", "That isn't a Funnel ID. Copy it from the Funnel's Studio link.\n");
  const body = await developerGet(`/api/developer-tools/funnels/${funnelId}/definition`, flags, options);
  const payload = (body.data && typeof body.data === "object" ? body.data : body) as Record<string, unknown>;
  if (check) {
    const saved = await filesystem(options).readFile(resolve(cwd(options), check), "utf8").catch(() => "");
    const report = checkFunnelBinding(payload.definition, funnelId, saved);
    const code = report.status === "unchanged" ? 0 : report.status === "changed" ? 1 : 2;
    if (jsonMode(flags)) return jsonResult(code, report);
    const lines = report.changes.map(({ binding, patch, expected }) =>
      `${patch} ${binding}${expected ? " (" + expected + ")" : ""}`);
    return result(code, [report.message, ...lines, ""].join("\n"));
  }
  const source = funnelTypesSource(payload.definition, funnelId);
  const out = flagString(flags, "out");
  if (!out) return result(0, source);
  const target = resolve(cwd(options), out);
  const fs = filesystem(options);
  await fs.mkdir(dirname(target), { recursive: true });
  await fs.writeFile(target, source, "utf8");
  return result(0, `Wrote ${out}\n`);
}

const placeText = ({ file, line }: { file: string; line: number }) => `${file}:${line}`;
const plain = (value: string) => value.replace(/_/g, " ");

function changeText(change: MeasurementScan["change"]) {
  if (!change) return [];
  return [
    "",
    `Add ${change.event_name} at ${placeText(change.location)}.`,
    `- When: ${change.trigger}`,
    `- Properties: ${change.properties.join(", ")}`,
    `- event_id: ${change.event_id}`,
    ...(change.send_with ? [`- Send it with ${change.send_with.symbol} in ${change.send_with.file}`] : []),
  ];
}

/* Runs a local scan, or says why it couldn't. */
async function scanAction(flags: ParsedArgs["flags"], options: SaaSFunnelsCliOptions) {
  const action = flagString(flags, "action");
  if (!action || !actionPattern.test(action) || action.length > 80)
    return { error: "Add --action with a stable name for what the customer does, such as --action report.export." };
  try {
    return { scan: await discoverMeasurement({ action, cwd: cwd(options) }) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return { error: /^(?:Feature discovery needs|Unsupported source)/.test(message) ? message : "Couldn't read this app's code. Run this inside its Git repository." };
  }
}

/* What the code already records for one action (LEA-3004). Stays local. */
async function commandEventsDiscover(flags: ParsedArgs["flags"], options: SaaSFunnelsCliOptions) {
  const { error, scan } = await scanAction(flags, options);
  if (!scan) return jsonMode(flags) ? jsonResult(2, { error, ok: false }) : result(2, "", `${error}\n`);
  const code = measurementExitCode(scan.verdict);
  if (jsonMode(flags)) return jsonResult(code, scan);
  return result(code, [
    `${scan.action}: ${scan.verdict === "covered" ? "every step found in the code" : scan.verdict === "missing" ? "something is missing" : "couldn't tell"}`,
    ...Object.entries(scan.steps).map(([step, state]) => {
      const found = scan.events.filter((event) => event.step === step);
      return `- ${step}: ${found.length ? found.map((event) => `${event.event_name} (${placeText(event)}${event.sent_from === "browser" ? ", browser only" : ""})`).join(", ") : plain(state)}`;
    }),
    ...scan.unknown.map((item) => `- Unknown: ${item.detail}${item.files.length ? ` ${item.files.join(", ")}` : ""}`),
    ...changeText(scan.change),
    "",
    `Next: ${scan.next_check}`,
    "",
  ].join("\n"));
}

/* The Funnel, site and environment someone asked about (LEA-2997). */
function installationQuestion(flags: ParsedArgs["flags"]) {
  const environment = flagString(flags, "environment");
  if (!("funnel-id" in flags))
    return "site" in flags || "environment" in flags ? { error: "Add --funnel-id to check a site or an environment. Copy it from the Funnel's Studio link." } : {};
  const funnelId = flagString(flags, "funnel-id");
  if (!funnelId || !uuidPattern.test(funnelId)) return { error: "--funnel-id needs a Funnel ID. Copy it from the Funnel's Studio link." };
  const site = siteAddress(flagString(flags, "site") ?? "");
  if ("site" in flags && !site) return { error: "--site needs the site's full address, such as https://app.example.com." };
  if ("environment" in flags && environment !== "test" && environment !== "production") return { error: "--environment is test or production." };
  return { asked: { environment: environment as CheckEnvironment | undefined, funnelId: funnelId.toLowerCase(), site } };
}

/* Each line on its own, so a checked address or link isn't cut as a token. */
function installationText({ fix, funnel, shown, site, studio_url: studio }: InstallationCheck) {
  return [
    "",
    ...(site.address ? [`Site: ${site.address}`] : []),
    ...[
      `- Installed on the site: ${plain(site.state)}. ${site.detail}`,
      `- Funnel${funnel.name ? ` "${funnel.name}"` : ""}: ${plain(funnel.state)}. ${funnel.detail}`,
      ...shown.map((item) => `- Shown in ${environmentNames[item.environment]}: ${plain(item.state)}. ${item.detail}`),
      ...(fix ? ["", `Fix first: ${fix.detail}`] : []),
    ].map(redactOutput),
    ...(fix?.link ? [fix.link] : []),
    ...(studio ? ["", `Studio, for workspace members: ${studio}`] : []),
  ].join("\n");
}

/* The same scan, compared with what the workspace received. */
async function commandDoctorCoverage(flags: ParsedArgs["flags"], options: SaaSFunnelsCliOptions) {
  const stop = (message: string) =>
    jsonMode(flags) ? jsonResult(2, { error: message, ok: false }) : result(2, "", `${message}\n`);
  const { asked, error: unclear } = installationQuestion(flags);
  if (unclear) return stop(unclear);
  const { error, scan } = await scanAction(flags, options);
  if (!scan) return stop(error!);
  let check: ReturnType<typeof compareMeasurement>;
  try {
    const workspaceId = (await developerGet("/api/developer-tools/workspace", flags, options)).data?.workspace_id;
    if (typeof workspaceId !== "string" || !workspaceId) return stop("SaaSFunnels didn't confirm the workspace for this key.");
    const wanted = flagString(flags, "workspace-id");
    if (wanted && wanted !== workspaceId) return stop("This key belongs to another workspace.");
    const [body, site] = await Promise.all([
      developerGet("/api/developer-tools/measurement/coverage", flags, options, coverageRequest(scan, { featureKey: flagString(flags, "feature"), funnelId: asked?.funnelId, label: flagString(flags, "label") })),
      asked?.site
        ? developerGet("/api/developer-tools/setup/install-status", flags, options).catch(() => ({ data: undefined }))
        : { data: undefined },
    ]);
    const coverage = body.data?.coverage;
    check = compareMeasurement(scan, { coverage, workspaceId });
    if (asked) check = withInstallation(check, checkInstallation(asked, { apiBaseUrl: apiBaseUrl(options, flags), automated: automated(options), coverage, now: new Date(), site: site.data, workspaceId }));
  } catch (failure) {
    if (failure instanceof MeasurementCheckError) return stop(failure.message);
    /* Still useful without a key: what the code shows, and nothing more. */
    check = compareMeasurement(scan, { reason: failure instanceof Error ? failure.message : "The workspace couldn't be read." });
    if (asked) check = withInstallation(check, installationNotChecked(asked));
  }
  const code = measurementExitCode(check.verdict);
  if (jsonMode(flags)) return jsonResult(code, check);
  const events = [
    `${check.action}: ${check.verdict === "covered" ? "every step arrives" : check.verdict === "missing" ? "something needs fixing" : "couldn't confirm every step"}`,
    ...Object.entries(check.steps).map(([step, { detail, finding }]) => `- ${step}: ${plain(finding)}. ${detail}`),
    ...(check.workspace.reason ? [`- Workspace not checked: ${check.workspace.reason}`] : []),
    ...check.limitations.map((item) => `- ${item}`),
    ...(check.change?.kind === "add_event" ? changeText(check.change as MeasurementScan["change"]) : check.change ? ["", (check.change as { detail: string }).detail] : []),
  ].join("\n");
  const next = `\n\nNext: ${check.next_check}\n`;
  return { exitCode: code, stderr: "", stdout: `${redactOutput(events)}${check.installation ? `\n${installationText(check.installation)}` : ""}${redactOutput(next)}` };
}

async function commandDoctor(
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  if (hasFlag(flags, "coverage")) return commandDoctorCoverage(flags, options);
  const focused = ["events", "mappings", "destinations", "signals"].filter(
    (flag) => hasFlag(flags, flag),
  );
  const all = focused.length === 0;
  const checks: Array<[string, string]> = [
    ["workspace", "/api/developer-tools/workspace"],
    ...(all || focused.includes("destinations")
      ? [
          ["integrations", "/api/developer-tools/integrations/health"] as [
            string,
            string,
          ],
        ]
      : []),
    ...(all || focused.includes("events")
      ? [["events", "/api/developer-tools/events/health"] as [string, string]]
      : []),
    ...(all || focused.includes("mappings")
      ? [["mappings", "/api/developer-tools/mappings/gaps"] as [string, string]]
      : []),
    ...(all || focused.includes("signals")
      ? [["signals", "/api/developer-tools/signals/recent"] as [string, string]]
      : []),
  ];

  try {
    const entries = await Promise.all(
      checks.map(
        async ([name, path]) =>
          [name, await developerGet(path, flags, options)] as const,
      ),
    );
    const data = Object.fromEntries(entries);
    if (jsonMode(flags))
      return jsonResult(0, {
        ok: true,
        schema_version: cliSchemaVersion,
        checks: data,
      });
    return result(
      0,
      `${SAASFUNNELS_PRODUCT_NAME} doctor completed ${checks.length} checks.\n`,
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to run doctor.";
    return jsonMode(flags)
      ? jsonResult(2, {
          error: message,
          ok: false,
          schema_version: cliSchemaVersion,
        })
      : result(2, "", `${message}\n`);
  }
}

async function commandReadiness(
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  try {
    const response = await developerGet(
      "/api/developer-tools/signals/readiness",
      flags,
      options,
    );
    if (jsonMode(flags)) return jsonResult(0, response);

    const rows = Array.isArray(response.data?.readiness)
      ? (response.data.readiness as Array<Record<string, unknown>>)
      : [];
    const lines = rows.map(
      (row) => `- ${row.label}: ${row.status} (${row.next_action_label})`,
    );
    return result(0, `Signal readiness\n${lines.join("\n")}\n`);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to read readiness.";
    return jsonMode(flags)
      ? jsonResult(2, {
          error: message,
          ok: false,
          schema_version: cliSchemaVersion,
        })
      : result(2, "", `${message}\n`);
  }
}

type VerifyCheck = {
  details?: Record<string, unknown>;
  ok: boolean;
};

async function commandVerify(
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  const checks: Record<string, VerifyCheck> = {};
  const errors: Array<{ code: string; message: string }> = [];
  const warnings: Array<{ code: string; message: string }> = [];
  let configurationFailure = false;

  const contractResults = [...sourceNames].map((source) => {
    const contract = getDeveloperToolSourceContract(
      source as DeveloperToolEventSource,
    );
    const validation = validateDeveloperToolEventPayload({
      payload: contract.sample_payload,
      source: source as DeveloperToolEventSource,
    });
    return {
      error_count: validation.errors.length,
      ok: validation.errors.length === 0,
      source,
      warning_count: validation.warnings.length,
    };
  });
  checks.source_contracts = {
    details: { sources: contractResults },
    ok: contractResults.every((item) => item.ok),
  };
  if (!checks.source_contracts.ok) {
    errors.push({
      code: "source_contract_invalid",
      message: "One or more bundled source contracts failed validation.",
    });
  }

  const eventPath = flagString(flags, "event");
  if (eventPath) {
    const source = sourceFlag(flags);
    try {
      const payload = await readJsonFile(eventPath, options);
      const validation = validateDeveloperToolEventPayload({ payload, source });
      checks.event = {
        details: {
          error_codes: validation.errors.map((issue) => issue.code),
          source,
          warning_codes: validation.warnings.map((issue) => issue.code),
        },
        ok: validation.errors.length === 0,
      };
      for (const issue of validation.errors) {
        errors.push({ code: issue.code, message: issue.message });
      }
      for (const issue of validation.warnings) {
        warnings.push({ code: issue.code, message: issue.message });
      }
    } catch (error) {
      checks.event = { ok: false };
      errors.push({
        code: "event_file_unreadable",
        message:
          error instanceof Error ? error.message : "Unable to read event file.",
      });
    }
  }

  const catalogPath = flagString(flags, "catalog");
  if (catalogPath) {
    try {
      const source = await filesystem(options).readFile(
        resolve(cwd(options), catalogPath),
        "utf8",
      );
      const validation = parseFeatureManifestSource(source);
      checks.catalog = {
        details: { errors: validation.errors },
        ok: validation.ok,
      };
      for (const message of validation.errors) {
        errors.push({ code: "catalog_invalid", message });
      }
    } catch (error) {
      checks.catalog = { ok: false };
      errors.push({
        code: "catalog_file_unreadable",
        message:
          error instanceof Error
            ? error.message
            : "Unable to read catalog file.",
      });
    }
  }

  if (hasFlag(flags, "live")) {
    try {
      const [workspace, integrations, readiness] = await Promise.all([
        developerGet("/api/developer-tools/workspace", flags, options),
        developerGet(
          "/api/developer-tools/integrations/health",
          flags,
          options,
        ),
        developerGet("/api/developer-tools/signals/readiness", flags, options),
      ]);
      checks.live = {
        details: {
          integration_check_ok: integrations.ok !== false,
          readiness_rows: Array.isArray(readiness.data?.readiness)
            ? readiness.data.readiness.length
            : 0,
          workspace_check_ok: workspace.ok !== false,
        },
        ok:
          workspace.ok !== false &&
          integrations.ok !== false &&
          readiness.ok !== false,
      };
      if (!checks.live.ok) {
        errors.push({
          code: "live_check_failed",
          message: "One or more customer-safe live checks failed.",
        });
      }
    } catch (error) {
      checks.live = { ok: false };
      configurationFailure = true;
      errors.push({
        code: "live_check_unavailable",
        message:
          error instanceof Error
            ? error.message
            : "Unable to complete live checks.",
      });
    }
  } else {
    warnings.push({
      code: "live_checks_skipped",
      message:
        "Live checks were skipped. Add --live when a scoped key is available.",
    });
  }

  const ok = errors.length === 0;
  const output = {
    checks,
    errors,
    ok,
    schema_version: cliSchemaVersion,
    warnings,
  };
  const exitCode = ok ? 0 : configurationFailure ? 2 : 1;
  if (jsonMode(flags)) return jsonResult(exitCode, output);

  const lines = Object.entries(checks).map(
    ([name, check]) => `- ${name}: ${check.ok ? "passed" : "failed"}`,
  );
  return result(
    exitCode,
    `${SAASFUNNELS_PRODUCT_NAME} verify ${ok ? "passed" : "failed"}.\n${lines.join("\n")}\n`,
  );
}

async function commandMcp(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
) {
  if (args[0] === "serve") {
    if (hasFlag(flags, "help")) {
      return result(
        0,
        `Starts the ${SAASFUNNELS_PRODUCT_NAME} MCP server over stdio. Live reads use SAASFUNNELS_API_KEY; Funnel runtime Test challenges require --enable-funnel-tests; setup smoke sends require --enable-send-test-event and SAASFUNNELS_INGEST_API_KEY. It's read-only: to build Funnels, connect your agent to the hosted server at ${SAASFUNNELS_HOSTED_MCP_URL}.\n`,
      );
    }
    const cliEnv = env(options);
    await serveSaaSFunnelsMcp({
      allowFunnelTests:
        hasFlag(flags, "enable-funnel-tests") ||
        envValue(options, SAASFUNNELS_ENV.mcpEnableFunnelTests) === "true",
      /* Not in help or docs (LEA-2321): the local server is read-only for
         merchants. The flag still works for internal testing. */
      allowFunnelWrites:
        hasFlag(flags, "enable-funnel-writes") ||
        envValue(options, SAASFUNNELS_ENV.mcpEnableFunnelWrites) === "true",
      allowTestWrites:
        hasFlag(flags, "enable-send-test-event") ||
        envValue(options, SAASFUNNELS_ENV.mcpEnableSendTestEvent) === "true",
      env: {
        ...cliEnv,
        SAASFUNNELS_API_BASE_URL: apiBaseUrl(options, flags),
        SAASFUNNELS_API_KEY: envValue(options, SAASFUNNELS_ENV.apiKey),
        SAASFUNNELS_INGEST_API_KEY: envValue(
          options,
          SAASFUNNELS_ENV.ingestApiKey,
        ),
      },
      fetch: options.fetch ?? fetch,
    });
    return result(0);
  }
  return result(2, "", usageFor("mcp serve"));
}

async function commandPlans(
  args: string[],
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
): Promise<SaaSFunnelsCliResult> {
  if (args[0] === "branches") {
    // Plan names come from the synced Stripe catalog. Without them every string
    // literal looks like a plan, which is how `status === "active"` gets read
    // as pricing. No catalog, no answer — rather than a guess.
    const planValues = flagList(flags, "plans");
    if (!planValues.length)
      return result(
        2,
        "",
        "Missing --plans with the plan names from your Stripe catalog.\n",
      );
    const branches = await discoverPlanBranches({
      cwd: cwd(options),
      excludes: flagList(flags, "exclude"),
      planValues,
      roots: flagList(flags, "root").length ? flagList(flags, "root") : undefined,
    });
    const clusters = clusterPlanBranches(branches);
    if (flags.json) {
      return jsonResult(0, { branches, clusters });
    }
    if (!branches.length) {
      return result(
        0,
        "No plan branches found. This codebase may read entitlements rather than comparing plan names.\n",
        "",
      );
    }
    const lines = [
      `${branches.length} plan branch(es) in ${clusters.length} group(s):`,
      "",
    ];
    for (const cluster of clusters) {
      const polarity =
        cluster.polarity === "deny"
          ? "restricts"
          : cluster.polarity === "grant"
            ? "grants"
            : "unclear";
      lines.push(
        `  ${cluster.location} — ${cluster.planValues.join(", ")} (${cluster.shape}, ${polarity}, ${cluster.branches.length} site(s))`,
      );
    }
    lines.push("");
    lines.push("Each group is one place your product differs by plan. Naming what");
    lines.push("each one gates is a review step; nothing is guessed here.");

    if (!hasFlag(flags, "send")) {
      lines.push("");
      lines.push("Add --send to hand these to your workspace for review.");
      return result(0, `${lines.join("\n")}\n`, "");
    }

    const repositoryKey = flagString(flags, "repository-key");
    if (!repositoryKey)
      return result(2, "", "Missing --repository-key for the plan branch handoff.\n");
    const repositoryRevision = flagString(flags, "repository-revision");
    if (!repositoryRevision)
      return result(2, "", "Missing --repository-revision for the plan branch handoff.\n");
    const key = envValue(options, SAASFUNNELS_ENV.apiKey);
    if (!key)
      return result(2, "", "Missing SAASFUNNELS_API_KEY with features:write for --send.\n");

    // Only the facts: plan values, file:line, and the enclosing symbol. The
    // excerpt an assisted pass would need never leaves the machine on this path,
    // which is why it needs no approval file.
    const payload = {
      clusters: clusters.map((cluster) => ({
        branchCount: cluster.branches.length,
        branches: cluster.branches.map((branch) => ({
          line: branch.line,
          planValue: branch.planValue,
          polarity: branch.polarity,
          repositoryPath: branch.repositoryPath,
          shape: branch.shape,
          symbol: branch.symbol,
        })),
        location: cluster.location,
        planValues: cluster.planValues,
        polarity: cluster.polarity,
        shape: cluster.shape,
      })),
      environment: flagString(flags, "environment") ?? "test",
      planValues,
      producer: flagString(flags, "producer") ?? "cli",
      repositoryKey,
      repositoryRevision,
      schemaVersion: 1,
    };

    const response = await (options.fetch ?? fetch)(
      `${apiBaseUrl(options, flags)}/api/developer-tools/plans/branches`,
      {
        body: JSON.stringify(payload),
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        method: "POST",
      },
    );
    const body = (await response.json()) as {
      data?: { clusterCount?: number; retainedReviews?: number; reviewUrl?: string };
      error?: string;
    };
    if (!response.ok)
      return result(1, "", `${body.error ?? "The plan branch handoff failed."}\n`);
    if (jsonMode(flags)) return jsonResult(0, body.data ?? {});

    lines.push("");
    lines.push(`Sent ${body.data?.clusterCount ?? clusters.length} group(s) for review.`);
    if (body.data?.retainedReviews)
      lines.push(
        `${body.data.retainedReviews} already reviewed and left as answered.`,
      );
    if (body.data?.reviewUrl) lines.push(body.data.reviewUrl);
    return result(0, `${lines.join("\n")}\n`, "");
  }
  if (args[0] === "discover") {
    const candidates = await discoverPlanSourceCandidates({
      cwd: cwd(options),
      excludes: flagList(flags, "exclude"),
      roots: flagList(flags, "root").length ? flagList(flags, "root") : undefined,
    });
    if (!candidates.length) {
      return jsonMode(flags)
        ? jsonResult(0, { candidates: [], ok: true })
        : result(
            0,
            "No plan or pricing definition files found. Map plans to Features in SaaSFunnels instead.\n",
          );
    }
    // Discovery only proposes. Nothing is uploaded until the approved list is
    // written and committed, so a file cannot leave CI unreviewed.
    const approved = candidates.slice(0, maxPlanSourceFiles);
    if (hasFlag(flags, "apply")) {
      if (options.prompt) {
        const confirmation = await options.prompt(
          `Approve these files for upload to SaaSFunnels: ${approved
            .map((candidate) => candidate.path)
            .join(", ")}? [y/N] `,
        );
        if (!/^y(?:es)?\$/i.test(confirmation.trim())) {
          return result(2, "", "Plan source approval was cancelled.\n");
        }
      }
      await writeApprovedPlanSources(
        cwd(options),
        approved.map((candidate) => candidate.path),
      );
    }
    if (jsonMode(flags))
      return jsonResult(0, {
        approvalPath: planSourceApprovalPath,
        candidates,
        ok: true,
        written: hasFlag(flags, "apply"),
      });
    const confirmed = candidates.filter((candidate) => candidate.hasStripePriceId);
    const namedOnly = candidates.filter((candidate) => !candidate.hasStripePriceId);
    const lines: string[] = [];
    if (confirmed.length) {
      lines.push("Defines Stripe prices:");
      confirmed.forEach((candidate) =>
        lines.push(`  ${candidate.path} (${candidate.kind})`),
      );
    }
    if (namedOnly.length) {
      if (confirmed.length) lines.push("");
      lines.push(
        confirmed.length
          ? "Named like pricing configuration, no Stripe price found:"
          : "No file defines a Stripe price. These matched by name only:",
      );
      namedOnly.forEach((candidate) =>
        lines.push(`  ${candidate.path} (${candidate.kind})`),
      );
    }
    return result(
      0,
      `${lines.join("\n")}\n\n${
        hasFlag(flags, "apply")
          ? `Approved ${approved.length} file(s) in ${planSourceApprovalPath}. Review and commit it.`
          : `Re-run with --apply to record these in ${planSourceApprovalPath}.`
      }\n`,
    );
  }

  if (args[0] === "handoff") {
    const repositoryKey = flagString(flags, "repository-key");
    if (!repositoryKey)
      return result(2, "", "Missing --repository-key for the plan mapping handoff.\n");
    const repositoryRevision = flagString(flags, "repository-revision");
    if (!repositoryRevision)
      return result(
        2,
        "",
        "Missing --repository-revision for the plan mapping handoff.\n",
      );
    const integrationId = flagString(flags, "integration-id");
    if (!integrationId)
      return result(2, "", "Missing --integration-id for the plan mapping handoff.\n");

    const files = await readApprovedPlanSources(cwd(options));
    if (!files.length)
      return result(
        2,
        "",
        `No approved plan sources. Run "${SAASFUNNELS_CLI_NAME} plans discover --apply" and commit ${planSourceApprovalPath}.\n`,
      );

    const { inputs } = await buildPlanMappingHandoff({ cwd: cwd(options), files });
    const requestKey = planMappingRequestKey({ repositoryKey, repositoryRevision });

    if (!hasFlag(flags, "send")) {
      // Unlike the Feature manifest, this carries file contents, so the dry run
      // names every file rather than printing what would be uploaded.
      return jsonMode(flags)
        ? jsonResult(0, {
            files: inputs.map((entry) => entry.label),
            ok: true,
            requestKey,
          })
        : result(
            0,
            `Would extract plan evidence locally from:\n${inputs
              .map((entry) => `- ${entry.label}`)
              .join("\n")}\n\nAdd --send to upload.\n`,
          );
    }

    const key = envValue(options, SAASFUNNELS_ENV.apiKey);
    if (!key)
      return result(
        2,
        "",
        "Missing SAASFUNNELS_API_KEY with features:write for --send.\n",
      );
    try {
      const plans = inputs.flatMap(entry => extractSetupPricing(entry.content, entry.kind));
      await submitApprovedSetupPlans({ apiBaseUrl: apiBaseUrl(options, flags), key, repositoryKey,
        revision: repositoryRevision, integrationId, fetch: options.fetch,
        evidence: { plans, reviewedFiles: files } });
      return jsonMode(flags) ? jsonResult(0, { accepted: true }) : result(0, "Plan findings submitted. Review them in Setup. No source files were uploaded.\n");
    } catch {
      return result(1, "", "Plan evidence needs attention. Confirm the current Stripe connection and use supported literal pricing declarations, then retry. No raw source is uploaded.\n");
    }
  }

  return result(2, "", `Unknown plans command.\n\n${usage()}`);
}

async function runLogin(
  flags: ParsedArgs["flags"],
  options: SaaSFunnelsCliOptions,
): Promise<{ ok: true; key: string; printed: string } | { ok: false; result: SaaSFunnelsCliResult }> {
  const json = jsonMode(flags);
  const lines: string[] = [];
  const progress = (line: string) => (options.progress ? options.progress(line) : lines.push(line));
  const login = await deviceLogin({
    apiBaseUrl: apiBaseUrl(options, flags),
    cwd: cwd(options),
    env: env(options),
    fetch: options.fetch,
    // A person at a terminal; agents and CI get a bounded wait instead.
    interactive: Boolean(options.prompt) && !json,
    json,
    noBrowser: hasFlag(flags, "no-browser"),
    openBrowser: options.openBrowser,
    progress,
    sleep: options.sleep,
  });
  const printed = lines.length ? lines.join("\n") + "\n" : "";
  if (login.ok) {
    const saveEnv = flagString(flags, "save-env");
    if (saveEnv) {
      const saved = await saveKeyToEnvFile(cwd(options), saveEnv, login.key);
      progress(json ? JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: saved.ok ? "env_saved" : "env_not_saved", message: saved.message }) : saved.message);
    }
    return { ok: true, key: login.key, printed: lines.length ? lines.join("\n") + "\n" : "" };
  }
  if (login.pending) {
    const out = json
      ? JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: "login_pending", next_action: login.message }) + "\n"
      : login.message + "\n";
    return { ok: false, result: result(2, printed + (json ? out : ""), json ? "" : out) };
  }
  const failure = json
    ? JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: "error", code: login.code, message: login.message, next_action: login.nextAction }) + "\n"
    : `${login.message} ${login.nextAction}\n`;
  return { ok: false, result: result(1, printed + (json ? failure : ""), json ? "" : failure) };
}

async function commandWhoami(flags: ParsedArgs["flags"], options: SaaSFunnelsCliOptions) {
  const base = apiBaseUrl(options, flags);
  const stored = await readStoredCredential(env(options), base);
  const fromEnv = Boolean(envValue(options, SAASFUNNELS_ENV.apiKey));
  if (!fromEnv && !stored) {
    const text = "Not signed in. Run saasfunnels login.";
    return result(1, jsonMode(flags) ? JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: "whoami", signed_in: false }) + "\n" : "", jsonMode(flags) ? "" : text + "\n");
  }
  const workspace = await developerGet("/api/developer-tools/workspace", flags, options).catch(() => null) as Record<string, unknown> | null;
  const nested = workspace && typeof workspace.workspace === "object" && workspace.workspace ? workspace.workspace as Record<string, unknown> : workspace;
  const name = typeof nested?.name === "string" ? nested.name : stored?.workspace_name ?? "";
  const keyName = fromEnv ? "SAASFUNNELS_API_KEY" : stored?.key_name ?? "CLI";
  if (jsonMode(flags))
    return result(0, JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: "whoami", signed_in: true, key_valid: Boolean(workspace), workspace: { name }, key_name: keyName }) + "\n");
  return result(workspace ? 0 : 1, workspace ? `Workspace: ${name}\nKey: ${keyName}\n` : "", workspace ? "" : `Your key isn't working anymore. Run saasfunnels login.\n`);
}

export async function runSaaSFunnelsCli(
  argv: string[],
  options: SaaSFunnelsCliOptions = {},
): Promise<SaaSFunnelsCliResult> {
  const parsed = parseArgs(argv);
  const [command, ...args] = parsed.args;

  try {
    if (!command && hasFlag(parsed.flags, "version"))
      return result(0, `${SAASFUNNELS_CLI_VERSION}\n`);
    if (!command || command === "help" || command === "--help")
      return result(0, usage());
    if (command === "version") return result(0, `${SAASFUNNELS_CLI_VERSION}\n`);
    if (command === "init") return await commandInit(parsed.flags, options);
    if (command === "login") {
      const login = await runLogin(parsed.flags, options);
      return login.ok ? result(0, login.printed) : login.result;
    }
    if (command === "logout") {
      const out = await logout({ apiBaseUrl: apiBaseUrl(options, parsed.flags), env: env(options), fetch: options.fetch });
      const text = !out.signedIn ? "You weren't signed in.\n" : out.revoked ? "Signed out. The key was revoked.\n" : "Signed out on this computer. Revoke the key in SaaSFunnels → Settings → API keys if it's still listed.\n";
      return result(0, jsonMode(parsed.flags) ? JSON.stringify({ schema_version: LOGIN_SCHEMA_VERSION, event: "logout", ...out }) + "\n" : text);
    }
    if (command === "whoami") return await commandWhoami(parsed.flags, options);
    if (command === "setup") {
      const help = "SaaSFunnels setup\n\nRun npx --yes saasfunnels@latest setup in your app repository.\nIt checks access, asks before sending findings, and discovers features and plans for review.\nUse --resume after an interruption, or --env-file .env.local to load developer access.\nFor automation, supply SAASFUNNELS_API_KEY and explicit upload approval with --send --non-interactive.\nApp implementation, deployment and payment verification remain in https://app.saasfunnels.com/app/setup.\n";
      if (hasFlag(parsed.flags, "help") || args[0] === "help") return result(0, help);
      if (args.length > 1 || (args[0] && args[0] !== "run")) return result(2, "", help);
      const interactive = !jsonMode(parsed.flags) && !hasFlag(parsed.flags, "non-interactive");
      const base = apiBaseUrl(options, parsed.flags);
      const stored = envValue(options, SAASFUNNELS_ENV.apiKey) || flagString(parsed.flags, "env-file")
        ? null
        : await readStoredCredential(env(options), base);
      const access = await resolveSetupAccess({
        allowLogin: !hasFlag(parsed.flags, "non-interactive") && !env(options).CI,
        cwd: cwd(options),
        envFile: flagString(parsed.flags, "env-file"),
        key: envValue(options, SAASFUNNELS_ENV.apiKey) ?? stored?.api_key,
        prompt: interactive ? options.prompt : undefined,
      });
      let key = access.key;
      let signedInNow = false;
      let printed = "";
      if (!key && access.login) {
        const login = await runLogin(parsed.flags, options);
        if (!login.ok) return login.result;
        key = login.key;
        printed = login.printed;
        signedInNow = true;
      }
      if (!key) return result(2, "", access.error + "\n");
      const setup = await runGuidedSetup({ cwd: cwd(options), apiBaseUrl: base, key, send: hasFlag(parsed.flags, "send"), resume: hasFlag(parsed.flags, "resume"), fetch: options.fetch, prompt: interactive ? options.prompt : undefined, progress: jsonMode(parsed.flags) ? undefined : options.progress, waitForConnection: signedInNow });
      return printed ? { ...setup, stdout: printed + setup.stdout } : setup;
    }
    if (command === "agent")
      return await commandAgentInstall(args, parsed.flags, options);
    if (command === "events")
      return await commandEvents(args, parsed.flags, options);
    if (command === "features")
      return await commandFeatures(args, parsed.flags, options);
    if (command === "catalog")
      return await commandCatalog(args, parsed.flags, options);
    if (command === "plans")
      return await commandPlans(args, parsed.flags, options);
    if (command === "ci") return await commandCi(args, parsed.flags, options);
    if (command === "doctor") return await commandDoctor(parsed.flags, options);
    if (command === "readiness")
      return await commandReadiness(parsed.flags, options);
    if (command === "verify") return await commandVerify(parsed.flags, options);
    if (command === "mcp") return await commandMcp(args, parsed.flags, options);
    if (command === "funnels") return await commandFunnels(args, parsed.flags, options);
    return result(2, "", `Unknown command "${command}".\n\n${usage()}`);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown CLI error.";
    return result(1, "", `${message}\n`);
  }
}
