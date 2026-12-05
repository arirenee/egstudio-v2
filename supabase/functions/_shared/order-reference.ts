// Customer order reference EG-YYYYMMDD-XXXXXX (founder decision 10).
import { pacificDateOf } from "./pacific-time.ts";

// 32 characters: digits and capitals without I, L, O, U (easy to read aloud and type). 256 / 32 has no modulo bias.
export const SUFFIX_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const ORDER_REF_PATTERN = /^EG-\d{8}-[0-9A-HJKMNP-TV-Z]{6}$/;

/** Reference for a verified successful payment. paidAtSeconds = Stripe event.created of the paid event. */
export function newOrderReference(paidAtSeconds: number, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const ymd = pacificDateOf(paidAtSeconds * 1000).replaceAll("-", "");
  const bytes = random(6);
  let suffix = "";
  for (const b of bytes) suffix += SUFFIX_ALPHABET[b % 32];
  return `EG-${ymd}-${suffix}`;
}

export function isOrderReference(v: string): boolean {
  return ORDER_REF_PATTERN.test(v);
}

/**
 * Idempotent assignment, called once per paid session before any folder, Notion row or email is created.
 * - New session: insert the row (keyed on stripe_session_id) with a candidate reference. A webhook retry or a
 *   second event for the same session finds the stored reference and returns it unchanged.
 * - Row created by older code without a reference (in flight during the deploy): set the reference only where it
 *   is still null (conditional update), so two workers cannot assign two different references.
 * - Collision with another order's reference (unique index): retry with a new suffix.
 * Historical rows are not touched by this function; it only runs for the session being processed.
 */
export type RefStore = {
  get(sessionId: string): Promise<{ order_reference: string | null } | null>;
  insertWithReference(sessionId: string, ref: string): Promise<"inserted" | "exists" | "reference_conflict">;
  setReferenceIfNull(sessionId: string, ref: string): Promise<"updated" | "already_set" | "reference_conflict">;
};

export async function assignOrderReference(
  store: RefStore,
  sessionId: string,
  paidAtSeconds: number,
  random?: (n: number) => Uint8Array,
  maxAttempts = 5,
): Promise<string> {
  for (let i = 0; i < maxAttempts; i++) {
    const existing = await store.get(sessionId);
    if (existing?.order_reference) return existing.order_reference; // never regenerate
    const ref = newOrderReference(paidAtSeconds, random);
    const r = existing
      ? await store.setReferenceIfNull(sessionId, ref)
      : await store.insertWithReference(sessionId, ref);
    if (r === "reference_conflict") continue;
    const row = await store.get(sessionId);
    if (row?.order_reference) return row.order_reference;
  }
  throw new Error("Could not assign a unique order reference for " + sessionId);
}
