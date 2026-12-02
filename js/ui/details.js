// Wiederverwendbare Ansichten: Verbindung, Unterkünfte, Bahnhofs-Infos, Ausflugsziele, Wetter.
import { el, clear, badgeFor, spinnerLine, errorLine, extLink, osmLink, toast, plain } from "./dom.js";
import { fmtTime, fmtDuration, diffSec, todayBerlin, addDays } from "../lib/time.js";
import { lineName, DTICKET_RULES } from "../planner/dticket.js";
import { transfers, delayMin, delayText, trackInfo } from "../planner/legInfo.js";
import { makeLegExpandable } from "./legDetails.js";
import { estimatePrice, ratingOrder, TYPE_LABEL } from "../planner/accommodation.js";
import { accommodations, stationInfo, stationCategory, sights, sightCategory, hikingRoutes, hikingRouteGeometry, waymarkedLink, libraries, MAX_MAP_KM } from "../api/overpass.js";
import { reverseStop } from "../api/transitous.js";
import { walkHours, fmtHours } from "../planner/hiking.js";
import { bookingLinks } from "../planner/booking.js";
import { nav } from "./nav.js";
import { forecast } from "../api/weather.js";
import { map, groups, popupContent, focusOn, fitPoints, pinIcon, trackLabel, showOverlay, emojiIcon } from "./map.js";
import { addFavorite } from "../state.js";
import { APP } from "../config.js";

/** Gleis als gut sichtbares Schild („Gl. 7“); rot bei Gleiswechsel. arr = Ankunftsgleis (dezenter). */
export function trackPill(info, { arr = false } = {}) {
  if (!info) return null;
  const what = arr ? "Ankunftsgleis" : "Abfahrtsgleis";
  return el("span", {
    class: ["track-pill", arr ? "arr" : null, info.changed ? "changed" : null].filter(Boolean).join(" "),
    title: info.changed ? `${what} geändert: jetzt ${trackLabel(info.track)}, geplant ${trackLabel(info.planned)}` : what,
  }, trackLabel(info.track));
}

const trackChangeNote = (info, what) => info?.changed
  ? el("div", { class: "note no" }, `⚠ Gleiswechsel ${what}: ${trackLabel(info.track)} statt ${trackLabel(info.planned)}`)
  : null;

export function renderItinerary(it, rules = DTICKET_RULES) {
  const ul = el("ul", { class: "legs" });
  // Umstiege A, B, C … (gleiche Buchstaben wie auf der Karte)
  const byLeg = new Map(transfers(it).map((t) => [t.legIndex, t]));
  const rides = it.legs.filter((l) => l.mode !== "WALK").length;
  let seenRide = false;
  it.legs.forEach((leg, i) => {
    const tr = byLeg.get(i);
    if (tr) {
      ul.append(el("li", { class: "transfer" },
        el("span", { class: "t muted" }, fmtTime(tr.arr), trackPill(trackInfo(tr.at), { arr: true })),
        el("span", { class: "transfer-letter", title: `Umstieg ${tr.letter}` }, tr.letter),
        el("div", {},
          el("strong", {}, `Umstieg ${tr.letter} · ${tr.at.name}`),
          el("div", { class: "muted small" }, `${tr.waitMin} min Zeit${tr.walkMin ? ` · davon ${tr.walkMin} min Fußweg` : ""}`,
            tr.waitMin - tr.walkMin < 3 ? el("span", { class: "note warn" }, " · knapp!") : null))));
    }
    if (leg.mode === "WALK") {
      // Fußwege zwischen zwei Zügen stecken im Umstieg; nur Anfang/Ende einzeln zeigen
      const between = seenRide && it.legs.slice(i + 1).some((l) => l.mode !== "WALK");
      if (!between && leg.duration >= 120) ul.append(el("li", {}, el("span", { class: "t muted" }, fmtTime(leg.startTime)), el("span", { class: "muted" }, "🚶"), el("span", { class: "muted small" }, `${Math.round(leg.duration / 60)} min Fußweg`)));
      return;
    }
    seenRide = true;
    const chk = rules.checkLeg(leg);
    const dep = delayMin(leg.scheduledStartTime, leg.startTime);
    const arr = delayMin(leg.scheduledEndTime, leg.endTime);
    const depTrack = trackInfo(leg.from);
    // Ankunftsgleis steht beim Umstieg; nur am Ziel (kein weiterer Zug) direkt an der Fahrt
    const lastRide = !it.legs.slice(i + 1).some((l) => l.mode !== "WALK");
    const arrTrack = lastRide ? trackInfo(leg.to) : null;
    const li = el("li", {},
      el("span", { class: "t" }, fmtTime(leg.startTime), leg.realTime && dep ? el("span", { class: `delay-mini ${dep > 0 ? "late" : ""}` }, delayText(dep)) : null, trackPill(depTrack)),
      badgeFor(leg),
      el("div", {},
        el("div", {}, leg.from.name, " → ", leg.to.name),
        el("div", { class: "muted small" }, `an ${fmtTime(leg.endTime)}`, leg.realTime && arr ? ` (${delayText(arr)})` : "", arrTrack ? [" ", trackPill(arrTrack, { arr: true })] : null, leg.headsign ? ` · Richtung ${leg.headsign}` : ""),
        trackChangeNote(depTrack, "bei der Abfahrt"),
        trackChangeNote(arrTrack, "bei der Ankunft"),
        chk.note ? el("div", { class: `note ${chk.level}` }, chk.note) : null,
        leg.tripId ? el("div", { class: "leg-hint small" }, leg.realTime ? "● Live – antippen für Halte & Position" : "Antippen für alle Halte") : null));
    if (leg.tripId) makeLegExpandable(li, leg);
    ul.append(li);
  });
  void rides;
  return el("div", {},
    el("div", { class: "chips" },
      el("span", { class: "chip static" }, `${fmtTime(it.startTime)} – ${fmtTime(it.endTime)}`),
      el("span", { class: "chip static" }, fmtDuration(it.duration)),
      el("span", { class: "chip static" }, `${it.transfers} Umstieg${it.transfers === 1 ? "" : "e"}`)),
    ul);
}

export function weatherChip(place, date) {
  const chip = el("span", { class: "chip static", title: "Wetter (DWD über Bright Sky)" }, "Wetter …");
  forecast(place, date)
    .then((w) => {
      if (!w) return (chip.textContent = "Wetter: keine Vorhersage");
      chip.textContent = `${w.emoji} ${w.min}–${w.max} °C${w.rainMm ? ` · ${w.rainMm} mm` : ""}`;
    })
    .catch(() => (chip.textContent = "Wetter nicht verfügbar"));
  return chip;
}

/** Unterkünfte bis 50 € um einen Ort. */
export function lodgingPanel(place, { radius = 3000 } = {}) {
  const box = el("div", {}, spinnerLine(`Suche Unterkünfte um ${place.name} …`));
  const showAll = el("input", { type: "checkbox" });
  (async () => {
    try {
      const items = (await accommodations(place, radius)).map((a) => ({ ...a, est: estimatePrice(a.tags) }));
      items.sort((a, b) => ratingOrder[a.est.rating] - ratingOrder[b.est.rating] || a.dist - b.dist);
      groups.lodging.clearLayers();
      const render = () => {
        const list = items.filter((a) => showAll.checked || a.est.rating !== "unlikely");
        const ul = el("ul", { class: "list" });
        for (const a of list.slice(0, 40)) {
          const t = a.tags;
          const m = L.circleMarker([a.lat, a.lon], { radius: 7, color: "#fff", weight: 2, fillColor: a.est.rating === "likely" ? "#1e7b45" : a.est.rating === "maybe" ? "#b26a00" : "#b3261e", fillOpacity: 1 })
            .bindPopup(() => popupContent(lodgingInfo(a)));
          groups.lodging.addLayer(m);
          ul.append(el("li", {},
            el("div", { class: "grow" },
              el("strong", {}, t.name),
              el("span", { class: "muted small" }, `${TYPE_LABEL[t.tourism] || t.tourism} · ${a.dist.toFixed(1)} km`, t.stars ? ` · ${t.stars}★` : ""),
              el("span", {}, el("span", { class: `rating ${a.est.rating}` }, a.est.rating === "likely" ? "≤ 50 € wahrscheinlich" : a.est.rating === "maybe" ? "Preis prüfen" : "eher teurer"), " ", el("span", { class: "muted small" }, a.est.reason))),
            t.website || t["contact:website"] ? el("a", { class: "btn small", href: t.website || t["contact:website"], target: "_blank", rel: "noopener", title: "Direkt beim Haus buchen – oft billiger als über Portale" }, "Web") : null,
            el("button", { class: "btn small", onclick: () => { focusOn(a.lat, a.lon, 16); m.openPopup(); } }, "Karte")));
        }
        clear(box).append(
          el("p", { class: "muted small" }, `${list.length} Unterkünfte im Umkreis von ${radius / 1000} km. OSM kennt selten Preise – die Einschätzung ist grob, max. ${APP.maxPricePerNight} € pro Nacht.`),
          el("label", { class: "check small" }, showAll, "auch eher teure zeigen"),
          list.length ? ul : el("p", {}, "Nichts gefunden. Tipp: Ort eine Station weiter wählen – außerhalb großer Städte ist es oft günstiger."));
      };
      showAll.onchange = render;
      render();
    } catch (e) {
      clear(box).append(errorLine(e));
    }
  })();
  return box;
}

function lodgingInfo(a) {
  const t = a.tags;
  return [
    el("strong", {}, t.name), el("br"),
    el("span", { class: "muted" }, TYPE_LABEL[t.tourism] || t.tourism), el("br"),
    t["addr:street"] ? [`${t["addr:street"]} ${t["addr:housenumber"] || ""}`, el("br")] : null,
    t.phone ? [`☎ ${t.phone}`, el("br")] : null,
    t.website ? [extLink(t.website, "Webseite"), " · "] : null,
    extLink(osmLink(a.lat, a.lon), "OSM"), " · ",
    extLink(`https://www.google.com/search?q=${encodeURIComponent(`${t.name} ${t["addr:city"] || ""} Preis`)}`, "Preis suchen"), el("br"),
    el("button", { class: "btn small", onclick: () => toast(addFavorite({ name: t.name, lat: a.lat, lon: a.lon }, "Unterkunft") ? "Gemerkt" : "Schon gemerkt") }, "☆ Merken"),
  ];
}

const STATION_ICON = { Toiletten: "🚻", Schließfächer: "🧳", Supermarkt: "🛒", Bäckerei: "🥐", "Kiosk/Späti": "🏪", Apotheke: "💊", Trinkwasser: "🚰", Geldautomat: "🏧" };

export function stationPanel(place) {
  const box = el("div", {}, spinnerLine("Lade Infos aus OpenStreetMap …"));
  stationInfo(place)
    .then((items) => {
      groups.places.clearLayers();
      const byCat = {};
      for (const it of items) (byCat[stationCategory(it.tags)] ||= []).push(it);
      const ul = el("ul", { class: "list" });
      for (const [cat, list] of Object.entries(byCat).sort()) {
        const near = list[0];
        ul.append(el("li", {}, el("div", { class: "grow" }, el("strong", {}, `${STATION_ICON[cat] || "•"} ${cat}`),
          el("span", { class: "muted small" }, `${list.length}× · nächste ${Math.round(near.dist * 1000)} m${near.tags.name ? ` (${near.tags.name})` : ""}${near.tags.opening_hours ? ` · ${near.tags.opening_hours}` : ""}`))));
        for (const it of list.slice(0, 5)) {
          groups.places.addLayer(L.marker([it.lat, it.lon], { icon: emojiIcon(STATION_ICON[cat] || "•", 18) })
            .bindPopup(`${cat}${it.tags.name ? ": " + plain(it.tags.name) : ""}`));
        }
      }
      clear(box).append(items.length ? ul : el("p", { class: "muted" }, "In OSM ist hier nichts eingetragen."), el("p", { class: "muted small" }, "Umkreis 600 m, Daten © OpenStreetMap-Mitwirkende."));
    })
    .catch((e) => clear(box).append(errorLine(e)));
  return box;
}

const SIGHT_ICON = { "Burg/Schloss": "🏰", Ruine: "🏚️", Historisch: "🏛️", See: "🌊", Aussicht: "🔭", Museum: "🖼️", "Natur/Park": "🌳", Sehenswert: "⭐" };

export function sightsPanel(place) {
  const box = el("div", {}, spinnerLine("Suche lohnende Ausflugsziele …"));
  sights(place)
    .then((items) => {
      groups.places.clearLayers();
      const ul = el("ul", { class: "list" });
      for (const it of items.slice(0, 30)) {
        const cat = sightCategory(it.tags);
        groups.places.addLayer(L.marker([it.lat, it.lon], { icon: emojiIcon(SIGHT_ICON[cat], 18) })
          .bindPopup(plain(it.tags.name)));
        const wiki = it.tags.wikipedia ? `https://de.wikipedia.org/wiki/${encodeURIComponent((it.tags.wikipedia.split(":")[1] || it.tags.wikipedia).replace(/ /g, "_"))}` : null;
        ul.append(el("li", {}, el("div", { class: "grow" }, el("strong", {}, `${SIGHT_ICON[cat]} ${it.tags.name}`), el("span", { class: "muted small" }, `${cat} · ${it.dist.toFixed(1)} km`)),
          wiki ? extLink(wiki, "Wiki") : null,
          el("button", { class: "btn small", onclick: () => focusOn(it.lat, it.lon, 15) }, "Karte")));
      }
      clear(box).append(items.length ? ul : el("p", { class: "muted" }, "Keine Burgen, Seen oder Aussichtspunkte in 5 km gefunden."));
    })
    .catch((e) => clear(box).append(errorLine(e)));
  return box;
}

const esc = plain;

/** Markierte Wanderwege in der Umgebung (OSM-Routen), Ebene „Wanderwege“ wird eingeschaltet. */
export function hikingPanel(place) {
  const box = el("div", {}, spinnerLine("Suche Wanderwege …"));
  showOverlay("Wanderwege");
  hikingRoutes(place)
    .then((items) => {
      const ul = el("ul", { class: "list" });
      for (const it of items.slice(0, 25)) ul.append(hikeItem(it));
      clear(box).append(
        items.length ? ul : el("p", { class: "muted" }, "Keine markierten Wanderwege in 6 km gefunden."),
        el("p", { class: "muted small" }, "„Auf Karte“ zeichnet den Weg und sucht die nächsten Haltestellen an Start und Ziel. „Höhenprofil“ öffnet Waymarked Trails. Gehzeit nach DIN 33466 (4 km/h, 300 Hm/h hoch, 500 Hm/h runter)."),
        el("button", { class: "btn small", onclick: () => { showOverlay("Wanderwege"); focusOn(place.lat, place.lon, 13); } }, "Wanderwege auf der Karte"));
    })
    .catch((e) => clear(box).append(errorLine(e)));
  return box;
}

function hikeItem(it) {
  const i = it.info;
  const more = el("div");
  const line = (...xs) => { const t = xs.filter(Boolean).join(" · "); return t ? el("span", { class: "muted small" }, t) : null; };
  const tooLong = i.km > MAX_MAP_KM;
  const showBtn = el("button", { class: "btn small", disabled: tooLong, title: tooLong ? "Zu lang für die Karte – Höhenprofil öffnet den ganzen Weg" : null }, "Auf Karte");
  showBtn.onclick = async () => {
    showBtn.disabled = true;
    clear(more).append(spinnerLine("Lade Verlauf …"));
    try {
      const g = await hikingRouteGeometry(it.id);
      if (!g.lines.length) throw new Error("Kein Verlauf in OSM.");
      groups.trip.clearLayers();
      for (const l of g.lines) L.polyline(l, { color: "#fff", weight: 8, opacity: 0.8, interactive: false }).addTo(groups.trip);
      for (const l of g.lines) L.polyline(l, { color: "#c2185b", weight: 4 }).bindTooltip(i.name, { sticky: true }).addTo(groups.trip);
      fitPoints(g.lines.flat(), 15);
      const km = i.km || Math.round(g.km * 10) / 10;
      const hours = i.hours ?? walkHours(km, i.ascent, i.descent);
      // Start/Ziel: Enden der längsten Linie (Wege in OSM bestehen aus vielen Abschnitten)
      const longest = g.lines.reduce((a, b) => (b.length > a.length ? b : a));
      const ends = i.roundtrip ? [longest[0]] : [longest[0], longest[longest.length - 1]];
      const stops = await Promise.all(ends.map(([lat, lon]) => reverseStop(lat, lon).catch(() => null)));
      ends.forEach(([lat, lon], k) => L.marker([lat, lon], { icon: pinIcon(k ? "Z" : "S", "#c2185b") }).addTo(groups.trip));
      clear(more).append(el("div", { class: "card small" },
        el("div", {}, `Länge ${km} km${i.km ? "" : " (aus dem Verlauf berechnet)"}${hours ? ` · Gehzeit ca. ${fmtHours(hours)}` : ""}${i.ascent == null ? " · Höhenmeter nicht in OSM" : ""}`),
        ...stops.map((s, k) => s ? el("div", {}, `${ends.length > 1 ? (k ? "Ziel" : "Start") : "Start/Ziel"}: nächste Haltestelle `, el("strong", {}, s.name), " ",
          el("button", { class: "btn small", onclick: () => nav.board.open(s) }, "Abfahrten")) : null)));
    } catch (e) {
      clear(more).append(errorLine(e));
    } finally {
      showBtn.disabled = false;
    }
  };
  return el("li", { style: { flexWrap: "wrap" } },
    el("div", { class: "grow" },
      el("strong", {}, `🥾 ${i.name}`, i.ref ? el("span", { class: "muted small" }, ` (${i.ref})`) : null),
      line(i.label, i.km ? `${i.km} km` : null, i.roundtrip ? "Rundweg" : null, `${it.dist.toFixed(1)} km entfernt`),
      line(i.ascent != null ? `↑ ${i.ascent} m` : null, i.descent != null ? `↓ ${i.descent} m` : null, i.hours ? `Gehzeit ca. ${fmtHours(i.hours)}` : null, i.days ? `Mehrtagesweg: ca. ${i.days} Tage à 20 km` : null),
      i.ends ? line(i.ends) : null,
      i.symbol ? line(`Markierung: ${i.symbol}`) : null,
      i.operator ? line(`Betreut von ${i.operator}`) : null,
      i.description ? el("span", { class: "small", style: { display: "block", marginTop: "2px" } }, i.description.length > 220 ? `${i.description.slice(0, 217)}…` : i.description) : null,
      more),
    el("div", { class: "btns", style: { flexDirection: "column", alignItems: "stretch" } },
      showBtn,
      extLink(waymarkedLink(it.id), "Höhenprofil"),
      i.website ? extLink(i.website, "Web") : null));
}

/**
 * Online buchen: Suchlinks zu Booking, Airbnb, Hostelworld, DJH und Kayak – Datum, Nächte, Personen und
 * Preisgrenze einstellbar. Die Preise stehen erst auf den Seiten selbst.
 */
export function bookingPanel(place, { checkin = todayBerlin(), nights = 1, adults = 1 } = {}) {
  const date = el("input", { type: "date", value: checkin });
  const n = el("select", {}, [1, 2, 3, 4, 5, 6, 7, 10, 14].map((x) => el("option", { value: x, selected: x === nights }, `${x} ${x === 1 ? "Nacht" : "Nächte"}`)));
  const ppl = el("select", {}, [1, 2, 3, 4].map((x) => el("option", { value: x, selected: x === adults }, `${x} ${x === 1 ? "Person" : "Personen"}`)));
  const max = el("select", {}, [30, 40, 50, 60, 80, 100].map((x) => el("option", { value: x, selected: x === APP.maxPricePerNight }, `bis ${x} €`)));
  const out = el("div");
  const linkList = (title, links) => [el("h4", { style: { margin: "10px 0 4px" } }, title),
    el("ul", { class: "list" }, links.map((l) => el("li", {},
      el("div", { class: "grow" }, el("strong", {}, l.label), el("span", { class: "muted small" }, `${l.site} · ${l.note}`)),
      el("a", { class: "btn small primary", href: l.url, target: "_blank", rel: "noopener" }, "Suchen ↗"))))];
  const render = () => {
    const checkout = addDays(date.value, +n.value);
    const r = bookingLinks(place, { checkin: date.value, checkout, adults: +ppl.value, maxPrice: +max.value });
    out.replaceChildren(
      ...linkList(`🛏 Billig: Hostels, Motels, Pensionen in ${r.city}`, r.budget),
      ...linkList(`🏠 Ferienwohnungen in ${r.city}`, r.rentals),
      el("p", { class: "muted small" }, "Die Links öffnen die Suche auf der jeweiligen Seite, Preise stehen erst dort. Tipp: Direkt beim Haus buchen (Web-Link in der Unterkunftsliste) ist oft billiger als über Portale."));
  };
  [date, n, ppl, max].forEach((x) => (x.onchange = render));
  render();
  return el("div", {},
    el("div", { class: "row" },
      el("div", { class: "field" }, el("label", {}, "Anreise"), date),
      el("div", { class: "field" }, el("label", {}, "Dauer"), n)),
    el("div", { class: "row" },
      el("div", { class: "field" }, el("label", {}, "Personen"), ppl),
      el("div", { class: "field" }, el("label", {}, "Preis je Nacht"), max)),
    out);
}

/** Bibliotheken in der Nähe: Öffnungszeiten, WLAN – gut für Regentage und zum Aufladen. */
export function libraryPanel(place) {
  const box = el("div", {}, spinnerLine("Suche Bibliotheken …"));
  libraries(place)
    .then((items) => {
      groups.places.clearLayers();
      const ul = el("ul", { class: "list" });
      for (const it of items.slice(0, 20)) {
        const i = it.info;
        const m = L.marker([it.lat, it.lon], { icon: emojiIcon("📚", 18) })
          .bindPopup(`<strong>${esc(i.name)}</strong>${i.address ? "<br>" + esc(i.address) : ""}${i.hours ? "<br>🕒 " + esc(i.hours) : ""}${i.wifi ? "<br>📶 WLAN" : ""}`);
        groups.places.addLayer(m);
        ul.append(el("li", {},
          el("div", { class: "grow" }, el("strong", {}, `📚 ${i.name}`),
            el("span", { class: "muted small" }, [i.type, `${it.dist.toFixed(1)} km`, i.wifi ? "📶 WLAN" : null].filter(Boolean).join(" · ")),
            i.hours ? el("span", { class: "muted small" }, `🕒 ${i.hours}`) : el("span", { class: "muted small" }, "Öffnungszeiten nicht in OSM")),
          i.website ? extLink(i.website, "Web") : null,
          el("button", { class: "btn small", onclick: () => { focusOn(it.lat, it.lon, 16); m.openPopup(); } }, "Karte")));
      }
      clear(box).append(items.length ? ul : el("p", { class: "muted" }, "Keine Bibliothek in 3 km gefunden."), el("p", { class: "muted small" }, "Daten © OpenStreetMap-Mitwirkende."));
    })
    .catch((e) => clear(box).append(errorLine(e)));
  return box;
}

/** Aufklappbarer Bereich, der seinen Inhalt erst beim Öffnen lädt. */
export function lazyDetails(summary, make) {
  const d = el("details", {}, el("summary", {}, summary));
  let done = false;
  d.addEventListener("toggle", () => { if (d.open && !done) { done = true; d.append(make()); } });
  return d;
}

export function stayText(arrIso, depIso) {
  return fmtDuration(diffSec(arrIso, depIso));
}

export { lineName };
