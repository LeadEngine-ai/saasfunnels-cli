import { Readable, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  callSaaSFunnelsMcpTool,
  handleSaaSFunnelsMcpMessage,
  hostedSaaSFunnelsMcpToolDefinitions,
  SAASFUNNELS_MCP_PROTOCOL_VERSION,
  saasFunnelsMcpResources,
  saasFunnelsMcpToolDefinitions,
  serveSaaSFunnelsMcp,
} from "../src/mcp.js";

const rawDeveloperKey = "pv_live_ab12cd34_developer_secret_should_not_print";
const rawIngestKey = "pv_live_ab12cd34_ingest_secret_should_not_print";

function textOutput(result: any) {
  return JSON.stringify(result);
}

function response(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    headers: { "content-type": "application/json" },
    status,
  });
}

async function toolCall(
  name: string,
  args: Record<string, unknown>,
  options: Record<string, unknown> = {},
) {
  return handleSaaSFunnelsMcpMessage(
    {
      id: 1,
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        arguments: args,
        name,
      },
    },
    options,
  );
}

describe("SaaSFunnels MCP server", () => {
  it("exposes workspace selection only on hosted live tools", () => {
    const local = saasFunnelsMcpToolDefinitions();
    const hosted = hostedSaaSFunnelsMcpToolDefinitions();
    expect(local.map((tool) => tool.name)).not.toContain("list_workspaces");
    expect(hosted.map((tool) => tool.name)).toContain("list_workspaces");
    for (const name of [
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
    ]) {
      const hostedTool = hosted.find((tool) => tool.name === name)!;
      expect((hostedTool.inputSchema.properties as any).workspace_id).toMatchObject({
        type: "string",
      });
      const localTool = local.find((tool) => tool.name === name);
      if (localTool) {
        expect((localTool.inputSchema.properties as any).workspace_id).toBeUndefined();
      }
    }
    expect((hosted.find((tool) => tool.name === "list_workspaces")!.inputSchema.properties as any).workspace_id).toBeUndefined();
    /* Hosted clients see the draft-editing tools; the server refuses them
       unless the workspace allows agent editing (LEA-2258). Nothing hosted
       sends events, publishes or deletes. */
    expect(
      hosted
        .filter((tool) => tool.annotations?.readOnlyHint === false)
        .map((tool) => tool.name)
        .sort(),
    ).toEqual([
      "accept_stripe_changes",
      "add_allowed_site",
      "apply_funnel_changes",
      "apply_funnel_entry",
      "archive_funnel_draft",
      "compose_offer",
      "confirm_event_mapping",
      "create_funnel_draft",
      "create_funnel_server_key",
      "create_image_upload",
      "create_setup_access_key",
      "import_funnel_image",
      "link_stripe_customers",
      "propose_catalog_change",
      "report_setup_progress",
      "request_publish",
      "retry_lead_delivery",
      "review_offer_terms",
      "run_funnel_binding_test",
      "run_funnel_test",
      "save_funnel_routes",
      "send_route_test",
      "set_answer_delivery",
      "set_funnel_alerts",
      "set_funnel_targeting",
      "set_up_payment",
      "submit_funnel_entry_evidence",
      "update_brand_kit",
      "update_funnel_draft",
    ]);
    /* Feature manifests stay key-only (features:write). */
    expect(hosted.map((tool) => tool.name)).not.toContain("submit_feature_manifest");
    expect(hosted.map((tool) => tool.name)).not.toContain("preview_feature_manifest");
    expect(hosted.map((tool) => tool.name)).not.toContain("send_test_event");
  });

  it("discovers hosted workspaces and forwards an explicit workspace ID for live calls", async () => {
    const workspaceId = "11111111-1111-4111-8111-111111111111";
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      calls.push(String(url));
      return response({
        data: { workspaces: [{ id: workspaceId, name: "Sales Ops" }] },
        ok: true,
      });
    }) as unknown as typeof fetch;
    const options = {
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };

    const discovered = await callSaaSFunnelsMcpTool("list_workspaces", {}, options);
    const readiness = await callSaaSFunnelsMcpTool(
      "get_workspace_readiness",
      { workspace_id: workspaceId },
      options,
    );
    const plan = await callSaaSFunnelsMcpTool(
      "propose_funnel_entry_installation",
      {
        entry_kind: "event",
        funnel_id: "funnel-1",
        intent: "onboarding",
        workspace_id: workspaceId,
      },
      options,
    );

    expect(calls).toEqual([
      "https://app.saasfunnels.test/api/developer-tools/workspaces",
      `https://app.saasfunnels.test/api/developer-tools/signals/readiness?workspace_id=${workspaceId}`,
      `https://app.saasfunnels.test/api/developer-tools/funnels/funnel-1/entry/plan?workspace_id=${workspaceId}`,
    ]);
    expect(discovered.structuredContent).toMatchObject({
      data: { workspaces: [{ id: workspaceId, name: "Sales Ops" }] },
    });
    expect(readiness.structuredContent).toMatchObject({ ok: true });
    expect(plan.structuredContent).toMatchObject({ ok: true });
  });

  it("keeps local API-key calls pinned to the key workspace", async () => {
    const fetchImpl = vi.fn(async () => response({ ok: true })) as unknown as typeof fetch;
    const result = await toolCall(
      "get_workspace_readiness",
      { workspace_id: "11111111-1111-4111-8111-111111111111" },
      { env: { SAASFUNNELS_API_KEY: rawDeveloperKey }, fetch: fetchImpl },
    );
    expect(result?.error).toMatchObject({ code: -32602 });
    expect(fetchImpl).not.toHaveBeenCalled();
    const discovery = await toolCall("list_workspaces", {});
    expect((discovery?.result as any).isError).toBe(true);
  });

  it("lists bounded Funnels and reads one state with hosted workspace selection", async () => {
    const workspaceId = "11111111-1111-4111-8111-111111111111";
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      urls.push(String(url));
      return response({
        data: { evaluated_at: "2026-09-23T00:00:00.000Z", has_more: false },
        ok: true,
      });
    }) as unknown as typeof fetch;
    const options = {
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };

    const listed = await callSaaSFunnelsMcpTool(
      "list_funnels",
      { include_archived: true, limit: 50, offset: 25, workspace_id: workspaceId },
      options,
    );
    const detail = await callSaaSFunnelsMcpTool(
      "get_funnel_state",
      { funnel_id: funnelId, workspace_id: workspaceId },
      options,
    );

    expect(urls).toEqual([
      `https://app.saasfunnels.test/api/developer-tools/funnels?include_archived=true&limit=50&offset=25&workspace_id=${workspaceId}`,
      `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}?workspace_id=${workspaceId}`,
    ]);
    expect(listed.structuredContent).toMatchObject({ ok: true });
    expect(detail.structuredContent).toMatchObject({ ok: true });
  });

  it("sends targeting, image and Offer terms changes to their routes (LEA-2281, LEA-2280, LEA-2282)", async () => {
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const calls: Array<{ body: unknown; method: string; url: string }> = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        body: init?.body ? JSON.parse(String(init.body)) : null,
        method: init?.method ?? "GET",
        url: String(url),
      });
      return response({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    const options = {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    await callSaaSFunnelsMcpTool("get_funnel_targeting", { funnel_id: funnelId }, options);
    await callSaaSFunnelsMcpTool(
      "set_funnel_targeting",
      {
        expected_draft_revision: 4,
        frequency: "daily",
        funnel_id: funnelId,
        opens_when: { seconds: 30, way: "delay" },
        unknown_field: "dropped",
      },
      options,
    );
    await callSaaSFunnelsMcpTool("import_funnel_image", { url: "https://example.com/shot.png" }, options);
    await callSaaSFunnelsMcpTool(
      "review_offer_terms",
      { approve: true, expected_draft_revision: 5, funnel_id: funnelId },
      options,
    );
    const base = "https://app.saasfunnels.test/api/developer-tools/funnels";
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${base}/${funnelId}/targeting`,
      `POST ${base}/${funnelId}/targeting`,
      `POST ${base}/images`,
      `POST ${base}/${funnelId}/offer-terms`,
    ]);
    expect(calls[1]!.body).toEqual({
      expected_draft_revision: 4,
      frequency: "daily",
      opens_when: { seconds: 30, way: "delay" },
    });
    expect(calls[2]!.body).toEqual({ url: "https://example.com/shot.png" });
    expect(calls[3]!.body).toEqual({ approve: true, expected_draft_revision: 5 });
  });

  it("sends route, answer delivery and route test changes to their routes (LEA-2283)", async () => {
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const destinationId = "33333333-3333-4333-8333-333333333333";
    const calls: Array<{ body: unknown; method: string; url: string }> = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ body: init?.body ? JSON.parse(String(init.body)) : null, method: init?.method ?? "GET", url: String(url) });
      return response({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    const options = {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    await callSaaSFunnelsMcpTool(
      "save_funnel_routes",
      {
        expected_revision: 2,
        funnel_id: funnelId,
        kind: "leads",
        routes: [{ destination_id: destinationId, events: ["response_submitted"] }],
        unknown_field: "dropped",
      },
      options,
    );
    const routesTool = hostedSaaSFunnelsMcpToolDefinitions().find((tool) => tool.name === "save_funnel_routes")!;
    const routeItem = (
      (routesTool.inputSchema as { properties: Record<string, unknown> }).properties.routes as {
        items: { properties: Record<string, unknown> };
      }
    ).items;
    expect(routeItem.properties.how_often).toEqual({ enum: ["once", "every_30_days", "every_view"], type: "string" });
    expect(routeItem.properties.wait_seconds).toEqual({ enum: [3600, 86400, 259200], type: "integer" });
    await callSaaSFunnelsMcpTool(
      "set_answer_delivery",
      { destination_id: destinationId, enabled: true, expected_revision: null, funnel_id: funnelId },
      options,
    );
    await callSaaSFunnelsMcpTool("send_route_test", { destination_id: destinationId, funnel_id: funnelId }, options);
    await callSaaSFunnelsMcpTool("set_funnel_alerts", { funnel_id: funnelId, kind: "display_failure", on: true }, options);
    await callSaaSFunnelsMcpTool("set_funnel_alerts", { funnel_id: funnelId, kind: "funnel_failure", on: false }, options);
    await callSaaSFunnelsMcpTool("create_image_upload", { byte_length: 2048, content_type: "image/png" }, options);
    await callSaaSFunnelsMcpTool("list_failed_lead_deliveries", { funnel_id: funnelId }, options);
    await callSaaSFunnelsMcpTool(
      "retry_lead_delivery",
      { delivery_id: destinationId, expected_replay_count: 0, funnel_id: funnelId, lead_id: funnelId },
      options,
    );
    const base = "https://app.saasfunnels.test/api/developer-tools/funnels";
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${base}/${funnelId}/integrations`,
      `POST ${base}/${funnelId}/integrations/answers`,
      `POST ${base}/${funnelId}/integrations/test`,
      `POST ${base}/${funnelId}/integrations/alerts`,
      `POST ${base}/${funnelId}/integrations/alerts`,
      `POST ${base}/images/uploads`,
      `GET ${base}/${funnelId}/integrations/deliveries`,
      `POST ${base}/${funnelId}/integrations/deliveries`,
    ]);
    expect(calls[7]!.body).toEqual({ delivery_id: destinationId, expected_replay_count: 0, lead_id: funnelId });
    expect(calls[0]!.body).toEqual({
      expected_revision: 2,
      kind: "leads",
      routes: [{ destination_id: destinationId, events: ["response_submitted"] }],
    });
    expect(calls[1]!.body).toEqual({ destination_id: destinationId, enabled: true, expected_revision: null });
    expect(calls[2]!.body).toEqual({ destination_id: destinationId });
    expect(calls[3]!.body).toEqual({ kind: "display_failure", on: true });
    expect(calls[4]!.body).toEqual({ kind: "funnel_failure", on: false });
    expect(calls[5]!.body).toEqual({ byte_length: 2048, content_type: "image/png" });
  });

  it("sends Offer, Payment and brand kit changes to their routes (LEA-2282, LEA-2280)", async () => {
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const calls: Array<{ body: unknown; method: string; url: string }> = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ body: init?.body ? JSON.parse(String(init.body)) : null, method: init?.method ?? "GET", url: String(url) });
      return response({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    const options = {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    await callSaaSFunnelsMcpTool(
      "compose_offer",
      { element_key: "offer", expected_draft_revision: 3, funnel_id: funnelId, price_key: "price.grow", step_key: "offer", unknown: 1 },
      options,
    );
    await callSaaSFunnelsMcpTool(
      "set_up_payment",
      { element_key: "pay", expected_draft_revision: 4, funnel_id: funnelId, purpose: "save_payment_method", step_key: "pay" },
      options,
    );
    await callSaaSFunnelsMcpTool(
      "update_brand_kit",
      { expected_revision: 2, primary_color: "#1F6FEB", style: { buttonSize: "large", spacing: "roomy" } },
      options,
    );
    const base = "https://app.saasfunnels.test/api/developer-tools/funnels";
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `POST ${base}/${funnelId}/offers`,
      `POST ${base}/${funnelId}/offers`,
      `PUT ${base}/brand-kit`,
    ]);
    expect(calls[0]!.body).toEqual({ element_key: "offer", expected_draft_revision: 3, kind: "offer", price_key: "price.grow", step_key: "offer" });
    expect(calls[1]!.body).toEqual({ element_key: "pay", expected_draft_revision: 4, kind: "payment", purpose: "save_payment_method", step_key: "pay" });
    expect(calls[2]!.body).toEqual({ expected_revision: 2, primary_color: "#1F6FEB", style: { buttonSize: "large", spacing: "roomy" } });
  });

  it("asks the merchant to publish and reads the answer back (LEA-2284)", async () => {
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const calls: Array<{ body: unknown; method: string; url: string }> = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ body: init?.body ? JSON.parse(String(init.body)) : null, method: init?.method ?? "GET", url: String(url) });
      return response({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    const options = {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    await callSaaSFunnelsMcpTool("request_publish", { agent_name: "Claude Code", funnel_id: funnelId, note: "Added a pricing step.", unknown: 1 }, options);
    await callSaaSFunnelsMcpTool("get_publish_request", { funnel_id: funnelId }, options);
    const base = `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/publish-request`;
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([`POST ${base}`, `GET ${base}`]);
    expect(calls[0]!.body).toEqual({ agent_name: "Claude Code", note: "Added a pricing step." });
  });

  it("rejects invalid Funnel inputs and local access before fetching", async () => {
    const fetchImpl = vi.fn(async () => response({ ok: true })) as unknown as typeof fetch;
    const hosted = { authorizationHeader: "Bearer hosted-oauth", fetch: fetchImpl, hostedMode: true };
    for (const args of [
      { limit: 51 },
      { offset: -1 },
      { include_archived: "yes" },
    ]) {
      const result = await toolCall("list_funnels", args, hosted);
      expect(result?.error).toMatchObject({ code: -32602 });
    }
    const invalidId = await toolCall("get_funnel_state", { funnel_id: "other" }, hosted);
    expect(invalidId?.error).toMatchObject({ code: -32602 });
    const local = await toolCall("list_funnels", {}, { env: { SAASFUNNELS_API_KEY: rawDeveloperKey }, fetch: fetchImpl });
    expect((local?.result as any).isError).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("routes Results, Opportunity, and Lead reads through hosted workspace selection", async () => {
    const workspaceId = "11111111-1111-4111-8111-111111111111";
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const itemId = "33333333-3333-4333-8333-333333333333";
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      urls.push(String(url));
      return response({
        ok: true,
        data: { workspace_id: workspaceId, data_status: "live", evaluated_at: "2026-09-23T00:00:00Z" },
      });
    }) as unknown as typeof fetch;
    const options = {
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    const calls: Array<[string, Record<string, unknown>]> = [
      ["get_portfolio_results", { workspace_id: workspaceId, window: "90d", funnel_id: funnelId, objective: "grow", attribution_role: "direct", limit: 50, offset: 25 }],
      ["get_funnel_results", { workspace_id: workspaceId, funnel_id: funnelId, window: "7d" }],
      ["list_opportunities", { workspace_id: workspaceId, funnel_id: funnelId, state: "detected", limit: 50, offset: 75 }],
      ["get_opportunity", { workspace_id: workspaceId, opportunity_id: itemId }],
      ["list_leads", { workspace_id: workspaceId, funnel_id: funnelId, state: "new", limit: 50, offset: 100 }],
      ["get_lead", { workspace_id: workspaceId, lead_id: itemId }],
    ];
    for (const [name, args] of calls) {
      const result = await callSaaSFunnelsMcpTool(name, args, options);
      expect(result.structuredContent).toMatchObject({ ok: true, data: { workspace_id: workspaceId } });
    }
    expect(urls).toEqual([
      `https://app.saasfunnels.test/api/developer-tools/results?window=90d&limit=50&offset=25&funnel_id=${funnelId}&objective=grow&attribution_role=direct&workspace_id=${workspaceId}`,
      `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/results?window=7d&workspace_id=${workspaceId}`,
      `https://app.saasfunnels.test/api/developer-tools/opportunities?limit=50&offset=75&funnel_id=${funnelId}&state=detected&workspace_id=${workspaceId}`,
      `https://app.saasfunnels.test/api/developer-tools/opportunities/${itemId}?workspace_id=${workspaceId}`,
      `https://app.saasfunnels.test/api/developer-tools/leads?limit=50&offset=100&funnel_id=${funnelId}&state=new&workspace_id=${workspaceId}`,
      `https://app.saasfunnels.test/api/developer-tools/leads/${itemId}?workspace_id=${workspaceId}`,
    ]);
  });

  it("scopes Funnel Results to Live or Test and fails closed on unconfirmed Test (LEA-2793)", async () => {
    const funnelId = "22222222-2222-4222-8222-222222222222";
    const base = `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/results`;
    const hostedTool = hostedSaaSFunnelsMcpToolDefinitions().find((tool) => tool.name === "get_funnel_results")!;
    expect((hostedTool.inputSchema.properties as any).environment).toEqual({ enum: ["production", "test"], type: "string" });
    expect(hostedTool.inputSchema.required).toEqual(["funnel_id"]);

    const run = async (args: Record<string, unknown>, body: unknown) => {
      const urls: string[] = [];
      const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
        urls.push(String(url));
        return response(body);
      }) as unknown as typeof fetch;
      const result = await callSaaSFunnelsMcpTool("get_funnel_results", { funnel_id: funnelId, ...args }, {
        apiBaseUrlOverride: "https://app.saasfunnels.test",
        authorizationHeader: "Bearer hosted-oauth",
        fetch: fetchImpl,
        hostedMode: true,
      });
      return { result: result as any, urls };
    };

    // Omitted: no query param, so existing clients and older apps are unchanged.
    const omitted = await run({}, { ok: true, data: { data_status: "live" } });
    expect(omitted.urls).toEqual([`${base}?window=30d`]);
    expect(omitted.result.isError).not.toBe(true);

    // Explicit environments pass through and succeed when the app confirms them.
    const live = await run({ environment: "production", window: "7d" }, { ok: true, environment: "production", data: {} });
    expect(live.urls).toEqual([`${base}?window=7d&environment=production`]);
    expect(live.result.isError).not.toBe(true);
    expect(live.result.structuredContent).toMatchObject({ environment: "production", ok: true });
    const testScope = await run({ environment: "test" }, { ok: true, environment: "test", data: {} });
    expect(testScope.urls).toEqual([`${base}?window=30d&environment=test`]);
    expect(testScope.result.isError).not.toBe(true);
    expect(testScope.result.structuredContent).toMatchObject({ environment: "test", ok: true });

    // Test fails closed when the app omits or contradicts the scope.
    for (const body of [
      { ok: true, data: { data_status: "live" } },
      { ok: true, environment: "production", data: { data_status: "live" } },
      { ok: true, environment: "test", data: { data_status: "live", environment: "production" } },
      { ok: true, environment: null, data: { data_status: "live" } },
    ]) {
      const refused = await run({ environment: "test" }, body);
      expect(refused.result.isError).toBe(true);
      expect(refused.result.structuredContent).toMatchObject({ ok: false, requested_environment: "test" });
      expect(JSON.stringify(refused.result)).not.toContain("data_status");
    }

    // Live never accepts Test data; an older app that omits the field still reads as Live.
    const implicit = await run({}, { ok: true, data: { environment: "test" } });
    expect(implicit.result.isError).toBe(true);
    const nested = await run({ environment: "test" }, { ok: true, data: { environment: "test" } });
    expect(nested.result.isError).not.toBe(true);
    const crossed = await run({ environment: "production" }, { ok: true, environment: "test", data: {} });
    expect(crossed.result.isError).toBe(true);
    expect(crossed.result.structuredContent).toMatchObject({ ok: false, requested_environment: "production", reported_environment: "test" });
    const legacy = await run({ environment: "production" }, { ok: true, data: {} });
    expect(legacy.result.isError).not.toBe(true);
  });

  it("rejects invalid read filters and local access without fetching", async () => {
    const fetchImpl = vi.fn(async () => response({ ok: true })) as unknown as typeof fetch;
    const hosted = { authorizationHeader: "Bearer hosted-oauth", fetch: fetchImpl, hostedMode: true };
    for (const [name, args] of [
      ["get_portfolio_results", { window: "forever" }],
      ["get_portfolio_results", { offset: 101 }],
      ["get_portfolio_results", { objective: "other" }],
      ["get_portfolio_results", { attribution_role: "primary" }],
      ["get_funnel_results", { funnel_id: "other" }],
      ["get_funnel_results", { funnel_id: "22222222-2222-4222-8222-222222222222", environment: "live" }],
      ["get_funnel_results", { funnel_id: "22222222-2222-4222-8222-222222222222", environment: "Test" }],
      ["get_funnel_results", { funnel_id: "22222222-2222-4222-8222-222222222222", environment: "" }],
      ["get_funnel_results", { funnel_id: "22222222-2222-4222-8222-222222222222", environment: true }],
      ["list_opportunities", { limit: 51 }],
      ["list_opportunities", { state: "unknown" }],
      ["list_leads", { offset: -1 }],
      ["list_leads", { state: "unknown" }],
      ["get_opportunity", { opportunity_id: "other" }],
      ["get_lead", { lead_id: "other" }],
    ] as Array<[string, Record<string, unknown>]>) {
      const result = await toolCall(name, args, hosted);
      expect(result?.error).toMatchObject({ code: -32602 });
    }
    for (const name of ["get_portfolio_results", "get_funnel_results", "list_opportunities", "get_opportunity", "list_leads", "get_lead"]) {
      const result = await toolCall(name, {}, { env: { SAASFUNNELS_API_KEY: rawDeveloperKey }, fetch: fetchImpl });
      expect((result?.result as any).isError).toBe(true);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps default windows, empty pages, and backend failures explicit", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) => {
      urls.push(String(url));
      if (String(url).includes("/opportunities")) {
        return response({ ok: false, error: "reporting unavailable" }, 503);
      }
      return response({
        ok: true,
        data: { data_status: "live", leads: [], lead: null, page: { total_count: 0, has_more: false } },
      });
    }) as unknown as typeof fetch;
    const options = {
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    await callSaaSFunnelsMcpTool("get_portfolio_results", {}, options);
    const empty = await callSaaSFunnelsMcpTool("list_leads", {}, options);
    const unavailable = await callSaaSFunnelsMcpTool("list_opportunities", {}, options);
    expect(urls).toEqual([
      "https://app.saasfunnels.test/api/developer-tools/results?window=30d&limit=50&offset=0",
      "https://app.saasfunnels.test/api/developer-tools/leads?limit=25&offset=0",
      "https://app.saasfunnels.test/api/developer-tools/opportunities?limit=25&offset=0",
    ]);
    expect(empty.structuredContent).toMatchObject({ data: { leads: [], page: { total_count: 0, has_more: false } } });
    expect(unavailable).toMatchObject({ isError: true, structuredContent: { status: 503, ok: false } });
  });
  it("negotiates initialize and lists read-only tools/resources by default", async () => {
    const initialized = await handleSaaSFunnelsMcpMessage({
      id: 1,
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: "vitest", version: "1.0.0" },
        protocolVersion: SAASFUNNELS_MCP_PROTOCOL_VERSION,
      },
    });
    const tools = await handleSaaSFunnelsMcpMessage({
      id: 2,
      jsonrpc: "2.0",
      method: "tools/list",
    });
    const resources = await handleSaaSFunnelsMcpMessage({
      id: 3,
      jsonrpc: "2.0",
      method: "resources/list",
    });

    expect(initialized?.result).toMatchObject({
      protocolVersion: SAASFUNNELS_MCP_PROTOCOL_VERSION,
      serverInfo: { name: "saasfunnels" },
    });
    expect(JSON.stringify(initialized)).toContain("SAASFUNNELS_API_KEY");
    expect(JSON.stringify(initialized)).not.toContain("PREVENUE_API_KEY");
    expect(
      (tools?.result as any).tools.map((tool: { name: string }) => tool.name),
    ).toEqual([
      "validate_event_payload",
      "validate_feature_catalog_manifest",
      "generate_direct_api_handoff",
      "get_integration_health",
      "get_workspace_readiness",
      "list_mapping_gaps",
      "list_recent_signals",
      "get_signal_payload_preview",
      "inspect_funnel_entry",
      "propose_funnel_entry_installation",
      "list_funnel_templates",
      "get_launch_checklist",
      "get_install_status",
      "get_funnel_command_schema",
      "validate_funnel_draft",
      "get_funnel_outline",
      "get_funnel_definition",
      "get_funnel_design_reference",
      "render_funnel_step",
      "render_funnel",
      "get_targeting_catalog",
      "get_funnel_targeting",
      "get_brand_kit",
      "propose_brand_kit",
      "list_funnel_images",
      "get_funnel_integrations",
      "list_failed_lead_deliveries",
      "get_publish_request",
      "get_offer_catalog",
      "get_catalog_drift",
      "propose_allowed_site",
      "preview_feature_manifest",
    ]);
    expect(
      saasFunnelsMcpToolDefinitions({ allowFunnelWrites: true }).map(
        (tool) => tool.name,
      ),
    ).toEqual(
      expect.arrayContaining(["create_funnel_draft", "apply_funnel_changes"]),
    );
    expect(
      saasFunnelsMcpToolDefinitions({ allowTestWrites: true }).map(
        (tool) => tool.name,
      ),
    ).toContain("send_test_event");
    expect(
      saasFunnelsMcpToolDefinitions({ allowFunnelTests: true }).map(
        (tool) => tool.name,
      ),
    ).toContain("run_funnel_binding_test");
    expect(
      saasFunnelsMcpToolDefinitions({ allowFunnelWrites: true }).map(
        (tool) => tool.name,
      ),
    ).toContain("apply_funnel_entry");
    expect(
      saasFunnelsMcpToolDefinitions({ allowFunnelWrites: true }).map(
        (tool) => tool.name,
      ),
    ).toContain("submit_funnel_entry_evidence");
    expect(
      (resources?.result as any).resources.map(
        (resource: { uri: string }) => resource.uri,
      ),
    ).toContain("saasfunnels://semantics/events");
    expect(saasFunnelsMcpResources().map((resource) => resource.uri)).toContain(
      "saasfunnels://agent-handoff/direct-api/codex",
    );
    expect(saasFunnelsMcpResources().map((resource) => resource.uri)).toContain(
      "saasfunnels://features/catalog-schema",
    );
    expect(saasFunnelsMcpResources().map((resource) => resource.uri)).toContain(
      "saasfunnels://funnels/entry-installation",
    );
    const publicRegistry = JSON.stringify({
      resources: saasFunnelsMcpResources(),
      tools: saasFunnelsMcpToolDefinitions({
        allowFunnelTests: true,
        allowFunnelWrites: true,
        allowTestWrites: true,
      }),
    });
    expect(publicRegistry).not.toContain("prevenue://");
    expect(publicRegistry).not.toContain(".prevenue/");
    expect(publicRegistry).not.toContain("PREVENUE_API_KEY");
    expect(publicRegistry).not.toContain("PREVENUE_INGEST_API_KEY");
  });

  it("reads static resources and generated handoff artifacts", async () => {
    const safety = await handleSaaSFunnelsMcpMessage({
      id: 1,
      jsonrpc: "2.0",
      method: "resources/read",
      params: { uri: "saasfunnels://safety/data-exposure" },
    });
    const handoff = await handleSaaSFunnelsMcpMessage({
      id: 2,
      jsonrpc: "2.0",
      method: "resources/read",
      params: { uri: "saasfunnels://agent-handoff/direct-api/markdown" },
    });

    expect((safety?.result as any).contents[0].text).toContain(
      "Never expose full API keys",
    );
    expect((handoff?.result as any).contents[0].text).toContain(
      "<SAASFUNNELS_INGEST_KEY>",
    );
    expect((handoff?.result as any).contents[0].text).not.toContain(
      "<PREVENUE_INGEST_KEY>",
    );
    expect((handoff?.result as any).contents[0].text).not.toContain(
      rawIngestKey,
    );
  });

  it("validates event payloads with structured redacted output", async () => {
    const result = await toolCall("validate_event_payload", {
      payload: {
        account_id: "acct_123",
        event_name: "support_friction_seen",
        properties: {
          api_token: "sk_test_123456789012345678901234",
          email: "buyer@example.com",
        },
        timestamp: "2026-06-20T15:00:00.000Z",
      },
      source: "direct",
    });
    const structured = (result?.result as any).structuredContent;
    const issueCodes = structured.errors.map(
      (issue: { code: string }) => issue.code,
    );

    expect(result?.error).toBeUndefined();
    expect(issueCodes).toContain("unsafe_field");
    expect(textOutput(result)).not.toContain(
      "sk_test_123456789012345678901234",
    );
    expect(textOutput(result)).not.toContain("buyer@example.com");
  });

  it("validates provided Feature manifests without filesystem or write access", async () => {
    const result = await toolCall("validate_feature_catalog_manifest", {
      manifest: {
        environment: "test",
        features: [
          {
            accessModel: "boolean",
            aliases: [],
            description: "",
            evidence: [],
            key: "projects",
            name: "Projects",
            unit: null,
          },
        ],
        generatedBy: "saasfunnels features setup",
        schemaVersion: 1,
      },
    });

    expect((result?.result as any).structuredContent).toMatchObject({
      ok: true,
    });
    expect((result?.result as any).isError).toBe(false);
  });

  it("uses developer:read platform APIs for live read tools", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push(String(url));
        expect((init?.headers as Record<string, string>).authorization).toBe(
          `Bearer ${rawDeveloperKey}`,
        );

        if (String(url).endsWith("/signals/sig_123/payload-preview")) {
          return response({
            data: {
              payload_preview: {
                evidence: ["safe bounded event"],
                pii_policy: { raw_payload_exposed: false },
              },
            },
            ok: true,
          });
        }

        return response({
          data: {
            items: [{ provider: "direct", status: "ready" }],
          },
          ok: true,
        });
      },
    ) as unknown as typeof fetch;

    const options = {
      env: {
        PREVENUE_API_BASE_URL: "https://app.prevenue.test",
        PREVENUE_API_KEY: rawDeveloperKey,
      },
      fetch: fetchImpl,
    };

    const integrations = await toolCall("get_integration_health", {}, options);
    const readiness = await toolCall("get_workspace_readiness", {}, options);
    const gaps = await toolCall("list_mapping_gaps", {}, options);
    const signals = await toolCall("list_recent_signals", {}, options);
    const preview = await toolCall(
      "get_signal_payload_preview",
      { signal_id: "sig_123" },
      options,
    );

    expect(calls).toEqual([
      "https://app.prevenue.test/api/developer-tools/integrations/health",
      "https://app.prevenue.test/api/developer-tools/signals/readiness",
      "https://app.prevenue.test/api/developer-tools/mappings/gaps",
      "https://app.prevenue.test/api/developer-tools/signals/recent",
      "https://app.prevenue.test/api/developer-tools/signals/sig_123/payload-preview",
    ]);
    for (const result of [integrations, readiness, gaps, signals, preview]) {
      expect(result?.error).toBeUndefined();
      expect((result?.result as any).isError).toBe(false);
      expect(textOutput(result)).not.toContain(rawDeveloperKey);
    }
  });

  it("inspects, plans, and explicitly gates versioned Funnel draft writes", async () => {
    const funnelId = "11111111-1111-4111-8111-111111111111";
    const calls: Array<{ body?: unknown; method?: string; url: string }> = [];
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
          method: init?.method,
          url: String(url),
        });
        expect((init?.headers as Record<string, string>).authorization).toBe(
          `Bearer ${rawDeveloperKey}`,
        );
        if (String(url).endsWith("/entry/plan")) {
          return response({
            data: {
              draftRevision: 7,
              entryKey: "upgrade_offer.pricing_cta_requested",
              recommendedBinding: "react_event",
            },
            ok: true,
          });
        }
        if (String(url).endsWith("/entry/evidence")) {
          return response({
            data: { manifestId: "manifest-1", readiness: "installation_ready" },
            ok: true,
          });
        }
        if (init?.method === "POST") {
          return response({
            data: {
              draftRevision: 8,
              entry: {
                eventKey: "upgrade_offer.pricing_cta_requested",
                kind: "event",
                source: "host_interaction",
              },
            },
            ok: true,
          });
        }
        return response({
          data: {
            draftRevision: 7,
            entry: { eventKey: "pricing_viewed", kind: "event" },
            placementKey: "billing_upgrade",
          },
          ok: true,
        });
      },
    ) as unknown as typeof fetch;
    const baseOptions = {
      env: {
        PREVENUE_API_BASE_URL: "https://app.prevenue.test",
        PREVENUE_API_KEY: rawDeveloperKey,
      },
      fetch: fetchImpl,
    };

    const inspected = await toolCall(
      "inspect_funnel_entry",
      { funnel_id: funnelId },
      baseOptions,
    );
    const planned = await toolCall(
      "propose_funnel_entry_installation",
      {
        entry_kind: "event",
        funnel_id: funnelId,
        intent: "Pricing CTA",
        preferred_binding: "react_event",
      },
      baseOptions,
    );
    const disabled = await toolCall(
      "apply_funnel_entry",
      {
        entry: {
          eventKey: "upgrade_offer.pricing_cta_requested",
          kind: "event",
          source: "host_interaction",
        },
        expected_draft_revision: 7,
        funnel_id: funnelId,
        idempotency_key: "mcp:test:entry:1234",
        placement_key: "billing_upgrade",
      },
      baseOptions,
    );
    const applied = await toolCall(
      "apply_funnel_entry",
      {
        entry: {
          eventKey: "upgrade_offer.pricing_cta_requested",
          kind: "event",
          source: "host_interaction",
        },
        expected_draft_revision: 7,
        funnel_id: funnelId,
        idempotency_key: "mcp:test:entry:1234",
        placement_key: "billing_upgrade",
      },
      { ...baseOptions, allowFunnelWrites: true },
    );
    const manifest = {
      binding: {
        bindingFingerprint: "b".repeat(64),
        bindingKind: "react_event",
        line: 42,
        repositoryPath: "components/UpgradeButton.tsx",
        sdkPackage: "@saasfunnels/funnels-react",
        sdkVersion: "1.2.3",
        symbol: "UpgradeButton",
      },
      draftRevision: 8,
      entryKind: "event",
      entryKey: "upgrade_offer.pricing_cta_requested",
      environment: "test",
      funnelId,
      manifestFingerprint: "a".repeat(64),
      repositoryRevision: "abc123",
      schemaVersion: 1,
      validatedAt: "2026-08-16T12:00:00.000Z",
      validationState: "valid",
      warnings: [],
    };
    const evidence = await toolCall(
      "submit_funnel_entry_evidence",
      { funnel_id: funnelId, manifest },
      { ...baseOptions, allowFunnelWrites: true },
    );

    expect((inspected?.result as any).isError).toBe(false);
    expect((planned?.result as any).structuredContent.data).toMatchObject({
      recommendedBinding: "react_event",
    });
    expect((disabled?.result as any).isError).toBe(true);
    expect((applied?.result as any).structuredContent.data).toMatchObject({
      draftRevision: 8,
    });
    expect((evidence?.result as any).structuredContent.data).toMatchObject({
      readiness: "installation_ready",
    });
    expect(calls).toEqual([
      {
        method: "GET",
        url: `https://app.prevenue.test/api/developer-tools/funnels/${funnelId}/entry`,
      },
      {
        body: {
          entryKind: "event",
          intent: "Pricing CTA",
          preferredBinding: "react_event",
        },
        method: "POST",
        url: `https://app.prevenue.test/api/developer-tools/funnels/${funnelId}/entry/plan`,
      },
      {
        body: {
          entry: {
            eventKey: "upgrade_offer.pricing_cta_requested",
            kind: "event",
            source: "host_interaction",
          },
          expectedDraftRevision: 7,
          idempotencyKey: "mcp:test:entry:1234",
          placementKey: "billing_upgrade",
        },
        method: "POST",
        url: `https://app.prevenue.test/api/developer-tools/funnels/${funnelId}/entry`,
      },
      {
        body: manifest,
        method: "POST",
        url: `https://app.prevenue.test/api/developer-tools/funnels/${funnelId}/entry/evidence`,
      },
    ]);
    expect(textOutput(applied)).not.toContain(rawDeveloperKey);
  });

  it("gates the Funnel runtime Test separately and returns only its short-lived challenge", async () => {
    const funnelId = "11111111-1111-4111-8111-111111111111";
    const runtimeChallenge = `fet1.${"a".repeat(40)}.${"b".repeat(43)}`;
    const disabled = await toolCall("run_funnel_binding_test", {
      expected_draft_revision: 7,
      funnel_id: funnelId,
      idempotency_key: "binding-test-123",
    });
    expect((disabled?.result as any).isError).toBe(true);

    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe(
          `https://app.prevenue.test/api/developer-tools/funnels/${funnelId}/entry/test`,
        );
        expect(JSON.parse(String(init?.body))).toEqual({
          expectedDraftRevision: 7,
          idempotencyKey: "binding-test-123",
        });
        return response({
          data: {
            draftRevision: 7,
            entryKey: "upgrade_offer.requested",
            entryKind: "event",
            expiresInSeconds: 600,
            funnelId,
            placementKey: "upgrade_modal",
            testToken: runtimeChallenge,
          },
          ok: true,
        });
      },
    ) as unknown as typeof fetch;
    const enabled = await toolCall(
      "run_funnel_binding_test",
      {
        expected_draft_revision: 7,
        funnel_id: funnelId,
        idempotency_key: "binding-test-123",
      },
      {
        allowFunnelTests: true,
        env: {
          PREVENUE_API_BASE_URL: "https://app.prevenue.test",
          PREVENUE_API_KEY: rawDeveloperKey,
        },
        fetch: fetchImpl,
      },
    );
    expect((enabled?.result as any).isError).toBe(false);
    expect((enabled?.result as any).structuredContent.data.testToken).toBe(
      runtimeChallenge,
    );
    expect(textOutput(enabled)).not.toContain(rawDeveloperKey);
  });

  it("keeps send_test_event disabled by default and gates it behind explicit setup-smoke enablement", async () => {
    const disabled = await toolCall("send_test_event", {});
    expect((disabled?.result as any).isError).toBe(true);
    expect(textOutput(disabled)).toContain("disabled by default");
    expect(textOutput(disabled)).toContain(
      "SAASFUNNELS_MCP_ENABLE_SEND_TEST_EVENT",
    );
    expect(textOutput(disabled)).not.toContain(
      "PREVENUE_MCP_ENABLE_SEND_TEST_EVENT",
    );

    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe("https://app.prevenue.test/api/events/ingest");
        expect((init?.headers as Record<string, string>).authorization).toBe(
          `Bearer ${rawIngestKey}`,
        );
        expect(JSON.parse(String(init?.body))).toMatchObject({
          event_name: "usage_limit_hit",
        });

        return response({
          data: {
            duplicate: false,
            persisted: true,
            workflow_enqueued: true,
          },
          ok: true,
        });
      },
    ) as unknown as typeof fetch;

    const enabled = await toolCall(
      "send_test_event",
      {},
      {
        allowTestWrites: true,
        env: {
          PREVENUE_API_BASE_URL: "https://app.prevenue.test",
          PREVENUE_INGEST_API_KEY: rawIngestKey,
        },
        fetch: fetchImpl,
      },
    );

    expect((enabled?.result as any).isError).toBe(false);
    expect((enabled?.result as any).structuredContent).toMatchObject({
      data: { persisted: true },
      ok: true,
      test_only: true,
      write_policy: "setup_smoke_event_only",
    });
    expect(textOutput(enabled)).not.toContain(rawIngestKey);
  });

  it("returns canonical SaaSFunnels environment guidance from public tool errors", async () => {
    const missingDeveloperKey = await toolCall("get_workspace_readiness", {});
    const missingIngestKey = await toolCall(
      "send_test_event",
      {},
      { allowTestWrites: true },
    );

    expect(
      (missingDeveloperKey?.result as any).structuredContent,
    ).toMatchObject({
      required_env: "SAASFUNNELS_API_KEY",
    });
    expect((missingIngestKey?.result as any).structuredContent).toMatchObject({
      required_env: "SAASFUNNELS_INGEST_API_KEY",
    });
    expect(textOutput({ missingDeveloperKey, missingIngestKey })).not.toContain(
      "PREVENUE_",
    );
  });

  it("serves newline-delimited stdio JSON-RPC messages", async () => {
    const input = Readable.from([
      `${JSON.stringify({ id: 1, jsonrpc: "2.0", method: "initialize", params: { protocolVersion: SAASFUNNELS_MCP_PROTOCOL_VERSION } })}\n`,
      `${JSON.stringify({ id: 2, jsonrpc: "2.0", method: "tools/list" })}\n`,
    ]);
    const chunks: string[] = [];
    const output = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(String(chunk));
        callback();
      },
    });

    await serveSaaSFunnelsMcp({ input, output });

    const messages = chunks
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(messages).toHaveLength(2);
    expect(messages[0].result.protocolVersion).toBe(
      SAASFUNNELS_MCP_PROTOCOL_VERSION,
    );
    expect(messages[1].result.tools[0].name).toBe("validate_event_payload");
  });
});

describe("Offer strategies with no explicit agent objective (LEA-2928)", () => {
  it("keeps the published tool schema aligned with the supported objectives and explains the Studio handoff", () => {
    const tool = hostedSaaSFunnelsMcpToolDefinitions().find((item) => item.name === "compose_offer")!;
    expect(tool.inputSchema.properties).toMatchObject({
      objective: { enum: ["fixed_price", "annual_conversion", "plan_upgrade", "plan_downgrade", "churn_save"] },
    });
    for (const part of ["feature_trial", "quantity_change", "add_on", "get_funnel_definition", "get_offer_catalog",
      "plan_map", "Omit objective and action_mode", "leave the Offer unchanged", "Offer in Studio", "review_offer_terms"])
      expect(tool.description).toContain(part);
  });

  it("leaves the objective and payment mode unset when the existing strategy supplies them", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return response({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    const selection = { element_key: "capacity", expected_draft_revision: 4, price_key: "seat_monthly", step_key: "team" };
    await callSaaSFunnelsMcpTool("compose_offer", {
      ...selection, funnel_id: "22222222-2222-4222-8222-222222222222",
    }, {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    });
    expect(bodies).toEqual([{ kind: "offer", ...selection }]);
  });
});

describe("compose_offer pause (LEA-2389)", () => {
  it("sends pause lengths without a price", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return response({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    const options = {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    await callSaaSFunnelsMcpTool("compose_offer", {
      element_key: "pause_offer", expected_draft_revision: 3, funnel_id: "22222222-2222-4222-8222-222222222222",
      pause_days: [30, 60], price_key: "ignored", step_key: "pause_option",
    }, options);
    expect(bodies[0]).toEqual({ element_key: "pause_offer", expected_draft_revision: 3, kind: "pause", pause_days: [30, 60], step_key: "pause_option" });
    const refused = await callSaaSFunnelsMcpTool("compose_offer", {
      element_key: "offer", expected_draft_revision: 3, funnel_id: "22222222-2222-4222-8222-222222222222", step_key: "offer",
    }, options);
    expect(JSON.stringify(refused)).toContain("pause_days");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("sends a pause's plans and each plan's discount (LEA-2395, LEA-2396)", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return response({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    const options = {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: fetchImpl,
      hostedMode: true,
    };
    const funnel_id = "22222222-2222-4222-8222-222222222222";
    await callSaaSFunnelsMcpTool("compose_offer", {
      element_key: "pause_offer", expected_draft_revision: 3, funnel_id,
      pause_days: [30, 60, 90], plan_keys: ["launch", "grow"], step_key: "pause_option",
    }, options);
    expect(bodies[0]).toEqual({ element_key: "pause_offer", expected_draft_revision: 3, kind: "pause",
      pause_days: [30, 60, 90], plan_keys: ["launch", "grow"], step_key: "pause_option" });
    const plan_discounts = [
      { discount_key: "stripe.coupon.a", plan_key: "launch" },
      { new_discount: { duration: "months", duration_months: 2, percent_off: 33 }, plan_key: "grow" },
    ];
    await callSaaSFunnelsMcpTool("compose_offer", {
      element_key: "save_offer", expected_draft_revision: 4, funnel_id, plan_discounts, step_key: "save",
    }, options);
    expect(bodies[1]).toEqual({ element_key: "save_offer", expected_draft_revision: 4, kind: "offer", plan_discounts, step_key: "save" });
  });
});

describe("review_offer_terms billing timing", () => {
  it.each(["invoice_prorated_difference", "invoice_yearly_now"])("passes %s without inferring approval", async (upgrade_policy) => {
    const tool = hostedSaaSFunnelsMcpToolDefinitions().find((item) => item.name === "review_offer_terms")!;
    expect(tool.inputSchema).toMatchObject({ properties: { upgrade_policy: { enum: expect.arrayContaining([upgrade_policy]) } } });
    const bodies: unknown[] = [];
    const selection = { expected_draft_revision: 4, strategy_key: "upgrade", upgrade_policy };
    await callSaaSFunnelsMcpTool("review_offer_terms", {
      ...selection, funnel_id: "22222222-2222-4222-8222-222222222222",
    }, {
      allowFunnelWrites: true,
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      authorizationHeader: "Bearer hosted-oauth",
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return response({ data: { ok: true }, ok: true });
      },
      hostedMode: true,
    });
    expect(bodies).toEqual([selection]);
  });
});
