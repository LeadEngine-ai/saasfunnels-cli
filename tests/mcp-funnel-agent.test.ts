import { describe, expect, it, vi } from "vitest";

import { callSaaSFunnelsMcpTool } from "../src/mcp.js";

const funnelId = "4f9b2c1e-7a3d-4e8f-9b0a-1c2d3e4f5a6b";
const requestKey = "1b4e28ba-2fa1-4d2e-8b3c-9c0e1d2f3a4b";

function recorder() {
  const calls: Array<{ body?: unknown; method: string; url: string }> = [];
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      method: init?.method ?? "GET",
      url: String(url),
    });
    return new Response(JSON.stringify({ data: { ok: true }, ok: true }), {
      headers: { "content-type": "application/json" },
      status: 200,
    });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("Funnel agent tools (LEA-2258, LEA-2259)", () => {
  it("reads templates, checklist, outline and problems through the developer API", async () => {
    const { calls, fetchImpl } = recorder();
    const options = {
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      env: { SAASFUNNELS_API_KEY: "sf_test_key_value" },
      fetch: fetchImpl,
    };
    await callSaaSFunnelsMcpTool("list_funnel_templates", {}, options);
    await callSaaSFunnelsMcpTool("get_launch_checklist", { funnel_id: funnelId }, options);
    await callSaaSFunnelsMcpTool("get_funnel_outline", { funnel_id: funnelId }, options);
    await callSaaSFunnelsMcpTool("validate_funnel_draft", { funnel_id: funnelId }, options);
    await callSaaSFunnelsMcpTool("get_funnel_command_schema", { type: "set_step" }, options);
    await callSaaSFunnelsMcpTool("get_install_status", {}, options);
    await callSaaSFunnelsMcpTool("get_offer_catalog", {}, options);
    expect(calls.map((call) => call.url)).toEqual([
      "https://app.saasfunnels.test/api/developer-tools/funnels/templates",
      `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/checklist`,
      `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/outline`,
      `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/validation`,
      "https://app.saasfunnels.test/api/developer-tools/funnels/command-schema?type=set_step",
      "https://app.saasfunnels.test/api/developer-tools/setup/install-status",
      "https://app.saasfunnels.test/api/developer-tools/offers",
    ]);
  });

  it("keeps create and edit off until writes are enabled, then posts them", async () => {
    const { calls, fetchImpl } = recorder();
    const base = {
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      env: { SAASFUNNELS_API_KEY: "sf_test_key_value" },
      fetch: fetchImpl,
    };
    const refused = await callSaaSFunnelsMcpTool(
      "create_funnel_draft",
      { request_key: requestKey, template_key: "cancellation_save" },
      base,
    );
    expect(refused.isError).toBe(true);
    expect(calls).toEqual([]);

    const options = { ...base, allowFunnelWrites: true };
    await callSaaSFunnelsMcpTool(
      "create_funnel_draft",
      { request_key: requestKey, template_key: "cancellation_save" },
      options,
    );
    await callSaaSFunnelsMcpTool(
      "apply_funnel_changes",
      {
        agent_name: "Claude Code",
        changes: [{ name: "Save offer", type: "update_identity" }],
        expected_draft_revision: 3,
        funnel_id: funnelId,
      },
      options,
    );
    expect(calls).toEqual([
      {
        body: { request_key: requestKey, template_key: "cancellation_save" },
        method: "POST",
        url: "https://app.saasfunnels.test/api/developer-tools/funnels",
      },
      {
        body: {
          agent_name: "Claude Code",
          changes: [{ name: "Save offer", type: "update_identity" }],
          expected_draft_revision: 3,
        },
        method: "POST",
        url: `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/changes`,
      },
    ]);

    await expect(
      callSaaSFunnelsMcpTool(
        "apply_funnel_changes",
        { changes: [], expected_draft_revision: 3, funnel_id: funnelId },
        options,
      ),
    ).rejects.toThrow("1–16 change objects");
    expect(calls).toHaveLength(2);
  });
});

describe("Funnel playbooks and setup tools (LEA-2260, LEA-2263)", () => {
  it("keeps a Test improvement on the existing draft without falling back to Live", async () => {
    const { getSaaSFunnelsMcpPrompt } = await import("../src/mcp.js");
    const prompt = (environment?: string) => getSaaSFunnelsMcpPrompt(
      "improve_funnel", { funnel_id: funnelId, environment },
    ).messages[0]!.content.text;
    expect(prompt()).toEqual(prompt("production"));
    expect(prompt()).toContain("set_experiment");
    const rehearsal = prompt("test");
    expect(rehearsal).toContain('environment: "test"');
    expect(rehearsal).toContain("expected_draft_revision");
    expect(rehearsal).toContain("Reread get_funnel_definition");
    expect(rehearsal).not.toContain("set_experiment");
    expect(prompt("Test")).toMatch(/^Stop/);
  });

  it("carries a Test observation through a revision-checked draft edit and readback", async () => {
    const workspace_id = "11111111-1111-4111-8111-111111111111";
    const base = `/api/developer-tools/funnels/${funnelId}`;
    let revision = 3;
    let text = "How are we doing?";
    const calls: string[] = [];
    const transport = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(url);
      expect(searchParams.get("workspace_id")).toBe(workspace_id);
      calls.push(`${init?.method ?? "GET"} ${pathname}`);
      const respond = (data: object) => Response.json({ ok: true, data: { workspace_id, ...data } });
      if (pathname === base + "/results") {
        expect(searchParams.get("environment")).toBe("test");
        return respond({ environment: "test", steps: [{ step_key: "score", reached: 10, completed: 2 }] });
      }
      expect(pathname).toBe(base + "/definition");
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        expect(body.expected_draft_revision).toBe(revision);
        expect(body.patch).toEqual([{ op: "replace", path: "/steps/0/content/0/text", value: "Choose a rating to continue." }]);
        text = body.patch[0].value;
        revision++;
      }
      return respond({ draft_revision: revision, definition: { steps: [{ key: "score", content: [{ text }] }] } });
    });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const result = await callSaaSFunnelsMcpTool(name, { workspace_id, funnel_id: funnelId, ...args }, {
        hostedMode: true, allowFunnelWrites: true, authorizationHeader: "Bearer mock",
        apiBaseUrlOverride: "https://app.saasfunnels.test", fetch: transport as unknown as typeof fetch,
      });
      expect(result.isError).not.toBe(true);
      return result.structuredContent;
    };
    const observation = await call("get_funnel_results", { environment: "test", window: "7d" });
    expect(observation).toMatchObject({ data: { environment: "test", steps: [{ step_key: "score", completed: 2 }] } });
    const before = await call("get_funnel_definition");
    expect(before).toMatchObject({ data: { draft_revision: 3, definition: { steps: [{ key: "score" }] } } });
    await call("update_funnel_draft", {
      expected_draft_revision: 3,
      patch: [{ op: "replace", path: "/steps/0/content/0/text", value: "Choose a rating to continue." }],
    });
    expect(await call("get_funnel_definition")).toMatchObject({
      data: { draft_revision: 4, definition: { steps: [{ key: "score", content: [{ text: "Choose a rating to continue." }] }] } },
    });
    expect(calls).toEqual([`GET ${base}/results`, `GET ${base}/definition`, `POST ${base}/definition`, `GET ${base}/definition`]);
  });

  it("lists and renders the playbooks as MCP prompts", async () => {
    const { handleSaaSFunnelsMcpMessage } = await import("../src/mcp.js");
    const list = await handleSaaSFunnelsMcpMessage({ id: 1, jsonrpc: "2.0", method: "prompts/list" });
    const names = ((list?.result as { prompts: Array<{ name: string }> }).prompts).map((prompt) => prompt.name);
    expect(names).toEqual([
      "set_up",
      "launch_funnel",
      "add_cancellation_flow",
      "recover_failed_payments",
      "edit_funnel",
      "improve_funnel",
      "build_custom_designed_funnel",
      "sync_catalog",
      "diagnose_conversion_friction",
      "instrument_customer_journey",
      "verify_customer_journey",
    ]);
    const prompt = await handleSaaSFunnelsMcpMessage({
      id: 2,
      jsonrpc: "2.0",
      method: "prompts/get",
      params: { arguments: {}, name: "add_cancellation_flow" },
    });
    const text = (prompt?.result as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    expect(text).toContain("cancellation_save");
    expect(text).toContain("create_funnel_draft");
    expect(text).toContain("Never publish or delete");
    const missing = await handleSaaSFunnelsMcpMessage({
      id: 3,
      jsonrpc: "2.0",
      method: "prompts/get",
      params: { arguments: {}, name: "edit_funnel" },
    });
    expect(missing?.error?.message).toBe("funnel_id is required.");
  });

  it("renders the set_up playbook: every part in order, one yes, never publishes (LEA-2410, LEA-2424)", async () => {
    const { getSaaSFunnelsMcpPrompt, saasFunnelsMcpPrompts } = await import("../src/mcp.js");
    const listed = saasFunnelsMcpPrompts().find((prompt) => prompt.name === "set_up")!;
    expect(listed.title).toBe("Set up SaaSFunnels");
    expect(listed.arguments).toEqual([expect.objectContaining({ name: "codebase", required: false })]);
    const text = (getSaaSFunnelsMcpPrompt("set_up", {}) as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    const order = ["snippet:", "app_users (the app):", "confirm_events:", "connect:", "import:", "link_customers:", "read_plans:", "payments:", "update_brand_kit", "pick:", "opens:", "publish:"];
    const positions = order.map((word) => text.indexOf(word));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    for (const tool of ["get_setup_status", "report_setup_progress", "add_allowed_site", "create_funnel_server_key", "create_setup_access_key", "link_stripe_customers", "request_publish"])
      expect(text).toContain(tool);
    expect(text).toContain("Never publish");
    /* The setup code picks the workspace; the repo says what it holds;
       one yes covers every listed change; each address is labeled. */
    for (const part of ["setup_code", "codebase (website, app or both)", "OK to make these changes?",
      "One yes covers the changes you listed", "add_allowed_site with part (website or app)", "paste the same prompt into that part's repo too",
      "offer in get_setup_status", "carry on from the first part not done"])
      expect(text).toContain(part);
    expect(text).not.toContain("one plain question per change");
    expect(text).toContain("Done");
    expect(text).toContain("Needs you");
    expect(text).toContain("setup_url");
    expect(text).toContain("`npx --yes saasfunnels@latest ci catalog-sync --yes`");
    const website = (getSaaSFunnelsMcpPrompt("set_up", { codebase: "website" }) as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    expect(website).toContain("The merchant says this repo holds the website.");
    expect(text).toContain("Work out what this repo holds");
  });

  it("keeps the setup tools hosted, asks first, and returns a new key whole once (LEA-2410)", async () => {
    const { callSaaSFunnelsMcpTool } = await import("../src/mcp.js");
    const local = await callSaaSFunnelsMcpTool("create_funnel_server_key", { confirmed: true }, { env: { SAASFUNNELS_API_KEY: "pv_dev_local_key_123" } });
    expect(local.isError).toBe(true);
    expect(JSON.stringify(local.structuredContent)).toContain("requires hosted OAuth");

    const requests: Array<{ body: unknown; url: string }> = [];
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ body: init?.body ? JSON.parse(String(init.body)) : null, url: String(url) });
      if (String(url).endsWith("/setup/server-key"))
        return new Response(JSON.stringify({ data: { env_name: "SAASFUNNELS_FUNNELS_SERVER_KEY", key_prefix: "pv_live_abcd", value: "pv_live_abcd_secretvalue1234567890" }, ok: true }), { headers: { "content-type": "application/json" } });
      if (String(url).endsWith("/setup/allowed-sites"))
        return new Response(JSON.stringify({ error: "Ask the merchant first. When they say yes, call again with confirmed: true.", needs_confirmation: true, ok: false }), { headers: { "content-type": "application/json" }, status: 422 });
      return new Response(JSON.stringify({ data: { ok: true, part: "snippet" }, ok: true }), { headers: { "content-type": "application/json" } });
    });
    const hosted = { apiBaseUrlOverride: "https://app.saasfunnels.test", authorizationHeader: "Bearer oauth", fetch: fetchImpl as typeof fetch, hostedMode: true };

    const key = await callSaaSFunnelsMcpTool("create_funnel_server_key", { agent_name: "Claude Code", confirmed: true }, hosted);
    expect(key.isError).toBe(false);
    expect((key.structuredContent as { data: { value: string } }).data.value).toBe("pv_live_abcd_secretvalue1234567890");
    expect(requests.at(-1)).toEqual({ body: { agent_name: "Claude Code", confirmed: true }, url: "https://app.saasfunnels.test/api/developer-tools/setup/server-key" });

    const refused = await callSaaSFunnelsMcpTool("add_allowed_site", { site: "http://localhost:3000" }, hosted);
    expect(refused.isError).toBe(true);
    expect(requests.at(-1)?.body).toEqual({ confirmed: false, site: "http://localhost:3000" });
    expect(JSON.stringify(refused.structuredContent)).toContain("needs_confirmation");

    await callSaaSFunnelsMcpTool("report_setup_progress", { part: "snippet", waiting_for: "Open localhost:3000 once" }, hosted);
    expect(requests.at(-1)).toEqual({
      body: { confirmed: false, part: "snippet", waiting_for: "Open localhost:3000 once" },
      url: "https://app.saasfunnels.test/api/developer-tools/setup/progress",
    });

    /* What the repo holds, and whether an address is the website or the app (LEA-2424). */
    await callSaaSFunnelsMcpTool("report_setup_progress", { codebase: "both", part: "snippet" }, hosted);
    expect(requests.at(-1)?.body).toEqual({ codebase: "both", confirmed: false, part: "snippet" });
    await callSaaSFunnelsMcpTool("add_allowed_site", { confirmed: true, part: "website", site: "http://localhost:4321" }, hosted);
    expect(requests.at(-1)?.body).toEqual({ confirmed: true, part: "website", site: "http://localhost:4321" });
  });

  it("renders the catalog sync playbook with the shared connection rules (LEA-2401)", async () => {
    const { getSaaSFunnelsMcpPrompt, saasFunnelsMcpPrompts } = await import("../src/mcp.js");
    const listed = saasFunnelsMcpPrompts().find((prompt) => prompt.name === "sync_catalog")!;
    expect(listed.title).toBe("Keep my catalog in sync");
    expect(listed.arguments).toEqual([
      { description: "The files that define plans and prices, if you know them.", name: "source", required: false },
    ]);
    const text = (getSaaSFunnelsMcpPrompt("sync_catalog", {}) as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    for (const part of ["get_catalog_drift", "accept_stripe_changes", "propose_catalog_change", "npx saasfunnels plans discover",
      "npx saasfunnels ci catalog-sync --yes", "moves to Legacy, never removed", "Your catalog matches your code and Stripe.",
      "https://app.saasfunnels.com/mcp", "agent_name", "never print or commit a key"])
      expect(text).toContain(part);
    expect(text).not.toContain("request_publish");
    const withSource = (getSaaSFunnelsMcpPrompt("sync_catalog", { source: "lib/pricing.ts" }) as { messages: Array<{ content: { text: string } }> }).messages[0]!.content.text;
    expect(withSource).toContain("Use these files: lib/pricing.ts.");
  });

  it("proposes sites read-only and keeps mapping writes behind enablement", async () => {
    const { calls, fetchImpl } = recorder();
    const base = {
      apiBaseUrlOverride: "https://app.saasfunnels.test",
      env: { SAASFUNNELS_API_KEY: "sf_test_key_value" },
      fetch: fetchImpl,
    };
    await callSaaSFunnelsMcpTool("propose_allowed_site", { site: "www.example.com" }, base);
    const refused = await callSaaSFunnelsMcpTool(
      "confirm_event_mapping",
      { raw_event_name: "plan_upgraded", semantic_type: "upgrade", source: "web_sdk" },
      base,
    );
    expect(refused.isError).toBe(true);
    await callSaaSFunnelsMcpTool(
      "confirm_event_mapping",
      { raw_event_name: "plan_upgraded", semantic_type: "upgrade", source: "web_sdk" },
      { ...base, allowFunnelWrites: true },
    );
    expect(calls).toEqual([
      {
        body: undefined,
        method: "GET",
        url: "https://app.saasfunnels.test/api/developer-tools/setup/allowed-sites?site=www.example.com",
      },
      {
        body: { raw_event_name: "plan_upgraded", semantic_type: "upgrade", source: "web_sdk" },
        method: "POST",
        url: "https://app.saasfunnels.test/api/developer-tools/mappings/confirm",
      },
    ]);
  });
});

describe("Funnel tools return whole data (LEA-2277)", () => {
  it("keeps deep routes, links, long lists and install keys, and still redacts secrets", async () => {
    let deep: Record<string, unknown> = { kind: "step", stepKey: "thanks" };
    for (let level = 0; level < 12; level += 1) deep = { next: deep };
    const payload = {
      install_codes: [{ client_key: "pv_web_abcdefghijklmnopqrstuvwxyz012345" }],
      outline: { routes: deep },
      server_key: "pv_live_supersecretvalue123",
      steps: Array.from({ length: 80 }, (_, index) => ({ key: `s${index}` })),
      studio_url: "https://app.saasfunnels.test/api/workspaces/open?workspace=ws&next=%2Fapp",
      support_email: "help@merchant.example",
      text: "Paste sk_test_abcdefghijklmnop here",
    };
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ data: payload, ok: true }), {
        headers: { "content-type": "application/json" },
        status: 200,
      }),
    ) as unknown as typeof fetch;
    const result = (await callSaaSFunnelsMcpTool(
      "get_funnel_outline",
      { funnel_id: funnelId },
      {
        apiBaseUrlOverride: "https://app.saasfunnels.test",
        env: { SAASFUNNELS_API_KEY: "sf_test_key_value" },
        fetch: fetchImpl,
      },
    )) as { structuredContent: Record<string, unknown> };
    const text = JSON.stringify(result.structuredContent);
    expect(text).toContain('"stepKey":"thanks"');
    expect(text).not.toContain("truncated-depth");
    expect(text).toContain("pv_web_abcdefghijklmnopqrstuvwxyz012345");
    expect(text).toContain("workspace=ws&next=%2Fapp");
    expect(text).toContain("help@merchant.example");
    expect(text).toContain('"key":"s79"');
    expect(text).not.toContain("pv_live_supersecretvalue123");
    expect(text).not.toContain("sk_test_abcdefghijklmnop");
  });
});

describe("step renders (LEA-2279)", () => {
  it("returns rendered steps as image content without bytes in the summary", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL) => {
      calls.push(String(url));
      return new Response(
        JSON.stringify({
          data: {
            images: [{ data_base64: "iVBORw0KGgo=", device: "desktop", mime_type: "image/png", step_key: "ask" }],
            ok: true,
            problems: [],
          },
          ok: true,
        }),
        { headers: { "content-type": "application/json" }, status: 200 },
      );
    }) as unknown as typeof fetch;
    const result = (await callSaaSFunnelsMcpTool(
      "render_funnel_step",
      { device: "both", funnel_id: funnelId, step_key: "ask" },
      {
        apiBaseUrlOverride: "https://app.saasfunnels.test",
        env: { SAASFUNNELS_API_KEY: "sf_test_key_value" },
        fetch: fetchImpl,
      },
    )) as { content: Array<Record<string, string>>; structuredContent: Record<string, unknown> };
    expect(calls[0]).toBe(
      `https://app.saasfunnels.test/api/developer-tools/funnels/${funnelId}/render?device=both&step_key=ask`,
    );
    expect(result.content.find((item) => item.type === "image")).toEqual({
      data: "iVBORw0KGgo=",
      mimeType: "image/png",
      type: "image",
    });
    expect(JSON.stringify(result.structuredContent)).not.toContain("iVBORw0KGgo=");
  });
});

describe("Studio continuity across agent sessions", () => {
  const workspace = "feeb0202-674a-45bc-a537-6d1fc79fcbcb";
  const link = "https://app.saasfunnels.com/api/workspaces/open?" +
    new URLSearchParams({ next: "/app/funnels/" + funnelId + "?tab=build", workspace });
  async function render(args: Record<string, string>, name = "launch_funnel") {
    const { getSaaSFunnelsMcpPrompt } = await import("../src/mcp.js");
    return getSaaSFunnelsMcpPrompt(name, args).messages[0]!.content.text;
  }

  it.each(["Shorten my announcement modal", "Edit my feedback drawer", "Try two headline variations"])(
    "keeps a specific request on the supplied draft — %s", async (goal) => {
      const text = await render({ goal, studio_url: link });
      for (const part of [goal, workspace, funnelId, "list_workspaces", "get_funnel_state",
        "get_funnel_definition", "expected_draft_revision", "preserve manual edits",
        "get_launch_checklist", "get_funnel_results", "published version"]) expect(text).toContain(part);
      expect(text).not.toMatch(/create_funnel_draft|list_funnel_templates|propose_funnel_entry_installation/);
    },
  );

  it.each(["", "not a link", link.replace("app.saasfunnels.com", "other.example"),
    link + "&workspace=" + workspace, link.replace(funnelId, "missing"),
    link.replace("app%2Ffunnels", "app%2Fsettings")])("stops on an invalid target %s", async (studio_url) => {
    const text = await render({ studio_url });
    expect(text).toMatch(/^Stop/);
    expect(text).not.toContain("create_funnel_draft");
  });

  it("resumes a pasted Studio link and stops for competing links", async () => {
    const goal = "Change the question in " + link;
    expect(await render({ goal })).not.toContain("create_funnel_draft");
    expect(await render({ goal })).toContain("Reopen only Funnel " + funnelId);
    expect(await render({ goal: goal + " or " + link.replace(funnelId, requestKey) })).toMatch(/^Stop/);
    expect(await render({ goal, studio_url: link.replace(funnelId, requestKey) })).toMatch(/^Stop/);
  });

  it.each(["launch_funnel", "build_custom_designed_funnel"])(
    "does not create a second draft from a direct Studio address in %s", async (name) => {
      const direct = "/app/funnels/" + funnelId + "?tab=build";
      for (const value of [direct, "https://app.saasfunnels.com" + direct, "/api/workspaces/open"]) {
        const text = await render({ goal: "Update " + value }, name);
        expect(text).toMatch(/^Stop/);
        expect(text).not.toContain("create_funnel_draft");
      }
    },
  );

  it("checks the configured origin even when a prompt supplies a competing API origin", async () => {
    const { handleSaaSFunnelsMcpMessage } = await import("../src/mcp.js");
    const host = "http://127.0.0.1:4000";
    const previewLink = link.replace("https://app.saasfunnels.com", host);
    const request = async (goal: string) => {
      const response = await handleSaaSFunnelsMcpMessage({
        id: 1, jsonrpc: "2.0", method: "prompts/get",
        params: { name: "launch_funnel", arguments: { goal, api_base_url: "https://app.saasfunnels.com" } },
      }, { env: { SAASFUNNELS_API_BASE_URL: host + "/" } });
      return response;
    };
    expect((await request(previewLink))?.result).toMatchObject({
      messages: [{ content: { text: expect.stringContaining("Reopen only Funnel " + funnelId) } }],
    });
    expect((await request(link))?.result).toMatchObject({
      messages: [{ content: { text: expect.stringMatching(/^Stop/) } }],
    });
    expect((await request("x".repeat(2000) + " " + previewLink))?.error?.code).toBe(-32602);
  });

  it.each(["launch_funnel", "edit_funnel", "build_custom_designed_funnel"])(
    "uses the trusted Studio origin in %s", async (name) => {
      const { getSaaSFunnelsMcpPrompt } = await import("../src/mcp.js");
      const preview = "https://preview.example";
      const studio_url = link.replace("https://app.saasfunnels.com", preview);
      const args = { studio_url, funnel_id: funnelId, change: "Shorten the title" };
      expect(getSaaSFunnelsMcpPrompt(name, args, preview).messages[0]!.content.text).toContain(workspace);
      expect(getSaaSFunnelsMcpPrompt(name, args).messages[0]!.content.text).toMatch(/^Stop/);
    },
  );

  it("rejects a conflicting edit ID and preserves the target of a native edit", async () => {
    expect(await render({ studio_url: link, funnel_id: requestKey, change: "Edit" }, "edit_funnel")).toMatch(/^Stop/);
    const native = await render({ studio_url: link, renderer: "app" }, "build_custom_designed_funnel");
    expect(native).toContain(funnelId);
    expect(native).not.toContain("create_funnel_draft");
  });

  it.each([
    ["usage_limit_expansion", "Show a meter and let owners buy a one-time top-up"],
    ["referral_capture", "Ask for an introduction after a second shared report"],
  ])("offers a choice before replacing an unavailable %s starter", async (template, goal) => {
    const text = await render({ template, goal });
    expect(text).toContain(goal);
    expect(text).toContain(JSON.stringify(template));
    expect(text).not.toContain("Stop if unavailable.");
    const choice = text.indexOf("wait for explicit approval");
    expect(text).toContain("list_funnel_templates");
    expect(choice).toBeGreaterThan(text.indexOf("list_funnel_templates"));
    expect(choice).toBeLessThan(text.indexOf("create_funnel_draft"));
    for (const step of ["available is true", "Respect a refusal", "omit template_key",
      "build_custom_designed_funnel with renderer app", "needs_feature_with_limit", "get_offer_catalog",
      "Offer in Studio on the same draft", "Never substitute a different purchase", "same request_key"])
      expect(text).toContain(step);
  });

  it("prioritizes a supplied draft over the named starter even for native work", async () => {
    const text = await render({ template: "seat_expansion", goal: "Use our own team picker", studio_url: link });
    expect(text).toContain("Reopen only Funnel " + funnelId);
    expect(text).not.toMatch(/seat_expansion|create_funnel_draft|list_funnel_templates/);
  });

  it("separates an explicit hosted offer from a new embedded draft", async () => {
    const hosted = await render({ template: "self_liquidating" });
    expect(hosted).toContain("fulfillment");
    expect(hosted).not.toMatch(/get_install_status|apply_funnel_entry|run_funnel_binding_test/);
    const embedded = await render({ goal: "Make a feedback drawer" });
    expect(embedded).toContain("same request_key");
    expect(embedded).toContain("run_funnel_binding_test");
    expect(embedded).not.toContain("self_liquidating");
  });
});
