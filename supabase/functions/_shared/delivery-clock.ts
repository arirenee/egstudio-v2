// Delivery clock per Master Business Specification R7 and founder decisions 7, 8, 11.
import { addPacificCalendarDays, parseInstant, toPacificIso } from "./pacific-time.ts";

export const DELIVERY_DAYS = 3; // maximum: same Pacific clock time three calendar days later
export const REVISION_DAYS = 1; // one additional calendar day after consolidated feedback

export type ClockInput = {
  materialsReceivedAt?: string | null; // all applicable required materials verified (timestamp with offset)
  ndaRequired?: boolean;                // customer requires a signed NDA before EG Studio may process the recording
  ndaSatisfiedAt?: string | null;       // NDA reviewed and signed by Edward (never by an agent)
};

export type ClockResult =
  | { started: false; reason: "materials_missing" | "nda_pending" }
  | { started: true; clockStart: string; deadline: string };

/**
 * Delivery clock start = the later of materials received and (if required) NDA satisfied.
 * Never uses the payment time. Production commencement is a separate field and does not affect this.
 */
export function deliveryClock(input: ClockInput): ClockResult {
  const materials = parseInstant(input.materialsReceivedAt);
  if (materials === null) return { started: false, reason: "materials_missing" };
  let start = materials;
  if (input.ndaRequired) {
    const nda = parseInstant(input.ndaSatisfiedAt);
    if (nda === null) return { started: false, reason: "nda_pending" };
    start = Math.max(start, nda);
  }
  return { started: true, clockStart: toPacificIso(start), deadline: toPacificIso(addPacificCalendarDays(start, DELIVERY_DAYS)) };
}

/** Revision due: same Pacific clock time one calendar day after consolidated feedback is received. */
export function revisionDeadline(feedbackReceivedAt: string): string {
  const t = parseInstant(feedbackReceivedAt);
  if (t === null) throw new Error("Feedback time is required");
  return toPacificIso(addPacificCalendarDays(t, REVISION_DAYS));
}
