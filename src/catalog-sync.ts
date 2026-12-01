/* `saasfunnels catalog sync` (LEA-2383): read plans, prices, Features and
   limits from pricing in code with the static reader (no code runs), compare
   them with the catalog, and save the difference as a catalog draft. It never
   publishes; the merchant reviews the draft in Catalog. */

import type { CatalogPrice } from "./setup-pricing.js";

export type CodePlan = {
  features: Record<string, boolean | number | "unlimited">;
  key: string;
  name: string;
  prices: { key: string }[];
};

type CatalogPriceSummary = {
  amount: string | null;
  interval: string | null;
  interval_count: number | null;
  lookup_key: string | null;
  price_key: string;
};

export type CatalogDrift = {
  catalog: {
    features: Array<{ archived: boolean; feature_key: string; kind: "limit" | "on_off"; name: string; unit: string | null }>;
    plans: Array<{
      features: Record<string, boolean | number | "unlimited">;
      lifecycle: "current" | "legacy";
      name: string;
      plan_key: string;
      prices: Record<string, CatalogPriceSummary>;
      selling: boolean;
    }>;
  };
  catalog_url: string;
  draft_waiting?: boolean;
  unmapped_prices: Array<CatalogPriceSummary & { product_key: string | null }>;
};

export type CatalogChange = Record<string, unknown> & { type: string };

export type CatalogSyncPlan = {
  changes: CatalogChange[];
  /** Plain lines naming each change, such as "Traction: monthly $197 → $97". */
  lines: string[];
  /** What the code declares that the catalog sync can't apply. */
  notes: string[];
};

/** Every Stripe Price the catalog knows, for the static reader to match lookup keys to. */
export function catalogPricesFromDrift(drift: CatalogDrift): CatalogPrice[] {
  const seen = new Map<string, CatalogPrice>();
  const add = (price: CatalogPriceSummary) => seen.set(price.price_key, { id: price.price_key, lookupKey: price.lookup_key });
  for (const plan of drift.catalog.plans) Object.values(plan.prices).forEach(add);
  drift.unmapped_prices.forEach(add);
  return [...seen.values()];
}

function priceIndex(drift: CatalogDrift) {
  const byKey = new Map<string, CatalogPriceSummary>();
  for (const plan of drift.catalog.plans) for (const price of Object.values(plan.prices)) byKey.set(price.price_key, price);
  for (const price of drift.unmapped_prices) byKey.set(price.price_key, price);
  return byKey;
}

const cadenceSlot = (price: CatalogPriceSummary | undefined) =>
  price?.interval === "month" && (price.interval_count ?? 1) === 1
    ? "month"
    : price?.interval === "year" && (price.interval_count ?? 1) === 1
      ? "year"
      : null;

const valueText = (value: boolean | number | "unlimited" | undefined) =>
  value === undefined ? "not set" : value === true ? "included" : value === false ? "not included" : String(value);

/** "people_reached" → "People reached"; existing catalog names are kept. */
export function featureName(key: string) {
  const words = key.replace(/[_.-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/* Counts that are held at a moment (seats, workspaces) rather than used up
   over a billing period. */
const heldCount = /(member|seat|user|workspace|account|funnel|project|site|domain)s?$/;

export function buildCatalogSyncPlan(
  code: CodePlan[],
  drift: CatalogDrift,
  options: { keepPrices?: string[] } = {},
): CatalogSyncPlan {
  const changes: CatalogChange[] = [];
  const lines: string[] = [];
  const notes: string[] = [];
  const prices = priceIndex(drift);
  const keepPrices = new Set(options.keepPrices ?? []);
  const catalogPlans = drift.catalog.plans;
  const matched = new Set<string>();

  /* Features first, so plans can use new ones. */
  const definitions = new Map(drift.catalog.features.map((feature) => [feature.feature_key, feature]));
  const codeFeatures = new Map<string, boolean | number | "unlimited">();
  for (const plan of code) for (const [key, value] of Object.entries(plan.features)) if (!codeFeatures.has(key)) codeFeatures.set(key, value);
  /* A Feature that's on/off in one and a limit in the other is left for a
     person: its values can't be set until its type matches. */
  const mismatched = new Set<string>();
  for (const [key, sample] of [...codeFeatures].sort(([left], [right]) => left.localeCompare(right))) {
    const limit = typeof sample !== "boolean";
    const existing = definitions.get(key);
    if (existing && !existing.archived) {
      if ((existing.kind === "limit") !== limit) {
        mismatched.add(key);
        notes.push(`${existing.name}: code uses it as ${limit ? "a limit" : "on/off"}, Catalog as ${existing.kind === "limit" ? "a limit" : "on/off"}. Change it in Catalog.`);
      }
      continue;
    }
    const name = existing?.name ?? featureName(key);
    changes.push({
      type: "define_feature",
      feature_key: key,
      name,
      ...(limit ? { limit: { period: heldCount.test(key) ? "instantaneous" : "billing_period", unit: featureName(key).toLowerCase() } } : {}),
    });
    lines.push(existing ? `Feature ${name}: restore` : `New Feature: ${name}${limit ? " (limit)" : ""}`);
  }
  for (const feature of drift.catalog.features)
    if (!feature.archived && !codeFeatures.has(feature.feature_key))
      notes.push(`Feature ${feature.name} isn't in your pricing code. Archive it in Catalog if it's gone.`);

  for (const plan of code) {
    const codePriceKeys = new Set(plan.prices.map((price) => price.key));
    const target =
      catalogPlans.find((candidate) => candidate.plan_key === plan.key) ??
      catalogPlans.find((candidate) => Object.values(candidate.prices).some((price) => codePriceKeys.has(price.price_key)));
    if (!target) {
      notes.push(
        plan.prices.length
          ? `${plan.name}: not in Catalog. Add it in Catalog from its Stripe Product, then run catalog sync again.`
          : `${plan.name}: no Stripe Price, so it isn't a Catalog plan.`,
      );
      continue;
    }
    matched.add(target.plan_key);
    const label = target.name;
    if (plan.name !== target.name) {
      changes.push({ type: "rename_plan", plan_key: target.plan_key, name: plan.name });
      lines.push(`${target.name}: rename to ${plan.name}`);
    }
    if (target.lifecycle === "legacy")
      notes.push(`${label}: Legacy in Catalog but still in your pricing code. Move it back to Current in Catalog if you sell it again.`);

    if (!keepPrices.has(target.plan_key) && !keepPrices.has(plan.key)) {
      const wanted: Record<"month" | "year", string | null | undefined> = { month: undefined, year: undefined };
      for (const price of plan.prices) {
        const slot = cadenceSlot(prices.get(price.key));
        if (!slot) {
          notes.push(`${label}: a price in code isn't monthly or yearly in Stripe; set it in Catalog.`);
          continue;
        }
        wanted[slot] = price.key;
      }
      const update: Record<string, string> = {};
      for (const slot of ["month", "year"] as const) {
        const next = wanted[slot];
        const cadence = slot === "month" ? "month_1" : "year_1";
        const current = target.prices[cadence];
        if (!next || current?.price_key === next) continue;
        update[slot] = next;
        lines.push(
          `${label}: ${slot === "month" ? "monthly" : "yearly"} ${current?.amount ?? "none"} → ${prices.get(next)?.amount ?? next}`,
        );
      }
      if (Object.keys(update).length) changes.push({ type: "set_prices", plan_key: target.plan_key, prices: update });
    }

    const features: Record<string, boolean | number | "unlimited"> = {};
    for (const [key, value] of Object.entries(plan.features)) {
      if (mismatched.has(key) || target.features[key] === value) continue;
      features[key] = value;
      lines.push(`${label}: ${definitions.get(key)?.name ?? featureName(key)} ${valueText(target.features[key])} → ${valueText(value)}`);
    }
    if (Object.keys(features).length) changes.push({ type: "set_features", plan_key: target.plan_key, features });
  }

  /* A plan the catalog still sells that pricing code no longer has is retired. */
  for (const plan of catalogPlans) {
    if (matched.has(plan.plan_key) || plan.lifecycle !== "current") continue;
    changes.push({ type: "move_to_legacy", plan_key: plan.plan_key, replacement_plan_key: null });
    lines.push(`${plan.name}: move to Legacy`);
  }
  return { changes, lines, notes };
}
