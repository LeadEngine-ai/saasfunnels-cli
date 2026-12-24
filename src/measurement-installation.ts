/* Whether SaaSFunnels runs on one site, and whether one Funnel was shown
   (LEA-2997). These answers, and the event check beside them, stay separate:
   none is worked out from another, and what can't be confirmed is unknown.
   Read only. Install codes, snippets and page addresses are never repeated. */
import type { MeasurementCheck } from "./measurement-check.js";

export type CheckEnvironment = "production" | "test";
export type InstallationCheck = {
  environment: CheckEnvironment | null;
  /** The one thing to fix before anything else. Null when nothing is certain. */
  fix: { detail: string; kind: "funnel" | "site"; link: string | null } | null;
  funnel: { detail: string; funnel_id: string; name: string | null; state: "needs_repair" | "not_checked" | "ready" | "unknown" };
  shown: Array<{ detail: string; environment: CheckEnvironment; finished: boolean | null; state: "not_checked" | "shown" | "unknown" }>;
  site: { address: string | null; detail: string; last_seen_at: string | null; state: "installed" | "not_checked" | "not_seen" | "unknown" };
  studio_url: string | null;
};
type Asked = { environment?: CheckEnvironment; funnelId: string; site?: string };

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const text = (value: unknown) => (typeof value === "string" && value ? value : null);

export const environmentNames = { production: "Live", test: "Test" } as const;
const WINDOW_DAYS = 30;
/* The most the hosted reply lists. A full list may leave something out. */
const MAX_CODES = 20;
const MAX_SITES = 50;

/** A site's own address, without a page. http is only for localhost. */
export function siteAddress(value: string) {
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : "");
    const local = url.hostname === "localhost" || url.hostname.endsWith(".localhost");
    return url.username || url.password || (url.protocol === "http:" && !local) ? undefined : url.origin;
  } catch {
    return undefined;
  }
}

/* SaaSFunnels treats www and the bare domain as one site, and nothing else. */
const bare = (address: string) => address.replace(/^https:\/\/www\.(?=[^/]*\.)/, "https://");
const isSite = (value: unknown, address: string) => typeof value === "string" && bare(value) === bare(address);

function siteAnswer(asked: Asked, reply: unknown, workspaceId: string, now: Date, { appConnected, funnelShown }: { appConnected: boolean; funnelShown: boolean }): { fix: string | null; site: InstallationCheck["site"] } {
  const address = asked.site ?? null;
  const answer = (state: InstallationCheck["site"]["state"], detail: string, lastSeen: number | null = null, fix: string | null = null) =>
    ({ fix, site: { address, detail, last_seen_at: lastSeen === null ? null : new Date(lastSeen).toISOString(), state } });
  if (!address) return answer("unknown", "Add --site with the site's full address to check one site.");
  const status = object(reply);
  if (!Array.isArray(status.install_codes) || status.workspace_id !== workspaceId)
    return answer("unknown", "The site's install status couldn't be read.");

  const codes = list(status.install_codes);
  const active = codes.filter((code) => code.status !== "disabled");
  const sites = (code: Json) => (Array.isArray(code.allowed_sites) ? code.allowed_sites : []);
  const accepting = active.filter((code) => sites(code).some((site) => isSite(site, address)));
  const seen = accepting.filter((code) => isSite(code.last_seen_site, address))
    .map((code) => Date.parse(String(code.last_seen_at))).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (seen !== undefined) {
    const day = new Date(seen).toISOString().slice(0, 10);
    return now.getTime() - seen <= WINDOW_DAYS * 86_400_000
      ? answer("installed", `SaaSFunnels last ran there on ${day}.`, seen)
      : answer("unknown", `SaaSFunnels last ran there on ${day}. That's more than ${WINDOW_DAYS} days ago, so check it's still on the site.`, seen);
  }

  /* From here the site was never named. That only means "not installed" when
     nothing else could explain it: an install code keeps just the last site it
     ran on, a visitor may not have agreed to tracking yet, a refused code is
     already on a site, and a signed-in app can use its own server instead,
     which is connected before anyone has opened it.
     A Funnel someone saw ran somewhere, but not necessarily on this site. */
  if (codes.length >= MAX_CODES || active.some((code) => sites(code).length >= MAX_SITES))
    return answer("unknown", "This workspace has more install codes or sites than this check can read.");
  if (active.some((code) => code.last_failure_at !== null))
    return answer("unknown", "An install code was refused or failed on a site. Look at it in Settings before adding another.");
  const accepted = accepting.length ? "An install code accepts this site, but it hasn't been seen there." : "No install code in this workspace accepts this site.";
  if (funnelShown || status.last_seen_at !== null || active.some((code) => code.last_seen_at !== null))
    return answer("unknown", `${accepted} SaaSFunnels has been seen somewhere in this workspace, so check the site's code before adding anything.`);
  if (appConnected)
    return answer("unknown", `${accepted} An app is already connected to SaaSFunnels here, and it may be this site. Check the site's code before adding anything.`);
  if (!asked.environment)
    return answer("unknown", `${accepted} Add --environment test or --environment production before changing anything.`);
  const name = environmentNames[asked.environment];
  /* Connected apps are only listed for a Funnel an app event opens, and a list
     that couldn't be read looks empty. So the suggestion always asks first. */
  const first = "Check whether this site is already connected through your own server. If it is, don't add anything. If it isn't, ";
  return answer("not_seen", `${accepted} SaaSFunnels has never been seen in this workspace.`, null, accepting.length
    ? `${first}add the SaaSFunnels install code to this ${name} site, then open the site once.`
    : `${first}add this ${name} site to a SaaSFunnels install code, then put that code on the site.`);
}

function shownAnswer(environment: CheckEnvironment, routes: Json[], confirmed: boolean): InstallationCheck["shown"][number] {
  const here = routes.filter((route) => route.environment === environment);
  const shown = here.filter((route) => route.displayObserved === true);
  const finished = shown.some((route) => route.answerObserved === true);
  const unknown = (detail: string) => ({ detail, environment, finished: null, state: "unknown" as const });
  if (!confirmed) return unknown("The Funnel wasn't confirmed, so this wasn't checked.");
  if (shown.length)
    return {
      detail: `Someone saw it in the last ${WINDOW_DAYS} days. ${finished ? "At least one person finished it." : "Nobody was recorded finishing it."}`,
      environment, finished, state: "shown",
    };
  /* A failed read looks the same as no showing, and neither is about the install. */
  return unknown(here.length
    ? `No showing was found in the last ${WINDOW_DAYS} days. That can be low use, or a record that couldn't be read. It doesn't mean SaaSFunnels isn't installed.`
    : "This check only sees showings that a connected app's event opened. For a Funnel that opens another way, such as on a page, open its Results.");
}

/** What the workspace said about one Funnel and one site. */
export function checkInstallation(asked: Asked, answers: {
  apiBaseUrl: string; automated: boolean; coverage: unknown; now: Date; site: unknown; workspaceId: string;
}): InstallationCheck {
  const { workspaceId } = answers;
  const coverage = object(answers.coverage);
  const found = object(coverage.installation);
  const confirmed = coverage.workspaceId === workspaceId && text(found.funnelId)?.toLowerCase() === asked.funnelId.toLowerCase();
  const state = found.state === "ready" || found.state === "needs_repair" ? found.state : "unknown";
  const missing = list(coverage.sources).some((source) => source.source === "installation" && source.state === "unavailable");

  /* A link is repeated only when it opens this workspace in the same
     SaaSFunnels that answered. Opening it checks who the person is. */
  const link = (value: unknown, path = "/app/") => {
    if (typeof value !== "string" || answers.automated || !confirmed) return null;
    try {
      const next = new URL(value).searchParams.get("next") ?? "";
      const own = `${new URL(answers.apiBaseUrl).origin}/api/workspaces/open?${new URLSearchParams({ next, workspace: workspaceId })}`;
      return next.startsWith(path) && value === own ? value : null;
    } catch {
      return null;
    }
  };

  const routes = list(found.routes);
  const funnelShown = confirmed && routes.some((route) => route.displayObserved === true);
  const { fix: siteFix, site } = siteAnswer(asked, answers.site, workspaceId, answers.now, { appConnected: confirmed && routes.length > 0, funnelShown });
  /* The suggested repair may be for the other environment. */
  const broken = (route: Json) => route.routing !== "automatic" && route.displayObserved !== true;
  const applies = !asked.environment || routes.some((route) => route.environment === asked.environment && broken(route));
  /* Only an app event has routes. For any other start, such as a page, "needs
     repair" can just mean this draft has no Test of its own, while a published
     version already opens and sells. So it's never called broken here. */
  const unproven = state === "needs_repair" && !routes.length;
  const repair = object(found.repair);
  const funnelFix = state === "needs_repair" && !unproven && applies ? text(repair.label) : null;
  return {
    environment: asked.environment ?? null,
    fix: !confirmed ? null
      : siteFix ? { detail: siteFix, kind: "site", link: link(object(answers.site).settings_url) }
        : funnelFix ? { detail: funnelFix, kind: "funnel", link: link(repair.href) }
          : null,
    funnel: {
      detail: confirmed && unproven ? "This check can't tell whether its start works. Open its Results. If nobody has seen it yet, run it once in Test."
        : confirmed ? text(found.detail) ?? "Its connection couldn't be worked out."
        : missing ? "This workspace has no Funnel you can edit with this ID." : "The Funnel couldn't be read.",
      funnel_id: asked.funnelId,
      name: confirmed ? text(found.funnelName) : null,
      state: confirmed && !unproven ? state : "unknown",
    },
    shown: (asked.environment ? [asked.environment] : (["test", "production"] as const)).map((environment) => shownAnswer(environment, routes, confirmed)),
    site,
    studio_url: link(found.studioUrl, `/app/funnels/${text(found.funnelId)}`),
  };
}

/** The same questions, when the workspace couldn't be asked. */
export function installationNotChecked(asked: Asked): InstallationCheck {
  const detail = "The workspace couldn't be read, so this wasn't checked.";
  const state = "not_checked" as const;
  return {
    environment: asked.environment ?? null,
    fix: null,
    funnel: { detail, funnel_id: asked.funnelId, name: null, state },
    shown: (asked.environment ? [asked.environment] : (["test", "production"] as const)).map((environment) => ({ detail, environment, finished: null, state })),
    site: { address: asked.site ?? null, detail, last_seen_at: null, state },
    studio_url: null,
  };
}

/** Adds the answers without touching what the event check found. Only one fix
    is offered at a time, and an event waits until the one before it is done. */
export function withInstallation(check: MeasurementCheck, installation: InstallationCheck): MeasurementCheck {
  const limitations = [
    ...check.limitations,
    "Whether events arrive, whether SaaSFunnels is on the site and whether the Funnel was shown are separate answers. One doesn't prove another.",
    ...(installation.site.address ? ["SaaSFunnels doesn't record whether a site is Test or Live. Check the address is the one you mean."] : []),
    `Showings cover the last ${WINDOW_DAYS} days. This check can't read the exact time.`,
  ];
  if (!installation.fix) return { ...check, installation, limitations };
  const next = "Show the person this one fix and wait for a yes. When it's done, run this again.";
  return { ...check, change: null, code: { ...check.code, change: null, next_check: next }, installation, limitations, next_check: next };
}
