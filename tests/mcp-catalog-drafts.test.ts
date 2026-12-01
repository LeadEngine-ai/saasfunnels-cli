import { describe, expect, it, vi } from "vitest";

import { callSaaSFunnelsMcpTool } from "../src/mcp.js";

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

describe("catalog draft tools (LEA-2382)", () => {
  const base = (fetchImpl: typeof fetch) => ({
    apiBaseUrlOverride: "https://app.saasfunnels.test",
    env: { SAASFUNNELS_API_KEY: "sf_test_key_value" },
    fetch: fetchImpl,
  });

  it("reads drift, and drafts changes only when writes are on", async () => {
    const { calls, fetchImpl } = recorder();
    await callSaaSFunnelsMcpTool("get_catalog_drift", {}, base(fetchImpl));
    const refused = await callSaaSFunnelsMcpTool(
      "propose_catalog_change",
      { changes: [{ type: "set_selling", plan_key: "launch", selling: false }] },
      base(fetchImpl),
    );
    expect(refused.isError).toBe(true);
    const writes = { ...base(fetchImpl), allowFunnelWrites: true };
    await callSaaSFunnelsMcpTool("accept_stripe_changes", { plan_keys: ["scale_5k"] }, writes);
    await callSaaSFunnelsMcpTool(
      "propose_catalog_change",
      { changes: [{ type: "move_to_legacy", plan_key: "scale_5k", replacement_plan_key: "scale" }] },
      writes,
    );
    expect(calls).toEqual([
      { method: "GET", url: "https://app.saasfunnels.test/api/developer-tools/catalog/drift" },
      {
        body: { plan_keys: ["scale_5k"] },
        method: "POST",
        url: "https://app.saasfunnels.test/api/developer-tools/catalog/stripe-changes",
      },
      {
        body: { changes: [{ plan_key: "scale_5k", replacement_plan_key: "scale", type: "move_to_legacy" }] },
        method: "POST",
        url: "https://app.saasfunnels.test/api/developer-tools/catalog/changes",
      },
    ]);
  });
});

describe("customer prices (LEA-2388)", () => {
  it("passes set_customer_prices through as a list", async () => {
    const calls: Array<{ body?: unknown }> = [];
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      calls.push({ body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({ data: { ok: true }, ok: true });
    }) as unknown as typeof fetch;
    await callSaaSFunnelsMcpTool(
      "propose_catalog_change",
      { changes: [{ type: "set_customer_prices", plan_key: "grow", prices: ["saasfunnels_grow_monthly_v1"] }] },
      { allowFunnelWrites: true, apiBaseUrlOverride: "https://app.saasfunnels.test", env: { SAASFUNNELS_API_KEY: "k" }, fetch: fetchImpl },
    );
    expect(calls[0]!.body).toEqual({
      changes: [{ plan_key: "grow", prices: ["saasfunnels_grow_monthly_v1"], type: "set_customer_prices" }],
    });
  });
});
