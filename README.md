# SaaSFunnels CLI

The `saasfunnels` package provides local event and Feature validation, implementation handoffs, customer-safe live diagnostics, and a local stdio MCP server.

This repository contains only the MIT-licensed CLI and its bounded runtime contracts. The SaaSFunnels application, hosted MCP implementation, data layer, environment configuration, and other product packages remain private. See [docs/extraction-boundary.md](docs/extraction-boundary.md).

## Requirements

- Node.js 22 or newer

## Install

Start in your app repository:

```bash
npx --yes saasfunnels@latest setup
```

The explicit version tag avoids running an older project-local CLI. With no key loaded, setup signs you in with the browser: it prints a link and a code, opens the browser, and carries on once you approve (new accounts are created on that page, along with connecting Stripe and your site). It can also load an existing key from Doppler or `.env.local`. Setup requests approval before uploading findings and shows each discovery stage. It never prints keys, rewrites env files, deploys your app, or approves inferred plans. `setup run` remains a compatible entry point.

### Signing in

```bash
npx --yes saasfunnels@latest login     # browser sign-in; --no-browser prints the link only
npx --yes saasfunnels@latest whoami    # workspace and key name, never the key
npx --yes saasfunnels@latest logout    # revokes the key and deletes it from this computer
```

The key is saved in `~/.config/saasfunnels/credentials.json` (`%APPDATA%\saasfunnels` on Windows) with owner-only permissions. `SAASFUNNELS_API_KEY` and `--env-file` take precedence over it. `--save-env .env.local` also writes it to that file, but only when git ignores the file.

When a coding agent or CI runs the command (no terminal), it never prompts. It prints the link and code, waits about 90 seconds, and if you haven't approved yet, exits with "Approve in the browser, then run the same command again"; the next run picks up the same code. `--json` prints one JSON object per line, each with `schema_version`. `--non-interactive` (CI) never starts a sign-in.

The CLI sends no usage analytics, so there's nothing for `DO_NOT_TRACK` to turn off.

For scripts, use `--env-file .env.local --send --non-interactive`, or inject `SAASFUNNELS_API_KEY` from your secret manager. Without explicit approval, non-interactive runs stop without uploading. Run `setup --help` for setup-only guidance. Runtime implementation and payment verification remain in the web Setup.

## Use

```bash
saasfunnels --help
saasfunnels verify --json
saasfunnels mcp serve
```

### Connect your coding agent

```bash
npx saasfunnels agent install --target claude-code   # or codex, cursor, markdown
```

This writes the Funnel playbooks for your agent and connects it to the hosted SaaSFunnels MCP server at `https://app.saasfunnels.com/mcp`. You sign in with your SaaSFunnels account; there's no API key.

- **Claude Code:** runs `claude mcp add --transport http saasfunnels https://app.saasfunnels.com/mcp` unless it's already added, or prints that command when `claude` isn't installed. Then run `/mcp` in Claude Code and sign in.
- **Cursor:** adds the `saasfunnels` server to `.cursor/mcp.json` and keeps your other servers.
- **Codex:** prints the steps to add the server in Codex's settings.

Running it again is safe. Add `--no-mcp` to write only the playbooks. The playbooks are also MCP prompts: `set_up`, which builds your first Funnel, shows it on your own site and hands it over for you to publish, asking once before it changes anything, `launch_funnel`, `add_cancellation_flow`, `recover_failed_payments`, `edit_funnel`, `improve_funnel`, `build_custom_designed_funnel`, `diagnose_conversion_friction`, `instrument_customer_journey`, `verify_customer_journey`, and `sync_catalog`, which makes the Catalog match your pricing code and Stripe, drafts every fix for you to publish, and turns on automatic catalog sync.

You don't need those names. Tell your agent "customers say the export fails" and it checks what failed, who recovered and what isn't recorded, then suggests one fix. When it builds or reviews something customers rely on, it suggests only the events that action is missing. It asks before changing code, a draft or anything live.

When a requested starter is unavailable, the `launch_funnel` playbook asks your agent to explain the limitation and get your approval before switching to another starter, a blank draft, or your own app components. Share an existing Studio link to keep editing that Funnel.

To sell from a page you already have, ask "Keep my sales page at /audit and add a one-time purchase." Your agent keeps the page and its address, uses the SaaSFunnels code already on the site, shows you the change first and returns the Studio link with what is left to set up.

For Feature trials, seat changes and add-ons, ask the agent to check the existing Offer and its plan mapping. If the terms need new configuration, open the step’s Offer in Studio. The agent can then check the saved terms with `review_offer_terms`.

`saasfunnels mcp serve` runs a local, read-only MCP server with a Developer tools key. Agents build and edit Funnels on the hosted server.

### Funnels your app draws

```bash
saasfunnels funnels types <funnel_id> --out src/funnel-types.ts   # typed steps, answers, buttons and your own checkout
```

Save the generated file with the app release you tested. Before regenerating it, compare that file with the current draft.

```bash
saasfunnels funnels types <funnel_id> --check src/funnel-types.ts --json
```

This reads the draft and never uploads or overwrites the file. Exit 0 means the recorded bindings match. Copy and targeting can change without changing these bindings. Exit 1 lists the placement, components, fields or actions to review. Exit 2 means the check lacks evidence, including older files without a binding snapshot. Use the app version you shipped to establish a baseline. Generating both files from the new draft cannot establish support. Always confirm the running app in Test.

### Draw your own checkout

For a one-time purchase inside your own page, such as an assessment, the same command also writes the types for `window.saasfunnels.funnels.getCheckout`. Your page draws the offer, total and buttons. SaaSFunnels takes the payment and Stripe collects the card.

The built-in checkout is the better choice for most pages: it handles declines, retries and the receipt for you. It's also the only choice for several extras, a free order or offers on the receipt. The generated file says so when a Funnel needs it. `--check` doesn't cover this checkout, so test the page after you change the Funnel.

Check your site first: on your page, `typeof window.saasfunnels.funnels.getCheckout` must be `"function"`. If it isn't, your site can't draw its own checkout yet, so use the built-in one. The function is there before the SDK has finished loading, so wait until `window.saasfunnels.funnels.q` is gone before you register the placement. In Studio, set **Opens when → A page** with the path of the page that draws the checkout, and use the Funnel's placement key there.

The first order is paid whenever `receipt` is set: at `confirmed`, and while a follow-up offer is shown or declined. That doesn't mean the buyer has access, so check that on your own server. While the status is `pending`, use `resume()` to check the same order without charging again. Show `message` in every status, because it says why Pay did nothing.

The Funnel's first step must be the offer with the button that buys, or a plain introduction that always leads to it, as in the starter. After the payment, your page can show only one-click, one-time offers and the receipt, so Yes, No thanks and a failed follow-up must each lead to one of those.

### Find missing measurement for one action

```bash
saasfunnels events discover --action report.export --json      # local and read-only
saasfunnels doctor --coverage --action report.export --json    # compared with your workspace
```

`events discover` reads JavaScript and TypeScript in the current Git repository. It follows your own tracking functions, PostHog, Segment and direct API calls, and returns the entry, gate, failure and success paths for the action, the events found on each, and at most one suggested change. Dynamic event names, other languages, calls it can't follow and missing server code are returned under `unknown`, never as missing. It sends nothing and changes nothing.

`doctor --coverage` sends only the action, event names, their steps and whether they come from a server or browser. It returns `event_observed`, `code_present`, `mapping_incomplete`, `missing` or `unknown` for each step. Use `--feature <key>` to tie it to a Catalog Feature and `--workspace-id <id>` to stop if the key belongs to another workspace.

Exit 0 means every step is covered, 1 means something needs fixing, and 2 means the check couldn't tell or couldn't run.

Add a Funnel, a site and an environment to see where the setup stands:

```bash
saasfunnels doctor --coverage --action report.export --funnel-id <funnel_id> --site https://app.example.com --environment test
```

This adds separate answers to the event check: whether SaaSFunnels is installed on that site, how the Funnel is connected, and whether it was shown in the last 30 days. One doesn't prove another, and the exit code is still about the events only. The check can't see showings of a Funnel that opens on a page, so open its Results for those. `installation.fix` or `change` holds one thing to fix. Fix it, then run the check again.

It suggests installing SaaSFunnels only when you name both the site and the environment, and SaaSFunnels has never been seen in the workspace. If an app already connects through its own server, or anything else could explain it, the answer is `unknown`. It can't always see such an app, so the suggestion says to check for one first. Every read is read-only: it never starts a Test, publishes or changes anything. The Studio link is for workspace members, and it's left out in CI or when the Funnel can't be confirmed. Install codes aren't repeated.

### Check one action and its Test journey

```bash
saasfunnels events sample --sequence > report-export.json      # an export that times out, then works
saasfunnels events validate --sequence report-export.json --json
```

This checks the file on your computer: order, duplicates, resends, account and attempt IDs, and fields that would be blanked. It returns separate results for local validity, receipt, retry, outcome and linkage. Receipt is always `not_checked` here, and a retry or outcome is `simulated`. Test and Live attempts are never joined, even through `retry_of`. Exit 0 means the sequence is valid, 1 means it needs fixing, and 2 means the file couldn't be read.

```bash
saasfunnels funnels verify <funnel_id> --environment test --json > before.json
# finish one Test visit
saasfunnels funnels verify <funnel_id> --environment test --since before.json --expect expected.json --json
```

This reads counts for one published version in Test. It never falls back to Live, sends an event or completes a step. With `--since` it reports only what's new. Counts can't show which visit had which result, or in what order, so a failure and a success are reported as `ambiguous`, never as a confirmed retry. To check a retry, ask your agent for `get_funnel_results` in Test: its `recoveries` follow each visit. Exit 0 means the visit or your expectation was confirmed, 1 means it wasn't, and 2 means the check couldn't run or the answer wasn't for this workspace, Funnel, version or Test.

### Warn when a pull request may stop an event

```bash
saasfunnels ci measurement-check --approve --action report.export --used-by "Export upgrade, Weekly exports"
saasfunnels ci measurement-check --base origin/main --json
saasfunnels ci measurement-check --print-workflow
```

`--approve` saves the events your code sends for one action in `.saasfunnels/measurement.json`, which you commit. Later changes are compared with the copy on the base branch, so a pull request can't approve itself. The check is local, needs no key and never writes the list; `--approve` and `--remove` refuse to run in CI. It reports events that are `not_found`, `renamed`, `moved_to_browser` or `attempt_id_not_found`. `moved` is harmless, and `unclear` means the code goes through something the check can't follow. Findings exit 0. Exit 2 means the check couldn't run. `--print-workflow` prints a GitHub workflow without secrets for you to add.

### Plans and pricing

```bash
saasfunnels plans discover              # propose files, no network call
saasfunnels plans discover --apply      # write .saasfunnels/plan-sources.json
saasfunnels plans handoff --integration-id <id> \
  --repository-key <repo> --repository-revision <sha> --send
```

`plans discover` reads the working tree and proposes files that define plans and
prices. Files that reference a Stripe price are reported as evidence; files that
only look commercial by name and content are reported separately as guesses.
Nothing leaves the machine until `.saasfunnels/plan-sources.json` lists the files
and `plans handoff --send` is run. The CLI extracts normalized mapping evidence
locally; source contents stay on your machine. Commit the approval file so the
approved set is reviewable.

### Catalog from pricing code

```bash
saasfunnels catalog sync --source lib/pricing.ts --dry-run   # print the difference
saasfunnels catalog sync --source lib/pricing.ts --send      # save it as a Catalog draft
```

`catalog sync` reads pricing files statically (no code runs), compares plans,
prices (by Stripe lookup key), Features and limits with the Catalog, and saves
the difference as a draft through the same tools the hosted MCP uses. It never
publishes and never sends file contents. `--keep-prices <plan keys>` leaves a
plan's prices as they are in Catalog. Saving needs a key with `funnels:author`.

If your app has a free tier, map its server plan key to a paid plan and an
exact price from `get_catalog_drift`. For example, to offer Launch to Builder users, run

```bash
saasfunnels catalog sync --source lib/pricing.ts --free-plan builder=launch:stripe.price.launch_monthly --dry-run
```

Replace the example keys with yours. The free tier must appear in your
pricing code with its name and Features or limits, without a Stripe product
or price. Replace `--dry-run` with `--send` to save a draft. This adds the
upgrade option and keeps existing destinations. Separate multiple mappings
with commas. You can pass the same flag to `ci catalog-sync` or use
`catalog-sync-free-plan` in the GitHub Action.

Your server still needs to identify which accounts have the free plan.
A missing Stripe subscription does not establish free access.

### Automatic catalog sync

```bash
npx saasfunnels ci catalog-sync          # set it up for this GitHub repository
npx saasfunnels ci catalog-sync --dry-run   # print the workflow, change nothing
```

`ci catalog-sync` keeps your Catalog in step with your pricing code from then on.
It finds your pricing files (`--source`, then `.saasfunnels/plan-sources.json`,
then the same search as `plans discover`), writes
`.github/workflows/saasfunnels-catalog-sync.yml`, has a workspace owner or admin
approve a catalog sync key in the browser (it waits for the approval and carries
on once it's given), and asks before saving it as the
GitHub secret `SAASFUNNELS_CATALOG_SYNC_KEY` with GitHub CLI (`gh`). The key
isn't printed or saved on your computer. Commit and push the workflow file to
turn it on: pull requests that change your pricing files show the difference in
their summary, and your default branch saves it as a Catalog draft. Nothing is
published.

It needs GitHub CLI signed in (`gh auth login`). `--yes` skips the question (a
coding agent passes it once you've said yes), `--keep-prices <plan keys>` is
passed on to `catalog sync`, and `--force` replaces a different workflow file
at that path.

### GitHub Action

```yaml
- uses: LeadEngine-ai/saasfunnels-cli/action@v0.26.0
  with:
    api-key: ${{ secrets.SAASFUNNELS_API_KEY }}
    cli-version: 0.8.0 # pin it; a floating version rebaselines drift
    discovery-roots: app,lib
```

The Action uploads an existing feature manifest; it does not freshly scan application source. On a pull request the upload is a `candidate`: the result is compared
against the branch's baseline and discarded. Only the default branch advances
the lineage. Changing `discovery-roots` starts a new lineage, so drift is
measured against a comparable scan rather than a wider or narrower one.

Plan and pricing upload is opt-in:

```yaml
plan-sources: "true"
integration-id: <stripe integration id>
```

It runs only on the default branch, requires a committed
`.saasfunnels/plan-sources.json`, and fails with an explanation rather than
uploading anything if that file is missing.

Local validation does not require credentials. Live reads use `SAASFUNNELS_API_KEY`; Direct API smoke events use `SAASFUNNELS_INGEST_API_KEY`. Set `SAASFUNNELS_API_BASE_URL` to target a controlled preview or the current SaaSFunnels host.

Hosted interactive MCP uses Clerk OAuth at the application `/mcp` URL and does not require this CLI or a copied API key.

The application imports the exact versioned MCP registry through the server-side `saasfunnels/library` export. This keeps hosted Streamable HTTP and local stdio MCP on one package owner; it is not a browser API.

In hosted OAuth, `list_workspaces` discovers accessible workspace names and IDs. Live read, inspect, and plan tools accept an optional `workspace_id`. The hosted application must select the sole accessible workspace automatically, require an explicit ID when several are accessible, recheck authorization for every call, and include the selected workspace name and ID in each live response. The application passes the selection through to its developer API as the `workspace_id` query parameter. Local stdio API-key tools do not expose workspace selection; their key stays pinned to its workspace.

For Funnel discovery, hosted MCP offers `list_funnels` and `get_funnel_state`. `list_funnels` returns at most 50 summaries per page; follow `page.hasMore` with the next `offset` to cover the workspace. The app returns the selected workspace and evaluation time with each read. `get_funnel_state` reports the current lifecycle and publication readiness for one Funnel. These reads do not include Funnel definitions, customer data, or Results. Signals remain supporting evidence and enrollment inputs.

For performance, `get_portfolio_results` and `get_funnel_results` use a 7d, 30d, 90d, or 12m reporting window (30d by default). `get_funnel_results` also accepts an optional `environment` of `production` (Live) or `test`. Leave it out to keep the earlier behavior: no `environment` query parameter is sent and the app returns its default Live Results. When it is set, the CLI passes it to the app and checks the `environment` the app reports. A request for one environment that comes back as the other fails, and a `test` request fails when the app does not confirm Test scope, so unscoped Results are never shown as Test. Portfolio rows are paged at 50 Funnels and cover at most the first 100; check `page.has_more` and `funnels_truncated` before claiming complete coverage. Stage counts and revenue rows retain their distinct attribution, value basis, and currency. `list_opportunities` and `list_leads` return at most 50 records per page with `page.total_count` and `page.has_more`; `get_opportunity` and `get_lead` return one bounded record. Opportunity reads omit private evidence and money; Lead reads omit personal identity and raw responses. These six reads require hosted OAuth, an accessible selected workspace, and the app's `funnels.view` role check.

To rehearse an improvement, use the hosted `improve_funnel` prompt with the existing `funnel_id` and `environment: "test"`. It asks the agent to identify a possible issue, wait for permission to edit, then check the saved draft and leave publication to you. Test counts help check the flow. They cannot establish conversion lift.

## Development

```bash
npm ci
npm run release:verify
```

The package allowlist is enforced as `LICENSE`, `README.md`, `package.json`, the `saasfunnels` executable bundle, and the typed server-side library bundle/declarations.

Documentation: https://docs.saasfunnels.com/developer-tools/saasfunnels-cli

Support: support@saasfunnels.com

### Guided application discovery

Use `saasfunnels setup run` from the application repository after creating app credentials in Setup. Load `SAASFUNNELS_API_KEY` from **Developer setup access** into the local process environment. Its scopes are `developer:read` and `features:write`; it is not a browser or payment-administration key.

The command asks before uploading structured discovery proposals. `--send` provides explicit non-interactive approval. It coordinates features, pricing extraction, and plan branches, reports progress, and waits for the Stripe catalog. Run `saasfunnels setup run --resume` after an interruption. Existing accepted stages and customer review decisions are preserved. Coverage questions include a SHA-256 fingerprint of their affected files so changed application behavior can reopen an answer while unrelated file changes keep it. Only the fingerprint and bounded paths are uploaded, never source contents.

The scanner reads supported application files one at a time without the old 500-file, 2 MB repository, or 200-candidate cutoffs. Generated code, tests, and symlinks are excluded. Files over 2 MB and uploads over the server limit stop with a specific recovery message.

Static pricing supports literal spreads, capability/quota maps, unlimited limits, and exact Stripe lookup-key matching. It never executes customer code. Pricing definitions are inspected beyond the first ten filename matches; unrelated helpers do not count as plans.

If extraction is unsupported, `.saasfunnels/setup-review.json` lists the files and reasons. Correct those declarations or prepare a targeted `.saasfunnels/setup-pricing.json` patch such as `{ "plans": [{ "key": "pro", "features": { "export": true } }] }`, then start a fresh `setup run` (changed inputs cannot resume an older run). The CLI fetches the existing normalized evidence as its baseline, including in a fresh worktree. Omitted plans, features, quotas, components, and prices are retained. Source content and credentials are never uploaded.

Patch mode is the default. Components replace only their matching component key; prices change only when explicitly supplied. Use `removals: [{ "planKey": "pro", "componentKey": "extra_seats" }]` for an exact removal. A full replacement must explicitly use `"mode": "snapshot"`. Removed commercial evidence is held for administrator review, preserving the current review until selected. `withdrawDeveloperAnswers` takes question IDs; `withdrawLifecycle` takes `{family, subjectKey}` identities for explicit withdrawals. Submission and selection do not publish configuration.

CLI 0.5.0 requires Setup contract 4 and stops before creating a run against an older application. Deploy the compatible server and preservation migration before releasing this CLI. Supported 0.4.x installers retain their v3 contract, with server-side completeness and removal guards.

Discovery follows Git ignore rules (including custom build folders) while keeping tracked application sources and new, non-ignored source files. Standalone folders without Git use the standard source filters.

The coding-agent installation handoff can also create `.saasfunnels/shared-installation.json` with the shared host's source binding, supported entry families, and `entryBindings` naming each installed application event, API invocation, or lifecycle entry by its exact `kind` and `key`. Setup submits that binding once using the existing workspace, integration, environment, and installation revision. It records progress after each accepted stage. If the file is absent, existing workspace installation evidence is preserved; creating another Funnel never requires this file or another catalog upload. The application must still verify the installed host and hooks at runtime before Setup marks them connected.

The command does not implement arbitrary payment code, approve feature access, or verify transactions. Complete **Review and verify** in Setup after deploying the runtime and payment integration. Requires the server's guided setup API release.

### Discovery accuracy and review

Guided setup proposes supported JavaScript/TypeScript gates and static JS/TS/JSON/YAML catalogs. Tests, fixture/demo scopes, comments, and generic role permissions are excluded. Named capabilities and numeric/unlimited limits remain separate; units, reset periods, and aggregation require review in Setup's existing Plans & pricing editor.

A frontend scan is not evidence of complete backend coverage. Setup flags unsupported application languages, unresolved dynamic access, and optional add-on/capacity/trial declarations. Review these against the actual application's entitlement owner before confirming. Imported or dynamic pricing that cannot be statically resolved needs reviewed literal `.saasfunnels/setup-pricing.json` evidence or manual configuration; source is never executed. Arbitrary helper names and external services cannot be exhaustively discovered automatically.

Feature configuration must be saved and published in Plans & pricing before Setup can confirm it. Naming an unnamed restriction records a review decision; it does not implement access. A new scanner version may require running without `--resume`; guided rescans preserve human decisions and leave local generated catalogs untouched.

### Review prefilled configuration (Setup contract 3)

CLI 0.4.x coordinates with the guided configuration review. Run
`npx --yes saasfunnels@latest setup run` to submit proposals; workspace
administrators review and publish them in Setup. The developer key never approves
configuration or payment connections.

Supported literal pricing declarations may include `quotas` with explicit unit,
period, aggregation, and `usageSource: "customer_reported"`, plus `components`
with exact Stripe product/price IDs, included quantities and quantity sources.
Use `quantityBasis: "total"` for sources reporting all units, or `"additional"`
for sources already reporting units above the allowance. Missing semantics require
review rather than guessed defaults.

A coding agent can place reviewed declarations in `.saasfunnels/setup-pricing.json`
and question explanations in `.saasfunnels/setup-answers.json`. Explanations are
bounded `{id, fingerprint, disposition, reason}` records; disposition is
`configuration`, `not_applicable`, or `unresolved`. Configuration answers include
`configuration: [{planKey, featureKey}]` or `[{planKey, componentKey}]` referencing
corrected declarations. Required unsupported behavior must remain unresolved.
Corrected configuration belongs in the pricing
file. No source files or credentials belong in either upload.

Changes to those files or application source require a fresh run. Use `--resume`
only for unchanged interrupted work. The scan identity includes reviewed inputs
and scanner contract version, so accepted old submissions cannot hide corrections.

### Lifecycle findings for Funnel preparation

The plans stage can also submit `.saasfunnels/setup-lifecycle.json`, a JSON array
of reviewed application findings. The coding agent should inspect the actual
billing and entitlement code and include only established facts with relative
source paths and line numbers. This file is a structured discovery input, not an
authorization to change subscriptions or publish Funnels. It is sent only through
the existing approved setup upload.

Each finding has `family`, `subjectKey`, `state` (`supported`, `not_applicable`, or
`unknown`), `provenance`, `reason`, nullable `entry`/`action`, and family-specific
`terms`. For example:

```json
[
  {
    "family": "trial_conversion",
    "subjectKey": null,
    "state": "supported",
    "provenance": [{ "file": "src/billing.ts", "line": 42 }],
    "reason": "Subscription creation configures a trial.",
    "entry": null,
    "action": null,
    "terms": {
      "durationDays": 14,
      "endBehavior": "paid_conversion",
      "paymentRequirement": "required",
      "paidPlanKey": "pro"
    }
  }
]
```

These example terms are not defaults. Use `null`/`unknown` for unresolved terms
and real discovered keys for references. Supported families and their terms are:

- `trial_conversion`: durationDays, endBehavior, paymentRequirement, paidPlanKey.
- `feature_trial`: durationDays, endBehavior, paymentRequirement, trialKey; subjectKey identifies the feature.
- `cancellation_save`: cancellationTiming.
- `failed_payment_recovery`: recoveryAction, providerRecovery.
- `reactivation`: restoration, paidPlanKey.
- `seat_expansion` and `add_on_expansion`: quantitySourceKey, quantityBasis, includedQuantity, billingTiming; subjectKey identifies the quantity dimension or add-on.

See `src/setup-lifecycle-contract.ts` for the exact enum values and bounds. Missing
findings do not establish that a journey is unsupported. A supported or
not-applicable finding requires source evidence. Do not infer cancellation,
recovery, restoration or seat semantics from a plan name. Runtime connection
verification always remains a separate application check; submitted connections
are classified as discovered even when a local declaration says tested.

Changes to this file require a fresh scan; `--resume` rejects changed input.
Files larger than 200 KB, invalid or duplicate findings, and sensitive source
paths are rejected. No raw source or credentials belong in the findings. This
structured input path does not itself automatically infer lifecycle behavior
from arbitrary application code.

During the ordinary source scan, Setup also discovers a bounded set of billing
patterns automatically. It recognizes a locally imported Stripe client, literal
subscription/Checkout `trial_period_days`, trial-end settings needing review,
subscription cancellation calls and `cancel_at_period_end`. An invoice-payment
call is surfaced as an unknown recovery capability, because ordinary invoice
payment does not establish failed-payment recovery.

Findings contain only structured terms and source locations. Payment collection,
application access after expiry, destination plans, entry/action bindings and
provider recovery policies remain unknown unless reviewed evidence establishes
them. Conflicting durations or cancellation timings remain unknown rather than
being resolved by file order. Source declarations do not prove installation.
Tests, demos, ignored/sensitive files, shadowed clients and ambiguous expressions
are excluded. This first recognizer handles direct JavaScript/TypeScript client
calls; imported client factories, other languages, new item-level Trial Offer
APIs and custom lifecycle implementations still need reviewed evidence. Explicit
reviewed declarations take precedence per family/subject, as with reviewed
pricing declarations; they are still presented for workspace approval.

Provider references: [subscription cancellation](https://docs.stripe.com/billing/subscriptions/cancel),
[Checkout free trials](https://docs.stripe.com/payments/checkout/free-trials), and
[invoice payment](https://docs.stripe.com/api/invoices/pay). New
[Trial Offers](https://docs.stripe.com/billing/subscriptions/trials) are a different
contract; this recognizer does not infer their terms from older trial parameters.
