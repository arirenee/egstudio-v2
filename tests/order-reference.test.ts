import { test } from "node:test";
import assert from "node:assert/strict";
import { assignOrderReference, isOrderReference, newOrderReference, type RefStore } from "../supabase/functions/_shared/order-reference.ts";

const fixed = (vals: number[]) => () => new Uint8Array(vals);

test("format EG-YYYYMMDD-XXXXXX", () => {
  const r = newOrderReference(1796083200); // 2026-12-01T00:00:00Z = Nov 30, 2026 4:00 PM PST
  assert.ok(isOrderReference(r), r);
  assert.ok(r.startsWith("EG-20261130-"), r);
});

test("uses the Pacific calendar date, not UTC", () => {
  // 2026-12-02T07:59:59Z = Dec 1, 11:59:59 PM PST
  assert.ok(newOrderReference(Date.parse("2026-12-02T07:59:59Z") / 1000).startsWith("EG-20261201-"));
  assert.ok(newOrderReference(Date.parse("2026-12-02T08:00:00Z") / 1000).startsWith("EG-20261202-"));
});

test("suffix uses only readable characters", () => {
  for (let i = 0; i < 2000; i++) assert.match(newOrderReference(1796083200).slice(12), /^[0-9A-HJKMNP-TV-Z]{6}$/);
});

test("no collisions in 100,000 draws on one day (statistical)", () => {
  const s = new Set<string>();
  for (let i = 0; i < 100000; i++) s.add(newOrderReference(1796083200));
  assert.ok(s.size >= 99990, String(s.size));
});

function memStore(): RefStore & { rows: Map<string, string | null> } {
  const rows = new Map<string, string | null>();
  const used = () => new Set([...rows.values()].filter(Boolean));
  return {
    rows,
    async get(id) { return rows.has(id) ? { order_reference: rows.get(id) ?? null } : null; },
    async insertWithReference(id, ref) {
      if (rows.has(id)) return "exists";
      if (used().has(ref)) return "reference_conflict";
      rows.set(id, ref); return "inserted";
    },
    async setReferenceIfNull(id, ref) {
      if (rows.get(id)) return "already_set";
      if (used().has(ref)) return "reference_conflict";
      rows.set(id, ref); return "updated";
    },
  };
}

test("webhook retries and duplicate events keep the same reference", async () => {
  const st = memStore();
  const a = await assignOrderReference(st, "cs_1", 1796083200);
  const b = await assignOrderReference(st, "cs_1", 1796083200);
  const c = await assignOrderReference(st, "cs_1", 1796090000); // later async_payment_succeeded event
  assert.equal(a, b); assert.equal(a, c);
});

test("collision with another order retries with a new suffix", async () => {
  const st = memStore();
  const a = await assignOrderReference(st, "cs_1", 1796083200, fixed([0, 0, 0, 0, 0, 0]));
  let n = 0;
  const seq = () => new Uint8Array(n++ === 0 ? [0, 0, 0, 0, 0, 0] : [1, 1, 1, 1, 1, 1]);
  const b = await assignOrderReference(st, "cs_2", 1796083200, seq);
  assert.equal(a, "EG-20261130-000000");
  assert.equal(b, "EG-20261130-111111");
});

test("existing reference is never regenerated", async () => {
  const st = memStore();
  st.rows.set("cs_old", "EG-20261020-ABCDEF");
  assert.equal(await assignOrderReference(st, "cs_old", 1796083200), "EG-20261020-ABCDEF");
});

test("row created by older code without a reference gets one exactly once", async () => {
  const st = memStore();
  st.rows.set("cs_inflight", null);
  const a = await assignOrderReference(st, "cs_inflight", 1796083200);
  const b = await assignOrderReference(st, "cs_inflight", 1796083200);
  assert.equal(a, b);
});
