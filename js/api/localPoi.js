// Eigene, vorab erzeugte Ortsdaten (tools/build_poi.py, wöchentlich per GitHub Action).
// Schnell, ohne Server-Abhängigkeit, offline-fähig. Fehlen die Daten (z. B. lokal ohne
// Pipeline), liefert alles hier null und die App fragt Overpass.
import { distanceKm, tileFor, boundsAround } from "../lib/geo.js";

const BASE = "data/poi";
let indexPromise = null;
const tileCache = new Map(); // "x/y" → Promise<Array>

export function loadIndex() {
  indexPromise ||= fetch(`${BASE}/index.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((i) => (i?.tiles ? { ...i, tiles: new Set(i.tiles) } : null))
    .catch(() => null);
  return indexPromise;
}

/** Kachel-Schlüssel („x/y“), die ein Rechteck [süd, west, nord, ost] abdecken. */
export function tilesForBounds([s, w, n, e], z) {
  const a = tileFor(n, w, z), b = tileFor(s, e, z);
  const out = [];
  for (let x = a.x; x <= b.x; x++) for (let y = a.y; y <= b.y; y++) out.push(`${x}/${y}`);
  return out;
}

function loadTile(key, z) {
  if (!tileCache.has(key)) {
    tileCache.set(key, fetch(`${BASE}/${z}/${key}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => {
      tileCache.delete(key); // bei Netzfehler später nochmal versuchen
      return [];
    }));
  }
  return tileCache.get(key);
}

/**
 * Orte im Umkreis (radiusM) oder Rechteck (bounds) – im selben Format wie die Overpass-Funktionen.
 * @returns {Promise<Array|null>} null = keine lokalen Daten vorhanden
 */
export async function localElements(center, { radiusM = 1500, bounds = null } = {}) {
  const index = await loadIndex();
  if (!index) return null;
  const bb = bounds || boundsAround(center, radiusM);
  const all = tilesForBounds(bb, index.zoom);
  if (all.length > 64) throw new Error("Ausschnitt zu groß – bitte näher heranzoomen.");
  const keys = all.filter((k) => index.tiles.has(k));
  // Keine einzige Kachel vorhanden: vermutlich außerhalb der Daten (z. B. Ausland) → Overpass fragen
  if (!keys.length) return null;
  const lists = await Promise.all(keys.map((k) => loadTile(k, index.zoom)));
  const [s, w, n, e] = bb;
  const out = [];
  for (const list of lists) {
    for (const [id, lat, lon, tags, bb] of list) {
      if (lat < s || lat > n || lon < w || lon > e) continue;
      const dist = distanceKm(center, { lat, lon });
      if (!bounds && dist * 1000 > radiusM) continue;
      // Flächen (Parks) haben optional ihr Rechteck dabei – im Overpass-Format „bounds“
      const box = bb ? { minlat: bb[0], minlon: bb[1], maxlat: bb[2], maxlon: bb[3] } : undefined;
      out.push({ id, lat, lon, tags, dist, bounds: box });
    }
  }
  return out.sort((a, b) => a.dist - b.dist);
}

/** Enthalten die eigenen Daten diese Ebene? (ältere Datenstände haben z. B. noch keine „infra“) */
export async function hasLayer(name) {
  const i = await loadIndex();
  return Boolean(i?.layers?.includes(name));
}

// ---- Linien (Autobahnen, Bahn mit Tempo, Stromleitungen, stillgelegte Strecken) ----
const LBASE = "data/lines";
let lineIndexPromise = null;
const lineTileCache = new Map();

function loadLineIndex() {
  lineIndexPromise ||= fetch(`${LBASE}/index.json`)
    .then((r) => (r.ok ? r.json() : null))
    .then((i) => (i?.tiles ? { ...i, tiles: new Set(i.tiles) } : null))
    .catch(() => null);
  return lineIndexPromise;
}

function loadLineTile(key, z) {
  if (!lineTileCache.has(key)) {
    lineTileCache.set(key, fetch(`${LBASE}/${z}/${key}.json`).then((r) => (r.ok ? r.json() : [])).catch(() => {
      lineTileCache.delete(key);
      return [];
    }));
  }
  return lineTileCache.get(key);
}

/** [lat, lon, lat, lon, …] → [[lat, lon], …] */
export const unflatten = (f) => { const out = []; for (let i = 0; i < f.length; i += 2) out.push([f[i], f[i + 1]]); return out; };

/**
 * Linien, die das Rechteck [süd, west, nord, ost] berühren – im Format von splitInfra ({ id, tags, coords }).
 * @returns {Promise<Array|null>} null = keine eigenen Liniendaten
 */
export async function localLines(bounds) {
  const index = await loadLineIndex();
  if (!index) return null;
  const keys = tilesForBounds(bounds, index.zoom);
  if (keys.length > 64) throw new Error("Ausschnitt zu groß – bitte näher heranzoomen.");
  const present = keys.filter((k) => index.tiles.has(k));
  if (!present.length) return keys.length ? [] : null;
  const lists = await Promise.all(present.map((k) => loadLineTile(k, index.zoom)));
  const [s, w, n, e] = bounds;
  const seen = new Set(), out = [];
  for (const list of lists) {
    for (const [id, tags, flat] of list) {
      if (seen.has(id)) continue; // lange Linien liegen in mehreren Kacheln
      // Rechteck der Linie mit dem Ausschnitt vergleichen – nicht nur die Eckpunkte: eine gerade,
      // vereinfachte Autobahn kann quer durchs Bild laufen, ohne dass ein Punkt darin liegt.
      let la0 = 90, la1 = -90, lo0 = 180, lo1 = -180;
      for (let i = 0; i < flat.length; i += 2) {
        if (flat[i] < la0) la0 = flat[i];
        if (flat[i] > la1) la1 = flat[i];
        if (flat[i + 1] < lo0) lo0 = flat[i + 1];
        if (flat[i + 1] > lo1) lo1 = flat[i + 1];
      }
      if (la1 < s || la0 > n || lo1 < w || lo0 > e) continue;
      seen.add(id);
      out.push({ id, tags, coords: unflatten(flat) });
    }
  }
  return out;
}

export async function dataInfo() {
  const i = await loadIndex();
  return i ? { generated: i.generated, count: i.count } : null;
}
