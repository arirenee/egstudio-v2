// job-clock: writes the delivery clock and revision deadline into the Notion EG Client Jobs database.
// Delivery clock start = later of "Materials received" and (when "NDA required") "NDA completed". Never the payment time.
// Due date = Delivery clock start + 3 calendar days, same Pacific clock time. Revision deadline = Revision requested + 1 day.
// Runs on a schedule (pg_cron, same Vault token as stripe-order-scan). POST {"dry_run": true} reports without writing.
import { deliveryClock, revisionDeadline } from "../_shared/delivery-clock.ts";
import { parseInstant } from "../_shared/pacific-time.ts";

type Env = (k: string) => string | undefined;
type Fetch = typeof fetch;
type DateProp = { date: { start: string } | null } | undefined;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}
const dateOf = (p: DateProp) => p?.date?.start ?? null;
function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return a === b;
  try { return parseInstant(a) === parseInstant(b); } catch { return false; }
}

export type Change = { page: string; order: string; set: Record<string, string | null>; reason: string };
export type Problem = { page: string; order: string; field: string; problem: string };

/** Pure planning step: given one Notion page, return the property changes the clock requires (empty = nothing to do). */
export function planPage(page: any): { change: Change | null; problems: Problem[] } {
  const p = page.properties || {};
  const order = (p["Order reference"]?.rich_text || []).map((t: any) => t.plain_text || t.text?.content || "").join("") || page.id;
  const problems: Problem[] = [];
  const set: Record<string, string | null> = {};
  const reasons: string[] = [];
  const materials = dateOf(p["Materials received"]);
  const ndaRequired = p["NDA required"]?.checkbox === true;
  const nda = dateOf(p["NDA completed"]);
  const curStart = dateOf(p["Delivery clock start"]);
  const curDue = dateOf(p["Due date"]);
  if (materials) {
    let clock;
    try { clock = deliveryClock({ materialsReceivedAt: materials, ndaRequired, ndaSatisfiedAt: nda }); }
    catch (e) { problems.push({ page: page.id, order, field: "Materials received / NDA completed", problem: (e as Error).message + " (enter a date WITH a time)" }); }
    if (clock?.started) {
      if (!sameInstant(curStart, clock.clockStart)) set["Delivery clock start"] = clock.clockStart;
      if (!sameInstant(curDue, clock.deadline)) set["Due date"] = clock.deadline;
      reasons.push("delivery clock");
    } else if (clock && !clock.started && (curStart || curDue)) {
      set["Delivery clock start"] = null; set["Due date"] = null; reasons.push("clock not started: " + clock.reason);
    }
  }
  const revReq = dateOf(p["Revision requested"]);
  if (revReq) {
    try {
      const dl = revisionDeadline(revReq);
      if (!sameInstant(dateOf(p["Revision deadline"]), dl)) { set["Revision deadline"] = dl; reasons.push("revision deadline"); }
    } catch (e) { problems.push({ page: page.id, order, field: "Revision requested", problem: (e as Error).message + " (enter a date WITH a time)" }); }
  }
  return { change: Object.keys(set).length ? { page: page.id, order, set, reason: reasons.join(", ") } : null, problems };
}

export async function handle(req: Request, env: Env = (k) => Deno.env.get(k), f: Fetch = fetch): Promise<Response> {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NOTION_TOKEN", "NOTION_JOBS_DATABASE_ID"].filter((k) => !env(k));
  if (missing.length) return json({ error: "Not configured: " + missing.join(", ") }, 503);
  const key = env("SUPABASE_SERVICE_ROLE_KEY")!;
  const tok = req.headers.get("x-eg-scan-token");
  if (!tok) return json({ error: "Unauthorized." }, 401);
  const v = await f(env("SUPABASE_URL") + "/rest/v1/rpc/verify_scan_token", {
    method: "POST", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ p_token: tok }),
  });
  if (!v.ok || (await v.json()) !== true) return json({ error: "Unauthorized." }, 401);

  let dryRun = false;
  try { dryRun = (await req.json())?.dry_run === true; } catch { /* empty body = live run */ }
  const nh = { Authorization: "Bearer " + env("NOTION_TOKEN"), "Notion-Version": "2022-06-28", "Content-Type": "application/json" };
  const pages: any[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 10; i++) {
    const r = await f(`https://api.notion.com/v1/databases/${env("NOTION_JOBS_DATABASE_ID")}/query`, {
      method: "POST", headers: nh,
      body: JSON.stringify({
        page_size: 100, ...(cursor ? { start_cursor: cursor } : {}),
        filter: { and: [
          { property: "Status", select: { does_not_equal: "Delivered" } },
          { or: [{ property: "Materials received", date: { is_not_empty: true } }, { property: "Revision requested", date: { is_not_empty: true } }] },
        ] },
      }),
    });
    if (!r.ok) return json({ ok: false, error: "Notion query failed: " + r.status }, 502);
    const body = await r.json();
    pages.push(...(body.results || []));
    if (!body.has_more) break;
    cursor = body.next_cursor;
  }
  const changes: Change[] = [], problems: Problem[] = [], errors: string[] = [];
  for (const page of pages) {
    const plan = planPage(page);
    problems.push(...plan.problems);
    if (!plan.change) continue;
    changes.push(plan.change);
    if (dryRun) continue;
    const properties: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(plan.change.set)) properties[k] = { date: val ? { start: val } : null };
    const r = await f("https://api.notion.com/v1/pages/" + page.id, { method: "PATCH", headers: nh, body: JSON.stringify({ properties }) });
    if (!r.ok) errors.push(plan.change.order + ": Notion update " + r.status);
  }
  return json({ ok: errors.length === 0, dry_run: dryRun, scanned: pages.length, changes, problems, errors }, errors.length ? 207 : 200);
}
