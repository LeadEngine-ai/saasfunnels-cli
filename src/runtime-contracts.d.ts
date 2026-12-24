export type DeveloperToolEventSource = "direct" | "posthog" | "segment";

export type DeveloperToolValidationIssue = {
  code: string;
  message: string;
  path?: string;
  severity: "error" | "info" | "warning";
};

export type DeveloperToolSourceContract = {
  auth_summary: string;
  docs_url: string;
  endpoint: string;
  key: DeveloperToolEventSource;
  name: string;
  recommended_allowlist: string[];
  required_fields: string[];
  sample_payload: Record<string, unknown>;
  scope: string;
  setup_steps: string[];
};

export const DEVELOPER_TOOLS_CONTRACT_SCHEMA_VERSION: string;
export const developerToolEventSources: readonly DeveloperToolEventSource[];
export const eventKinds: readonly string[];
export const eventSentimentSources: readonly string[];
export const eventSentiments: readonly string[];
export const semanticEventTypes: readonly string[];
export const signalFamilyContracts: readonly Array<{
  description: string;
  label: string;
  optionalSemanticTypes: string[];
  requiredSemanticTypes: string[];
  signalFamilyKey: string;
}>;

export const featureInstrumentationManifestSchema: import("zod").ZodTypeAny;

export const measurementSteps: readonly MeasurementStep[];
export type MeasurementStep = "attempted" | "blocked" | "failed" | "recovered" | "completed" | "billing";
export const measurementGoalSchema: import("zod").ZodTypeAny;
export const MEASUREMENT_COVERAGE_VERSION: string;

export type AttemptCounts = {
  ambiguous: number;
  blocked: number;
  completed: number;
  failed: number;
  recovered: number;
  total: number;
  unresolved: number;
};
/** The Funnel decision a server event names. It is kept only as a pair. */
export function funnelReferences(properties: Record<string, unknown>): {
  funnel_journey_id: string;
  funnel_version_id: string;
} | null;
/** Groups events into attempts the way SaaSFunnels does. Test and Live are
    kept apart, and so are two events that name different Funnel versions. */
export function countAttempts(rows: Array<{
  account: string | null;
  attemptId: string | null;
  occurredAt: string;
  release?: string | null;
  retryOf: string | null;
  step: MeasurementStep;
  test?: boolean;
}>): AttemptCounts;
export function stepForEventName(name: string, action: string): MeasurementStep | null;
export function actionSlug(action: string): string;
/** Names several features share. They count only with an action property. */
export const sharedEventSteps: Record<string, MeasurementStep>;
export const stepSuffixes: Array<[MeasurementStep, string[]]>;
export const stepWords: Record<MeasurementStep, {
  eventKind: "product_action" | "friction_event" | null;
  properties: string[];
  semanticType: string | null;
  suffix: string;
  trigger: string;
}>;
export function exampleExportEvents(attemptId?: string): Array<Record<string, unknown>>;

export type JourneyPlaybook = {
  arguments: Array<{ description: string; name: string; required: boolean }>;
  description: string;
  name: string;
  render: (args: Record<string, unknown>) => string;
  title: string;
};
/** Why customers get stuck, what to record and how to retest it (LEA-3000). */
export const journeyPlaybooks: JourneyPlaybook[];
export const failureReview: string;
export const journeyWorkflow: string;

export type HandoffMeasurement = {
  action: string;
  label: string;
  task: Record<string, unknown> | null;
  verdict: "measurable" | "partly_measurable" | "not_measurable" | "unknown";
};
export function measurementTaskMarkdown(input: HandoffMeasurement): string;

export function getDeveloperToolAgentHandoffArtifacts(input: {
  endpoint: string;
  eventPlan?: unknown;
  measurement?: HandoffMeasurement | null;
}): Record<
  "claude-code" | "codex" | "cursor" | "markdown",
  {
    file_contents: string;
    install_command?: string;
    label: string;
    prompt: string;
    target: string;
    target_path: string;
    version: string;
  }
>;

export function getDeveloperToolSourceContract(
  source: DeveloperToolEventSource,
): DeveloperToolSourceContract;

export function validateDeveloperToolEventPayload(input: {
  payload: unknown;
  source: DeveloperToolEventSource;
}): {
  errors: DeveloperToolValidationIssue[];
  idempotency: Record<string, unknown>;
  mapping_hints: Record<string, unknown>;
  normalized_event?: Record<string, unknown>;
  ok: boolean;
  redaction: Record<string, unknown>;
  revenue_relevant?: boolean;
  schema_version: string;
  source: DeveloperToolEventSource;
  warnings: DeveloperToolValidationIssue[];
};
