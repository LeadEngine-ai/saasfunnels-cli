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
  productKey?: string;
  components?: readonly unknown[];
};

type FreeDestination = { target_plan_key: string; price_key: string };
type FreePlan = {
  plan_key: string;
  name: string;
  features: CodePlan["features"];
  destinations: FreeDestination[];
};

export function parseFreePlan(value: string) {
  const match = /^([a-z][a-z0-9_.-]{0,79})=([a-z][a-z0-9_.-]{0,79}):([A-Za-z0-9_.-]{1,240})$/.exec(value);
  if (!match) throw new Error("Use --free-plan source=paid_plan:price_key with an exact Catalog price key.");
  return { source: match[1], target_plan_key: match[2], price_key: match[3] };
}

type CatalogPriceSummary = {
  amount: string | null;
  interval: string | null;
  interval_count: number | null;
  lookup_key: string | null;
  price_key: string;
};

export type CatalogDrift = {
  catalog: {
    app_managed_plans?: FreePlan[];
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
  options: { keepPrices?: string[]; freePlans?: string[] } = {},
): CatalogSyncPlan {
  const changes: CatalogChange[] = [];
  const lines: string[] = [];
  const notes: string[] = [];
  const prices = priceIndex(drift);
  const keepPrices = new Set(options.keepPrices ?? []);
  const catalogPlans = drift.catalog.plans;
  const matched = new Set<string>();
  const freePlans = new Map((drift.catalog.app_managed_plans ?? []).map(plan => [plan.plan_key, plan]));
  const additions = new Map<string, FreeDestination[]>();
  for (const mapping of options.freePlans ?? []) {
    const { source, target_plan_key, price_key } = parseFreePlan(mapping);
    if (!Array.isArray(drift.catalog.app_managed_plans))
      throw new Error("This Catalog does not report app-managed plans. Refresh the connection before editing them.");
    const sources = code.filter(plan => plan.key === source);
    if (sources.length !== 1 || catalogPlans.some(plan => plan.plan_key === source))
      throw new Error("Choose one free plan from your pricing code with a key separate from billed plans.");
    const target = catalogPlans.find(plan => plan.plan_key === target_plan_key);
    if (!target?.selling || target.lifecycle !== "current" ||
        !Object.values(target.prices).some(price => price.price_key === price_key))
      throw new Error("Choose a current paid plan and its exact selling price from Catalog.");
    const destinations = additions.get(source) ?? [...(freePlans.get(source)?.destinations ?? [])];
    if (!destinations.some(route => route.target_plan_key === target_plan_key && route.price_key === price_key))
      destinations.push({ target_plan_key, price_key });
    additions.set(source, destinations);
  }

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

  function setFeatures(plan: CodePlan, target: Pick<FreePlan, "features" | "name" | "plan_key">) {
    const features: CodePlan["features"] = {};
    for (const [key, value] of Object.entries(plan.features)) {
      if (mismatched.has(key) || target.features[key] === value) continue;
      features[key] = value;
      lines.push(`${target.name}: ${definitions.get(key)?.name ?? featureName(key)} ${valueText(target.features[key])} → ${valueText(value)}`);
    }
    if (Object.keys(features).length) changes.push({ type: "set_features", plan_key: target.plan_key, features });
  }

  for (const plan of code) {
    const existing = freePlans.get(plan.key);
    const destinations = additions.get(plan.key) ?? existing?.destinations;
    if (destinations) {
      if (plan.prices.length || plan.productKey || plan.components?.length)
        throw new Error("A free plan cannot have Stripe prices, products or add-ons. Review your pricing code.");
      if (!existing || existing.name !== plan.name || existing.destinations.length !== destinations.length) {
        changes.push({ type: "set_app_managed_plan", plan_key: plan.key, name: plan.name, destinations });
        lines.push(`${plan.name}: free plan managed by your app. Upgrades: ${destinations.map(route =>
          catalogPlans.find(p => p.plan_key === route.target_plan_key)?.name ?? route.target_plan_key).join(", ") || "none"}.`);
      }
      setFeatures(plan, existing ?? { plan_key: plan.key, name: plan.name, features: {} });
      continue;
    }
    const codePriceKeys = new Set(plan.prices.map((price) => price.key));
    const target =
      catalogPlans.find((candidate) => candidate.plan_key === plan.key) ??
      catalogPlans.find((candidate) => Object.values(candidate.prices).some((price) => codePriceKeys.has(price.price_key)));
    if (!target) {
      notes.push(
        plan.prices.length
          ? `${plan.name}: not in Catalog. Add it in Catalog from its Stripe Product, then run catalog sync again.`
          : `${plan.name}: no Stripe price. For a free plan, specify --free-plan ${plan.key}=paid_plan:price_key.`,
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

    setFeatures(plan, target);
  }

  /* A plan the catalog still sells that pricing code no longer has is retired. */
  for (const plan of catalogPlans) {
    if (matched.has(plan.plan_key) || plan.lifecycle !== "current") continue;
    // A free-tier file may contain none of the merchant's paid plans.
    if (!matched.size || additions.size || [...freePlans.values()].some(source =>
      source.destinations.some(route => route.target_plan_key === plan.plan_key))) {
      notes.push(`${plan.name}: absent from this source. Kept in Catalog.`);
      continue;
    }
    changes.push({ type: "move_to_legacy", plan_key: plan.plan_key, replacement_plan_key: null });
    lines.push(`${plan.name}: move to Legacy`);
  }
  return { changes, lines, notes };
}
