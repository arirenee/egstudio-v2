// Pacific Time helpers for EG Studio delivery clock.
// Operational time zone: America/Los_Angeles, daylight saving time included.
export const TZ = "America/Los_Angeles";

type Parts = { y: number; mo: number; d: number; h: number; mi: number; s: number };

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

/** Pacific wall clock parts for an instant (ms since epoch). */
export function pacificParts(ms: number): Parts {
  const p: Record<string, number> = {};
  for (const x of fmt.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}

/** Offset of Pacific Time from UTC at an instant, in minutes (-480 PST, -420 PDT). */
export function pacificOffsetMinutes(ms: number): number {
  const p = pacificParts(ms);
  const asUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/**
 * Instant for a Pacific wall clock time.
 * Gap (spring forward, the hour does not exist): moves forward by the gap, e.g. 2:30 AM becomes 3:30 AM PDT.
 * Overlap (fall back, the hour happens twice): returns the earlier instant (PDT), the stricter deadline.
 */
export function pacificWallToInstant(y: number, mo: number, d: number, h: number, mi: number, s = 0): number {
  const naive = Date.UTC(y, mo - 1, d, h, mi, s);
  const candidates: number[] = [];
  for (const off of [-420, -480]) {
    const t = naive - off * 60000;
    const p = pacificParts(t);
    if (p.y === y && p.mo === mo && p.d === d && p.h === h && p.mi === mi && p.s === s) candidates.push(t);
  }
  if (candidates.length) return Math.min(...candidates);
  // Nonexistent local time: use the standard offset in force before the gap, which lands after the gap.
  return naive + 480 * 60000;
}

/** ISO 8601 string with the Pacific offset, e.g. 2027-03-14T03:30:00-07:00. */
export function toPacificIso(ms: number): string {
  const p = pacificParts(ms);
  const off = pacificOffsetMinutes(ms);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `${pad(p.y, 4)}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}:${pad(p.s)}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** Pacific calendar date YYYY-MM-DD for an instant. */
export function pacificDateOf(ms: number): string {
  const p = pacificParts(ms);
  return `${String(p.y).padStart(4, "0")}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/** Parse a timestamp. Requires Z or an explicit offset so the instant is unambiguous. */
export function parseInstant(v: string | null | undefined): number | null {
  const s = (v || "").trim();
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) {
    throw new Error("Timestamp must include a time and a Z or UTC offset: " + s);
  }
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new Error("Invalid timestamp: " + s);
  return ms;
}

/** Same Pacific wall clock time, n calendar days later (weekends and holidays included). */
export function addPacificCalendarDays(ms: number, days: number): number {
  const p = pacificParts(ms);
  const base = new Date(Date.UTC(p.y, p.mo - 1, p.d + days));
  return pacificWallToInstant(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), p.h, p.mi, p.s);
}
