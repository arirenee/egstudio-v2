import {
  briefFormUrl, clientDisplayName, firstName, identifyPackage, parsePriceIds,
  projectBriefDocText, verifyStripeSignature, welcomeEmail, workspaceFolderName, WORKSPACE_SUBFOLDERS, type Pkg,
} from "./lib.ts";
import { assignOrderReference, type RefStore } from "../_shared/order-reference.ts";

type Env = (k: string) => string | undefined;
type Fetch = typeof fetch;

const OPS_EMAIL = "ops@egstudio.tech";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

// ---------------------------------------------------------------- state table (Supabase REST)
function makeStore(env: Env, f: Fetch) {
  const base = (env("SUPABASE_URL") || "") + "/rest/v1/client_onboarding_jobs";
  const key = env("SUPABASE_SERVICE_ROLE_KEY") || "";
  const h = (extra: Record<string, string> = {}) => ({ apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", ...extra });
  return {
    async insertIfNew(row: Record<string, unknown>) {
      const r = await f(base + "?on_conflict=stripe_session_id", {
        method: "POST", headers: h({ Prefer: "resolution=ignore-duplicates,return=minimal" }), body: JSON.stringify(row),
      });
      if (!r.ok) throw new Error("state insert failed: " + r.status + " " + (await r.text()).slice(0, 200));
    },
    /** Insert the state row with its order reference. 409 on the order_reference unique index => conflict, retry with a new suffix. */
    async insertWithReference(row: Record<string, unknown>): Promise<"inserted" | "exists" | "reference_conflict"> {
      const r = await f(base + "?on_conflict=stripe_session_id", {
        method: "POST", headers: h({ Prefer: "resolution=ignore-duplicates,return=representation" }), body: JSON.stringify(row),
      });
      if (r.status === 409) return "reference_conflict";
      if (!r.ok) throw new Error("state insert failed: " + r.status + " " + (await r.text()).slice(0, 200));
      const rows = await r.json().catch(() => []);
      return Array.isArray(rows) && rows.length ? "inserted" : "exists";
    },
    /** Row created before order references existed (in flight during the deploy): set it only while still null. */
    async setReferenceIfNull(sessionId: string, ref: string): Promise<"updated" | "already_set" | "reference_conflict"> {
      const r = await f(base + "?stripe_session_id=eq." + encodeURIComponent(sessionId) + "&order_reference=is.null", {
        method: "PATCH", headers: h({ Prefer: "return=representation" }), body: JSON.stringify({ order_reference: ref, updated_at: new Date().toISOString() }),
      });
      if (r.status === 409) return "reference_conflict";
      if (!r.ok) throw new Error("state reference update failed: " + r.status);
      const rows = await r.json().catch(() => []);
      return Array.isArray(rows) && rows.length ? "updated" : "already_set";
    },
    async get(sessionId: string) {
      const r = await f(base + "?stripe_session_id=eq." + encodeURIComponent(sessionId) + "&select=*", { headers: h() });
      if (!r.ok) throw new Error("state read failed: " + r.status);
      return (await r.json())[0] ?? null;
    },
    /** Atomically take the lock. Returns the row if we got it, null if someone else holds it. */
    async claim(sessionId: string) {
      const stale = new Date(Date.now() - 5 * 60_000).toISOString();
      const url = base + "?stripe_session_id=eq." + encodeURIComponent(sessionId) +
        "&or=(status.in.(pending,failed,access_failed),and(status.eq.processing,locked_at.lt." + stale + "))";
      const r = await f(url, {
        method: "PATCH", headers: h({ Prefer: "return=representation" }),
        body: JSON.stringify({ status: "processing", locked_at: new Date().toISOString() }),
      });
      if (!r.ok) throw new Error("state claim failed: " + r.status);
      return (await r.json())[0] ?? null;
    },
    async patch(sessionId: string, values: Record<string, unknown>) {
      const r = await f(base + "?stripe_session_id=eq." + encodeURIComponent(sessionId), {
        method: "PATCH", headers: h(), body: JSON.stringify({ ...values, updated_at: new Date().toISOString() }),
      });
      if (!r.ok) throw new Error("state update failed: " + r.status);
    },
  };
}

// ---------------------------------------------------------------- Google Drive
export class DriveError extends Error {
  constructor(message: string, public status: number, public body: string) { super(message); }
}
/** Raised when 01_SOURCE cannot be kept restricted to the client (nothing is ever made public as a workaround). */
export class AccessError extends Error {}
/** True only when Drive REJECTED the share itself (bad/non-Google address, sharing policy) - not outages, auth or rate limits. */
export function isShareRejection(e: unknown): boolean {
  if (e instanceof AccessError) return true;
  if (!(e instanceof DriveError)) return false;
  if (/rateLimit|userRateLimit|quotaExceeded|dailyLimit|backendError/i.test(e.body)) return false;
  return e.status === 400 || e.status === 403;
}
function makeDrive(env: Env, f: Fetch) {
  let token: string | null = null;
  async function accessToken() {
    if (token) return token;
    const r = await f("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env("GOOGLE_CLIENT_ID")!, client_secret: env("GOOGLE_CLIENT_SECRET")!,
        refresh_token: env("GOOGLE_REFRESH_TOKEN")!, grant_type: "refresh_token",
      }),
    });
    if (!r.ok) throw new Error("Google token refresh failed: " + r.status + " " + (await r.text()).slice(0, 200));
    token = (await r.json()).access_token;
    return token!;
  }
  async function api(path: string, init: RequestInit = {}) {
    const r = await f("https://www.googleapis.com/drive/v3" + path, {
      ...init, headers: { Authorization: "Bearer " + (await accessToken()), "Content-Type": "application/json", ...(init.headers || {}) },
    });
    if (!r.ok) {
      const body = (await r.text()).slice(0, 300);
      throw new DriveError("Drive " + path.split("?")[0] + " failed: " + r.status + " " + body, r.status, body);
    }
    return r.json();
  }
  const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  async function findTagged(parentId: string, tag: string, mimeType: string) {
    const found = await api("/files?supportsAllDrives=true&includeItemsFromAllDrives=true&fields=files(id,webViewLink)&q=" +
      encodeURIComponent(`mimeType='${q(mimeType)}' and trashed=false and '${q(parentId)}' in parents and appProperties has { key='eg_tag' and value='${q(tag)}' }`));
    return (found.files?.[0] ?? null) as { id: string; webViewLink: string } | null;
  }
  async function ensureFolder(name: string, parentId: string, tag: string, extra: Record<string, unknown> = {}) {
    const found = await findTagged(parentId, tag, "application/vnd.google-apps.folder");
    if (found) return found;
    return await api("/files?supportsAllDrives=true&fields=id,webViewLink", {
      method: "POST",
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parentId], appProperties: { eg_tag: tag }, ...extra }),
    }) as { id: string; webViewLink: string };
  }
  return {
    /**
     * Agency Clip Pack private project workspace: one per-order folder (the private project link) with
     * "01 Recording and branding" (agency uploads) and "02 Finished clips" (we return the clips here).
     * writersCanShare=false: the agency can use and download everything but cannot add anyone (e.g. their client)
     * to EG Studio-owned items, so EG Studio's account never appears in a client-facing share. Idempotent via tags.
     */
    async createWorkspace(name: string, sessionId: string) {
      const root = env("GOOGLE_DRIVE_PARENT_FOLDER_ID")!;
      const ws = await ensureFolder(name, root, sessionId, { writersCanShare: false });
      const subs: Record<string, { id: string; webViewLink: string }> = {};
      for (const s of WORKSPACE_SUBFOLDERS) subs[s] = await ensureFolder(s, ws.id, sessionId + ":" + s, { writersCanShare: false });
      return { workspaceId: ws.id, workspaceUrl: ws.webViewLink, uploadFolderId: subs[WORKSPACE_SUBFOLDERS[0]].id, uploadFolderUrl: subs[WORKSPACE_SUBFOLDERS[0]].webViewLink };
    },
    /** "Start here: project brief" Google Doc inside the workspace with the private brief form link. Idempotent. */
    async ensureBriefDoc(workspaceId: string, sessionId: string, text: string) {
      const tag = sessionId + ":brief";
      const found = await findTagged(workspaceId, tag, "application/vnd.google-apps.document");
      if (found) return found;
      const b = "egbrief" + sessionId.replace(/[^A-Za-z0-9]/g, "").slice(-16);
      const meta = { name: "Start here - project brief", mimeType: "application/vnd.google-apps.document", parents: [workspaceId], appProperties: { eg_tag: tag }, writersCanShare: false };
      const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n--${b}--`;
      const r = await f("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink", {
        method: "POST", headers: { Authorization: "Bearer " + (await accessToken()), "Content-Type": `multipart/related; boundary=${b}` }, body,
      });
      if (!r.ok) { const t = (await r.text()).slice(0, 300); throw new DriveError("Drive brief doc failed: " + r.status + " " + t, r.status, t); }
      return await r.json() as { id: string; webViewLink: string };
    },
    /**
     * Share the workspace with the buyer's email only (writer, no Google notification; our welcome email carries the link).
     * Never creates link sharing. Refuses (AccessError) if the workspace is public or domain-shared through inheritance,
     * or if the buyer's grant did not land.
     */
    async shareWorkspace(workspaceId: string, clientEmail: string) {
      const buyer = clientEmail.toLowerCase();
      type Perm = { type: string; role: string; emailAddress?: string };
      const readPerms = async () => ((await api(`/files/${workspaceId}/permissions?supportsAllDrives=true&fields=permissions(type,role,emailAddress)`)).permissions || []) as Perm[];
      // Only the Drive owner (EG) and this buyer may ever have access. Anything else (inherited from the parent
      // folder or added by hand) could expose one customer's project to someone else, so no link is sent.
      const strangers = (list: Perm[]) => list.filter((p) => p.role !== "owner" && !(p.type === "user" && (p.emailAddress || "").toLowerCase() === buyer));
      const check = (list: Perm[], stage: string) => {
        if (list.some((p) => p.type === "anyone" || p.type === "domain")) {
          throw new AccessError("Project workspace is link- or domain-shared through an inherited permission; not sending a link.");
        }
        const other = strangers(list);
        if (other.length) throw new AccessError(`Project workspace has other access ${stage} (${other.map((p) => p.type + ":" + (p.emailAddress || "?") + ":" + p.role).join(", ")}); not sending a link.`);
      };
      check(await readPerms(), "before sharing");
      await api(`/files/${workspaceId}/permissions?supportsAllDrives=true&sendNotificationEmail=false`, {
        method: "POST", body: JSON.stringify({ type: "user", role: "writer", emailAddress: clientEmail }),
      });
      const list = await readPerms();
      check(list, "after sharing");
      if (!list.some((p) => p.type === "user" && p.role === "writer" && (p.emailAddress || "").toLowerCase() === buyer)) {
        throw new AccessError("Buyer grant missing on project workspace after share.");
      }
    },
    // Retired Starter/Sprint folder tree (createJobTree, lockToClient) removed in Phase 3; see git history before this commit.
  };
}

// ---------------------------------------------------------------- Notion
function makeNotion(env: Env, f: Fetch) {
  const headers = () => ({ Authorization: "Bearer " + env("NOTION_TOKEN"), "Notion-Version": "2022-06-28", "Content-Type": "application/json" });
  const dbId = () => env("NOTION_JOBS_DATABASE_ID")!;
  return {
    async findBySession(sessionId: string): Promise<string | null> {
      const r = await f(`https://api.notion.com/v1/databases/${dbId()}/query`, {
        method: "POST", headers: headers(),
        body: JSON.stringify({ filter: { property: "Stripe session", rich_text: { equals: sessionId } }, page_size: 1 }),
      });
      if (!r.ok) throw new Error("Notion query failed: " + r.status + " " + (await r.text()).slice(0, 300));
      return (await r.json()).results?.[0]?.id ?? null;
    },
    async markAccessOk(pageId: string) {
      const r = await f("https://api.notion.com/v1/pages/" + pageId, {
        method: "PATCH", headers: headers(),
        body: JSON.stringify({ properties: { Status: { select: { name: "Awaiting Upload" } }, "Upload access": { select: { name: "Locked to client email" } } } }),
      });
      if (!r.ok) throw new Error("Notion update failed: " + r.status + " " + (await r.text()).slice(0, 300));
    },
    async createJob(j: { client: string; email: string; pkg: Pkg; orderRef: string; sourceUrl: string | null; folderUrl: string | null; workspace?: boolean; sessionId: string; paymentIntent: string; live: boolean; locked: boolean }) {
      const t = (s: string) => [{ type: "text", text: { content: s.slice(0, 1900) } }];
      const children = [
        ...(j.workspace ? [
          { object: "block", type: "paragraph", paragraph: { rich_text: t("AGENCY CLIP PACK: private project workspace (EG Drive, shared only with the buyer's email as editor, sharing by editors disabled). The buyer uploads the recording and branding to '01 Recording and branding' and completes the brief from the 'Start here - project brief' doc or the welcome email. We return the clips to '02 Finished clips'. Coordinate only with the paying agency; never contact the end client.") } },
          ...[
            "Check '01 Recording and branding' for a usable recording (up to 60 minutes) and branding, and check the submitted brief. Email the agency if anything is missing before editing begins.",
            "When the recording, brief and any requested branding are all verified, set Materials received (date and time). If the agency asked for an NDA, tick NDA required and set NDA completed only after Edward has signed it. The job clock then writes Delivery clock start and Due date automatically (3 calendar days, Pacific Time). Do not set them by hand.",
            "Watch the full recording and select five moments yourself. No AI first pass. Include five hook suggestions and captions.",
            "Export clean MP4s and caption text: no EG watermark, domain, account name or branding in content, filenames or metadata (strip encoder/author tags). Use neutral clip_01 through clip_05 names.",
            "Upload the finished files into '02 Finished clips' of this workspace only. For each uploaded file, turn OFF 'Editors can change permissions and share' (Share > settings) so EG Studio's account is never exposed in a client-facing share; the agency downloads its own copies to deliver.",
            "Set Production commencement when editing starts. Email the agency that the clips are ready in the same workspace. One revision round: set Revision requested when consolidated feedback arrives; the job clock writes Revision deadline (1 calendar day). Replace files in '02 Finished clips' and tick Revision used.",
          ].map(note => ({ object: "block", type: "to_do", to_do: { rich_text: t(note), checked: false } })),
        ] : []),
        ...(j.locked ? [] : [{
          object: "block", type: "callout", callout: { icon: { type: "emoji", emoji: "⚠️" }, rich_text: t("UPLOAD_ACCESS_FAILED: Drive would not share the " + (j.workspace ? "project workspace" : "01_SOURCE") + " with " + j.email + " (likely not a Google account). The folder is private and NO welcome email or link was sent. Share it manually, send the client an upload method, then set Status to Awaiting Upload.") },
        }]),
        { object: "block", type: "paragraph", paragraph: { rich_text: t("Workflow: Awaiting Upload > Files Received/Verifying > Ready for Production > In Production > In Review > Delivered. Edward verifies source footage and access, then sets Ready for Production by hand.") } },
        { object: "block", type: "heading_2", heading_2: { rich_text: t(`Clip slots (${j.pkg.clips})`) } },
        ...Array.from({ length: j.pkg.clips }, (_, i) => ({
          object: "block", type: "to_do", to_do: { rich_text: t("Clip " + String(i + 1).padStart(2, "0")), checked: false },
        })),
      ];
      const r = await f("https://api.notion.com/v1/pages", {
        method: "POST", headers: headers(),
        body: JSON.stringify({
          parent: { database_id: dbId() },
          properties: {
            Name: { title: t(`${j.live ? "" : "TEST - "}${j.orderRef} | ${j.client} | ${j.pkg.name}`) },
            "Order reference": { rich_text: t(j.orderRef) },
            Client: { rich_text: t(j.client) },
            "Client email": { email: j.email },
            Package: { select: { name: j.pkg.name } },
            "Payment status": { select: { name: "Paid" } },
            "Start date": { date: null },
            "Due date": { date: null }, // written by job-clock from Materials received / NDA completed, never from payment time
            "Source link": { url: j.sourceUrl },
            "Job folder": { url: j.folderUrl },
            Status: { select: { name: j.locked ? "Awaiting Upload" : "UPLOAD_ACCESS_FAILED" } },
            "Upload access": { select: { name: j.locked ? "Locked to client email" : "Access failed - fix manually" } },
            "Clip slots": { number: j.pkg.clips },
            Environment: { select: { name: j.live ? "Live" : "Test" } },
            "Stripe session": { rich_text: t(j.sessionId) },
            "Stripe payment": { rich_text: t(j.paymentIntent) },
          },
          children,
        }),
      });
      if (!r.ok) throw new Error("Notion create failed: " + r.status + " " + (await r.text()).slice(0, 300));
      const p = await r.json();
      return { id: p.id as string, url: p.url as string };
    },
  };
}

// ---------------------------------------------------------------- Email (Resend default, Gmail API optional)
function makeMailer(env: Env, f: Fetch) {
  const from = () => env("ONBOARDING_FROM") || `EG Studio <${OPS_EMAIL}>`;
  async function viaResend(to: string, m: { subject: string; text: string; html: string }, idempotencyKey?: string): Promise<string | null> {
    const r = await f("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + env("RESEND_API_KEY"), "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      body: JSON.stringify({ from: from(), to: [to], reply_to: OPS_EMAIL, subject: m.subject, text: m.text, html: m.html }),
    });
    if (!r.ok) throw new Error("Resend failed: " + r.status + " " + (await r.text()).slice(0, 300));
    return ((await r.json().catch(() => ({}))) as { id?: string }).id ?? null;
  }
  async function viaGmail(to: string, m: { subject: string; text: string; html: string }, _idempotencyKey?: string): Promise<string | null> {
    const tok = await f("https://oauth2.googleapis.com/token", {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: env("GOOGLE_CLIENT_ID")!, client_secret: env("GOOGLE_CLIENT_SECRET")!, refresh_token: env("GOOGLE_REFRESH_TOKEN")!, grant_type: "refresh_token" }),
    });
    if (!tok.ok) throw new Error("Google token refresh failed: " + tok.status);
    const access = (await tok.json()).access_token;
    const b = "eg" + crypto.randomUUID().replaceAll("-", "");
    const mime = [
      `From: ${from()}`, `To: ${to}`, `Reply-To: ${OPS_EMAIL}`, `Subject: ${m.subject}`, "MIME-Version: 1.0",
      `Content-Type: multipart/alternative; boundary="${b}"`, "",
      `--${b}`, 'Content-Type: text/plain; charset="UTF-8"', "", m.text,
      `--${b}`, 'Content-Type: text/html; charset="UTF-8"', "", m.html, `--${b}--`, "",
    ].join("\r\n");
    const raw = btoa(String.fromCharCode(...new TextEncoder().encode(mime))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const r = await f("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST", headers: { Authorization: "Bearer " + access, "Content-Type": "application/json" }, body: JSON.stringify({ raw }),
    });
    if (!r.ok) throw new Error("Gmail send failed: " + r.status + " " + (await r.text()).slice(0, 300));
    return ((await r.json().catch(() => ({}))) as { id?: string }).id ?? null;
  }
  return {
    /** Returns the provider message id (delivery evidence). The idempotency key makes a retried send a no-op at Resend. */
    send: (to: string, m: { subject: string; text: string; html: string }, idempotencyKey?: string) =>
      (env("ONBOARDING_EMAIL_PROVIDER") === "gmail" ? viaGmail : viaResend)(to, m, idempotencyKey),
    alertOps: async (subject: string, body: string): Promise<boolean> => {
      try { await viaResend(OPS_EMAIL, { subject, text: body, html: "<pre>" + body.replace(/</g, "&lt;") + "</pre>" }); return true; } catch (_) { return false; /* best effort */ }
    },
  };
}

// ---------------------------------------------------------------- main handler
export async function handle(req: Request, env: Env = (k) => Deno.env.get(k), f: Fetch = fetch): Promise<Response> {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  const secrets = (env("STRIPE_ONBOARDING_WEBHOOK_SECRET") || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!secrets.length) return json({ error: "Webhook signing secret is not configured." }, 503);

  const raw = await req.text();
  if (raw.length > 1_000_000) return json({ error: "Payload too large." }, 413);
  let valid = false;
  for (const s of secrets) if (await verifyStripeSignature(raw, req.headers.get("stripe-signature"), s)) { valid = true; break; }
  if (!valid) return json({ error: "Invalid signature." }, 400);

  const event = JSON.parse(raw);
  if (event.type !== "checkout.session.completed" && event.type !== "checkout.session.async_payment_succeeded") {
    return json({ received: true, ignored: event.type });
  }
  const session = event.data?.object;
  if (!session || session.object !== "checkout.session") return json({ error: "Unexpected event object." }, 400);
  if (session.payment_status !== "paid") return json({ received: true, ignored: "not paid yet" });

  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN",
    "GOOGLE_DRIVE_PARENT_FOLDER_ID", "NOTION_TOKEN", "NOTION_JOBS_DATABASE_ID"].filter((k) => !env(k));
  const provider = env("ONBOARDING_EMAIL_PROVIDER") === "gmail" ? "gmail" : "resend";
  if (provider === "resend" && !env("RESEND_API_KEY")) missing.push("RESEND_API_KEY");
  if (missing.length) {
    console.error("client-onboarding missing secrets:", missing.join(","));
    return json({ error: "Not configured: " + missing.join(", ") }, 503); // 503 => Stripe retries until configured
  }

  const cfg = {
    episode: parsePriceIds(env("STRIPE_PRICE_ID_EPISODE")),
    test: parsePriceIds((env("STRIPE_PRICE_ID_STARTER") || "") + "," + (env("STRIPE_PRICE_ID_TEST") || "")),
    sprint: parsePriceIds(env("STRIPE_PRICE_ID_SPRINT")),
  };
  let linePriceIds: string[] | null = null;
  if (cfg.episode.length || cfg.test.length || cfg.sprint.length) {
    // Price IDs are not in the webhook payload; read the line items. Test-mode sessions need the test-mode key.
    const stripeKey = session.livemode ? env("STRIPE_SECRET_KEY") : (env("STRIPE_TEST_SECRET_KEY") || env("STRIPE_SECRET_KEY"));
    if (stripeKey) {
      const r = await f("https://api.stripe.com/v1/checkout/sessions/" + encodeURIComponent(session.id) + "/line_items?limit=20", {
        headers: { Authorization: "Bearer " + stripeKey },
      });
      if (!r.ok) {
        console.error("client-onboarding: line item lookup failed", r.status);
        return json({ error: "Could not read Stripe line items; will retry." }, 503);
      }
      linePriceIds = ((await r.json()).data || []).map((li: any) => li?.price?.id).filter(Boolean);
    } // no Stripe key => fall back to the offer tag only
  }

  let pkg: Pkg;
  try { pkg = identifyPackage(session, cfg, linePriceIds); } catch (e) {
    // Not one of our supported packages (or tampered) - do not onboard. 200 so Stripe stops retrying.
    console.error("client-onboarding ignoring session", session.id, (e as Error).message);
    return json({ received: true, ignored: (e as Error).message });
  }

  const email = String(session.customer_details?.email || session.customer_email || "").trim().toLowerCase();
  if (!email) return json({ error: "Paid session has no customer email." }, 400);
  const live = session.livemode === true;
  const client = clientDisplayName(session.customer_details?.name, email);
  const paidAt = event.created || Math.floor(Date.now() / 1000);

  const store = makeStore(env, f), drive = makeDrive(env, f), notion = makeNotion(env, f), mail = makeMailer(env, f);
  const baseRow = {
    stripe_session_id: session.id, stripe_event_id: event.id, package: pkg.key, environment: live ? "live" : "test",
    customer_email: email, status: "pending",
  };

  // Retired offers (3-Clip Starter, Sprint): record the payment for reconciliation, alert ops once, fulfill nothing.
  if (pkg.legacy) {
    await store.insertIfNew({ ...baseRow, status: "legacy_no_fulfillment" });
    const row = await store.get(session.id);
    if (row?.status === "complete") return json({ received: true, duplicate: true }); // historical order already fulfilled
    if (!row?.access_alerted_at) {
      const ok = await mail.alertOps("EG onboarding: payment for a retired offer" + (live ? "" : " [TEST]"),
        `A paid Stripe session matched the retired ${pkg.label} offer. Nothing was created and no customer email was sent.\n` +
        `Customer: ${email}\nStripe session: ${session.id}\nNext: decide by hand (refund or manual handling).`);
      if (ok) await store.patch(session.id, { access_alerted_at: new Date().toISOString() });
    }
    return json({ received: true, legacy_no_fulfillment: true, package: pkg.key });
  }

  // Existing completed rows (including orders from before order references) are never changed.
  const prior = await store.get(session.id);
  if (prior?.status === "complete") return json({ received: true, duplicate: true });

  // One reference per paid session, assigned before any folder, Notion row or email; never regenerated.
  const refStore: RefStore = {
    get: (id) => store.get(id),
    insertWithReference: (_id, ref) => store.insertWithReference({ ...baseRow, order_reference: ref, paid_at: new Date(paidAt * 1000).toISOString() }),
    setReferenceIfNull: (id, ref) => store.setReferenceIfNull(id, ref),
  };
  const orderRef = await assignOrderReference(refStore, session.id, paidAt);
  const existing = await store.get(session.id);
  if (existing?.status === "complete") return json({ received: true, duplicate: true });
  const job = await store.claim(session.id);
  if (!job) return json({ error: "Another worker is processing this payment." }, 503);

  try {
    // Agency Clip Pack: per-order private Drive workspace = the private project link (upload + brief + return in one place).
    let state = job;
    const briefUrl = briefFormUrl(session.id);
    if (!state.drive_job_folder_id) {
      const w = await drive.createWorkspace(workspaceFolderName(client, orderRef, !live), session.id);
      await store.patch(session.id, { drive_job_folder_id: w.workspaceId, drive_job_folder_url: w.workspaceUrl, drive_source_folder_id: w.uploadFolderId, drive_source_url: w.uploadFolderUrl });
      state = { ...state, drive_job_folder_id: w.workspaceId, drive_job_folder_url: w.workspaceUrl, drive_source_folder_id: w.uploadFolderId, drive_source_url: w.uploadFolderUrl };
    }
    await drive.ensureBriefDoc(state.drive_job_folder_id, session.id, projectBriefDocText(briefUrl, orderRef));
    let accessError: string | null = null;
    if (!state.share_locked_at) {
      try {
        await drive.shareWorkspace(state.drive_job_folder_id, email);
        const now = new Date().toISOString();
        await store.patch(session.id, { share_locked_at: now });
        state = { ...state, share_locked_at: now };
      } catch (e) {
        if (!isShareRejection(e)) throw e;
        accessError = (e as Error).message.slice(0, 300);
      }
    }
    const locked = !!state.share_locked_at;
    if (!state.notion_page_id) {
      let pageId = await notion.findBySession(session.id);
      let pageUrl: string | null = null;
      if (!pageId) {
        const page = await notion.createJob({
          client, email, pkg, orderRef, sourceUrl: state.drive_source_url, folderUrl: state.drive_job_folder_url,
          workspace: true, sessionId: session.id,
          paymentIntent: typeof session.payment_intent === "string" ? session.payment_intent : "", live, locked,
        });
        pageId = page.id; pageUrl = page.url;
      }
      await store.patch(session.id, { notion_page_id: pageId, notion_page_url: pageUrl });
      state = { ...state, notion_page_id: pageId, notion_page_url: pageUrl };
    } else if (locked && existing?.status === "access_failed") {
      await notion.markAccessOk(state.notion_page_id);
    }
    if (!locked) {
      if (!state.access_alerted_at) {
        const ok = await mail.alertOps("EG onboarding: UPLOAD_ACCESS_FAILED" + (live ? "" : " [TEST]"),
          `Could not share the private project workspace with the buyer, so NO project link was sent.\n` +
          `Order: ${orderRef}\nClient: ${client} <${email}>\nPackage: ${pkg.label}\nStripe session: ${session.id}\nWorkspace: ${state.drive_job_folder_url}\n` +
          `Error: ${accessError}\n\nThe workspace is still private (no link sharing). Usually the buyer email is not a Google account. ` +
          `Next: ask the buyer for a Google account email, share the workspace with it (editor, notifications off), email them the link, then set Notion Status to Awaiting Upload.`);
        if (ok) await store.patch(session.id, { access_alerted_at: new Date().toISOString() });
      }
      await store.patch(session.id, { status: "access_failed", last_error: accessError });
      return json({ received: true, access_failed: true, order_reference: orderRef });
    }
    if (!state.welcome_sent_at) {
      // Test-mode payments never email the "customer"; they go to ops only.
      const to = live ? email : OPS_EMAIL;
      const message = welcomeEmail({ first: firstName(session.customer_details?.name), uploadUrl: state.drive_job_folder_url, lockedEmail: email, briefUrl, orderRef });
      const messageId = await mail.send(to, live ? message : { ...message, subject: "[TEST] " + message.subject }, "eg-welcome/" + session.id);
      await store.patch(session.id, { welcome_sent_at: new Date().toISOString(), welcome_sent_to: to, welcome_message_id: messageId });
    }
    await store.patch(session.id, { status: "complete", last_error: null });
    return json({ received: true, ok: true, package: pkg.key, order_reference: orderRef, intake: "private_project_workspace" });
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    console.error("client-onboarding failed:", session.id, msg);
    await store.patch(session.id, { status: "failed", last_error: msg }).catch(() => {});
    await mail.alertOps("EG onboarding failed - needs a look", `Stripe session ${session.id} (${orderRef}, ${pkg.name}, ${email}) did not finish onboarding.\nError: ${msg}\nStripe will retry automatically; fix the cause and it will resume without duplicates.`);
    return json({ error: "Onboarding step failed; will retry." }, 500);
  }
}
