// Stadtgrenze zu einem Punkt (Nominatim, OpenStreetMap). Liefert Name, Rechteck und vereinfachten Umriss.
// Nominatim erlaubt höchstens eine Anfrage pro Sekunde: Ergebnisse werden pro Sitzung gemerkt.
import { getJSON } from "./http.js";
import { load, save } from "../lib/store.js";

const BASE = "https://nominatim.openstreetmap.org";
const memo = new Map();

/**
 * @returns {Promise<{name:string, bounds:[number,number,number,number], outline:Array<Array<[number,number]>>} | null>}
 *   bounds = [süd, west, nord, ost], outline = Ringe als [lat, lon]-Listen
 */
const STORE = "cityCache";
const MAX_AGE = 30 * 864e5; // Stadtgrenzen ändern sich selten: 30 Tage merken

export function cityAt(lat, lon) {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  if (!memo.has(key)) {
    const cached = load(STORE, {})[key];
    if (cached && Date.now() - cached.t < MAX_AGE) { memo.set(key, Promise.resolve(cached.city)); return memo.get(key); }
    const url = `${BASE}/reverse?lat=${lat}&lon=${lon}&zoom=10&format=jsonv2&polygon_geojson=1&polygon_threshold=0.002&accept-language=de`;
    const p = getJSON(url, { timeout: 20000 }).then(parseCity).then((city) => {
      // Nur die letzten 20 Orte behalten (Umrisse sind einige KB groß)
      const all = load(STORE, {});
      all[key] = { t: Date.now(), city };
      const keys = Object.keys(all).sort((a, b) => all[b].t - all[a].t);
      for (const k of keys.slice(20)) delete all[k];
      save(STORE, all);
      return city;
    }).catch((e) => { memo.delete(key); throw e; });
    memo.set(key, p);
  }
  return memo.get(key);
}

export function parseCity(res) {
  if (!res?.boundingbox || res.osm_type !== "relation") return null; // nur echte Gemeindegrenzen
  const [s, n, w, e] = res.boundingbox.map(Number);
  const g = res.geojson || {};
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  const outline = polys.flatMap((poly) => poly.map((ring) => ring.map(([lo, la]) => [la, lo])));
  return { name: res.name || res.address?.city || "Stadt", bounds: [s, w, n, e], outline };
}
