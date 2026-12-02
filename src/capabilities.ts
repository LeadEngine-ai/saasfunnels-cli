export type AgentCapabilityId =
  | "account.funnel_fit.simulate"
  | "account.strategy.read"
  | "catalog.draft.author"
  | "developer.event.validate"
  | "developer.feature_manifest.validate"
  | "developer.handoff.generate"
  | "developer.workspace.read"
  | "feature.manifest.preview"
  | "feature.manifest.submit"
  | "funnel.draft.author"
  | "funnel.draft.check"
  | "funnel.draft.create"
  | "funnel.entry.apply"
  | "funnel.entry.evidence.submit"
  | "funnel.entry.inspect"
  | "funnel.entry.plan"
  | "funnel.entry.test"
  | "funnel.offers.read"
  | "funnel.workspace.read"
  | "setup.allowed_site.add"
  | "setup.allowed_site.propose"
  | "setup.credentials.create"
  | "setup.event_mapping.confirm"
  | "setup.progress.report"
  | "setup.stripe_customers.link"
  | "setup.test_event.send";

type AgentExecutionBoundary =
  | "api_key"
  | "hosted_mcp"
  | "in_app"
  | "local_cli"
  | "local_mcp"
  | "scheduled_agent";

type AgentOperationClass =
  | "external_write"
  | "plan"
  | "prepare"
  | "read"
  | "reversible_write"
  | "simulate"
  | "validate";

type Capability = {
  boundaries: AgentExecutionBoundary[];
  enabled: true;
  id: AgentCapabilityId;
  operationClass: AgentOperationClass;
};

const capability = (
  id: AgentCapabilityId,
  operationClass: AgentOperationClass,
  boundaries: AgentExecutionBoundary[],
): Capability => ({ boundaries, enabled: true, id, operationClass });

const registry: Readonly<Record<AgentCapabilityId, Capability>> = Object.freeze({
  "account.funnel_fit.simulate": capability(
    "account.funnel_fit.simulate",
    "simulate",
    ["in_app", "hosted_mcp"],
  ),
  "account.strategy.read": capability("account.strategy.read", "read", [
    "in_app",
    "hosted_mcp",
  ]),
  /* Catalog drafts only; publishing stays in Catalog (LEA-2382). */
  "catalog.draft.author": capability("catalog.draft.author", "reversible_write", [
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "developer.event.validate": capability("developer.event.validate", "validate", [
    "local_cli",
    "local_mcp",
    "hosted_mcp",
  ]),
  "developer.feature_manifest.validate": capability(
    "developer.feature_manifest.validate",
    "validate",
    ["local_cli", "local_mcp", "hosted_mcp"],
  ),
  "developer.handoff.generate": capability("developer.handoff.generate", "prepare", [
    "local_cli",
    "local_mcp",
    "hosted_mcp",
  ]),
  "developer.workspace.read": capability("developer.workspace.read", "read", [
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.draft.author": capability("funnel.draft.author", "reversible_write", [
    "in_app",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.draft.check": capability("funnel.draft.check", "validate", [
    "in_app",
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.draft.create": capability("funnel.draft.create", "reversible_write", [
    "in_app",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.entry.apply": capability("funnel.entry.apply", "reversible_write", [
    "in_app",
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.entry.evidence.submit": capability(
    "funnel.entry.evidence.submit",
    "reversible_write",
    ["in_app", "local_cli", "local_mcp", "api_key", "hosted_mcp"],
  ),
  "funnel.entry.inspect": capability("funnel.entry.inspect", "read", [
    "in_app",
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.entry.plan": capability("funnel.entry.plan", "plan", [
    "in_app",
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.entry.test": capability("funnel.entry.test", "reversible_write", [
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.offers.read": capability("funnel.offers.read", "read", [
    "in_app",
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "funnel.workspace.read": capability("funnel.workspace.read", "read", [
    "in_app",
    "hosted_mcp",
  ]),
  "feature.manifest.preview": capability("feature.manifest.preview", "validate", [
    "local_cli",
    "local_mcp",
    "api_key",
  ]),
  "feature.manifest.submit": capability("feature.manifest.submit", "reversible_write", [
    "local_cli",
    "local_mcp",
    "api_key",
  ]),
  "setup.allowed_site.propose": capability("setup.allowed_site.propose", "prepare", [
    "in_app",
    "local_cli",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  /* Setup with a coding agent (LEA-2410): changes only an admin could make
     in the app, each after the merchant's yes in chat. Hosted only. */
  "setup.allowed_site.add": capability("setup.allowed_site.add", "reversible_write", [
    "in_app",
    "hosted_mcp",
  ]),
  "setup.credentials.create": capability("setup.credentials.create", "reversible_write", [
    "in_app",
    "hosted_mcp",
  ]),
  "setup.progress.report": capability("setup.progress.report", "prepare", ["hosted_mcp"]),
  "setup.stripe_customers.link": capability("setup.stripe_customers.link", "reversible_write", [
    "in_app",
    "hosted_mcp",
  ]),
  "setup.event_mapping.confirm": capability("setup.event_mapping.confirm", "reversible_write", [
    "in_app",
    "local_mcp",
    "api_key",
    "hosted_mcp",
  ]),
  "setup.test_event.send": capability("setup.test_event.send", "external_write", [
    "local_cli",
    "local_mcp",
    "api_key",
  ]),
});

const hostedOperationClasses = new Set<AgentOperationClass>([
  "plan",
  "prepare",
  "read",
  "simulate",
  "validate",
]);
const mutationOperationClasses = new Set<AgentOperationClass>([
  "external_write",
  "reversible_write",
]);

export function getAgentCapability(id: AgentCapabilityId) {
  return registry[id];
}

export function agentCapabilityAllowedAtBoundary(
  id: AgentCapabilityId,
  boundary: AgentExecutionBoundary,
  { mutationsEnabled = false }: { mutationsEnabled?: boolean } = {},
) {
  const selected = registry[id];
  if (!selected.enabled || !selected.boundaries.includes(boundary)) return false;
  if (boundary === "hosted_mcp") {
    if (hostedOperationClasses.has(selected.operationClass)) return true;
    /* Hosted agents edit drafts only, where the workspace allows it. The
       server re-checks the workspace and role on every call. */
    return selected.operationClass === "reversible_write" && mutationsEnabled;
  }
  if (
    ["api_key", "local_cli", "local_mcp"].includes(boundary) &&
    mutationOperationClasses.has(selected.operationClass)
  ) {
    return mutationsEnabled;
  }
  return true;
}
