// Abschnitte einer Verbindung genauer: Umstiege mit Buchstaben, Halte mit Plan/Echtzeit,
// geschätzte aktuelle Position eines Zuges. Reine Logik (testbar), Anzeige in ui/legDetails.js.
import { isRide } from "../lib/legs.js";

/** 0 → A, 1 → B, … 25 → Z, 26 → AA */
export function letterOf(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const minutes = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 60000);

/**
 * Umstiege einer Verbindung, beschriftet A, B, C …
 * @returns [{ letter, at, arr, dep, waitMin, walkMin, rideIndex }] – at = Halt, an dem man ankommt
 */
export function transfers(it) {
  const out = [];
  let lastRide = null, walk = 0;
  it.legs.forEach((leg, i) => {
    if (!isRide(leg)) { if (lastRide) walk += minutes(leg.startTime, leg.endTime); return; }
    if (lastRide) {
      out.push({
        letter: letterOf(out.length), at: lastRide.to, next: leg.from,
        arr: lastRide.endTime, dep: leg.startTime, waitMin: minutes(lastRide.endTime, leg.startTime), walkMin: walk, legIndex: i,
      });
    }
    lastRide = leg;
    walk = 0;
  });
  return out;
}

/** Verspätung in Minuten (positiv = später), null ohne Echtzeit-Abweichung. */
export function delayMin(planned, actual) {
  if (!planned || !actual) return null;
  return minutes(planned, actual);
}

export function delayText(d) {
  if (d == null) return null;
  if (d === 0) return "pünktlich";
  return d > 0 ? `+${d}` : `${d}`;
}

const sameStop = (a, b) => Boolean(a && b && ((a.stopId && a.stopId === b.stopId) || (a.name === b.name && Math.abs(a.lat - b.lat) < 0.003 && Math.abs(a.lon - b.lon) < 0.003)));

/** Gleis eines Halts: { track, planned, changed } – oder null, wenn die Daten keins kennen.
 *  Ohne Echtzeit gibt es oft nur das Plangleis; das gilt dann als aktuelles Gleis. */
export function trackInfo(place) {
  const track = place?.track || place?.scheduledTrack;
  if (track == null || track === "") return null;
  const planned = String(place.scheduledTrack || track);
  return { track: String(track), planned, changed: planned !== String(track) };
}

/**
 * Halte einer Fahrt (aus /trip) mit Plan/Ist, Gleis und Bezug zur eigenen Fahrt.
 * @param tripLeg  Abschnitt aus der Trip-Antwort (alle Halte der Fahrt)
 * @param myLeg    der Abschnitt aus der eigenen Verbindung (Ein-/Ausstieg)
 */
export function stopTimeline(tripLeg, myLeg, now = Date.now()) {
  const stops = [tripLeg.from, ...(tripLeg.intermediateStops || []), tripLeg.to];
  let board = stops.findIndex((s) => sameStop(s, myLeg?.from));
  let alight = stops.findIndex((s, i) => i > board && sameStop(s, myLeg?.to));
  if (board < 0) board = 0;
  if (alight < 0) alight = stops.length - 1;
  return stops.map((s, i) => {
    const arr = s.arrival || null, dep = s.departure || null;
    const t = dep || arr;
    const arrDelay = delayMin(s.scheduledArrival, s.arrival);
    const depDelay = delayMin(s.scheduledDeparture, s.departure);
    return {
      name: s.name, lat: s.lat, lon: s.lon, stopId: s.stopId,
      arr, dep, schedArr: s.scheduledArrival || null, schedDep: s.scheduledDeparture || null,
      delay: depDelay ?? arrDelay,
      track: s.track || null, schedTrack: s.scheduledTrack || null,
      trackChanged: Boolean(trackInfo(s)?.changed),
      cancelled: Boolean(s.cancelled),
      role: i === board ? "board" : i === alight ? "alight" : i > board && i < alight ? "ride" : "other",
      past: Boolean(t) && Date.parse(t) < now,
    };
  });
}

/**
 * Wo ist der Zug gerade? Aus den (Echtzeit-)Zeiten geschätzt, geradlinig zwischen zwei Halten.
 * @returns {{state:"before"|"at"|"between"|"after", lat?, lon?, from?, to?, fraction?}}
 */
export function estimatePosition(timeline, now = Date.now()) {
  const live = timeline.filter((s) => !s.cancelled);
  if (!live.length) return { state: "before" };
  const t = (x) => (x ? Date.parse(x) : null);
  const first = live[0], last = live[live.length - 1];
  if (t(first.dep) && now < t(first.dep)) return { state: "before", at: first };
  if (t(last.arr) && now >= t(last.arr)) return { state: "after", at: last };
  for (let i = 0; i < live.length; i++) {
    const s = live[i];
    const a = t(s.arr) ?? t(s.dep), d = t(s.dep) ?? t(s.arr);
    if (a != null && d != null && now >= a && now <= d) return { state: "at", lat: s.lat, lon: s.lon, at: s };
    const n = live[i + 1];
    if (!n) break;
    const na = t(n.arr) ?? t(n.dep);
    if (d != null && na != null && now > d && now < na) {
      const f = (now - d) / (na - d);
      return { state: "between", lat: s.lat + (n.lat - s.lat) * f, lon: s.lon + (n.lon - s.lon) * f, from: s, to: n, fraction: f };
    }
  }
  return { state: "unknown" };
}
