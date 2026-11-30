// Kartenebene „Bubatzkarte“: Konsumverbotszonen als echter 100-m-Puffer um die Grundstücksgrenze.
// Technik: Grenze mit einem Strich zeichnen, der genau 200 m breit ist (runde Ecken) + Fläche füllen –
// das ergibt exakt die Fläche „bis 100 m um das Gelände“. Strichbreite wird bei jedem Zoom neu berechnet.
// Alles liegt in einer eigenen Ebene mit gemeinsamer Transparenz, damit Überlappungen nicht dunkler werden.
import { el, toast, plain } from "./dom.js";
import { bubatzPlaces } from "../api/overpass.js";
import { BUBATZ_CATS, BUFFER_M, classifyBubatz, elementShape, bufferWeightPx, pedestrianBanActive, bubatzQuery } from "../planner/bubatz.js";

const MIN_ZOOM = 14;
const PANE = "bubatzZones";
const STREET_M = 12; // Fußgängerzone als Straße: ca. Straßenbreite

export function makeBubatzLayer(map) {
  const pane = map.createPane(PANE);
  pane.style.zIndex = 390; // unter Routen und Markern
  pane.style.opacity = "0.33";
  pane.style.pointerEvents = "none";
  const renderer = L.svg({ pane: PANE });
  const layer = L.layerGroup(); // Zonen (gepuffert) + Grenzen + Fußgängerzonen
  const buffered = []; // Pfade, deren Strichbreite vom Zoom abhängt: { path, meters }
  let timer, lastKey = null, legend = null;

  const Legend = L.Control.extend({
    onAdd() {
      const ped = pedestrianBanActive();
      return el("div", { class: "legend small legend-stack", style: { maxWidth: "240px" } },
        el("div", {}, el("strong", {}, "🌿 Bubatzkarte")),
        ...Object.values(BUBATZ_CATS).map((c) => el("div", {}, el("i", { style: { background: c.color } }), c.label)),
        el("div", { class: "muted", style: { marginTop: "4px" } },
          `Fläche: bis ${BUFFER_M} m um die Grundstücksgrenze (dünne Linie). Eingänge sind in OSM selten eingetragen – die Zonen sind daher eher großzügig.`),
        el("div", { class: "muted" }, `Fußgängerzonen: Verbot ${ped ? "gilt gerade (7–20 Uhr)" : "gerade nicht (20–7 Uhr)"}. Ohne Gewähr.`));
    },
  });

  const widthFor = (meters) => bufferWeightPx(map.getCenter().lat, map.getZoom(), meters / 2);
  const restyle = () => { for (const b of buffered) b.path.setStyle({ weight: widthFor(b.meters) }); };

  function addZone(shape, c, label) {
    const common = { renderer, pane: PANE, color: c.color, fillColor: c.color, opacity: 1, fillOpacity: 1, lineJoin: "round", lineCap: "round", interactive: false };
    if (shape.shape === "point") {
      L.circle(shape.center, { ...common, radius: BUFFER_M, weight: 0 }).addTo(layer);
      L.circleMarker(shape.center, { radius: 3, color: c.color, weight: 2, fillOpacity: 1 }).bindTooltip(label).addTo(layer);
      return;
    }
    if (shape.shape === "area") {
      const path = L.polygon(shape.rings, { ...common, weight: widthFor(2 * BUFFER_M) }).addTo(layer);
      buffered.push({ path, meters: 2 * BUFFER_M });
      // Gelände selbst: dünne Linie, darüber der Tooltip
      L.polygon(shape.rings, { color: c.color, weight: 1.5, dashArray: "4 3", fillOpacity: 0 }).bindTooltip(label, { sticky: true }).addTo(layer);
    }
    for (const line of shape.lines || shape.extraLines || []) {
      const path = L.polyline(line, { ...common, fill: false, weight: widthFor(2 * BUFFER_M) }).addTo(layer);
      buffered.push({ path, meters: 2 * BUFFER_M });
      L.polyline(line, { color: c.color, weight: 1.5, dashArray: "4 3" }).bindTooltip(label, { sticky: true }).addTo(layer);
    }
  }

  function addPedestrian(shape, tags) {
    const c = BUBATZ_CATS.pedestrian;
    const active = pedestrianBanActive();
    const label = `Fußgängerzone${tags.name ? `: ${plain(tags.name)}` : ""} – Konsum 7–20 Uhr verboten${active ? " (gilt gerade)" : ""}`;
    const style = { color: c.color, fillColor: c.color, opacity: active ? 0.7 : 0.3, fillOpacity: active ? 0.35 : 0.15 };
    if (shape.shape === "area" && (tags.area === "yes" || tags["area:highway"])) {
      L.polygon(shape.rings, { ...style, weight: 1 }).bindTooltip(label, { sticky: true }).addTo(layer);
      return;
    }
    for (const line of shape.lines || shape.rings || []) {
      const path = L.polyline(line, { ...style, weight: widthFor(STREET_M), lineCap: "round", lineJoin: "round" }).bindTooltip(label, { sticky: true }).addTo(layer);
      buffered.push({ path, meters: STREET_M });
    }
  }

  async function load() {
    if (!map.hasLayer(layer)) return;
    if (map.getZoom() < MIN_ZOOM) { layer.clearLayers(); buffered.length = 0; lastKey = null; return; }
    const b = map.getBounds().pad(0.15);
    const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()].map((v) => v.toFixed(4)).join(",");
    if (bbox === lastKey) return;
    lastKey = bbox;
    try {
      const elements = await bubatzPlaces(bbox, bubatzQuery);
      layer.clearLayers();
      buffered.length = 0;
      // Fußgängerzonen zuerst (unten), dann Zonen nach Kategorie
      const order = ["pedestrian", "sport", "playground", "kids", "school"];
      const items = elements.map((e) => ({ e, cat: classifyBubatz(e.tags || {}), shape: elementShape(e) })).filter((x) => x.cat && x.shape);
      items.sort((a, b) => order.indexOf(a.cat) - order.indexOf(b.cat));
      for (const { e, cat, shape } of items) {
        const t = e.tags || {};
        if (cat === "pedestrian") { addPedestrian(shape, t); continue; }
        const c = BUBATZ_CATS[cat];
        addZone(shape, c, `${c.label}${t.name ? `: ${plain(t.name)}` : ""} – Konsumverbot bis ${BUFFER_M} m`);
      }
    } catch (e) {
      lastKey = null;
      toast(`Bubatzkarte: ${e.message}`);
    }
  }

  const schedule = () => { clearTimeout(timer); timer = setTimeout(load, 500); };
  map.on("moveend", schedule);
  map.on("zoom", () => { if (map.hasLayer(layer)) restyle(); });
  map.on("overlayadd", (e) => {
    if (e.layer !== layer) return;
    legend = new Legend({ position: "bottomleft" }).addTo(map);
    if (map.getZoom() < MIN_ZOOM) toast(`Bubatzkarte: zum Anzeigen bis Zoom ${MIN_ZOOM} heranzoomen.`);
    load();
  });
  map.on("overlayremove", (e) => {
    if (e.layer !== layer) return;
    legend?.remove(); legend = null;
    layer.clearLayers(); buffered.length = 0; lastKey = null;
  });
  return layer;
}
