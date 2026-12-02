import test from "node:test";
import assert from "node:assert/strict";
import { letterOf, transfers, delayMin, delayText, stopTimeline, estimatePosition, trackInfo } from "../js/planner/legInfo.js";

const T = (hm) => `2026-12-02T${hm}:00Z`;
const P = (name, lat, lon, extra = {}) => ({ name, lat, lon, stopId: `id:${name}`, ...extra });
const leg = (mode, from, to, s, e, extra = {}) => ({ mode, from, to, startTime: T(s), endTime: T(e), ...extra });

test("Buchstaben für Umstiege", () => {
  assert.deepEqual([0, 1, 2, 25, 26, 27].map(letterOf), ["A", "B", "C", "Z", "AA", "AB"]);
});

test("Umstiege A, B, C mit Wartezeit und Fußweg", () => {
  const D = P("Düsseldorf Hbf", 51.22, 6.79), L = P("Löhne", 52.2, 8.71), BS = P("Braunschweig Hbf", 52.25, 10.54), BU = P("Burg", 52.27, 11.85), BE = P("Berlin", 52.52, 13.4);
  const it = { legs: [
    leg("WALK", D, D, "09:53", "09:56"),
    leg("REGIONAL_RAIL", D, L, "09:56", "12:13"),
    leg("WALK", L, L, "12:13", "12:15"),
    leg("REGIONAL_RAIL", L, BS, "12:51", "14:40"),
    leg("WALK", BS, BS, "14:40", "14:45"),
    leg("REGIONAL_RAIL", BS, BU, "15:17", "16:55"),
    leg("REGIONAL_RAIL", BU, BE, "17:05", "19:05"),
  ] };
  const tr = transfers(it);
  assert.deepEqual(tr.map((t) => [t.letter, t.at.name, t.waitMin, t.walkMin]), [
    ["A", "Löhne", 38, 2], ["B", "Braunschweig Hbf", 37, 5], ["C", "Burg", 10, 0],
  ]);
  assert.equal(tr[0].legIndex, 3); // Umstieg A steht vor dem 4. Abschnitt
});

test("Verspätung", () => {
  assert.equal(delayMin(T("10:00"), T("10:03")), 3);
  assert.equal(delayText(3), "+3");
  assert.equal(delayText(0), "pünktlich");
  assert.equal(delayText(-1), "-1");
  assert.equal(delayText(null), null);
});

test("Halte: Ein-/Ausstieg, Gleiswechsel, Vergangenes, Position des Zuges", () => {
  const A = P("A", 50, 10), B = P("B", 50.1, 10), C = P("C", 50.2, 10), D = P("D", 50.3, 10);
  const trip = {
    from: { ...A, departure: T("10:02"), scheduledDeparture: T("10:00") },
    intermediateStops: [
      { ...B, arrival: T("10:12"), scheduledArrival: T("10:10"), departure: T("10:13"), scheduledDeparture: T("10:11"), track: "4", scheduledTrack: "2" },
      { ...C, arrival: T("10:20"), scheduledArrival: T("10:20"), departure: T("10:21"), scheduledDeparture: T("10:21") },
    ],
    to: { ...D, arrival: T("10:30"), scheduledArrival: T("10:30") },
  };
  const now = Date.parse(T("10:16"));
  const tl = stopTimeline(trip, { from: B, to: C }, now);
  assert.deepEqual(tl.map((s) => s.role), ["other", "board", "alight", "other"]);
  assert.equal(tl[1].delay, 2);
  assert.equal(tl[1].trackChanged, true);
  assert.deepEqual(tl.map((s) => s.past), [true, true, false, false]);
  const pos = estimatePosition(tl, now); // 10:13 ab B, 10:20 an C → 3/7 der Strecke
  assert.equal(pos.state, "between");
  assert.equal(pos.from.name, "B");
  assert.ok(Math.abs(pos.lat - (50.1 + 0.1 * 3 / 7)) < 1e-9);
  assert.equal(estimatePosition(tl, Date.parse(T("10:12:30".slice(0, 5)) ) + 30000).state, "at");
  assert.equal(estimatePosition(tl, Date.parse(T("09:00"))).state, "before");
  assert.equal(estimatePosition(tl, Date.parse(T("11:00"))).state, "after");
});

test("Gleis: aktuell, geplant, Gleiswechsel", () => {
  assert.deepEqual(trackInfo({ track: "4", scheduledTrack: "4" }), { track: "4", planned: "4", changed: false });
  assert.deepEqual(trackInfo({ track: "5", scheduledTrack: "4" }), { track: "5", planned: "4", changed: true });
  // nur Plangleis bekannt (keine Echtzeit)
  assert.deepEqual(trackInfo({ scheduledTrack: "12" }), { track: "12", planned: "12", changed: false });
  assert.deepEqual(trackInfo({ track: 7 }), { track: "7", planned: "7", changed: false });
  assert.equal(trackInfo({ name: "Burg" }), null);
  assert.equal(trackInfo(undefined), null);
});
