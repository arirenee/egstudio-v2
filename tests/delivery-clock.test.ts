import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryClock, revisionDeadline } from "../supabase/functions/_shared/delivery-clock.ts";
import { addPacificCalendarDays, pacificWallToInstant, toPacificIso } from "../supabase/functions/_shared/pacific-time.ts";

const started = (r: ReturnType<typeof deliveryClock>) => { assert.equal(r.started, true); return r as { started: true; clockStart: string; deadline: string }; };

test("normal order: Tuesday 2:15 PM PT materials, due Friday 2:15 PM PT (spec example)", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2026-12-08T14:15:00-08:00" }));
  assert.equal(r.clockStart, "2026-12-08T14:15:00-08:00");
  assert.equal(r.deadline, "2026-12-11T14:15:00-08:00");
});

test("UTC input is converted to Pacific before counting", () => {
  // 2026-12-09T07:30Z is Dec 8, 11:30 PM PST
  const r = started(deliveryClock({ materialsReceivedAt: "2026-12-09T07:30:00Z" }));
  assert.equal(r.clockStart, "2026-12-08T23:30:00-08:00");
  assert.equal(r.deadline, "2026-12-11T23:30:00-08:00");
});

test("11:30 PM PT stays 11:30 PM PT three days later", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2027-06-01T23:30:00-07:00" }));
  assert.equal(r.deadline, "2027-06-04T23:30:00-07:00");
});

test("missing materials: clock not started, even if paid and NDA done", () => {
  assert.deepEqual(deliveryClock({ materialsReceivedAt: null, ndaRequired: true, ndaSatisfiedAt: "2026-12-08T10:00:00-08:00" }), { started: false, reason: "materials_missing" });
  assert.deepEqual(deliveryClock({}), { started: false, reason: "materials_missing" });
});

test("NDA required but not signed: clock waits", () => {
  assert.deepEqual(deliveryClock({ materialsReceivedAt: "2026-12-08T10:00:00-08:00", ndaRequired: true }), { started: false, reason: "nda_pending" });
});

test("NDA signed after materials: clock starts at NDA time", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2026-12-08T10:00:00-08:00", ndaRequired: true, ndaSatisfiedAt: "2026-12-09T16:45:00-08:00" }));
  assert.equal(r.clockStart, "2026-12-09T16:45:00-08:00");
  assert.equal(r.deadline, "2026-12-12T16:45:00-08:00");
});

test("NDA signed before materials: clock starts at materials time", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2026-12-10T09:00:00-08:00", ndaRequired: true, ndaSatisfiedAt: "2026-12-08T16:45:00-08:00" }));
  assert.equal(r.clockStart, "2026-12-10T09:00:00-08:00");
});

test("NDA not required: NDA time ignored", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2026-12-08T10:00:00-08:00", ndaRequired: false, ndaSatisfiedAt: "2026-12-20T10:00:00-08:00" }));
  assert.equal(r.clockStart, "2026-12-08T10:00:00-08:00");
});

test("weekend included: Friday 5 PM due Monday 5 PM", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2026-12-11T17:00:00-08:00" }));
  assert.equal(r.deadline, "2026-12-14T17:00:00-08:00");
});

test("holiday included: Dec 24 due Dec 27, Christmas counted", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2026-12-24T12:00:00-08:00" }));
  assert.equal(r.deadline, "2026-12-27T12:00:00-08:00");
});

test("DST spring forward (Mar 14, 2027): same wall clock, offset changes", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2027-03-12T14:15:00-08:00" }));
  assert.equal(r.deadline, "2027-03-15T14:15:00-07:00");
  // Elapsed time is 71 hours, not 72, because one hour is skipped.
  assert.equal((Date.parse(r.deadline) - Date.parse(r.clockStart)) / 3600000, 71);
});

test("DST fall back (Nov 7, 2027): same wall clock, offset changes", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2027-11-05T14:15:00-07:00" }));
  assert.equal(r.deadline, "2027-11-08T14:15:00-08:00");
  assert.equal((Date.parse(r.deadline) - Date.parse(r.clockStart)) / 3600000, 73);
});

test("deadline inside the skipped hour moves forward to 3:30 AM PDT", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2027-03-11T02:30:00-08:00" }));
  assert.equal(r.deadline, "2027-03-14T03:30:00-07:00");
});

test("deadline inside the repeated hour uses the earlier (stricter) 1:30 AM PDT", () => {
  const r = started(deliveryClock({ materialsReceivedAt: "2027-11-04T01:30:00-07:00" }));
  assert.equal(r.deadline, "2027-11-07T01:30:00-07:00");
});

test("2026 transitions also hold (Mar 8 and Nov 1, 2026)", () => {
  assert.equal(started(deliveryClock({ materialsReceivedAt: "2026-03-06T09:00:00-08:00" })).deadline, "2026-03-09T09:00:00-07:00");
  assert.equal(started(deliveryClock({ materialsReceivedAt: "2026-10-30T09:00:00-07:00" })).deadline, "2026-11-02T09:00:00-08:00");
});

test("timestamps without an offset are rejected (no silent UTC or local guess)", () => {
  assert.throws(() => deliveryClock({ materialsReceivedAt: "2026-12-08T14:15:00" }));
  assert.throws(() => deliveryClock({ materialsReceivedAt: "2026-12-08" }));
});

test("duplicate events: recomputing from the same recorded timestamps gives the same result", () => {
  const input = { materialsReceivedAt: "2026-12-08T14:15:00-08:00", ndaRequired: true, ndaSatisfiedAt: "2026-12-08T15:00:00-08:00" };
  assert.deepEqual(deliveryClock(input), deliveryClock(input));
});

test("revision due one calendar day after consolidated feedback, same Pacific time", () => {
  assert.equal(revisionDeadline("2026-12-12T09:10:00-08:00"), "2026-12-13T09:10:00-08:00");
  assert.equal(revisionDeadline("2027-03-13T20:00:00-08:00"), "2027-03-14T20:00:00-07:00");
});

test("helpers: wall time round trip", () => {
  const t = pacificWallToInstant(2027, 7, 4, 8, 0);
  assert.equal(toPacificIso(t), "2027-07-04T08:00:00-07:00");
  assert.equal(toPacificIso(addPacificCalendarDays(t, 3)), "2027-07-07T08:00:00-07:00");
});
