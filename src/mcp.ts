import { checkEventSequence, SequenceFileError } from "./event-sequence.js";
import { createInterface } from "node:readline";
import {
  DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
  developerToolEventSources,
  eventKinds,
  eventSentimentSources,
  eventSentiments,
  getDeveloperToolAgentHandoffArtifacts,
  getDeveloperToolSourceContract,
  semanticEventTypes,
  signalFamilyContracts,
  validateDeveloperToolEventPayload,
  type DeveloperToolEventSource,
} from "./runtime-contracts.js";
import {
  agentCapabilityAllowedAtBoundary,
  getAgentCapability,
  type AgentCapabilityId,
} from "./capabilities.js";
import { validateFeatureCatalogManifest } from "./feature-setup.js";
import { offerStrategyGuidance, saasFunnelsPlaybooks } from "./funnel-playbooks.js";
import {
  SAASFUNNELS_CLI_VERSION,
  SAASFUNNELS_DEFAULT_API_BASE_URL,
  SAASFUNNELS_ENV,
  SAASFUNNELS_PRODUCT_NAME,
  saasFunnelsPublicText,
} from "./identity.js";

type McpEnv = Record<string, string | undefined>;
export type SaaSFunnelsMcpJsonObject = Record<string, unknown>;
type JsonObject = SaaSFunnelsMcpJsonObject;
type JsonRpcId = number | string | null;
type JsonRpcResponse = {
  error?: {
    code: number;
    data?: unknown;
    message: string;
  };
  id: JsonRpcId;
  jsonrpc: "2.0";
  result?: unknown;
};

type JsonRpcRequest = {
  id?: JsonRpcId;
  jsonrpc?: string;
  method?: string;
  params?: unknown;
};

export type SaaSFunnelsMcpToolDefinition = {
  annotations?: Record<string, unknown>;
  description: string;
  inputSchema: JsonObject;
  name: string;
  outputSchema?: JsonObject;
  title: string;
};
type McpToolDefinition = SaaSFunnelsMcpToolDefinition;

export type SaaSFunnelsMcpResourceDefinition = {
  description: string;
  mimeType: string;
  name: string;
  title: string;
  uri: string;
};
type McpResourceDefinition = SaaSFunnelsMcpResourceDefinition;

export const saasFunnelsMcpToolCapabilityIds = {
  get_account_strategy: "account.strategy.read",
  apply_funnel_entry: "funnel.entry.apply",
  apply_funnel_changes: "funnel.draft.author",
  confirm_event_mapping: "setup.event_mapping.confirm",
  preview_feature_manifest: "feature.manifest.preview",
  propose_allowed_site: "setup.allowed_site.propose",
  submit_feature_manifest: "feature.manifest.submit",
  create_funnel_draft: "funnel.draft.create",
  get_funnel_command_schema: "funnel.draft.check",
  get_funnel_definition: "funnel.draft.check",
  get_funnel_design_reference: "funnel.draft.check",
  get_funnel_outline: "funnel.draft.check",
  archive_funnel_draft: "funnel.draft.author",
  get_brand_kit: "funnel.draft.check",
  get_funnel_integrations: "funnel.draft.check",
  list_funnel_images: "funnel.draft.check",
  propose_brand_kit: "setup.allowed_site.propose",
  get_targeting_catalog: "funnel.draft.check",
  get_funnel_targeting: "funnel.draft.check",
  set_funnel_targeting: "funnel.draft.author",
  import_funnel_image: "funnel.draft.author",
  create_image_upload: "funnel.draft.author",
  review_offer_terms: "funnel.draft.author",
  compose_offer: "funnel.draft.author",
  set_up_payment: "funnel.draft.author",
  update_brand_kit: "funnel.draft.author",
  request_publish: "funnel.draft.author",
  get_publish_request: "funnel.draft.check",
  save_funnel_routes: "funnel.draft.author",
  send_route_test: "funnel.draft.author",
  list_failed_lead_deliveries: "funnel.draft.check",
  retry_lead_delivery: "funnel.draft.author",
  set_answer_delivery: "funnel.draft.author",
  set_funnel_alerts: "funnel.draft.author",
  render_funnel: "funnel.draft.check",
  run_funnel_test: "funnel.entry.test",
  render_funnel_step: "funnel.draft.check",
  update_funnel_draft: "funnel.draft.author",
  get_install_status: "developer.workspace.read",
  get_setup_status: "developer.workspace.read",
  report_setup_progress: "setup.progress.report",
  add_allowed_site: "setup.allowed_site.add",
  create_funnel_server_key: "setup.credentials.create",
  create_setup_access_key: "setup.credentials.create",
  link_stripe_customers: "setup.stripe_customers.link",
  get_launch_checklist: "funnel.draft.check",
  get_offer_catalog: "funnel.offers.read",
  get_catalog_drift: "funnel.offers.read",
  accept_stripe_changes: "catalog.draft.author",
  propose_catalog_change: "catalog.draft.author",
  list_funnel_templates: "developer.workspace.read",
  validate_funnel_draft: "funnel.draft.check",
  generate_direct_api_handoff: "developer.handoff.generate",
  get_integration_health: "developer.workspace.read",
  get_funnel_results: "funnel.workspace.read",
  get_funnel_state: "funnel.workspace.read",
  get_lead: "funnel.workspace.read",
  get_opportunity: "funnel.workspace.read",
  get_portfolio_results: "funnel.workspace.read",
  get_signal_payload_preview: "developer.workspace.read",
  get_workspace_readiness: "developer.workspace.read",
  list_workspaces: "developer.workspace.read",
  inspect_funnel_entry: "funnel.entry.inspect",
  list_funnels: "funnel.workspace.read",
  list_leads: "funnel.workspace.read",
  list_mapping_gaps: "developer.workspace.read",
  list_opportunities: "funnel.workspace.read",
  list_recent_signals: "developer.workspace.read",
  simulate_account_funnel_fit: "account.funnel_fit.simulate",
  propose_funnel_entry_installation: "funnel.entry.plan",
  run_funnel_binding_test: "funnel.entry.test",
  send_test_event: "setup.test_event.send",
  submit_funnel_entry_evidence: "funnel.entry.evidence.submit",
  validate_event_payload: "developer.event.validate",
  validate_feature_catalog_manifest: "developer.feature_manifest.validate",
} as const satisfies Readonly<Record<string, AgentCapabilityId>>;

export type SaaSFunnelsMcpToolName = keyof typeof saasFunnelsMcpToolCapabilityIds;

export function saasFunnelsMcpCapabilityForTool(name: string) {
  const capabilityId =
    saasFunnelsMcpToolCapabilityIds[name as SaaSFunnelsMcpToolName];
  return capabilityId ? getAgentCapability(capabilityId) : null;
}

function assertMcpToolCapabilityContract(
  tools: McpToolDefinition[],
  boundary: "hosted_mcp" | "local_mcp",
) {
  for (const tool of tools) {
    const capability = saasFunnelsMcpCapabilityForTool(tool.name);
    if (!capability) {
      throw new Error(`MCP tool ${tool.name} has no agent capability owner.`);
    }
    const mutationEnabled = tool.annotations?.readOnlyHint === false;
    if (
      !agentCapabilityAllowedAtBoundary(capability.id, boundary, {
        mutationsEnabled: mutationEnabled,
      })
    ) {
      throw new Error(
        `MCP tool ${tool.name} is not allowed by capability ${capability.id}.`,
      );
    }
  }
}

export type SaaSFunnelsMcpOptions = {
  apiBaseUrlOverride?: string;
  allowFunnelWrites?: boolean;
  allowFunnelTests?: boolean;
  allowTestWrites?: boolean;
  authorizationHeader?: string;
  env?: McpEnv;
  fetch?: typeof fetch;
  hostedMode?: boolean;
  input?: NodeJS.ReadableStream;
  output?: Pick<NodeJS.WritableStream, "write">;
};

const defaultApiBaseUrl = SAASFUNNELS_DEFAULT_API_BASE_URL;
const mcpProtocolVersion = "2025-06-18";
const mcpServerVersion = SAASFUNNELS_CLI_VERSION;
const handoffTargets = ["markdown", "codex", "claude-code", "cursor"] as const;
const sourceNames = new Set<string>(developerToolEventSources);
const tokenPattern =
  /\b((?:pv|sk|pk|rk|whsec|xox[baprs]|gh[pousr])_[A-Za-z0-9_=-]{8,}|[A-Za-z0-9_-]{32,})\b/g;
const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const sensitiveKeyPattern =
  /(authorization|token|secret|password|session|cookie|email|invite|signature|webhook)/i;

class McpProtocolError extends Error {
  code: number;
  data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

class McpToolExecutionError extends Error {
  structuredContent: JsonObject;

  constructor(message: string, structuredContent: JsonObject) {
    super(message);
    this.structuredContent = structuredContent;
  }
}

function optionsEnv(options: SaaSFunnelsMcpOptions): McpEnv {
  return options.env ?? process.env;
}

function envValue(options: SaaSFunnelsMcpOptions, names: readonly string[]) {
  const values = optionsEnv(options);
  for (const name of names) {
    const value = values[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function apiBaseUrl(options: SaaSFunnelsMcpOptions, args?: JsonObject) {
  const override = options.apiBaseUrlOverride?.trim();
  if (override) return override.replace(/\/+$/, "");
  const argValue =
    typeof args?.api_base_url === "string" ? args.api_base_url.trim() : "";
  const configuredBaseUrl = envValue(options, SAASFUNNELS_ENV.apiBaseUrl);
  return (argValue || configuredBaseUrl || defaultApiBaseUrl).replace(/\/+$/, "");
}

function parseArgs(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function stringArg(args: JsonObject, name: string) {
  const value = args[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const resultsWindows = ["7d", "30d", "90d", "12m"] as const;
const resultsEnvironments = ["production", "test"] as const;
const attributionRoles = ["direct", "influenced", "observed"] as const;
const opportunityStates = ["detected", "open", "eligible", "queued", "presented", "engaged", "action_pending", "converted", "dismissed", "suppressed", "expired", "failed"] as const;
const leadStates = ["new", "working", "qualified", "converted", "disqualified", "withdrawn", "deleted"] as const;

function uuidArg(args: JsonObject, name: string, required: true): string;
function uuidArg(args: JsonObject, name: string, required?: false): string | undefined;
function uuidArg(args: JsonObject, name: string, required = false) {
  const value = args[name];
  if (value === undefined && !required) return undefined;
  const parsed = stringArg(args, name);
  if (!parsed || !uuidPattern.test(parsed)) {
    throw new McpProtocolError(-32602, `${name} must be a UUID.`);
  }
  return parsed;
}

function integerArg(args: JsonObject, name: string, fallback: number, max: number) {
  const value = args[name] ?? fallback;
  if (!Number.isInteger(value) || Number(value) < (name === "limit" ? 1 : 0) || Number(value) > max) {
    throw new McpProtocolError(-32602, `${name} must be an integer from ${name === "limit" ? 1 : 0} to ${max}.`);
  }
  return Number(value);
}

function optionalFilterArg(args: JsonObject, name: string) {
  if (args[name] === undefined) return undefined;
  const value = stringArg(args, name);
  if (!value || value.length > 80) {
    throw new McpProtocolError(-32602, `${name} must be a non-empty string of at most 80 characters.`);
  }
  return value;
}

function resultsWindowArg(args: JsonObject) {
  const value = args.window ?? "30d";
  if (typeof value !== "string" || !resultsWindows.includes(value as typeof resultsWindows[number])) {
    throw new McpProtocolError(-32602, "window must be 7d, 30d, 90d, or 12m.");
  }
  return value;
}

function resultsEnvironmentArg(args: JsonObject) {
  const value = args.environment;
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !resultsEnvironments.includes(value as typeof resultsEnvironments[number])) {
    throw new McpProtocolError(-32602, "environment must be production (Live) or test.");
  }
  return value as typeof resultsEnvironments[number];
}

// An older app ignores the environment query param and reports Live Results.
// Explicit Test must never be answered with unscoped or Live data, and no
// explicit request may be answered with the other environment's data.
function assertResultsEnvironment(
  body: JsonObject,
  requested: typeof resultsEnvironments[number] = "production",
) {
  const data = body.data && typeof body.data === "object" && !Array.isArray(body.data)
    ? (body.data as JsonObject)
    : undefined;
  const reported = [body.environment, data?.environment].filter((value) => value !== undefined);
  const wrong = reported.find((value) => value !== requested);
  if (wrong !== undefined || (requested === "test" && reported.length === 0)) {
    const scope = wrong === "production" || wrong === "test" ? wrong : null;
    const error = wrong === undefined
      ? "The app did not confirm Test Results scope; refusing to report unscoped Results as Test."
      : `The app returned an unexpected Results environment for a ${requested} request.`;
    throw new McpToolExecutionError(error, {
      error,
      ok: false,
      requested_environment: requested,
      reported_environment: scope,
      schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
    });
  }
  return body;
}

function sourceArg(args: JsonObject): DeveloperToolEventSource {
  const source = stringArg(args, "source") ?? "direct";
  if (!sourceNames.has(source)) {
    throw new McpProtocolError(
      -32602,
      `Unknown source "${source}". Use direct, posthog, or segment.`,
    );
  }
  return source as DeveloperToolEventSource;
}

function objectArg(args: JsonObject, name: string) {
  const value = args[name];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new McpProtocolError(-32602, `"${name}" must be a JSON object.`);
  }
  return value as JsonObject;
}

function sanitizeString(value: string) {
  const withoutSecrets = value
    .replace(tokenPattern, (candidate) =>
      /^[A-Z0-9_]+$/.test(candidate) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate)
        ? candidate
        : "[redacted-token]",
    )
    .replace(emailPattern, "[redacted-email]");
  try {
    const parsed = new URL(
      withoutSecrets,
      withoutSecrets.startsWith("/") ? "https://local.saasfunnels" : undefined,
    );
    if (parsed.search) {
      parsed.search = "?[redacted-query]";
      return parsed.toString().replace("https://local.saasfunnels", "");
    }
  } catch {
    // Not a URL-like string.
  }
  return withoutSecrets;
}

function sanitizeJson(value: unknown, key = "", depth = 0): unknown {
  if (depth > 8) return "[truncated-depth]";
  if (typeof value === "string") {
    if (
      (key === "testToken" || key === "test_token") &&
      /^fet1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{32,256}$/.test(value) &&
      value.length <= 8_192
    )
      return value;
    if (sensitiveKeyPattern.test(key)) return "[redacted]";
    return sanitizeString(value);
  }
  if (Array.isArray(value))
    return value.slice(0, 50).map((item) => sanitizeJson(item, key, depth + 1));
  if (!value || typeof value !== "object") return value;

  return Object.fromEntries(
    Object.entries(value as JsonObject)
      .slice(0, 100)
      .map(([nestedKey, nestedValue]) => [
        nestedKey,
        sanitizeJson(nestedValue, nestedKey, depth + 1),
      ]),
  );
}

/* Funnel tools return whole data: a Funnel's steps, routes, links and
   install keys are what an agent edits (LEA-2277). Only real secrets are
   redacted, by exact field name or by a secret-key prefix. */
const funnelSecretKeys = new Set([
  "access_token",
  "api_key",
  "apikey",
  "authorization",
  "client_secret",
  "cookie",
  "password",
  "refresh_token",
  "secret",
  "secret_key",
  "server_key",
  "set-cookie",
  "signing_secret",
  "webhook_secret",
]);
const funnelSecretValuePattern =
  /\b((?:sk|rk|whsec)_(?:live|test)?_?[A-Za-z0-9]{8,}|pv_live_[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g;

export const wholeDataToolNames = new Set([
  "accept_stripe_changes",
  "add_allowed_site",
  "get_setup_status",
  "link_stripe_customers",
  "report_setup_progress",
  "apply_funnel_changes",
  "get_catalog_drift",
  "propose_catalog_change",
  "create_funnel_draft",
  "get_funnel_command_schema",
  "get_funnel_definition",
  "get_funnel_design_reference",
  "get_funnel_outline",
  "get_funnel_state",
  "get_install_status",
  "get_launch_checklist",
  "get_offer_catalog",
  "inspect_funnel_entry",
  "get_brand_kit",
  "get_funnel_integrations",
  "get_publish_request",
  "get_targeting_catalog",
  "get_funnel_targeting",
  "compose_offer",
  "create_image_upload",
  "import_funnel_image",
  "list_funnel_images",
  "list_funnel_templates",
  "list_funnels",
  "propose_brand_kit",
  "request_publish",
  "review_offer_terms",
  "run_funnel_test",
  "save_funnel_routes",
  "list_failed_lead_deliveries",
  "retry_lead_delivery",
  "send_route_test",
  "set_answer_delivery",
  "set_funnel_alerts",
  "set_funnel_targeting",
  "set_up_payment",
  "update_brand_kit",
  "update_funnel_draft",
  "validate_funnel_draft",
]);

export function sanitizeFunnelJson(value: unknown, key = "", depth = 0): unknown {
  if (depth > 64) return "[truncated-depth]";
  if (typeof value === "string") {
    if (funnelSecretKeys.has(key.toLowerCase())) return "[redacted]";
    return value.replace(funnelSecretValuePattern, "[redacted-token]");
  }
  if (Array.isArray(value))
    return value.map((item) => sanitizeFunnelJson(item, key, depth + 1));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as JsonObject).map(([nestedKey, nestedValue]) => [
      nestedKey,
      sanitizeFunnelJson(nestedValue, nestedKey, depth + 1),
    ]),
  );
}

function funnelToolResult(data: unknown, isError = false) {
  const structuredContent = saasFunnelsPublicValue(
    sanitizeFunnelJson(data),
  ) as JsonObject;
  return {
    content: [{ text: JSON.stringify(structuredContent), type: "text" }],
    isError,
    structuredContent,
  };
}

type RenderedImage = { data_base64?: unknown; mime_type?: unknown; step_key?: unknown; device?: unknown };

/* Step renders come back as MCP image content the agent can look at; the
   structured result keeps everything but the image bytes (LEA-2279). */
export function renderToolResult(data: unknown) {
  const body = (data && typeof data === "object" ? data : {}) as JsonObject;
  const record = (body.data && typeof body.data === "object" ? body.data : body) as JsonObject;
  const images = Array.isArray(record.images) ? (record.images as RenderedImage[]) : [];
  const summary = sanitizeFunnelJson({
    ...record,
    images: images.map(({ data_base64: _data, ...rest }) => rest),
  }) as JsonObject;
  const content: Array<Record<string, string>> = [{ text: JSON.stringify(summary), type: "text" }];
  for (const image of images.slice(0, 16)) {
    if (typeof image.data_base64 !== "string" || !/^image\/(png|jpeg)$/.test(String(image.mime_type))) continue;
    content.push({ text: `Step ${String(image.step_key)} on ${String(image.device)}:`, type: "text" });
    content.push({ data: image.data_base64, mimeType: String(image.mime_type), type: "image" });
  }
  return { content, isError: false, structuredContent: summary };
}

function saasFunnelsPublicValue(value: unknown): unknown {
  if (typeof value === "string") return saasFunnelsPublicText(value);
  if (Array.isArray(value)) return value.map(saasFunnelsPublicValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as JsonObject).map(([key, nested]) => [
      key,
      saasFunnelsPublicValue(nested),
    ]),
  );
}

function structuredToolResult(data: unknown, isError = false) {
  const structuredContent = saasFunnelsPublicValue(
    sanitizeJson(data),
  ) as JsonObject;
  return {
    content: [
      {
        text: JSON.stringify(structuredContent, null, 2),
        type: "text",
      },
    ],
    isError,
    structuredContent,
  };
}

function successResponse(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return {
    id,
    jsonrpc: "2.0",
    result: saasFunnelsPublicValue(result),
  };
}

function errorResponse(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    error: {
      code,
      data: saasFunnelsPublicValue(sanitizeJson(data)),
      message: saasFunnelsPublicText(sanitizeString(message)),
    },
    id,
    jsonrpc: "2.0",
  };
}

function sourceRequirementsMarkdown(source: DeveloperToolEventSource) {
  const contract = getDeveloperToolSourceContract(source);
  return [
    `# ${contract.name} Source Requirements`,
    "",
    `Endpoint: \`${contract.endpoint}\``,
    `Scope: \`${contract.scope}\``,
    `Auth: ${contract.auth_summary}`,
    "",
    "## Required Fields",
    ...contract.required_fields.map((field) => `- ${field}`),
    "",
    "## Recommended Allowlist",
    ...contract.recommended_allowlist.map((eventName) => `- \`${eventName}\``),
    "",
    "## Setup Steps",
    ...contract.setup_steps.map((step, index) => `${index + 1}. ${step}`),
    "",
    "## Sample Payload",
    "```json",
    JSON.stringify(sanitizeJson(contract.sample_payload), null, 2),
    "```",
  ].join("\n");
}

function semanticsMarkdown() {
  const familyRows = signalFamilyContracts
    .map(
      (family) =>
        `- ${family.label} (\`${family.signalFamilyKey}\`): required [${family.requiredSemanticTypes.join(", ") || "none"}], optional [${family.optionalSemanticTypes.join(", ") || "none"}]. ${family.description}`,
    )
    .join("\n");

  return [
    "# SaaSFunnels Event Semantics",
    "",
    "SaaSFunnels is a revenue decisioning layer. Prefer fewer high-signal product, billing, lifecycle, setup, support, and integration events over broad analytics noise.",
    "",
    "## Semantic Types",
    ...semanticEventTypes.map((type) => `- \`${type}\``),
    "",
    "## Event Kinds",
    ...eventKinds.map((kind) => `- \`${kind}\``),
    "",
    "## Sentiment Fields",
    `- sentiment: ${eventSentiments.map((value) => `\`${value}\``).join(", ")}`,
    `- sentiment_source: ${eventSentimentSources.map((value) => `\`${value}\``).join(", ")}`,
    "- sentiment_score: number from -1 to 1",
    "- sentiment_confidence: number from 0 to 1",
    "",
    "## Signal Families",
    familyRows,
  ].join("\n");
}

function safetyMarkdown() {
  return [
    "# SaaSFunnels Data Exposure Policy",
    "",
    "Never expose full API keys, provider tokens, auth headers, cookies, signatures, webhook URLs, invite links, support transcripts, prompts, comments, raw provider payloads, or arbitrary free text through CLI or MCP output. The only token-shaped exception is the explicitly enabled, short-lived fet1 Funnel Test challenge; pass it only to the exact runtime Test request and never persist or log it.",
    "",
    "Allowed output should stay compact and bounded: key prefixes, scopes, provider names, status labels, counts, timestamps, static event names, semantic types, readiness rows, signal IDs, rule/family names, and safe payload previews with PII policy metadata.",
    "",
    "Direct API keys belong only in server-side environment variables. Do not place workspace ingest keys in browser, mobile, desktop, or public client code.",
    "",
    "Every P0/P1 event should include account identity and source idempotency when possible. SaaSFunnels should resolve the tenant workspace server-side from credentials, not from a caller-supplied workspace ID.",
    "",
    "MCP defaults to read-only tools. The only MVP write-like tool is `send_test_event`, and it must be explicitly enabled as a setup smoke test.",
  ].join("\n");
}

function featureCatalogMarkdown() {
  return [
    "# SaaSFunnels Feature Catalog Manifest",
    "",
    "The local features setup command maintains `.saasfunnels/catalog.yaml`; applying generated changes is Test-only. Guided setup submits structured proposals in the connection's environment after explicit approval, without raw source. Coverage tasks and quota semantics require human review in the current Plans & pricing editor.",
    "",
    "Required top-level fields:",
    "- `schemaVersion: 1`",
    "- `generatedBy: saasfunnels features setup`",
    "- `environment: test|production`",
    "- `features`: unique canonical Feature definitions",
    "",
    "Each Feature requires `key`, `name`, `description`, `accessModel`, `unit`, `aliases`, and bounded evidence metadata. Boolean Features use a null unit; Limit Features require a unit.",
    "",
    "MCP may validate an already-provided manifest, but it cannot scan a repository or write files. Run `saasfunnels features setup` locally for discovery and reviewed diffs.",
  ].join("\n");
}

function funnelEntryInstallationMarkdown() {
  return [
    "# Funnel Entry Installation",
    "",
    "Inspect the current Funnel entry before proposing or applying a change. Product and Direct API events use catalog-backed event entries. A button or element uses an explicit browser/React binding that emits a named event entry. A server-controlled start uses an API invocation entry. Lifecycle entries remain catalog-backed, and placement stays separate from entry.",
    "",
    "The host coding agent owns local repository inspection and edits. SaaSFunnels MCP never scans the filesystem. Submit only bounded binding metadata; never send source code, patches, DOM snapshots, credentials, environment values, or customer payloads.",
    "",
    "Funnel writes require explicit MCP enablement, a SAASFUNNELS_API_KEY with funnels:author scope, the current draft revision, and an idempotency key. MCP can update a draft but cannot publish it.",
  ].join("\n");
}

export function saasFunnelsMcpResources(): McpResourceDefinition[] {
  return [
    {
      description:
        "Semantic event types, event kinds, sentiment fields, and signal-family unlock context.",
      mimeType: "text/markdown",
      name: "events",
      title: "SaaSFunnels Event Semantics",
      uri: "saasfunnels://semantics/events",
    },
    ...developerToolEventSources.map((source) => {
      const contract = getDeveloperToolSourceContract(source);
      return {
        description: `${contract.name} source requirements, auth boundary, allowlist, and sample payload.`,
        mimeType: "text/markdown",
        name: source,
        title: `${contract.name} Requirements`,
        uri: `saasfunnels://sources/${source === "direct" ? "direct-api" : source}`,
      } satisfies McpResourceDefinition;
    }),
    {
      description:
        "Redaction, secret handling, payload safety, and read-only MCP policy.",
      mimeType: "text/markdown",
      name: "data-exposure",
      title: "Data Exposure Policy",
      uri: "saasfunnels://safety/data-exposure",
    },
    {
      description:
        "Feature catalog manifest contract and local-only setup boundary.",
      mimeType: "text/markdown",
      name: "feature-catalog",
      title: "Feature Catalog Manifest",
      uri: "saasfunnels://features/catalog-schema",
    },
    {
      description:
        "Funnel entry kinds, coding-agent installation boundary, and safe draft-authoring policy.",
      mimeType: "text/markdown",
      name: "funnel-entry-installation",
      title: "Funnel Entry Installation",
      uri: "saasfunnels://funnels/entry-installation",
    },
    ...handoffTargets.map((target) => ({
      description: `Generated Direct API handoff artifact for ${target}. Uses placeholders only.`,
      mimeType: "text/markdown",
      name: `direct-api-${target}`,
      title: `Direct API Handoff: ${target}`,
      uri: `saasfunnels://agent-handoff/direct-api/${target}`,
    })),
  ].map((resource) => ({
    ...resource,
    description: saasFunnelsPublicText(resource.description),
    title: saasFunnelsPublicText(resource.title),
    uri: saasFunnelsPublicText(resource.uri),
  }));
}

export function readSaaSFunnelsMcpResource(
  uri: string,
  options: SaaSFunnelsMcpOptions = {},
) {
  const internalUri = uri.replace(/^prevenue:/, "saasfunnels:");
  if (internalUri === "saasfunnels://semantics/events")
    return saasFunnelsPublicText(semanticsMarkdown());
  if (internalUri === "saasfunnels://sources/direct-api")
    return saasFunnelsPublicText(sourceRequirementsMarkdown("direct"));
  if (internalUri === "saasfunnels://sources/posthog")
    return saasFunnelsPublicText(sourceRequirementsMarkdown("posthog"));
  if (internalUri === "saasfunnels://sources/segment")
    return saasFunnelsPublicText(sourceRequirementsMarkdown("segment"));
  if (internalUri === "saasfunnels://safety/data-exposure")
    return saasFunnelsPublicText(safetyMarkdown());
  if (internalUri === "saasfunnels://features/catalog-schema")
    return saasFunnelsPublicText(featureCatalogMarkdown());
  if (internalUri === "saasfunnels://funnels/entry-installation")
    return saasFunnelsPublicText(funnelEntryInstallationMarkdown());

  const handoffPrefix = "saasfunnels://agent-handoff/direct-api/";
  if (internalUri.startsWith(handoffPrefix)) {
    const target = internalUri.slice(handoffPrefix.length);
    if (!handoffTargets.includes(target as (typeof handoffTargets)[number])) {
      throw new McpProtocolError(
        -32602,
        `Unknown Direct API handoff target "${target}".`,
      );
    }
    const endpoint = `${apiBaseUrl(options)}/api/events/ingest`;
    const artifacts = getDeveloperToolAgentHandoffArtifacts({ endpoint });
    return saasFunnelsPublicText(
      artifacts[target as keyof typeof artifacts].file_contents,
    );
  }

  throw new McpProtocolError(-32602, `Unknown resource "${uri}".`);
}

/* The brand kit's style (app LEA-2335): fixed choices for buttons, fields,
   cards, spacing and text size that every Funnel draws with. */
const brandStyleSchema = {
  additionalProperties: false,
  description:
    "How every Funnel's buttons, fields, cards, spacing and text look. Send only the choices to change; get_brand_kit's options.style lists them.",
  properties: {
    bodySize: { enum: ["small", "medium", "large"], type: "string" },
    buttonSize: { enum: ["small", "medium", "large"], type: "string" },
    buttonWeight: { enum: ["medium", "semibold", "bold"], type: "string" },
    cardBorder: { enum: ["show", "hide"], type: "string" },
    cardShadow: { enum: ["none", "soft", "strong"], type: "string" },
    fieldBorder: { enum: ["thin", "regular", "thick"], type: "string" },
    fieldSize: { enum: ["small", "medium", "large"], type: "string" },
    headingSize: { enum: ["small", "medium", "large"], type: "string" },
    secondaryButton: { enum: ["outline", "filled"], type: "string" },
    spacing: { enum: ["compact", "regular", "roomy"], type: "string" },
  },
  type: "object",
} as const;

const apiBaseUrlSchema = {
  description:
    "Optional SaaSFunnels app base URL. Prefer SAASFUNNELS_API_BASE_URL in MCP server env.",
  type: "string",
};

function emptyLiveInputSchema() {
  return {
    additionalProperties: false,
    properties: {
      api_base_url: apiBaseUrlSchema,
    },
    type: "object",
  };
}

const hostedWorkspaceToolNames = new Set([
  "accept_stripe_changes",
  "add_allowed_site",
  "create_funnel_server_key",
  "create_setup_access_key",
  "get_setup_status",
  "link_stripe_customers",
  "report_setup_progress",
  "get_catalog_drift",
  "propose_catalog_change",
  "get_integration_health",
  "get_funnel_results",
  "get_funnel_state",
  "get_lead",
  "get_opportunity",
  "get_portfolio_results",
  "get_workspace_readiness",
  "list_mapping_gaps",
  "list_recent_signals",
  "get_signal_payload_preview",
  "inspect_funnel_entry",
  "list_funnels",
  "list_leads",
  "list_opportunities",
  "propose_funnel_entry_installation",
  "get_account_strategy",
  "simulate_account_funnel_fit",
  "apply_funnel_changes",
  "apply_funnel_entry",
  "confirm_event_mapping",
  "create_funnel_draft",
  "propose_allowed_site",
  "get_funnel_command_schema",
  "get_funnel_definition",
  "get_funnel_design_reference",
  "get_funnel_outline",
  "get_install_status",
  "get_launch_checklist",
  "get_offer_catalog",
  "archive_funnel_draft",
  "get_brand_kit",
  "get_funnel_integrations",
  "get_publish_request",
  "get_targeting_catalog",
  "get_funnel_targeting",
  "compose_offer",
  "create_image_upload",
  "import_funnel_image",
  "list_funnel_images",
  "list_funnel_templates",
  "propose_brand_kit",
  "render_funnel",
  "render_funnel_step",
  "request_publish",
  "review_offer_terms",
  "run_funnel_binding_test",
  "run_funnel_test",
  "save_funnel_routes",
  "list_failed_lead_deliveries",
  "retry_lead_delivery",
  "send_route_test",
  "set_answer_delivery",
  "set_funnel_alerts",
  "set_funnel_targeting",
  "set_up_payment",
  "submit_funnel_entry_evidence",
  "update_brand_kit",
  "update_funnel_draft",
  "validate_funnel_draft",
]);

function developerPathForWorkspace(
  path: string,
  args: JsonObject,
  options: SaaSFunnelsMcpOptions,
) {
  if (!options.hostedMode) return path;
  if ("workspace_id" in args && !stringArg(args, "workspace_id")) {
    throw new McpProtocolError(-32602, "workspace_id must be a non-empty string.");
  }
  const workspaceId = stringArg(args, "workspace_id");
  return workspaceId
    ? `${path}${path.includes("?") ? "&" : "?"}workspace_id=${encodeURIComponent(workspaceId)}`
    : path;
}

export function saasFunnelsMcpToolDefinitions({
  allowFunnelTests = false,
  allowFunnelWrites = false,
  allowTestWrites = false,
  includeHostedAccountTools = false,
}: {
  allowFunnelTests?: boolean;
  allowFunnelWrites?: boolean;
  allowTestWrites?: boolean;
  includeHostedAccountTools?: boolean;
} = {}): McpToolDefinition[] {
  const tools: McpToolDefinition[] = [
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
      description:
        "Check event payloads before sending them. Pass payload for one event: identity, unsafe fields, resend safety and mapping. Pass sequence for one action's attempts, failures and retries: order, duplicates, and whether a retry is tied to the first try. This checks what you pass and never shows that an event arrived.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          payload: {
            description:
              "Event payload object to validate. Do not include secrets or arbitrary free text.",
            type: "object",
          },
          sequence: {
            description:
              "Direct API events for one customer action, instead of payload. Use placeholder IDs, never customer data.",
            properties: {
              action: { description: "Such as report.export.", type: "string" },
              events: { items: { type: "object" }, maxItems: 200, minItems: 1, type: "array" },
              expect: { description: "Expected counts, such as { recovered: 1, total: 1 }.", type: "object" },
              steps: { description: "Which step an unusual event name records, such as { export_broke: \"failed\" }.", type: "object" },
            },
            required: ["events"],
            type: "object",
          },
          source: {
            default: "direct",
            enum: developerToolEventSources,
            type: "string",
          },
        },
        type: "object",
      },
      name: "validate_event_payload",
      title: "Validate Event Payload",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
      description:
        "Validate an already-provided SaaSFunnels Feature catalog manifest locally. This tool cannot scan source code or write project files.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          manifest: {
            description:
              "Parsed `.saasfunnels/catalog.yaml` object. Do not include source contents or secrets.",
            type: "object",
          },
        },
        required: ["manifest"],
        type: "object",
      },
      name: "validate_feature_catalog_manifest",
      title: "Validate Feature Catalog Manifest",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
      description:
        "Generate a Direct API implementation handoff artifact for Codex, Claude Code, Cursor, or Markdown using placeholders only.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          endpoint: {
            description:
              "Optional Direct API ingest endpoint. Defaults to SAASFUNNELS_API_BASE_URL + /api/events/ingest.",
            type: "string",
          },
          target: {
            enum: handoffTargets,
            type: "string",
          },
        },
        required: ["target"],
        type: "object",
      },
      name: "generate_direct_api_handoff",
      title: "Generate Direct API Handoff",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Read compact integration/source/destination health through the developer:read platform API.",
      inputSchema: emptyLiveInputSchema(),
      name: "get_integration_health",
      title: "Get Integration Health",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Read signal-family readiness rows and next actions through the developer:read platform API.",
      inputSchema: emptyLiveInputSchema(),
      name: "get_workspace_readiness",
      title: "Get Workspace Readiness",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "List event mapping gaps through the developer:read platform API without raw event payloads.",
      inputSchema: emptyLiveInputSchema(),
      name: "list_mapping_gaps",
      title: "List Mapping Gaps",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "List bounded recent signal summaries through the developer:read platform API.",
      inputSchema: emptyLiveInputSchema(),
      name: "list_recent_signals",
      title: "List Recent Signals",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Read a safe, redacted payload preview for a signal through the developer:read platform API.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          signal_id: {
            type: "string",
          },
        },
        required: ["signal_id"],
        type: "object",
      },
      name: "get_signal_payload_preview",
      title: "Get Signal Payload Preview",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Inspect one editable Funnel's current entry, placement, draft revision, bounded catalog choices, and current Test state.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          funnel_id: { type: "string" },
        },
        required: ["funnel_id"],
        type: "object",
      },
      name: "inspect_funnel_entry",
      title: "Inspect Funnel Entry",
    },
    {
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Generate a source-free coding-agent installation plan and collision-safe entry key without changing the Funnel draft.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          entry_kind: { enum: ["event", "api"], type: "string" },
          funnel_id: { type: "string" },
          intent: { type: "string" },
          placement_key: { type: "string" },
          preferred_binding: {
            enum: ["browser_event", "react_event", "server_invocation"],
            type: "string",
          },
        },
        required: ["funnel_id", "entry_kind", "intent"],
        type: "object",
      },
      name: "propose_funnel_entry_installation",
      title: "Propose Funnel Entry Installation",
    },
  ];

  if (includeHostedAccountTools) {
    const readAnnotations = {
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    };
    const windowSchema = { default: "30d", enum: resultsWindows, type: "string" };
    const uuidSchema = { format: "uuid", type: "string" };
    /* Setup with a coding agent (LEA-2410). The set_up prompt walks these
       in order. Each change asks the merchant first in chat. */
    const confirmedSchema = {
      description:
        "true only after the merchant said yes in this chat to this exact change. Ask first; never assume.",
      type: "boolean",
    };
    const agentNameSchema = {
      description: 'Your name, such as "Claude Code", so Setup names you.',
      type: "string",
    };
    const setupWrite = {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    };
    tools.push(
      {
        annotations: readAnnotations,
        description:
          "Where each part of Setup stands, as the merchant's Setup page shows it: path (website, app or both), mode, the agents that joined and which one covers the website and the app (coverage), offer (a part this repo holds that the merchant didn't pick), sites (each allowed address: website or app, local, last seen), and steps add (snippet, app_users, confirm_events), stripe (connect, import, link_customers, read_plans, payments), brand and funnel (pick, opens, publish). Each part has state (done, open, todo, hidden), value, needsYou and fixUrl, a link the merchant can open. setup_url opens Setup. With setup_code from the merchant's prompt, it picks their workspace and returns the setup steps (set_up) and workspace_id. Call it first and after each change.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            setup_code: {
              description:
                "The setup code in the prompt the merchant pasted, such as K7QM-4XWP. Hosted MCP only: it picks their workspace and returns the setup steps.",
              type: "string",
            },
          },
          type: "object",
        },
        name: "get_setup_status",
        title: "Get Setup Status",
      },
      {
        annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false, readOnlyHint: false },
        description:
          "Tell the merchant's Setup page what this repo holds (codebase), which part you are working on, so it says \"Your agent is on it\", and what you are waiting for from them, so it says \"Your agent is waiting for this\". Send codebase with your first report. Report when you start each part and whenever you wait for the merchant; report without a part when you finish.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: agentNameSchema,
            codebase: {
              description: "What this repo holds: the website, the app (where customers sign in), or both. Send it with your first report.",
              enum: ["website", "app", "both"],
              type: "string",
            },
            part: {
              description: "The part from get_setup_status, or brand. Leave it out when you're done.",
              enum: [
                "snippet", "app_users", "confirm_events",
                "connect", "import", "link_customers", "read_plans", "payments",
                "brand", "pick", "opens", "publish",
              ],
              type: "string",
            },
            waiting_for: {
              description:
                'What the merchant needs to do, in a few words, such as "Open localhost:3000 and sign in once". Leave it out while you work.',
              maxLength: 200,
              type: "string",
            },
          },
          type: "object",
        },
        name: "report_setup_progress",
        title: "Report Setup Progress",
      },
      {
        annotations: setupWrite,
        description:
          "Let the install code run on one more site, such as http://localhost:3000 or https://app.example.com (include http:// for a local site). With no install code yet, makes one. Returns the snippet with its publishable client key. Ask the merchant first and pass confirmed: true only after they say yes. Owners and admins.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: agentNameSchema,
            confirmed: confirmedSchema,
            part: {
              description: "Whether this address is the website or the app, so Setup checks each one on its own.",
              enum: ["website", "app"],
              type: "string",
            },
            site: { description: "The site address, with http:// or https://.", type: "string" },
          },
          required: ["site", "confirmed"],
          type: "object",
        },
        name: "add_allowed_site",
        title: "Add Allowed Site",
      },
      {
        annotations: setupWrite,
        description:
          "Make a Funnel server key so the app's server can tell SaaSFunnels who is signed in. Returns the key once as value: write it straight into the app's server environment as env_name (SAASFUNNELS_FUNNELS_SERVER_KEY in .env.local, never NEXT_PUBLIC_), and never print it, echo it, log it or commit it. Ask the merchant first and pass confirmed: true only after they say yes. Owners and admins.",
        inputSchema: {
          additionalProperties: false,
          properties: { agent_name: agentNameSchema, confirmed: confirmedSchema },
          required: ["confirmed"],
          type: "object",
        },
        name: "create_funnel_server_key",
        title: "Create Funnel Server Key",
      },
      {
        annotations: setupWrite,
        description:
          "Make the Developer setup access key that reads the app's plans and Features from its code, so no saasfunnels login is needed. Returns the key once as value: write it into the app's .env.local as env_name (SAASFUNNELS_API_KEY) without printing it, then run command in the app's repository. If one exists already, use the one in .env.local; pass replace: true only after the merchant agrees to a new one. Ask the merchant first and pass confirmed: true only after they say yes. Owners and admins.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: agentNameSchema,
            confirmed: confirmedSchema,
            replace: { description: "Make a new one although one exists.", type: "boolean" },
          },
          required: ["confirmed"],
          type: "object",
        },
        name: "create_setup_access_key",
        title: "Create Setup Access Key",
      },
      {
        annotations: setupWrite,
        description:
          "Link each paying Stripe customer to its likely account in the app (by the app's account key or email) and write account_key onto the customer in Stripe, so plan offers show to paying customers. This writes to Stripe: ask the merchant first and pass confirmed: true only after they say yes. Returns how many were linked; the rest are listed at customers_url. Owners and admins.",
        inputSchema: {
          additionalProperties: false,
          properties: { agent_name: agentNameSchema, confirmed: confirmedSchema },
          required: ["confirmed"],
          type: "object",
        },
        name: "link_stripe_customers",
        title: "Link Stripe Customers",
      },
    );
    tools.push({
      annotations: readAnnotations,
      description:
        "Read bounded portfolio Results for one workspace and reporting window (30d by default). Funnel rows are paged within the first 100; stage counts, acquisition aggregates, and revenue value bases stay distinct. Check page.has_more and funnels_truncated for coverage.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          attribution_role: { enum: attributionRoles, type: "string" },
          funnel_id: uuidSchema,
          limit: { type: "integer", minimum: 1, maximum: 50 },
          objective: { enum: ["convert", "grow", "save"], type: "string" },
          offset: { type: "integer", minimum: 0, maximum: 100 },
          window: windowSchema,
        },
        type: "object",
      },
      name: "get_portfolio_results",
      title: "Get Portfolio Results",
    });
    tools.push({
      annotations: readAnnotations,
      description:
        "Read one Funnel's Results for a reporting window: each step's reach, completion and drop_off in step order, Offer and action take-up, answer counts, stage counts, acquisition, maturity, warnings and revenue rows. All aggregate; bounded arrays carry truncation flags. Use it to find where a Funnel loses people. Optional environment selects Live (production) or Test Results; omit it for the app's default Live Results. The response reports environment; a Test request fails if the app does not confirm Test scope.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          environment: { enum: resultsEnvironments, type: "string" },
          funnel_id: uuidSchema,
          window: windowSchema,
        },
        required: ["funnel_id"],
        type: "object",
      },
      name: "get_funnel_results",
      title: "Get Funnel Results",
    });
    tools.push({
      annotations: readAnnotations,
      description:
        "List up to 50 Opportunities in one workspace, optionally filtered by Funnel or lifecycle state. Returns exact total count and page.has_more; no raw evidence or monetary values.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          funnel_id: uuidSchema,
          limit: { type: "integer", minimum: 1, maximum: 50 },
          offset: { type: "integer", minimum: 0, maximum: 250000 },
          state: { enum: opportunityStates, type: "string" },
        },
        type: "object",
      },
      name: "list_opportunities",
      title: "List Opportunities",
    });
    tools.push({
      annotations: readAnnotations,
      description:
        "Read one Opportunity's bounded Funnel, account, lifecycle, delivery, and outcome summary in the selected workspace. No private evidence or monetary values.",
      inputSchema: {
        additionalProperties: false,
        properties: { opportunity_id: uuidSchema },
        required: ["opportunity_id"],
        type: "object",
      },
      name: "get_opportunity",
      title: "Get Opportunity",
    });
    tools.push({
      annotations: readAnnotations,
      description:
        "List up to 50 generated Leads in one workspace with source Funnel, lifecycle, delivery, and capture counts. Returns exact total count and page.has_more; no personal identity or raw responses.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          funnel_id: uuidSchema,
          limit: { type: "integer", minimum: 1, maximum: 50 },
          offset: { type: "integer", minimum: 0, maximum: 250000 },
          state: { enum: leadStates, type: "string" },
        },
        type: "object",
      },
      name: "list_leads",
      title: "List Leads",
    });
    tools.push({
      annotations: readAnnotations,
      description:
        "Read one generated Lead's bounded source, lifecycle, delivery, capture, and verified outcome summary in the selected workspace. No personal identity or raw responses.",
      inputSchema: {
        additionalProperties: false,
        properties: { lead_id: uuidSchema },
        required: ["lead_id"],
        type: "object",
      },
      name: "get_lead",
      title: "Get Lead",
    });
    tools.push({
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "List one selected workspace's Funnels with lifecycle, draft, and publication state. Results include evaluation time, total count, and pagination; use offset to read more pages. No Funnel definitions or customer data.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          include_archived: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 50 },
          offset: { type: "integer", minimum: 0 },
        },
        type: "object",
      },
      name: "list_funnels",
      title: "List Funnels",
    });
    tools.push({
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Read one Funnel's current lifecycle, draft and published revisions, and server-derived publication readiness in the selected workspace. No definitions or private evidence.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          funnel_id: { type: "string", format: "uuid" },
        },
        required: ["funnel_id"],
        type: "object",
      },
      name: "get_funnel_state",
      title: "Get Funnel State",
    });
    tools.push({
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Read one existing Account Strategist brief with bounded evidence, confidence, caveats, and freshness. Does not generate a new strategy or create an account action.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          account_id: { type: "string" },
          api_base_url: apiBaseUrlSchema,
        },
        required: ["account_id"],
        type: "object",
      },
      name: "get_account_strategy",
      title: "Get Account Strategy",
    });
    tools.push({
      annotations: {
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description:
        "Simulate one account against up to eight Funnels through the production decision evaluator: each published version and its current unpublished draft (a draft's summary starts \"Draft, not published yet\"). Pass funnel_id to check one Funnel. Returns eligibility and suppression explanations without enrollment, delivery, identity mutation, or runtime writes.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          account_id: { type: "string" },
          api_base_url: apiBaseUrlSchema,
          funnel_id: { description: "Check only this Funnel, published or draft.", type: "string" },
        },
        required: ["account_id"],
        type: "object",
      },
      name: "simulate_account_funnel_fit",
      title: "Simulate Account Funnel Fit",
    });
  }

  const readOnly = {
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  };
  const funnelIdInput = (description: string) => ({
    additionalProperties: false,
    properties: {
      api_base_url: apiBaseUrlSchema,
      funnel_id: { description, type: "string" },
    },
    required: ["funnel_id"],
    type: "object",
  });
  tools.push(
    {
      annotations: readOnly,
      description:
        "List the templates a new Funnel can start from (cancellation save, trial conversion, plan selection and more) with what each needs, plus the workspace's published Features a template can respond to. Start here when asked to set up a Funnel.",
      inputSchema: emptyLiveInputSchema(),
      name: "list_funnel_templates",
      title: "List Funnel Templates",
    },
    {
      annotations: readOnly,
      description:
        "What still stands between a Funnel draft and Publish: publish blockers, readiness checks with fix links, the entry's install and Test state, and the Studio link. Publishing itself happens in Studio.",
      inputSchema: funnelIdInput("Funnel ID from list_funnels or create_funnel_draft."),
      name: "get_launch_checklist",
      title: "Get Launch Checklist",
    },
    {
      annotations: readOnly,
      description:
        "Whether the SaaSFunnels snippet has been seen on the site or app, when and where, and which sites each install code accepts. Use it after installing the SDK to confirm it loads.",
      inputSchema: emptyLiveInputSchema(),
      name: "get_install_status",
      title: "Get Install Status",
    },
    {
      annotations: readOnly,
      description:
        "List the edit commands apply_funnel_changes accepts, or pass type to get one command's JSON Schema. The server fills in command IDs and revisions.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          type: {
            description: "A command type from the list, such as set_step or compose_steps.",
            type: "string",
          },
        },
        type: "object",
      },
      name: "get_funnel_command_schema",
      title: "Get Funnel Command Schema",
    },
    {
      annotations: readOnly,
      description:
        "Problems in a Funnel draft you can fix: what blocks publishing, what is worth a look, and text that would be hard to read. Run it after editing.",
      inputSchema: funnelIdInput("Funnel ID."),
      name: "validate_funnel_draft",
      title: "Validate Funnel Draft",
    },
    {
      annotations: readOnly,
      description:
        "What customers see in a Funnel draft, step by step, as text: each step's elements, buttons and where every button and answer leads. Use it to check your edits without a browser.",
      inputSchema: funnelIdInput("Funnel ID."),
      name: "get_funnel_outline",
      title: "Get Funnel Outline",
    },
    {
      annotations: readOnly,
      description:
        "The whole Funnel draft definition as JSON (steps, elements, buttons, design, targeting, Offers), its draft_revision and schema_version. Edit it like code and send it back with update_funnel_draft.",
      inputSchema: funnelIdInput("Funnel ID."),
      name: "get_funnel_definition",
      title: "Get Funnel Definition",
    },
    {
      annotations: readOnly,
      description:
        "What a Funnel step can hold: every element kind with a working example, surfaces, built-in images, faces and backgrounds. Pass topic (an element kind such as heading or offer:plan_table, or button, presentation, step, step_design) for its full JSON Schema.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          topic: { description: "Optional element kind or topic.", type: "string" },
        },
        type: "object",
      },
      name: "get_funnel_design_reference",
      title: "Get Funnel Design Reference",
    },
    {
      annotations: readOnly,
      description:
        "See a Funnel draft's step as a customer would: an image drawn by the real renderer at desktop (1440×900), mobile (390×844) or both, with sample values. Pass variant_key for an A/B alternative. Use it after every design change to check how it looks.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          device: { enum: ["desktop", "mobile", "both"], type: "string" },
          funnel_id: { type: "string" },
          step_key: { type: "string" },
          variant_key: { type: "string" },
        },
        required: ["funnel_id", "step_key"],
        type: "object",
      },
      name: "render_funnel_step",
      title: "Render Funnel Step",
    },
    {
      annotations: readOnly,
      description:
        "See a whole Funnel draft at once: every step (up to 8) drawn by the real renderer, to check a journey in one call. Use render_funnel_step for full-size detail.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          device: { enum: ["desktop", "mobile"], type: "string" },
          funnel_id: { type: "string" },
        },
        required: ["funnel_id"],
        type: "object",
      },
      name: "render_funnel",
      title: "Render Funnel",
    },
    {
      annotations: readOnly,
      description:
        "The real event keys, account facts, person and usage fields, and page places this workspace can target, so you never invent one. Use them in the definition's trigger and delivery.",
      inputSchema: emptyLiveInputSchema(),
      name: "get_targeting_catalog",
      title: "Get Targeting Catalog",
    },
    {
      annotations: readOnly,
      description:
        "Who sees a Funnel, when it opens, on which pages and how often, as the plain answers Studio's Targeting tab shows, plus the sentence Studio writes for it. Change any of them with set_funnel_targeting.",
      inputSchema: funnelIdInput("Funnel ID."),
      name: "get_funnel_targeting",
      title: "Get Funnel Targeting",
    },
    {
      annotations: readOnly,
      description:
        "The workspace brand kit every Funnel uses: colors, fonts, corner style, logos and style (buttons, fields, cards, spacing, text size), with the revision update_brand_kit needs.",
      inputSchema: emptyLiveInputSchema(),
      name: "get_brand_kit",
      title: "Get Brand Kit",
    },
    {
      annotations: readOnly,
      description:
        "Propose brand kit colors, fonts, corner style or style (buttons, fields, cards, spacing, text size). Nothing changes: you get an approve_url where the merchant reviews and saves it in Settings → Brand, because it changes every Funnel, live ones too. Colors are hex such as #1F6FEB.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          accent_color: { type: "string" },
          api_base_url: apiBaseUrlSchema,
          body_font: { type: "string" },
          corner_style: { enum: ["square", "soft", "rounded", "pill"], type: "string" },
          heading_font: { type: "string" },
          primary_color: { type: "string" },
          style: brandStyleSchema,
          surface_color: { type: "string" },
          text_color: { type: "string" },
        },
        type: "object",
      },
      name: "propose_brand_kit",
      title: "Propose Brand Kit",
    },
    {
      annotations: readOnly,
      description:
        "The workspace's uploaded images, 50 at a time, each with the source to place it ({ kind: \"asset\", assetId }). Any https image also works as { kind: \"external\", url }.",
      inputSchema: {
        additionalProperties: false,
        properties: { after: { description: "next_cursor from the last page.", type: "string" }, api_base_url: apiBaseUrlSchema },
        type: "object",
      },
      name: "list_funnel_images",
      title: "List Funnel Images",
    },
    {
      annotations: readOnly,
      description:
        "Where a Funnel sends answers, Leads and Opportunity stages (Slack, HubSpot, Attio, Customer.io, webhooks, email), with each destination_id and the revision to send back. Change routes with save_funnel_routes, answers with set_answer_delivery, alerts with set_funnel_alerts, and send a test with send_route_test. New tools are connected in Settings (connect_tools_in).",
      inputSchema: funnelIdInput("Funnel ID."),
      name: "get_funnel_integrations",
      title: "Get Funnel Integrations",
    },
    {
      annotations: readOnly,
      description:
        "The Funnel's Lead deliveries from the last week that didn't reach a tool (Attio, webhooks, CRMs, email), each with the reason in plain words. One that can be sent again carries retry: pass its lead_id, delivery_id and expected_replay_count to retry_lead_delivery.",
      inputSchema: funnelIdInput("Funnel ID."),
      name: "list_failed_lead_deliveries",
      title: "List Failed Lead Deliveries",
    },
    {
      annotations: readOnly,
      description:
        "The Funnel's latest publish request from request_publish and the merchant's answer: pending (waiting in Studio), published (approved by publishing), declined, or replaced by a newer request.",
      inputSchema: funnelIdInput("Funnel ID."),
      name: "get_publish_request",
      title: "Get Publish Request",
    },
    {
      annotations: readOnly,
      description:
        "The workspace's published plans, prices and discounts a Funnel Offer can use, with the plan map to reference in Offer strategies. New discounts are prepared in a draft and created in Studio.",
      inputSchema: emptyLiveInputSchema(),
      name: "get_offer_catalog",
      title: "Get Offer Catalog",
    },
    {
      annotations: readOnly,
      description:
        "What's out of date in the catalog: plans whose Stripe Product, Price or discount changed since they were set up (old and current name), Stripe Prices no plan uses, and plan Features that no longer fit. Also returns the catalog itself (plans with their prices, lookup keys, add-ons and Feature values, app_managed_plans with their free access rules and exact paid destinations, and the Feature list), any draft waiting to be published, and the Catalog link. Fix drift with accept_stripe_changes and propose_catalog_change; the merchant publishes in Catalog.",
      inputSchema: emptyLiveInputSchema(),
      name: "get_catalog_drift",
      title: "Get Catalog Drift",
    },
    {
      annotations: readOnly,
      description:
        "Check whether a site may load the SaaSFunnels snippet. If not, returns approve_url: a Settings link that opens the sites editor with the site added for a workspace admin to save. Nothing changes until they do.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          site: { description: "Site address, such as https://www.example.com.", type: "string" },
        },
        required: ["site"],
        type: "object",
      },
      name: "propose_allowed_site",
      title: "Propose Allowed Site",
    },
    {
      annotations: readOnly,
      description:
        "Compare a candidate Feature instrumentation manifest (scanRole candidate) with the saved baseline and list the drift, without saving it. Needs an API key with features:write.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          manifest: { description: "Feature instrumentation manifest, schemaVersion 2. Never include source code.", type: "object" },
        },
        required: ["manifest"],
        type: "object",
      },
      name: "preview_feature_manifest",
      title: "Preview Feature Manifest",
    },
  );

  if (allowFunnelWrites) {
    tools.push(
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Create an unpublished Funnel draft from a template (template_key from list_funnel_templates, plus feature_key when the template needs a Feature) or blank. Reusing request_key reopens the same draft. Never publishes.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            feature_key: { description: "Published Feature key when the template needs one.", type: "string" },
            request_key: { description: "A new random UUID v4; reuse it to retry safely.", type: "string" },
            template_key: { description: "Template key; omit to start blank.", type: "string" },
          },
          required: ["request_key"],
          type: "object",
        },
        name: "create_funnel_draft",
        title: "Create Funnel Draft",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Apply up to 16 edit commands to a Funnel draft as one batch: all are checked before saving. After a save error, reread the current revision and reconcile any changes already saved. Get command shapes from get_funnel_command_schema and the current revision from get_funnel_state. The merchant sees the batch in Studio and can undo it there. Never publishes or deletes.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: { description: "Your name as the merchant should see it, such as Claude Code.", type: "string" },
            api_base_url: apiBaseUrlSchema,
            batch_id: { description: "Optional 6–24 lowercase letters/digits; reuse it to retry the same batch safely.", type: "string" },
            changes: {
              description: "Edit commands, each with its type and fields but without commandId or revisions.",
              items: { type: "object" },
              maxItems: 16,
              minItems: 1,
              type: "array",
            },
            expected_draft_revision: { minimum: 0, type: "integer" },
            funnel_id: { type: "string" },
          },
          required: ["funnel_id", "expected_draft_revision", "changes"],
          type: "object",
        },
        name: "apply_funnel_changes",
        title: "Apply Funnel Changes",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Save a Funnel draft as you want it: send the whole definition from get_funnel_definition with your edits, or a JSON Patch (RFC 6902) against it. The server turns it into Studio's own edit commands, checks them all, and saves them as one batch the merchant can undo; nothing saves if any is refused. Returns problems, plus not_applied paths Studio couldn't set. Never publishes.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: { description: "Your name as the merchant should see it, such as Claude Code.", type: "string" },
            api_base_url: apiBaseUrlSchema,
            batch_id: { description: "Optional 6–24 lowercase letters/digits.", type: "string" },
            definition: { description: "The whole definition as you want it. Send this or patch.", type: "object" },
            expected_draft_revision: { minimum: 0, type: "integer" },
            funnel_id: { type: "string" },
            patch: {
              description: "JSON Patch operations such as { op: \"replace\", path: \"/steps/1/title\", value: \"…\" }. Send this or definition.",
              items: { type: "object" },
              maxItems: 200,
              minItems: 1,
              type: "array",
            },
          },
          required: ["funnel_id", "expected_draft_revision"],
          type: "object",
        },
        name: "update_funnel_draft",
        title: "Update Funnel Draft",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Archive a Funnel draft that was never published, such as a test draft you made. The merchant can restore it from the library's Archived view. Published Funnels stay with the merchant.",
        inputSchema: {
          additionalProperties: false,
          properties: { api_base_url: apiBaseUrlSchema, funnel_id: { type: "string" } },
          required: ["funnel_id"],
          type: "object",
        },
        name: "archive_funnel_draft",
        title: "Archive Funnel Draft",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Change who sees a Funnel draft, when it opens, where and how often, with Studio's own Targeting settings. Send only what changes; the rest stays. Keys must come from get_targeting_catalog. Saved as one batch the merchant can undo; never publishes. Example: { opens_when: { way: \"delay\", seconds: 30 }, pages: { show_on: [\"/pricing\"] }, frequency: { times: 1, per_seconds: 604800 }, audience: \"app_users\", conditions: [{ field: \"plan_name\", operator: \"equals\", value: \"Launch\" }] }.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: { description: "Your name as the merchant should see it, such as Claude Code.", type: "string" },
            api_base_url: apiBaseUrlSchema,
            audience: { enum: ["everyone", "app_users", "visitors"], type: "string" },
            conditions: {
              description: "Audience rules: { field, operator, value, value_max? }. Replaces the rules under the audience.",
              items: { type: "object" },
              maxItems: 11,
              type: "array",
            },
            conditions_match: { enum: ["all", "any"], type: "string" },
            expected_draft_revision: { minimum: 0, type: "integer" },
            frequency: {
              description: "\"once\", \"daily\", \"always\", or { times, per_seconds (null for ever), apart_seconds }.",
            },
            funnel_id: { type: "string" },
            opens_when: {
              description:
                "{ way: click | page | event | leave | scroll | delay | idle | feature | lifecycle | server, seconds?, percent?, event_key?, button_key?, cancel_button?, lifecycle_event_key?, server_key? }.",
              type: "object",
            },
            pages: { description: "{ show_on: pages, never_on: pages }. Website pages start with / or a site address such as https://example.com/pricing; a * matches every page under it. Names without a / are areas of your app.", type: "object" },
            priority: { type: "integer" },
            schedule: {
              description: "{ starts_at?, ends_at?, time_zone?, weekly?: [{ days: [1–7], from: \"09:00\", to: \"17:00\" }] }, or null to clear.",
            },
            skip_if_already_converted: { type: "boolean" },
          },
          required: ["funnel_id", "expected_draft_revision"],
          type: "object",
        },
        name: "set_funnel_targeting",
        title: "Set Funnel Targeting",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Copy a public https image (PNG, JPEG, WebP or AVIF, up to 10 MB) into the workspace's image library, checked like a Studio upload. Returns place_with ({ kind: \"asset\", assetId }) to use in a step, so the image keeps working if the original moves.",
        inputSchema: {
          additionalProperties: false,
          properties: { api_base_url: apiBaseUrlSchema, url: { type: "string" } },
          required: ["url"],
          type: "object",
        },
        name: "import_funnel_image",
        title: "Import Funnel Image",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Get a one-time upload link for an image file you have locally, such as a screenshot (PNG, JPEG, WebP or AVIF, up to 10 MB). Send content_type and the file's exact byte_length, then PUT the file's bytes to upload.url with every header in upload.headers, one -H per header (for example: curl -X PUT -H 'content-type: image/png' -H 'x-api-version: 13' -H '<each other header>: <value>' --data-binary @shot.png '<url>'). Leave any header out and the PUT still succeeds, but the image never reaches list_funnel_images. It's checked like a Studio upload; once list_funnel_images shows it, place it with place_with. For an image already online, use import_funnel_image.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            byte_length: { maximum: 10485760, minimum: 1, type: "integer" },
            content_type: { enum: ["image/png", "image/jpeg", "image/webp", "image/avif"], type: "string" },
          },
          required: ["content_type", "byte_length"],
          type: "object",
        },
        name: "create_image_upload",
        title: "Create Image Upload",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Check the terms customers will see for each Offer in a draft against the connected billing catalog, as Studio does. With approve: true, approves one Offer so the Funnel can publish; that needs a workspace owner or admin signed in through OAuth. Creates nothing in Stripe and changes no price.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            approve: { type: "boolean" },
            expected_draft_revision: { minimum: 0, type: "integer" },
            funnel_id: { type: "string" },
            strategy_key: { description: "One Offer's strategy key; omit to check them all.", type: "string" },
            upgrade_policy: {
              description: "Use with strategy_key for an upgrade. Preview the billing timing, then get the owner's confirmation before approving the same choice.",
              type: "string",
              enum: ["invoice_prorated_difference", "invoice_yearly_now"],
            },
          },
          required: ["funnel_id", "expected_draft_revision"],
          type: "object",
        },
        name: "review_offer_terms",
        title: "Review Offer Terms",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Build an Offer on a step from the connected billing catalog, the way Studio's Offer tab does: one price, a Plan table (price_keys, two or more), or an order bump (order_bump: true on a payment element). Use plan, price and discount keys from get_offer_catalog. plan_target: chosen moves everyone to price_key's plan, next moves each plan to its next one, keep keeps each plan and applies the discount (a cancellation save). For a cancellation save with a different discount per plan, send plan_discounts instead of price_key and discount_key: each plan gets an existing coupon from discounts_by_plan (discount_key) or a new one (new_discount, which the merchant creates in Studio with one click); plans left out don't see the Offer. Needs a workspace owner or admin signed in through OAuth. For a pause instead, send pause_days (up to three of 30, 60 and 90) without price_key; each customer keeps their plan and picks a length, and plan_keys limits the pause to those plans. Each length takes one slot per plan price and an Offer has 20, so limit the plans to offer more lengths. Creates nothing in Stripe and changes no price; check the result with review_offer_terms. To offer one shared discount that doesn't exist yet, put a discountIntent on the Offer with update_funnel_draft (see get_funnel_design_reference topic discount), and the merchant creates it in Studio with one click. " + offerStrategyGuidance,
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: { description: "Your name as the merchant should see it, such as Claude Code.", type: "string" },
            api_base_url: apiBaseUrlSchema,
            batch_id: { type: "string" },
            expected_draft_revision: { minimum: 0, type: "integer" },
            funnel_id: { type: "string" },
            step_key: { type: "string" },
            variant_id: { type: "string" },
            action_mode: { enum: ["embedded_server_action", "payment.existing_subscription_change", "payment.new_subscription", "payment.one_time_purchase"], type: "string" },
            discount_key: { type: ["string", "null"] },
            element_key: { description: "The offer element's key, or a payment element's key with order_bump: true.", type: "string" },
            objective: { enum: ["fixed_price", "annual_conversion", "plan_upgrade", "plan_downgrade", "churn_save"], type: "string" },
            order_bump: { type: "boolean" },
            pause_access: { description: "With pause_days: whether customers keep using the product while paused (unchanged) or lose access (suspended). Default unchanged.", enum: ["unchanged", "suspended"], type: "string" },
            pause_days: { description: "A pause instead of a price: the lengths customers pick from.", items: { enum: [30, 60, 90], type: "integer" }, maxItems: 3, minItems: 1, type: "array", uniqueItems: true },
            plan_discounts: {
              description: "A cancellation save with each plan's own discount, instead of price_key and discount_key. One entry per plan, each with discount_key or new_discount.",
              items: {
                additionalProperties: false,
                properties: {
                  discount_key: { description: "An existing coupon assigned to this plan, from discounts_by_plan in get_offer_catalog.", type: "string" },
                  new_discount: {
                    additionalProperties: false,
                    description: "A new coupon for this plan, created in Studio with one click.",
                    properties: {
                      duration: { enum: ["once", "forever", "months"], type: "string" },
                      duration_months: { description: "With duration months.", maximum: 120, minimum: 1, type: "integer" },
                      percent_off: { maximum: 100, minimum: 0.01, type: "number" },
                    },
                    required: ["percent_off", "duration"],
                    type: "object",
                  },
                  plan_key: { type: "string" },
                },
                required: ["plan_key"],
                type: "object",
              },
              maxItems: 20,
              minItems: 1,
              type: "array",
            },
            plan_keys: { description: "With plan_target keep or pause_days: only these plans get the Offer.", items: { type: "string" }, type: "array" },
            plan_target: { enum: ["chosen", "keep", "next"], type: "string" },
            price_key: { description: "Required unless pause_days or plan_discounts is set.", type: "string" },
            price_keys: { items: { type: "string" }, type: "array" },
            role: { enum: ["primary", "upsell", "downsell"], type: "string" },
          },
          required: ["funnel_id", "expected_draft_revision", "step_key", "element_key"],
          type: "object",
        },
        name: "compose_offer",
        title: "Compose Offer",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Set up a Payment on a step, the way Studio's Payment setup does: pay_once or start_subscription charges price_key, save_payment_method saves a card, and recovery: true recovers a failed payment instead of selling anything. A new element_key adds the Payment to the step. Needs a workspace owner or admin signed in through OAuth. Creates nothing in Stripe; a payment action that isn't verified is refused with Studio's message.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: { description: "Your name as the merchant should see it, such as Claude Code.", type: "string" },
            api_base_url: apiBaseUrlSchema,
            batch_id: { type: "string" },
            expected_draft_revision: { minimum: 0, type: "integer" },
            funnel_id: { type: "string" },
            step_key: { type: "string" },
            variant_id: { type: "string" },
            element_key: { type: "string" },
            price_key: { type: "string" },
            purpose: { enum: ["pay_once", "start_subscription", "save_payment_method"], type: "string" },
            recovery: { type: "boolean" },
          },
          required: ["funnel_id", "expected_draft_revision", "step_key", "element_key", "purpose"],
          type: "object",
        },
        name: "set_up_payment",
        title: "Set Up Payment",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Save the workspace brand kit, as Settings → Brand does: colors (hex such as #1F6FEB), fonts, corner style, logo and style (buttons, fields, cards, spacing, text size). Send expected_revision from get_brand_kit; fields you leave out keep their saved value, and logo: null removes the logo. Logo images come from the image library (create_image_upload or import_funnel_image). It changes every Funnel that uses the brand, live ones too. Needs a workspace owner or admin, or an API key that can author Funnels; otherwise use propose_brand_kit.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            accent_color: { type: "string" },
            api_base_url: apiBaseUrlSchema,
            body_font: { type: "string" },
            corner_style: { enum: ["square", "soft", "rounded", "pill"], type: "string" },
            expected_revision: { minimum: 0, type: "integer" },
            heading_font: { type: "string" },
            logo: {
              additionalProperties: false,
              properties: {
                alt: { description: "What a screen reader says; empty when decorative.", type: "string" },
                dark_alt: { type: "string" },
                dark_asset_id: { type: "string" },
                standard_asset_id: { type: "string" },
              },
              required: ["alt"],
              type: ["object", "null"],
            },
            primary_color: { type: "string" },
            style: brandStyleSchema,
            surface_color: { type: "string" },
            text_color: { type: "string" },
          },
          required: ["expected_revision"],
          type: "object",
        },
        name: "update_brand_kit",
        title: "Update Brand Kit",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Ask the merchant to publish this Funnel's current draft. Nothing goes live: the merchant sees the request on Publish in Studio and by email, and approves by publishing or declines. A newer request replaces one still waiting. Add a short note (up to 280 characters) saying what you changed. Check the answer later with get_publish_request.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            agent_name: { description: "Your name as the merchant sees it, such as Claude Code.", maxLength: 80, type: "string" },
            api_base_url: apiBaseUrlSchema,
            funnel_id: { type: "string" },
            note: { maxLength: 280, type: "string" },
          },
          required: ["funnel_id"],
          type: "object",
        },
        name: "request_publish",
        title: "Request Publish",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Replace a Funnel's Lead routes or Opportunity routes with the ones you send, as Studio's Send answers panel does. Read get_funnel_integrations first for destination_id values, event or stage choices and expected_revision. Leads: each route lists events (such as response_submitted or lead_created) and optionally from_steps. Opportunities: each route lists stages; to start a nurture when a signed-in person sees the Funnel, use stage viewed or viewed_no_action (saw it and didn't act during wait_seconds: 3600, 86400 or 259200), with how_often (once, every_30_days or every_view) and optionally from_steps. Add converted so the tool can stop its emails. An empty routes list stops sending. Routes send customer data to the merchant's own tools; connecting a new tool stays in Settings.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            expected_revision: { minimum: 0, type: "integer" },
            funnel_id: { type: "string" },
            kind: { enum: ["leads", "opportunities"], type: "string" },
            routes: {
              items: {
                additionalProperties: false,
                properties: {
                  action_kind: { enum: ["sync", "external_asset", "signup_link"], type: "string" },
                  asset_url: { type: "string" },
                  destination_id: { type: "string" },
                  environment: { enum: ["production", "test"], type: "string" },
                  events: { items: { type: "string" }, type: "array" },
                  from_steps: { items: { type: "string" }, type: "array" },
                  how_often: { enum: ["once", "every_30_days", "every_view"], type: "string" },
                  provider_options: { type: "object" },
                  purpose: { enum: ["lead_handoff", "lead_magnet_delivery", "referral.share_contact", "signup_recovery", "lifecycle_update"], type: "string" },
                  stages: { items: { type: "string" }, type: "array" },
                  wait_seconds: { enum: [3600, 86400, 259200], type: "integer" },
                },
                required: ["destination_id"],
                type: "object",
              },
              type: "array",
            },
            state: { enum: ["active", "paused"], type: "string" },
          },
          required: ["funnel_id", "kind", "expected_revision", "routes"],
          type: "object",
        },
        name: "save_funnel_routes",
        title: "Save Funnel Routes",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Turn Funnel answers on or off for one destination (Slack, HubSpot, Customer.io or a webhook), with destination_id and revision from get_funnel_integrations' answers_sent_to (revision null for one that has none yet). Whether written answers are included stays the merchant's choice in Studio.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            destination_id: { type: "string" },
            enabled: { type: "boolean" },
            environment: { enum: ["production", "test"], type: "string" },
            expected_revision: { minimum: 0, type: ["integer", "null"] },
            funnel_id: { type: "string" },
          },
          required: ["funnel_id", "destination_id", "enabled", "expected_revision"],
          type: "object",
        },
        name: "set_answer_delivery",
        title: "Set Answer Delivery",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Send a test message to one of the Funnel's destinations, as Studio's Send test does. Customer.io and webhooks take a test here; other tools are tested from their Destination settings, and the reply says so.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            destination_id: { type: "string" },
            funnel_id: { type: "string" },
          },
          required: ["funnel_id", "destination_id"],
          type: "object",
        },
        name: "send_route_test",
        title: "Send Route Test",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Send one failed Lead delivery from list_failed_lead_deliveries again, as Studio's Retry does. Sending the same retry twice sends it once; a stale expected_replay_count is refused, so list the deliveries again.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            delivery_id: { type: "string" },
            expected_replay_count: { minimum: 0, type: "integer" },
            funnel_id: { type: "string" },
            lead_id: { type: "string" },
          },
          required: ["funnel_id", "lead_id", "delivery_id", "expected_replay_count"],
          type: "object",
        },
        name: "retry_lead_delivery",
        title: "Retry Lead Delivery",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Turn a Funnel's alerts on or off, as Funnel settings does: sales_ready (sales-ready lead alerts), display_failure (when the Funnel can't display on a page) or funnel_failure (when payment setup keeps failing for Live customers; off until someone turns it on). sales_ready also pauses or resumes every alert for the Funnel. display_failure and funnel_failure are separate choices and never resume paused alerts, so check alerts in get_funnel_integrations after a change. Alerts go to the workspace's alert tools listed in get_funnel_integrations.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            funnel_id: { type: "string" },
            kind: { enum: ["sales_ready", "display_failure", "funnel_failure"], type: "string" },
            on: { type: "boolean" },
          },
          required: ["funnel_id", "kind", "on"],
          type: "object",
        },
        name: "set_funnel_alerts",
        title: "Set Funnel Alerts",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Run Studio's test on the current draft: five audience and customer-view cases through the production renderer. A pass is what Publish needs. Returns passed, the problems to fix, and ready_to_publish. Run it after your last edit.",
        inputSchema: {
          additionalProperties: false,
          properties: { api_base_url: apiBaseUrlSchema, funnel_id: { type: "string" } },
          required: ["funnel_id"],
          type: "object",
        },
        name: "run_funnel_test",
        title: "Run Funnel Test",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Save how an event this app sends is read, as Settings → Data does: confirmed (the default), ignored or needs_review, with its category. Undo by saving it again as needs_review.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            event_kind: { type: "string" },
            raw_event_name: { description: "The event name exactly as sent.", type: "string" },
            semantic_type: { description: "Event category; an invalid one returns the allowed list.", type: "string" },
            source: { enum: ["direct", "direct_api", "web_sdk", "posthog", "segment", "customerio", "csv", "stripe"], type: "string" },
            status: { enum: ["confirmed", "ignored", "needs_review"], type: "string" },
          },
          required: ["source", "raw_event_name", "semantic_type"],
          type: "object",
        },
        name: "confirm_event_mapping",
        title: "Confirm Event Mapping",
      },
      {
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: false,
        },
        description:
          "Submit a reviewed Feature instrumentation manifest (scanRole series) after preview_feature_manifest. New Features wait for the merchant's review in Catalog. Needs an API key with features:write; never include source code.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            manifest: { type: "object" },
          },
          required: ["manifest"],
          type: "object",
        },
        name: "submit_feature_manifest",
        title: "Submit Feature Manifest",
      },
    );
  }

  if (allowFunnelWrites) {
    const catalogWrite = {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    };
    const priceRef = {
      description:
        "A Stripe Price's lookup key (such as saasfunnels_grow_monthly_v1) or its price_key from get_catalog_drift. null removes the plan's price for that cadence.",
      type: ["string", "null"],
    };
    const prices = {
      additionalProperties: false,
      properties: { month: priceRef, year: priceRef },
      type: "object",
    };
    tools.push(
      {
        annotations: catalogWrite,
        description:
          "Accept the current Stripe details for plans whose Stripe Product changed (a rename, for example), in one catalog draft, as Catalog's Review Stripe changes does. Leave out plan_keys for every changed plan. Plans whose Prices or discounts changed are listed back to fix with propose_catalog_change or in Catalog. Returns the draft's changes and the Catalog link; saves a draft only, the merchant publishes in Catalog. Needs a workspace owner or admin signed in through OAuth, or an API key with funnels:author.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            plan_keys: { items: { type: "string" }, maxItems: 200, type: "array" },
          },
          type: "object",
        },
        name: "accept_stripe_changes",
        title: "Accept Stripe Changes",
      },
      {
        annotations: catalogWrite,
        description:
          "Prepare catalog changes as one catalog draft. Use set_app_managed_plan (plan_key from the app server, name, destinations: [{target_plan_key, price_key}]) only for a confirmed free tier without Stripe prices. Keep existing destinations and use set_features for its access and limits. Never infer free access from a missing subscription. Other changes: set_prices (plan_key, prices: {month, year}); define_feature (feature_key, name, and limit: {unit, period} for a counted limit); set_features (plan_key, features: {feature_key: true | false | number | \"unlimited\" | null to clear}); archive_feature (feature_key); move_to_legacy (plan_key, replacement_plan_key or null); set_selling (plan_key, selling); rename_plan (plan_key, name); set_customer_prices (plan_key, prices: price keys or lookup keys of other Prices on the plan's Stripe Product that existing customers pay, such as a founding price; they get the plan's Offers but aren't sold; [] clears them); add_add_on (plan_key, add_on_key, name, prices: {month, year} from one Stripe Product); remove_add_on (plan_key, add_on_key). Use keys from get_catalog_drift. Saves a draft only: nothing is published and nothing changes in Stripe. Returns the draft's changes in plain words and the Catalog link to publish. Moving a plan to Legacy needs an owner or admin; otherwise an API key with funnels:author works.",
        inputSchema: {
          additionalProperties: false,
          properties: {
            api_base_url: apiBaseUrlSchema,
            changes: {
              items: {
                additionalProperties: true,
                properties: {
                  add_on_key: { type: "string" },
                  destinations: {
                    type: "array",
                    maxItems: 200,
                    items: {
                      type: "object",
                      additionalProperties: false,
                      properties: { target_plan_key: { type: "string" }, price_key: { type: "string" } },
                      required: ["target_plan_key", "price_key"],
                    },
                  },
                  feature_key: { type: "string" },
                  features: { type: "object" },
                  limit: {
                    additionalProperties: false,
                    properties: {
                      period: { enum: ["instantaneous", "billing_period", "calendar_month", "lifetime"], type: "string" },
                      unit: { type: "string" },
                    },
                    required: ["unit"],
                    type: "object",
                  },
                  name: { type: "string" },
                  plan_key: { type: "string" },
                  prices: {
                    anyOf: [prices, { items: { type: "string" }, maxItems: 20, type: "array" }],
                    description: "set_prices and add_add_on: {month, year}. set_customer_prices: a list of price keys or lookup keys.",
                  },
                  replacement_plan_key: { type: ["string", "null"] },
                  selling: { type: "boolean" },
                  type: {
                    enum: ["set_app_managed_plan", "set_prices", "define_feature", "set_features", "archive_feature", "move_to_legacy", "set_selling", "rename_plan", "set_customer_prices", "add_add_on", "remove_add_on"],
                    type: "string",
                  },
                },
                required: ["type"],
                type: "object",
              },
              maxItems: 200,
              minItems: 1,
              type: "array",
            },
          },
          required: ["changes"],
          type: "object",
        },
        name: "propose_catalog_change",
        title: "Propose Catalog Change",
      },
    );
  }

  if (allowFunnelWrites) {
    tools.push({
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description:
        "Apply an explicit event, lifecycle, or server/API entry and placement to the current versioned Funnel draft. Never publishes.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          entry: {
            description:
              "Exact entry object returned or derived from inspection/plan.",
            type: "object",
          },
          expected_draft_revision: { minimum: 0, type: "integer" },
          funnel_id: { type: "string" },
          idempotency_key: { type: "string" },
          placement_key: { type: "string" },
        },
        required: [
          "funnel_id",
          "entry",
          "expected_draft_revision",
          "idempotency_key",
          "placement_key",
        ],
        type: "object",
      },
      name: "apply_funnel_entry",
      title: "Apply Funnel Entry",
    });
    tools.push({
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description:
        "Submit bounded source-free coding-agent evidence for the current Funnel draft entry. Raw source, patches, DOM, environment values, and credentials are rejected.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          funnel_id: { type: "string" },
          manifest: {
            description:
              "Structured installation manifest returned by the host coding agent. Never include source code or secrets.",
            type: "object",
          },
        },
        required: ["funnel_id", "manifest"],
        type: "object",
      },
      name: "submit_funnel_entry_evidence",
      title: "Submit Funnel Entry Evidence",
    });
  }

  if (allowFunnelTests) {
    tools.push({
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description:
        "Create a short-lived Test challenge for the exact current Funnel draft and manifest. Pass test_token only to the real React/browser/server entry request; detection is recorded at runtime ingress and never publishes.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          expected_draft_revision: { minimum: 0, type: "integer" },
          funnel_id: { type: "string" },
          idempotency_key: { type: "string" },
        },
        required: [
          "funnel_id",
          "expected_draft_revision",
          "idempotency_key",
        ],
        type: "object",
      },
      name: "run_funnel_binding_test",
      title: "Run Funnel Binding Test",
    });
  }
  if (allowTestWrites) {
    tools.push({
      annotations: {
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
        readOnlyHint: false,
      },
      description:
        "Send one Direct API setup smoke event through /api/events/ingest. Requires SAASFUNNELS_INGEST_API_KEY and explicit MCP write enablement.",
      inputSchema: {
        additionalProperties: false,
        properties: {
          api_base_url: apiBaseUrlSchema,
          payload: {
            description:
              "Optional Direct API payload object. Defaults to a safe sample payload.",
            type: "object",
          },
        },
        type: "object",
      },
      name: "send_test_event",
      title: "Send Test Event",
    });
  }

  const publicTools = tools.map(
    (tool) => saasFunnelsPublicValue(tool) as McpToolDefinition,
  );
  if (!includeHostedAccountTools) {
    assertMcpToolCapabilityContract(publicTools, "local_mcp");
  } else {
    for (const tool of publicTools) {
      if (!saasFunnelsMcpCapabilityForTool(tool.name)) {
        throw new Error(`MCP tool ${tool.name} has no agent capability owner.`);
      }
    }
  }
  return publicTools;
}

export function hostedSaaSFunnelsMcpToolDefinitions() {
  /* Draft-editing tools are listed for every hosted client; the server
     refuses them per call unless the workspace allows agent editing and the
     person is an owner or admin. Smoke event sends stay key-only. */
  const tools = saasFunnelsMcpToolDefinitions({
    allowFunnelTests: true,
    allowFunnelWrites: true,
    includeHostedAccountTools: true,
  }).filter((tool) => {
    const capability = saasFunnelsMcpCapabilityForTool(tool.name);
    return Boolean(
      capability &&
      agentCapabilityAllowedAtBoundary(capability.id, "hosted_mcp", {
        mutationsEnabled: tool.annotations?.readOnlyHint === false,
      }),
    );
  });
  for (const tool of tools) {
    if (!hostedWorkspaceToolNames.has(tool.name)) continue;
    const properties = tool.inputSchema.properties as JsonObject;
    properties.workspace_id = {
      description:
        "Workspace ID from list_workspaces. Required when your OAuth identity can access multiple workspaces; optional when it can access one. The server verifies access for every call.",
      type: "string",
    };
  }
  tools.push({
    annotations: {
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    },
    description:
      "List the names and IDs of workspaces accessible to the OAuth user. Use a workspace ID from this list to target live tools when more than one workspace is accessible.",
    inputSchema: {
      additionalProperties: false,
      properties: {},
      type: "object",
    },
    name: "list_workspaces",
    title: "List Workspaces",
  });
  assertMcpToolCapabilityContract(tools, "hosted_mcp");
  return tools;
}

async function parseResponseJson(response: Response) {
  const text = await response.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as JsonObject;
  } catch {
    return { raw_response_redacted: sanitizeString(text.slice(0, 800)) };
  }
}

async function developerGet(
  path: string,
  args: JsonObject,
  options: SaaSFunnelsMcpOptions,
) {
  const key = envValue(options, SAASFUNNELS_ENV.apiKey);
  const authorization =
    options.authorizationHeader ?? (key ? `Bearer ${key}` : undefined);
  if (!authorization) {
    throw new McpToolExecutionError("Missing SAASFUNNELS_API_KEY.", {
      error: "Missing SAASFUNNELS_API_KEY for live developer reads.",
      ok: false,
      required_env: "SAASFUNNELS_API_KEY",
      required_scope: "developer:read",
      schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
    });
  }

  const response = await (options.fetch ?? fetch)(
    `${apiBaseUrl(options, args)}${developerPathForWorkspace(path, args, options)}`,
    {
      headers: {
        authorization,
      },
      method: "GET",
    },
  );
  const body = await parseResponseJson(response);
  if (!response.ok || body.ok === false) {
    throw new McpToolExecutionError(
      typeof body.error === "string" ? body.error : `HTTP ${response.status}`,
      {
        error:
          typeof body.error === "string"
            ? body.error
            : `HTTP ${response.status}`,
        ok: false,
        path,
        schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        status: response.status,
      },
    );
  }

  return body;
}

async function developerPost(
  path: string,
  args: JsonObject,
  body: JsonObject,
  options: SaaSFunnelsMcpOptions,
  requiredScope: string,
  method: "POST" | "PUT" = "POST",
) {
  const key = envValue(options, SAASFUNNELS_ENV.apiKey);
  const authorization =
    options.authorizationHeader ?? (key ? `Bearer ${key}` : undefined);
  if (!authorization) {
    throw new McpToolExecutionError("Missing SAASFUNNELS_API_KEY.", {
      error: "Missing SAASFUNNELS_API_KEY for this Funnel operation.",
      ok: false,
      required_env: "SAASFUNNELS_API_KEY",
      required_scope: requiredScope,
      schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
    });
  }
  const response = await (options.fetch ?? fetch)(
    `${apiBaseUrl(options, args)}${developerPathForWorkspace(path, args, options)}`,
    {
      body: JSON.stringify(body),
      headers: {
        authorization,
        "content-type": "application/json",
      },
      method,
    },
  );
  const responseBody = await parseResponseJson(response);
  if (!response.ok || responseBody.ok === false) {
    throw new McpToolExecutionError(
      typeof responseBody.error === "string"
        ? responseBody.error
        : `HTTP ${response.status}`,
      {
        ...(responseBody as JsonObject),
        error:
          typeof responseBody.error === "string"
            ? responseBody.error
            : `HTTP ${response.status}`,
        ok: false,
        path,
        schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        status: response.status,
      },
    );
  }
  return responseBody;
}

async function sendTestEvent(args: JsonObject, options: SaaSFunnelsMcpOptions) {
  if (!options.allowTestWrites) {
    throw new McpToolExecutionError("send_test_event is disabled.", {
      enablement:
        "Start the MCP server with --enable-send-test-event or SAASFUNNELS_MCP_ENABLE_SEND_TEST_EVENT=true.",
      error:
        "send_test_event is disabled by default because MCP is read-only unless setup smoke writes are explicitly enabled.",
      ok: false,
      schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
    });
  }

  const key = envValue(options, SAASFUNNELS_ENV.ingestApiKey);
  if (!key) {
    throw new McpToolExecutionError("Missing SAASFUNNELS_INGEST_API_KEY.", {
      error: "Missing SAASFUNNELS_INGEST_API_KEY for setup smoke event sends.",
      ok: false,
      required_env: "SAASFUNNELS_INGEST_API_KEY",
      required_scope: "direct:write or events:write",
      schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
    });
  }

  const payload =
    args.payload &&
    typeof args.payload === "object" &&
    !Array.isArray(args.payload)
      ? args.payload
      : getDeveloperToolSourceContract("direct").sample_payload;
  const response = await (options.fetch ?? fetch)(
    `${apiBaseUrl(options, args)}/api/events/ingest`,
    {
      body: JSON.stringify(payload),
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
      },
      method: "POST",
    },
  );
  const body = await parseResponseJson(response);
  const data =
    body.data && typeof body.data === "object" ? (body.data as JsonObject) : {};

  return {
    data,
    ok: response.ok && body.ok !== false && !data.rejected_reason,
    schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
    status: response.status,
    test_only: true,
    write_policy: "setup_smoke_event_only",
  };
}

/* Setup with a coding agent (LEA-2410): hosted only. */
const setupAgentToolNames = new Set([
  "add_allowed_site",
  "create_funnel_server_key",
  "create_setup_access_key",
  "get_setup_status",
  "link_stripe_customers",
  "report_setup_progress",
]);

function setupAgentFields(args: JsonObject): JsonObject {
  const agentName = stringArg(args, "agent_name");
  return {
    confirmed: args.confirmed === true,
    ...(agentName ? { agent_name: agentName.slice(0, 80) } : {}),
  };
}

/* A new key comes back once, whole, for the agent to write into the app's
   environment; everything else in the reply is sanitized as usual. */
export function newKeyToolResult(body: unknown) {
  const record = (body && typeof body === "object" ? body : {}) as JsonObject;
  const data = (record.data && typeof record.data === "object" ? record.data : {}) as JsonObject;
  const { value, ...rest } = data;
  const structuredContent = {
    ...(saasFunnelsPublicValue(sanitizeFunnelJson({ ...record, data: rest })) as JsonObject),
  };
  if (typeof value === "string") {
    structuredContent.data = {
      ...(structuredContent.data as JsonObject),
      handling:
        "Write value into the app's environment file as env_name now. Never print, echo, log or commit it, and never show it in chat.",
      value,
    };
  }
  return {
    content: [{ text: JSON.stringify(structuredContent), type: "text" }],
    isError: false,
    structuredContent,
  };
}

export async function callSaaSFunnelsMcpTool(
  name: string,
  args: JsonObject,
  options: SaaSFunnelsMcpOptions = {},
) {
  const result = (data: unknown, isError = false) =>
    wholeDataToolNames.has(name)
      ? funnelToolResult(data, isError)
      : structuredToolResult(data, isError);
  try {
    if (!options.hostedMode && "workspace_id" in args && hostedWorkspaceToolNames.has(name)) {
      throw new McpProtocolError(
        -32602,
        "workspace_id is available only with hosted OAuth; an API key is pinned to its workspace.",
      );
    }
    if (
      (name === "get_account_strategy" ||
        name === "get_funnel_results" ||
        name === "get_funnel_state" ||
        name === "get_lead" ||
        name === "get_opportunity" ||
        name === "get_portfolio_results" ||
        name === "list_funnels" ||
        name === "list_leads" ||
        name === "list_opportunities" ||
        name === "simulate_account_funnel_fit" ||
        name === "list_workspaces" ||
        setupAgentToolNames.has(name)) &&
      !options.hostedMode
    ) {
      throw new McpToolExecutionError(
        "This tool requires hosted OAuth.",
        {
          error: "This tool requires hosted OAuth.",
          ok: false,
          required_boundary: "hosted_mcp",
        },
      );
    }
    if (name === "validate_event_payload") {
      if (args.sequence !== undefined) {
        if (args.payload !== undefined)
          throw new McpProtocolError(-32602, "Pass payload or sequence, not both.");
        try {
          return result(checkEventSequence(objectArg(args, "sequence")) as unknown as JsonObject);
        } catch (error) {
          if (error instanceof SequenceFileError) throw new McpProtocolError(-32602, error.message);
          throw error;
        }
      }
      return result(
        validateDeveloperToolEventPayload({
          payload: objectArg(args, "payload"),
          source: sourceArg(args),
        }),
      );
    }

    if (name === "validate_feature_catalog_manifest") {
      return result(
        validateFeatureCatalogManifest(objectArg(args, "manifest")),
      );
    }

    if (name === "generate_direct_api_handoff") {
      const target = stringArg(args, "target");
      if (
        !target ||
        !handoffTargets.includes(target as (typeof handoffTargets)[number])
      ) {
        throw new McpProtocolError(
          -32602,
          "target must be one of: markdown, codex, claude-code, cursor.",
        );
      }
      const endpoint =
        stringArg(args, "endpoint") ??
        `${apiBaseUrl(options, args)}/api/events/ingest`;
      const artifacts = getDeveloperToolAgentHandoffArtifacts({ endpoint });
      return result(
        saasFunnelsPublicValue(
          artifacts[target as keyof typeof artifacts],
        ) as JsonObject,
      );
    }

    if (name === "get_integration_health")
      return result(
        await developerGet(
          "/api/developer-tools/integrations/health",
          args,
          options,
        ),
      );
    if (name === "list_workspaces")
      return result(
        await developerGet("/api/developer-tools/workspaces", {}, options),
      );
    if (name === "list_funnels") {
      const limit = args.limit ?? 25;
      const offset = args.offset ?? 0;
      if (
        !Number.isInteger(limit) ||
        Number(limit) < 1 ||
        Number(limit) > 50 ||
        !Number.isInteger(offset) ||
        Number(offset) < 0 ||
        Number(offset) > 250_000 ||
        (args.include_archived !== undefined &&
          typeof args.include_archived !== "boolean")
      ) {
        throw new McpProtocolError(
          -32602,
          "limit must be 1–50, offset must be 0–250000, and include_archived must be boolean.",
        );
      }
      const query = new URLSearchParams({
        include_archived: String(args.include_archived === true),
        limit: String(limit),
        offset: String(offset),
      });
      return result(
        await developerGet(`/api/developer-tools/funnels?${query}`, args, options),
      );
    }
    if (name === "get_funnel_state") {
      const funnelId = uuidArg(args, "funnel_id", true);
      return result(
        await developerGet(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}`,
          args,
          options,
        ),
      );
    }
    if (name === "get_portfolio_results") {
      const query = new URLSearchParams({
        window: resultsWindowArg(args),
        limit: String(integerArg(args, "limit", 50, 50)),
        offset: String(integerArg(args, "offset", 0, 100)),
      });
      const funnelId = uuidArg(args, "funnel_id");
      if (funnelId) query.set("funnel_id", funnelId);
      const objective = optionalFilterArg(args, "objective");
      if (objective) {
        if (!["convert", "grow", "save"].includes(objective)) {
          throw new McpProtocolError(-32602, "objective must be convert, grow, or save.");
        }
        query.set("objective", objective);
      }
      const attributionRole = optionalFilterArg(args, "attribution_role");
      if (attributionRole) {
        if (!(attributionRoles as readonly string[]).includes(attributionRole)) {
          throw new McpProtocolError(-32602, "attribution_role must be direct, influenced, or observed.");
        }
        query.set("attribution_role", attributionRole);
      }
      return result(
        await developerGet(`/api/developer-tools/results?${query}`, args, options),
      );
    }
    if (name === "get_funnel_results") {
      const funnelId = uuidArg(args, "funnel_id", true);
      const query = new URLSearchParams({ window: resultsWindowArg(args) });
      const environment = resultsEnvironmentArg(args);
      if (environment) query.set("environment", environment);
      return result(
        assertResultsEnvironment(
          await developerGet(
            `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/results?${query}`,
            args,
            options,
          ),
          environment,
        ),
      );
    }
    if (name === "list_opportunities" || name === "list_leads") {
      const query = new URLSearchParams({
        limit: String(integerArg(args, "limit", 25, 50)),
        offset: String(integerArg(args, "offset", 0, 250_000)),
      });
      const funnelId = uuidArg(args, "funnel_id");
      if (funnelId) query.set("funnel_id", funnelId);
      const state = optionalFilterArg(args, "state");
      if (state) {
        const allowed = name === "list_leads" ? leadStates : opportunityStates;
        if (!(allowed as readonly string[]).includes(state)) {
          throw new McpProtocolError(-32602, `state is not a supported ${name === "list_leads" ? "Lead" : "Opportunity"} state.`);
        }
        query.set("state", state);
      }
      const resource = name === "list_leads" ? "leads" : "opportunities";
      return result(
        await developerGet(`/api/developer-tools/${resource}?${query}`, args, options),
      );
    }
    if (name === "get_opportunity" || name === "get_lead") {
      const resource = name === "get_lead" ? "leads" : "opportunities";
      const id = uuidArg(args, name === "get_lead" ? "lead_id" : "opportunity_id", true);
      return result(
        await developerGet(
          `/api/developer-tools/${resource}/${encodeURIComponent(id)}`,
          args,
          options,
        ),
      );
    }
    if (name === "get_workspace_readiness")
      return result(
        await developerGet(
          "/api/developer-tools/signals/readiness",
          args,
          options,
        ),
      );
    if (name === "list_mapping_gaps")
      return result(
        await developerGet("/api/developer-tools/mappings/gaps", args, options),
      );
    if (name === "list_recent_signals")
      return result(
        await developerGet(
          "/api/developer-tools/signals/recent",
          args,
          options,
        ),
      );
    if (name === "get_signal_payload_preview") {
      const signalId = stringArg(args, "signal_id");
      if (!signalId)
        throw new McpProtocolError(-32602, "signal_id is required.");
      return result(
        await developerGet(
          `/api/developer-tools/signals/${encodeURIComponent(signalId)}/payload-preview`,
          args,
          options,
        ),
      );
    }
    if (name === "get_account_strategy") {
      const accountId = stringArg(args, "account_id");
      if (!accountId)
        throw new McpProtocolError(-32602, "account_id is required.");
      return result(
        await developerGet(
          `/api/developer-tools/accounts/${encodeURIComponent(accountId)}/strategy`,
          args,
          options,
        ),
      );
    }
    if (name === "simulate_account_funnel_fit") {
      const accountId = stringArg(args, "account_id");
      if (!accountId)
        throw new McpProtocolError(-32602, "account_id is required.");
      const funnelId = stringArg(args, "funnel_id");
      return result(
        await developerGet(
          `/api/developer-tools/accounts/${encodeURIComponent(accountId)}/funnel-fit${funnelId ? `?funnel_id=${encodeURIComponent(funnelId)}` : ""}`,
          args,
          options,
        ),
      );
    }
    if (name === "inspect_funnel_entry") {
      const funnelId = stringArg(args, "funnel_id");
      if (!funnelId)
        throw new McpProtocolError(-32602, "funnel_id is required.");
      return result(
        await developerGet(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/entry`,
          args,
          options,
        ),
      );
    }
    if (name === "propose_funnel_entry_installation") {
      const funnelId = stringArg(args, "funnel_id");
      const entryKind = stringArg(args, "entry_kind");
      const intent = stringArg(args, "intent");
      if (
        !funnelId ||
        !intent ||
        (entryKind !== "event" && entryKind !== "api")
      ) {
        throw new McpProtocolError(
          -32602,
          "funnel_id, intent, and entry_kind event|api are required.",
        );
      }
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/entry/plan`,
          args,
          {
            entryKind,
            intent,
            ...(stringArg(args, "placement_key")
              ? { placementKey: stringArg(args, "placement_key") }
              : {}),
            ...(stringArg(args, "preferred_binding")
              ? { preferredBinding: stringArg(args, "preferred_binding") }
              : {}),
          },
          options,
          "developer:read",
        ),
      );
    }
    /* Setup with a coding agent (LEA-2410). */
    if (name === "get_setup_status")
      return result(await developerGet("/api/developer-tools/setup/journey", args, options));
    if (name === "report_setup_progress") {
      const part = stringArg(args, "part");
      const waitingFor = stringArg(args, "waiting_for");
      const codebase = stringArg(args, "codebase");
      return result(
        await developerPost(
          "/api/developer-tools/setup/progress",
          args,
          {
            ...setupAgentFields(args),
            part: part ?? null,
            ...(waitingFor ? { waiting_for: waitingFor } : {}),
            ...(codebase ? { codebase } : {}),
          },
          options,
          "developer:read",
        ),
      );
    }
    if (name === "add_allowed_site") {
      const site = stringArg(args, "site");
      if (!site || site.length > 300) throw new McpProtocolError(-32602, "site is required.");
      return result(
        await developerPost(
          "/api/developer-tools/setup/allowed-sites",
          args,
          { ...setupAgentFields(args), site, ...(stringArg(args, "part") ? { part: stringArg(args, "part") } : {}) },
          options,
          "setup:write",
        ),
      );
    }
    if (name === "create_funnel_server_key" || name === "create_setup_access_key") {
      const body = await developerPost(
        name === "create_funnel_server_key"
          ? "/api/developer-tools/setup/server-key"
          : "/api/developer-tools/setup/access-key",
        args,
        { ...setupAgentFields(args), ...(args.replace === true ? { replace: true } : {}) },
        options,
        "setup:write",
      );
      return newKeyToolResult(body);
    }
    if (name === "link_stripe_customers")
      return result(
        await developerPost(
          "/api/developer-tools/setup/stripe-customers",
          args,
          setupAgentFields(args),
          options,
          "setup:write",
        ),
      );
    if (name === "propose_allowed_site") {
      const site = stringArg(args, "site");
      if (!site || site.length > 300) throw new McpProtocolError(-32602, "site is required.");
      return result(
        await developerGet(`/api/developer-tools/setup/allowed-sites?site=${encodeURIComponent(site)}`, args, options),
      );
    }
    if (name === "preview_feature_manifest")
      return result(
        await developerPost(
          "/api/developer-tools/features/instrumentation/preview",
          args,
          objectArg(args, "manifest"),
          options,
          "features:write",
        ),
      );
    if (name === "confirm_event_mapping" || name === "submit_feature_manifest") {
      if (!options.allowFunnelWrites) {
        throw new McpToolExecutionError("Setup writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Setup writes are disabled by default.",
          ok: false,
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      }
      if (name === "submit_feature_manifest")
        return result(
          await developerPost(
            "/api/developer-tools/features/instrumentation",
            args,
            objectArg(args, "manifest"),
            options,
            "features:write",
          ),
        );
      const source = stringArg(args, "source");
      const rawEventName = stringArg(args, "raw_event_name");
      const semanticType = stringArg(args, "semantic_type");
      if (!source || !rawEventName || !semanticType)
        throw new McpProtocolError(-32602, "source, raw_event_name and semantic_type are required.");
      const status = stringArg(args, "status");
      const eventKind = stringArg(args, "event_kind");
      return result(
        await developerPost(
          "/api/developer-tools/mappings/confirm",
          args,
          {
            raw_event_name: rawEventName,
            semantic_type: semanticType,
            source,
            ...(status ? { status } : {}),
            ...(eventKind ? { event_kind: eventKind } : {}),
          },
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "list_funnel_templates")
      return result(
        await developerGet("/api/developer-tools/funnels/templates", args, options),
      );
    if (name === "get_install_status")
      return result(
        await developerGet("/api/developer-tools/setup/install-status", args, options),
      );
    if (name === "get_offer_catalog")
      return result(
        await developerGet("/api/developer-tools/offers", args, options),
      );
    if (name === "get_catalog_drift")
      return result(
        await developerGet("/api/developer-tools/catalog/drift", args, options),
      );
    if (name === "accept_stripe_changes" || name === "propose_catalog_change") {
      if (!options.allowFunnelWrites)
        throw new McpToolExecutionError("Catalog drafts are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp), or run saasfunnels catalog sync.",
          error: "Catalog drafts are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      if (name === "accept_stripe_changes") {
        const body: JsonObject = {};
        if (Array.isArray(args.plan_keys)) body.plan_keys = args.plan_keys;
        return result(
          await developerPost("/api/developer-tools/catalog/stripe-changes", args, body, options, "funnels:author"),
        );
      }
      if (!Array.isArray(args.changes) || args.changes.length === 0)
        throw new McpProtocolError(-32602, "changes must list at least one catalog change.");
      return result(
        await developerPost("/api/developer-tools/catalog/changes", args, { changes: args.changes }, options, "funnels:author"),
      );
    }
    if (name === "get_funnel_command_schema") {
      const type = stringArg(args, "type");
      if (type && !/^[a-z_]{1,60}$/.test(type)) {
        throw new McpProtocolError(-32602, "type must be a command type such as set_step.");
      }
      return result(
        await developerGet(
          `/api/developer-tools/funnels/command-schema${type ? `?type=${encodeURIComponent(type)}` : ""}`,
          args,
          options,
        ),
      );
    }
    if (name === "render_funnel_step" || name === "render_funnel") {
      const funnelId = uuidArg(args, "funnel_id", true);
      const query = new URLSearchParams();
      const device = stringArg(args, "device");
      if (device) {
        if (!["desktop", "mobile", ...(name === "render_funnel_step" ? ["both"] : [])].includes(device))
          throw new McpProtocolError(-32602, "device must be desktop, mobile or both.");
        query.set("device", device);
      }
      if (name === "render_funnel_step") {
        const stepKey = stringArg(args, "step_key");
        if (!stepKey || !/^[a-z0-9_-]{1,80}$/i.test(stepKey))
          throw new McpProtocolError(-32602, "step_key is required.");
        query.set("step_key", stepKey);
        const variantKey = stringArg(args, "variant_key");
        if (variantKey) {
          if (!/^[a-z0-9_-]{1,80}$/i.test(variantKey)) throw new McpProtocolError(-32602, "variant_key is invalid.");
          query.set("variant_key", variantKey);
        }
      }
      const data = await developerGet(
        `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/render${query.size ? `?${query}` : ""}`,
        args,
        options,
      );
      return renderToolResult(data);
    }
    if (name === "compose_offer" || name === "set_up_payment" || name === "update_brand_kit" || name === "request_publish") {
      if (!options.allowFunnelWrites)
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel draft writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      if (name === "update_brand_kit") {
        const body: JsonObject = {};
        for (const field of ["accent_color", "body_font", "corner_style", "expected_revision", "heading_font", "logo", "primary_color", "style", "surface_color", "text_color"])
          if (field in args && args[field] !== undefined) body[field] = args[field];
        return result(await developerPost("/api/developer-tools/funnels/brand-kit", args, body, options, "funnels:author", "PUT"));
      }
      const funnelId = uuidArg(args, "funnel_id", true);
      if (name === "request_publish") {
        const body: JsonObject = {};
        for (const field of ["agent_name", "note"]) if (typeof args[field] === "string") body[field] = args[field];
        return result(
          await developerPost(`/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/publish-request`, args, body, options, "funnels:author"),
        );
      }
      /* A pause sets lengths, not a price (LEA-2389). */
      const pause = name === "compose_offer" && Array.isArray(args.pause_days);
      const fields = pause
        ? ["agent_name", "batch_id", "element_key", "expected_draft_revision", "pause_access", "pause_days", "plan_keys", "step_key", "variant_id"]
        : name === "compose_offer"
          ? ["action_mode", "agent_name", "batch_id", "discount_key", "element_key", "expected_draft_revision", "objective", "order_bump", "plan_discounts", "plan_keys", "plan_target", "price_key", "price_keys", "role", "step_key", "variant_id"]
          : ["agent_name", "batch_id", "element_key", "expected_draft_revision", "price_key", "purpose", "recovery", "step_key", "variant_id"];
      if (name === "compose_offer" && !pause && typeof args.price_key !== "string" && !Array.isArray(args.plan_discounts))
        throw new McpToolExecutionError("price_key is required.", {
          error: "Send price_key for an Offer, plan_discounts for a discount per plan, or pause_days for a pause.",
          ok: false,
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      const body: JsonObject = { kind: pause ? "pause" : name === "compose_offer" ? "offer" : "payment" };
      for (const field of fields) if (field in args && args[field] !== undefined) body[field] = args[field];
      return result(
        await developerPost(`/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/offers`, args, body, options, "funnels:author"),
      );
    }
    if (name === "propose_brand_kit") {
      const fields = ["accent_color", "body_font", "corner_style", "heading_font", "primary_color", "surface_color", "text_color"];
      const body: JsonObject = Object.fromEntries(fields.flatMap((field) => {
        const value = stringArg(args, field);
        return value ? [[field, value.slice(0, 40)]] : [];
      }));
      const style = args.style;
      if (style && typeof style === "object" && !Array.isArray(style) && Object.keys(style).length) body.style = style as JsonObject;
      if (!Object.keys(body).length) throw new McpProtocolError(-32602, "Send at least one color, font, corner_style or style choice.");
      return result(await developerPost("/api/developer-tools/funnels/brand-kit", args, body, options, "developer:read"));
    }
    if (name === "list_funnel_images") {
      const after = stringArg(args, "after");
      if (after && !uuidPattern.test(after)) throw new McpProtocolError(-32602, "after must be a next_cursor value.");
      return result(
        await developerGet(`/api/developer-tools/funnels/images${after ? `?after=${encodeURIComponent(after)}` : ""}`, args, options),
      );
    }
    if (name === "get_targeting_catalog" || name === "get_brand_kit")
      return result(
        await developerGet(
          `/api/developer-tools/funnels/${name === "get_brand_kit" ? "brand-kit" : "targeting-catalog"}`,
          args,
          options,
        ),
      );
    if (name === "run_funnel_test") {
      if (!options.allowFunnelTests)
        throw new McpToolExecutionError("Funnel Test is disabled.", {
          enablement:
            "Start the MCP server with --enable-funnel-tests or SAASFUNNELS_MCP_ENABLE_FUNNEL_TESTS=true.",
          error: "Funnel Test is disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      const funnelId = uuidArg(args, "funnel_id", true);
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/test`,
          args,
          {},
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "get_funnel_targeting") {
      const funnelId = uuidArg(args, "funnel_id", true);
      return result(
        await developerGet(`/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/targeting`, args, options),
      );
    }
    if (
      name === "set_funnel_targeting" ||
      name === "import_funnel_image" ||
      name === "create_image_upload" ||
      name === "review_offer_terms"
    ) {
      if (!options.allowFunnelWrites)
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel draft writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      if (name === "create_image_upload") {
        const body: JsonObject = {};
        for (const field of ["byte_length", "content_type"]) if (args[field] !== undefined) body[field] = args[field];
        return result(
          await developerPost("/api/developer-tools/funnels/images/uploads", args, body, options, "funnels:author"),
        );
      }
      if (name === "import_funnel_image") {
        const url = stringArg(args, "url");
        if (!url || !url.startsWith("https://") || url.length > 2048)
          throw new McpProtocolError(-32602, "url must be a public https address.");
        return result(
          await developerPost("/api/developer-tools/funnels/images", args, { url }, options, "funnels:author"),
        );
      }
      const funnelId = uuidArg(args, "funnel_id", true);
      const revision = args.expected_draft_revision;
      if (!Number.isInteger(revision) || Number(revision) < 0)
        throw new McpProtocolError(-32602, "expected_draft_revision is required.");
      const fields =
        name === "set_funnel_targeting"
          ? ["agent_name", "audience", "batch_id", "conditions", "conditions_match", "frequency", "opens_when", "pages", "priority", "schedule", "skip_if_already_converted"]
          : ["approve", "strategy_key", "upgrade_policy"];
      const body: JsonObject = { expected_draft_revision: revision as number };
      for (const field of fields) if (field in args && args[field] !== undefined) body[field] = args[field];
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/${name === "set_funnel_targeting" ? "targeting" : "offer-terms"}`,
          args,
          body,
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "save_funnel_routes" || name === "set_answer_delivery" || name === "send_route_test" || name === "set_funnel_alerts") {
      if (!options.allowFunnelWrites)
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel draft writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      const funnelId = uuidArg(args, "funnel_id", true);
      const destinationField =
        name === "save_funnel_routes" || name === "set_funnel_alerts" ? null : uuidArg(args, "destination_id", true);
      const fields =
        name === "save_funnel_routes"
          ? ["expected_revision", "kind", "routes", "state"]
          : name === "set_answer_delivery"
            ? ["enabled", "environment", "expected_revision"]
            : name === "set_funnel_alerts"
              ? ["kind", "on"]
              : [];
      const body: JsonObject = destinationField ? { destination_id: destinationField } : {};
      for (const field of fields) if (field in args && args[field] !== undefined) body[field] = args[field];
      const resource =
        name === "save_funnel_routes"
          ? "integrations"
          : name === "set_answer_delivery"
            ? "integrations/answers"
            : name === "set_funnel_alerts"
              ? "integrations/alerts"
              : "integrations/test";
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/${resource}`,
          args,
          body,
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "archive_funnel_draft") {
      if (!options.allowFunnelWrites)
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel draft writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      const funnelId = uuidArg(args, "funnel_id", true);
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/archive`,
          args,
          {},
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "get_funnel_design_reference") {
      const topic = stringArg(args, "topic");
      if (topic && !/^[a-z_:]{1,60}$/.test(topic))
        throw new McpProtocolError(-32602, "topic must be an element kind such as heading, or button, presentation, step or step_design.");
      return result(
        await developerGet(
          `/api/developer-tools/funnels/design-reference${topic ? `?topic=${encodeURIComponent(topic)}` : ""}`,
          args,
          options,
        ),
      );
    }
    if (name === "list_failed_lead_deliveries") {
      const funnelId = uuidArg(args, "funnel_id", true);
      return result(
        await developerGet(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/integrations/deliveries`,
          args,
          options,
        ),
      );
    }
    if (name === "retry_lead_delivery") {
      if (!options.allowFunnelWrites)
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel draft writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      const funnelId = uuidArg(args, "funnel_id", true);
      const count = args.expected_replay_count;
      if (typeof count !== "number" || !Number.isInteger(count) || count < 0)
        throw new McpToolExecutionError("expected_replay_count must be a whole number from list_failed_lead_deliveries.", {
          error: "expected_replay_count is invalid.",
          ok: false,
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/integrations/deliveries`,
          args,
          {
            delivery_id: uuidArg(args, "delivery_id", true),
            expected_replay_count: count,
            lead_id: uuidArg(args, "lead_id", true),
          },
          options,
          "funnels:author",
        ),
      );
    }
    if (
      name === "get_launch_checklist" ||
      name === "validate_funnel_draft" ||
      name === "get_funnel_outline" ||
      name === "get_funnel_definition" ||
      name === "get_funnel_integrations" ||
      name === "get_publish_request"
    ) {
      const funnelId = uuidArg(args, "funnel_id", true);
      const resource =
        name === "get_launch_checklist"
          ? "checklist"
          : name === "validate_funnel_draft"
            ? "validation"
            : name === "get_funnel_definition"
              ? "definition"
              : name === "get_funnel_integrations"
                ? "integrations"
                : name === "get_publish_request"
                  ? "publish-request"
                  : "outline";
      return result(
        await developerGet(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/${resource}`,
          args,
          options,
        ),
      );
    }
    if (name === "create_funnel_draft" || name === "apply_funnel_changes" || name === "update_funnel_draft") {
      if (!options.allowFunnelWrites) {
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel draft writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      }
      if (name === "create_funnel_draft") {
        const requestKey = uuidArg(args, "request_key", true);
        const templateKey = stringArg(args, "template_key");
        const featureKey = stringArg(args, "feature_key");
        return result(
          await developerPost(
            "/api/developer-tools/funnels",
            args,
            {
              request_key: requestKey,
              ...(templateKey ? { template_key: templateKey } : {}),
              ...(featureKey ? { feature_key: featureKey } : {}),
            },
            options,
            "funnels:author",
          ),
        );
      }
      if (name === "update_funnel_draft") {
        const funnelId = uuidArg(args, "funnel_id", true);
        const revision = args.expected_draft_revision;
        const definition = args.definition;
        const patch = args.patch;
        const hasDefinition = definition && typeof definition === "object" && !Array.isArray(definition);
        const hasPatch = Array.isArray(patch) && patch.length > 0 && patch.length <= 200;
        if (!Number.isInteger(revision) || Number(revision) < 0 || hasDefinition === hasPatch)
          throw new McpProtocolError(
            -32602,
            "funnel_id, expected_draft_revision and either definition or patch (1–200 operations) are required.",
          );
        const agentName = stringArg(args, "agent_name");
        const batchId = stringArg(args, "batch_id");
        return result(
          await developerPost(
            `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/definition`,
            args,
            {
              expected_draft_revision: revision,
              ...(hasDefinition ? { definition } : { patch }),
              ...(agentName ? { agent_name: agentName.slice(0, 60) } : {}),
              ...(batchId ? { batch_id: batchId } : {}),
            },
            options,
            "funnels:author",
          ),
        );
      }
      const funnelId = uuidArg(args, "funnel_id", true);
      const expectedDraftRevision = args.expected_draft_revision;
      const changes = args.changes;
      if (
        !Number.isInteger(expectedDraftRevision) ||
        Number(expectedDraftRevision) < 0 ||
        !Array.isArray(changes) ||
        changes.length < 1 ||
        changes.length > 16 ||
        changes.some((change) => !change || typeof change !== "object" || Array.isArray(change))
      ) {
        throw new McpProtocolError(
          -32602,
          "funnel_id, expected_draft_revision and 1–16 change objects are required.",
        );
      }
      const agentName = stringArg(args, "agent_name");
      const batchId = stringArg(args, "batch_id");
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/changes`,
          args,
          {
            changes,
            expected_draft_revision: expectedDraftRevision,
            ...(agentName ? { agent_name: agentName.slice(0, 60) } : {}),
            ...(batchId ? { batch_id: batchId } : {}),
          },
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "apply_funnel_entry") {
      if (!options.allowFunnelWrites) {
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel draft writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      }
      const funnelId = stringArg(args, "funnel_id");
      const idempotencyKey = stringArg(args, "idempotency_key");
      const placementKey = stringArg(args, "placement_key");
      const expectedDraftRevision = args.expected_draft_revision;
      if (
        !funnelId ||
        !idempotencyKey ||
        !placementKey ||
        !Number.isInteger(expectedDraftRevision) ||
        Number(expectedDraftRevision) < 0
      ) {
        throw new McpProtocolError(
          -32602,
          "A Funnel, current draft revision, idempotency key, entry, and placement are required.",
        );
      }
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/entry`,
          args,
          {
            entry: objectArg(args, "entry"),
            expectedDraftRevision,
            idempotencyKey,
            placementKey,
          },
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "submit_funnel_entry_evidence") {
      if (!options.allowFunnelWrites) {
        throw new McpToolExecutionError("Funnel draft writes are disabled.", {
          enablement:
            "The local MCP server is read-only. Connect the hosted SaaSFunnels MCP server (https://app.saasfunnels.com/mcp) to change Funnels.",
          error: "Funnel installation evidence writes are disabled by default.",
          ok: false,
          required_scope: "funnels:author",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      }
      const funnelId = stringArg(args, "funnel_id");
      if (!funnelId)
        throw new McpProtocolError(-32602, "funnel_id is required.");
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/entry/evidence`,
          args,
          objectArg(args, "manifest"),
          options,
          "funnels:author",
        ),
      );
    }
    if (name === "run_funnel_binding_test") {
      if (!options.allowFunnelTests) {
        throw new McpToolExecutionError("Funnel binding Test is disabled.", {
          enablement:
            "Start the MCP server with --enable-funnel-tests or SAASFUNNELS_MCP_ENABLE_FUNNEL_TESTS=true.",
          error: "Funnel binding Test is disabled by default.",
          ok: false,
          required_scope: "funnels:test",
          schema_version: DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION,
        });
      }
      const funnelId = stringArg(args, "funnel_id");
      const idempotencyKey = stringArg(args, "idempotency_key");
      const expectedDraftRevision = args.expected_draft_revision;
      if (
        !funnelId ||
        !idempotencyKey ||
        !Number.isInteger(expectedDraftRevision) ||
        Number(expectedDraftRevision) < 0
      )
        throw new McpProtocolError(
          -32602,
          "A Funnel, current draft revision, and idempotency key are required.",
        );
      return result(
        await developerPost(
          `/api/developer-tools/funnels/${encodeURIComponent(funnelId)}/entry/test`,
          args,
          {
            expectedDraftRevision,
            idempotencyKey,
          },
          options,
          "funnels:test",
        ),
      );
    }
    if (name === "send_test_event")
      return result(await sendTestEvent(args, options));
  } catch (error) {
    if (error instanceof McpToolExecutionError)
      return result(error.structuredContent, true);
    throw error;
  }

  throw new McpProtocolError(-32602, `Unknown tool "${name}".`);
}

/** The playbooks as MCP prompts (LEA-2263). */
export function saasFunnelsMcpPrompts() {
  return saasFunnelsPlaybooks.map((playbook) => ({
    arguments: playbook.arguments,
    description: playbook.description,
    name: playbook.name,
    title: playbook.title,
  }));
}

export function getSaaSFunnelsMcpPrompt(name: string, args: JsonObject, configuredBaseUrl: string = defaultApiBaseUrl) {
  const playbook = saasFunnelsPlaybooks.find((candidate) => candidate.name === name);
  if (!playbook) throw new McpProtocolError(-32602, `Unknown prompt "${name}".`);
  const values: Record<string, string | undefined> = {};
  for (const argument of playbook.arguments) {
    const value = args[argument.name];
    if (argument.required && (typeof value !== "string" || !value.trim()))
      throw new McpProtocolError(-32602, `${argument.name} is required.`);
    // Match the hosted argument limit. Truncating a goal can turn an edit into a new draft.
    if (value !== undefined && (typeof value !== "string" || value.length > 2_000))
      throw new McpProtocolError(-32602, `${argument.name} must be a string of at most 2000 characters.`);
    values[argument.name] = value;
  }
  return {
    description: playbook.description,
    messages: [
      {
        content: { text: playbook.render(values, configuredBaseUrl), type: "text" },
        role: "user",
      },
    ],
  };
}

export async function handleSaaSFunnelsMcpMessage(
  message: unknown,
  options: SaaSFunnelsMcpOptions = {},
): Promise<JsonRpcResponse | undefined> {
  const request = parseArgs(message) as JsonRpcRequest;
  const id = request.id ?? null;

  if (request.jsonrpc && request.jsonrpc !== "2.0")
    return errorResponse(id, -32600, "Invalid JSON-RPC version.");
  if (!request.method) return undefined;

  try {
    if (request.method === "notifications/initialized") return undefined;

    if (request.method === "initialize") {
      return successResponse(id, {
        capabilities: {
          prompts: {},
          resources: {},
          tools: {
            listChanged: false,
          },
        },
        instructions:
          "Use SaaSFunnels MCP to build, wire up and test Funnels in this app. Follow the requested goal. A Studio link or existing draft means check workspace access, read get_funnel_state and get_funnel_definition and edit only that revision. Never create a replacement. For a new native experience start blank with create_funnel_draft and omit template_key. Use list_funnel_templates only for starter selection. Retry creation with the same request_key. Edit with apply_funnel_changes, check with get_launch_checklist and validate_funnel_draft, and hand the merchant the Studio link to publish. The prompts list has step-by-step playbooks. It also validates revenue event payloads, plans Funnel entries and reads setup/readiness context. Live reads require SAASFUNNELS_API_KEY with developer:read scope. Versioned Funnel draft writes require explicit enablement and funnels:author scope; MCP cannot publish. Setup smoke sends require explicit enablement and SAASFUNNELS_INGEST_API_KEY.",
        protocolVersion: mcpProtocolVersion,
        serverInfo: {
          name: SAASFUNNELS_PRODUCT_NAME.toLowerCase(),
          title: "SaaSFunnels",
          version: mcpServerVersion,
        },
      });
    }

    if (request.method === "ping") return successResponse(id, {});

    if (request.method === "prompts/list") {
      return successResponse(id, { prompts: saasFunnelsMcpPrompts() });
    }

    if (request.method === "prompts/get") {
      const params = parseArgs(request.params);
      return successResponse(
        id,
        getSaaSFunnelsMcpPrompt(stringArg(params, "name") ?? "", parseArgs(params.arguments), apiBaseUrl(options)),
      );
    }

    if (request.method === "resources/list") {
      return successResponse(id, {
        resources: saasFunnelsMcpResources(),
      });
    }

    if (request.method === "resources/read") {
      const params = parseArgs(request.params);
      const uri = stringArg(params, "uri");
      if (!uri) throw new McpProtocolError(-32602, "uri is required.");
      const resource = saasFunnelsMcpResources().find((item) => item.uri === uri);
      return successResponse(id, {
        contents: [
          {
            mimeType: resource?.mimeType ?? "text/markdown",
            text: readSaaSFunnelsMcpResource(uri, options),
            uri,
          },
        ],
      });
    }

    if (request.method === "tools/list") {
      return successResponse(id, {
        tools: saasFunnelsMcpToolDefinitions({
          allowFunnelWrites: Boolean(options.allowFunnelWrites),
          allowFunnelTests: Boolean(options.allowFunnelTests),
          allowTestWrites: Boolean(options.allowTestWrites),
        }),
      });
    }

    if (request.method === "tools/call") {
      const params = parseArgs(request.params);
      const name = stringArg(params, "name");
      if (!name) throw new McpProtocolError(-32602, "Tool name is required.");
      const args = parseArgs(params.arguments);
      return successResponse(
        id,
        await callSaaSFunnelsMcpTool(name, args, options),
      );
    }

    throw new McpProtocolError(-32601, `Unknown method "${request.method}".`);
  } catch (error) {
    if (error instanceof McpProtocolError)
      return errorResponse(id, error.code, error.message, error.data);
    const message =
      error instanceof Error ? error.message : "Internal MCP server error.";
    return errorResponse(id, -32603, message);
  }
}

export async function serveSaaSFunnelsMcp(options: SaaSFunnelsMcpOptions = {}) {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const lines = createInterface({ crlfDelay: Infinity, input });

  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(
        `${JSON.stringify(errorResponse(null, -32700, "Parse error."))}\n`,
      );
      continue;
    }

    const response = await handleSaaSFunnelsMcpMessage(message, options);
    if (response) output.write(`${JSON.stringify(response)}\n`);
  }
}

export {
  mcpProtocolVersion as SAASFUNNELS_MCP_PROTOCOL_VERSION,
  mcpServerVersion as SAASFUNNELS_MCP_SERVER_VERSION,
};
