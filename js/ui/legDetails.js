// Zug-Details mit Live-Daten: Antippen eines Abschnitts zeigt alle Halte mit Plan/Echtzeit,
// Gleis(wechsel), Ausfälle, Betreiber, Zugnummer, Hinweise und die geschätzte Position.
// Aktualisiert sich alle 30 s, solange die Details sichtbar sind.
import { el, clear, badgeFor, spinnerLine, errorLine, plain } from "./dom.js";
import { groups, trackLabel } from "./map.js";
import { trip as fetchTrip } from "../api/transitous.js";
import { stopTimeline, estimatePosition, delayText } from "../planner/legInfo.js";
import { lineName } from "../planner/dticket.js";
import { fmtTime } from "../lib/time.js";
import { legPoints } from "../lib/polyline.js";
import { isRide } from "../lib/legs.js";

const REFRESH_MS = 30000;
const trainIcon = () => L.divIcon({ className: "", html: '<div class="train-now" aria-hidden="true">🚆</div>', iconSize: [30, 30], iconAnchor: [15, 15] });

function delayChip(d, cancelled) {
  if (cancelled) return el("span", { class: "delay-chip no" }, "fällt aus");
  if (d == null) return null;
  return el("span", { class: `delay-chip ${d <= 0 ? "ok" : d < 5 ? "warn" : "no"}` }, delayText(d));
}

function flags(leg) {
  const f = [];
  if (leg.bikesAllowed === true) f.push("🚲 Fahrrad erlaubt");
  if (leg.wheelchairAccessible === "ACCESSIBLE") f.push("♿ barrierefrei");
  if (leg.wheelchairAccessible === "NOT_ACCESSIBLE") f.push("♿ nicht barrierefrei");
  if (leg.reservation && leg.reservation !== "NONE") f.push(leg.reservation === "MANDATORY" ? "Reservierung Pflicht" : "Reservierung möglich");
  return f;
}

function alertsOf(leg, stops) {
  const all = [...(leg.alerts || []), ...stops.flatMap((s) => s.alerts || [])];
  const seen = new Set();
  return all.filter((a) => { const k = a.headerText || a.descriptionText; if (!k || seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * Details-Box für einen Abschnitt. Lädt die Fahrt (/trip) und hält sie aktuell.
 * @param myLeg Abschnitt aus der eigenen Verbindung (bestimmt Ein- und Ausstieg)
 */
export function legDetailsPanel(myLeg) {
  const box = el("div", { class: "leg-details" }, spinnerLine("Lade Live-Daten zum Zug …"));
  let timer = null, trainMarker = null, tripLine = null;

  const cleanup = () => {
    clearTimeout(timer);
    trainMarker?.remove(); tripLine?.remove();
  };

  async function load() {
    if (!box.isConnected) { cleanup(); return; } // zugeklappt oder Liste neu aufgebaut → aufhören
    try {
      if (!myLeg.tripId) throw new Error("Für diesen Abschnitt gibt es keine Fahrtnummer – keine Live-Daten.");
      const res = await fetchTrip(myLeg.tripId);
      const tl = (res.legs || []).find(isRide);
      if (!tl) throw new Error("Fahrt nicht gefunden.");
      render(tl);
    } catch (e) {
      clear(box).append(errorLine(e));
    }
    if (box.isConnected) timer = setTimeout(load, REFRESH_MS);
  }

  function render(tl) {
    const now = Date.now();
    const stops = stopTimeline(tl, myLeg, now);
    const board = stops.find((s) => s.role === "board"), alight = stops.find((s) => s.role === "alight");
    const pos = estimatePosition(stops, now);
    const live = Boolean(tl.realTime);

    // Karte: Verlauf der ganzen Fahrt dünn, Zug-Position als 🚆
    tripLine?.remove();
    tripLine = L.polyline(legPoints(tl), { color: "#555", weight: 2, dashArray: "2 6", opacity: 0.8, interactive: false }).addTo(groups.trip);
    trainMarker?.remove(); trainMarker = null;
    if (pos.lat != null) {
      trainMarker = L.marker([pos.lat, pos.lon], { icon: trainIcon(), zIndexOffset: 1000 })
        .bindTooltip(`${plain(lineName(tl))} – ${live ? "nach Echtzeit" : "nach Fahrplan"} geschätzt`).addTo(groups.trip);
    }
    const where = {
      before: `Noch nicht abgefahren – Start ${fmtTime(stops[0].dep)} in ${stops[0].name}.`,
      at: pos.at ? `Steht gerade in ${pos.at.name}.` : "",
      between: pos.from ? `Gerade zwischen ${pos.from.name} und ${pos.to.name}.` : "",
      after: "Fahrt beendet.",
      unknown: "Position unbekannt.",
    }[pos.state];

    const alerts = alertsOf(tl, [tl.from, ...(tl.intermediateStops || []), tl.to]);
    const number = tl.tripShortName && !String(lineName(tl)).includes(tl.tripShortName) ? ` · Zug ${tl.tripShortName}` : "";
    const ul = el("ol", { class: "trip-stops" }, stops.map((s) => {
      const time = s.role === "alight" ? (s.arr || s.dep) : (s.dep || s.arr);
      const sched = s.role === "alight" ? (s.schedArr || s.schedDep) : (s.schedDep || s.schedArr);
      const changed = time && sched && time !== sched;
      return el("li", { class: [`stop-${s.role}`, s.past ? "past" : null, s.cancelled ? "cancelled" : null].filter(Boolean).join(" ") },
        el("span", { class: "t" }, changed ? [el("s", { class: "muted" }, fmtTime(sched)), " ", el("strong", {}, fmtTime(time))] : fmtTime(time)),
        el("span", { class: "name" }, s.name,
          s.role === "board" ? el("span", { class: "tag" }, "Einstieg") : s.role === "alight" ? el("span", { class: "tag" }, "Ausstieg") : null),
        el("span", { class: "meta" },
          delayChip(s.delay, s.cancelled),
          s.track ? el("span", { class: s.trackChanged ? "track-changed" : "muted" }, trackLabel(s.track), s.trackChanged ? ` (statt ${s.schedTrack})` : "") : null));
    }));

    clear(box).append(
      el("div", { class: "leg-head" },
        badgeFor(tl), " ", el("strong", {}, tl.headsign ? `Richtung ${tl.headsign}` : tl.to.name),
        el("div", { class: "muted small" }, [tl.agencyName, number.slice(3)].filter(Boolean).join(" · "))),
      el("div", { class: `live-line ${live ? "on" : ""}` },
        el("span", { class: "dot", "aria-hidden": "true" }),
        live ? "Live" : "Nur Fahrplan (keine Echtzeit)",
        board ? [" · Einstieg ", fmtTime(board.dep), " ", delayChip(board.delay, board.cancelled)] : null,
        board?.track ? [" · ", el("span", { class: board.trackChanged ? "track-changed" : "" }, trackLabel(board.track), board.trackChanged ? ` (statt ${board.schedTrack})` : "")] : null,
        alight ? [" · Ankunft ", fmtTime(alight.arr), " ", delayChip(alight.delay, alight.cancelled)] : null),
      el("p", { class: "small", style: { margin: "4px 0" } }, "📍 ", where, pos.lat != null ? " (🚆 auf der Karte)" : ""),
      tl.cancelled ? el("div", { class: "alert no small" }, "Diese Fahrt fällt aus.") : null,
      ...alerts.map((a) => el("div", { class: "alert warn small" }, a.headerText ? el("strong", {}, a.headerText) : null, a.descriptionText ? [el("br"), a.descriptionText] : null)),
      flags(tl).length ? el("div", { class: "chips" }, flags(tl).map((f) => el("span", { class: "chip static" }, f))) : null,
      ul,
      el("div", { class: "muted small" }, `Stand ${new Date().toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin" })} · aktualisiert alle 30 s · Daten: Transitous`));
  }

  // Start erst, wenn die Box im Dokument hängt
  queueMicrotask(load);
  box.addEventListener("leg-close", cleanup);
  return box;
}

/** Abschnitts-Zeile anklickbar machen: klappt die Live-Details darunter auf/zu. */
export function makeLegExpandable(li, leg) {
  li.classList.add("leg-click");
  li.tabIndex = 0;
  li.setAttribute("role", "button");
  li.setAttribute("aria-expanded", "false");
  li.title = "Antippen für Live-Daten zum Zug";
  let detail = null;
  const toggle = () => {
    if (detail) {
      detail.firstChild?.dispatchEvent(new Event("leg-close"));
      detail.remove(); detail = null;
      li.setAttribute("aria-expanded", "false");
      return;
    }
    detail = el("li", { class: "leg-detail-row" }, legDetailsPanel(leg));
    li.after(detail);
    li.setAttribute("aria-expanded", "true");
  };
  li.addEventListener("click", (e) => { if (!e.target.closest("a, button")) { e.stopPropagation(); toggle(); } });
  li.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); toggle(); } });
}
