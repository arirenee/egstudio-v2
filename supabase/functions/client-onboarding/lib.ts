// Pure helpers (no network) so they can be unit tested.

export type Pkg = {
  key: "episode" | "test" | "sprint";
  name: "Agency Clip Pack" | "3-Clip Starter" | "Sprint";
  amount: number; // cents
  clips: number;
  dueDays: number; // calendar days from payment date
  label: string;
  legacy: boolean; // true = retired offer: payment is recorded for reconciliation, nothing is fulfilled automatically
};

// The only live offer is episode: Agency Clip Pack, $199, five clips.
// Internal key "episode" and Stripe metadata offer=episode_to_shorts are historical identifiers kept for
// compatibility (Payment Link metadata, orders.offer, intake expected_sku). They map to the Agency Clip Pack;
// see docs/offer-identifiers.md. pkg.name feeds the Notion Package select and job title.
// test ($300 3-Clip Starter) and sprint ($1,500 15-video Sprint) are RETIRED: still recognized so a stray
// payment is recorded and ops is alerted, but no workspace, Notion job or customer email is created.
export const PACKAGES: Record<string, Pkg> = {
  episode: { key: "episode", name: "Agency Clip Pack", amount: 19900, clips: 5, dueDays: 3, label: "Agency Clip Pack", legacy: false },
  test: { key: "test", name: "3-Clip Starter", amount: 30000, clips: 3, dueDays: 7, label: "3-Clip Starter", legacy: true },
  sprint: { key: "sprint", name: "Sprint", amount: 150000, clips: 15, dueDays: 30, label: "15-video Sprint", legacy: true },
};

// Payment Links set metadata.offer on new checkout sessions. Legacy paid_test remains accepted.
const METADATA_TO_KEY: Record<string, string> = { episode_to_shorts: "episode", starter: "test", paid_test: "test", sprint: "sprint" };

export type PriceConfig = { episode: string[]; test: string[]; sprint: string[] };

/** "price_a, price_b" -> ["price_a","price_b"] (allows separate live + test-mode price ids). */
export function parsePriceIds(v: string | undefined | null): string[] {
  return (v || "").split(",").map((x) => x.trim()).filter(Boolean);
}

/**
 * Identify the package WITHOUT looking at the amount (coupons/tax can change it).
 *  1. Price ID of the purchased line item(s), if STRIPE_PRICE_ID_STARTER / legacy _TEST / _SPRINT are configured.
 *  2. Fallback: metadata.offer tag (starter / sprint; legacy paid_test is also accepted).
 * If both are available they must agree. Anything unmatched => throws (caller ignores the payment).
 */
export function identifyPackage(
  session: { metadata?: Record<string, string> | null },
  cfg: PriceConfig = { episode: [], test: [], sprint: [] },
  linePriceIds: string[] | null = null,
): Pkg {
  let byPrice: string | undefined;
  if (linePriceIds && linePriceIds.length && (cfg.episode.length || cfg.test.length || cfg.sprint.length)) {
    const hits = new Set<string>();
    for (const id of linePriceIds) {
      if (cfg.episode.includes(id)) hits.add("episode");
      if (cfg.test.includes(id)) hits.add("test");
      if (cfg.sprint.includes(id)) hits.add("sprint");
    }
    if (hits.size > 1) throw new Error("Order contains multiple EG Studio offer prices.");
    byPrice = [...hits][0];
  }
  const offer = session.metadata?.offer;
  const byMeta = offer ? METADATA_TO_KEY[offer] : undefined;
  if (offer && !byMeta && !byPrice) throw new Error("Unknown offer tag: " + offer);
  if (byPrice && byMeta && byPrice !== byMeta) throw new Error("Price ID and offer tag disagree.");
  const key = byPrice ?? byMeta;
  if (!key) throw new Error("Payment does not match a supported EG Studio price or offer tag.");
  return PACKAGES[key];
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(isoDate + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Calendar date in America/Los_Angeles for a unix timestamp (seconds). */
export function pacificDate(unixSeconds: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date(unixSeconds * 1000));
}

export function clientDisplayName(name: string | null | undefined, email: string): string {
  const n = (name || "").trim();
  if (n) return n.slice(0, 80);
  return email.split("@")[0].slice(0, 80);
}

export function firstName(name: string | null | undefined): string {
  const n = (name || "").trim();
  return n ? n.split(/\s+/)[0] : "";
}

export function safeFolderPart(s: string): string {
  return s.replace(/[\\/:*?"<>|\[\]]/g, " ").replace(/\s+/g, " ").trim();
}

// Agency Clip Pack private project workspace (shared with the buyer). Names are what the agency sees.
export const WORKSPACE_SUBFOLDERS = ["01 Recording and branding", "02 Finished clips"] as const;

export function workspaceFolderName(client: string, orderRef: string, test: boolean): string {
  return (test ? "TEST - " : "") + safeFolderPart(client) + " | Agency Clip Pack | " + orderRef;
}

export function briefFormUrl(sessionId: string): string {
  return "https://egstudio.tech/payment-confirmed.html?session_id=" + encodeURIComponent(sessionId);
}

export function projectBriefDocText(briefUrl: string, orderRef: string): string {
  return "Start here: project brief\n\n" +
    "Order reference: " + orderRef + "\n\n" +
    "1. Complete your editing brief: " + briefUrl + "\n" +
    "   Required: agency name, target audience, preferred style or our standard style, and branding instructions or a note that no specific branding is needed.\n" +
    "2. Upload one recording up to 60 minutes, plus logos, fonts, colors and other brand assets if you want branding applied, to the folder \"01 Recording and branding\".\n" +
    "3. Your five finished videos are delivered to \"02 Finished clips\" in this same workspace within 1 to 3 calendar days after all required materials are received (Pacific Time).\n\n" +
    "No timestamps required. Questions: ops@egstudio.tech\n";
}

export function jobFolderName(client: string, pkg: Pkg, date: string, test: boolean): string {
  return "[EG] " + (test ? "TEST - " : "") + safeFolderPart(client) + " | " + pkg.name + " (" + pkg.clips + " clips) | " + date;
}

// ---- Stripe signature verification (Stripe-Signature: t=...,v1=...) ----
function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find((p) => p[0] === "t")?.[1];
  const sigs = parts.filter((p) => p[0] === "v1").map((p) => p[1]);
  if (!t || sigs.length === 0) return false;
  if (Math.abs(nowSec - Number(t)) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(t + "." + rawBody)));
  return sigs.some((s) => timingSafeEqual(s, expected));
}

// ---- Welcome email (the single customer onboarding email; Agency Clip Pack only) ----
// Customer facing copy uses no hyphens; the order reference format EG-YYYYMMDD-XXXXXX is the one exception.
export function welcomeEmail(opts: { first: string; uploadUrl: string; lockedEmail: string; briefUrl: string; orderRef: string }) {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const hi = opts.first ? "Hi " + opts.first + "," : "Hi,";
  const subject = "Your Agency Clip Pack order " + opts.orderRef + ": private project link";
  const required = [
    "One recording up to 60 minutes.",
    "Your editing brief: agency name, target audience, preferred style or our standard style, and branding instructions or a note that no specific branding is needed.",
    "Logos, fonts, colors and other brand assets, if you want branding applied.",
    "Confirmation that you have the right to provide the recording for editing (in the brief form).",
  ];
  const optional = "Optional: reference videos, caption style, moments to include or avoid, pronunciation notes and publishing platforms. You do not need to choose clips or give timestamps.";
  const delivery = "Your five finished videos are delivered to the same workspace within 1 to 3 calendar days after all required materials are received (Pacific Time). " +
    "If your agency needs a signed NDA first, tell us before uploading; the delivery time starts once it is signed and the materials are in. We will email you when editing begins.";
  const text = hi + "\n\n" +
    "Payment received for your EG Studio Agency Clip Pack. Your order reference is " + opts.orderRef + ". Please include it in any message to us.\n\n" +
    "Your private project workspace: " + opts.uploadUrl + "\n" +
    "It is shared only with " + opts.lockedEmail + ". Open it while signed in to the Google account for that email.\n\n" +
    "Please add these to the workspace:\n" + required.map((r, i) => (i + 1) + ". " + r).join("\n") + "\n" +
    "Brief form: " + opts.briefUrl + "\n\n" +
    optional + "\n\n" + delivery + "\n\n" +
    "Questions: ops@egstudio.tech\n\nEG Studio\n";
  const html =
    "<p>" + esc(hi) + "</p>" +
    "<p>Payment received for your EG Studio Agency Clip Pack. Your order reference is <strong>" + esc(opts.orderRef) + "</strong>. Please include it in any message to us.</p>" +
    '<p><strong>Your private project workspace:</strong> <a href="' + esc(opts.uploadUrl) + '">' + esc(opts.uploadUrl) + "</a><br>" +
    "It is shared only with " + esc(opts.lockedEmail) + ". Open it while signed in to the Google account for that email.</p>" +
    "<p>Please add these to the workspace:</p><ol>" + required.map((r) => "<li>" + esc(r) + "</li>").join("") + "</ol>" +
    '<p>Brief form: <a href="' + esc(opts.briefUrl) + '">' + esc(opts.briefUrl) + "</a></p>" +
    "<p>" + esc(optional) + "</p><p>" + esc(delivery) + "</p>" +
    "<p>Questions: ops@egstudio.tech</p><p>EG Studio</p>";
  return { subject, text, html };
}
