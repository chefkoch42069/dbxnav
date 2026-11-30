// Bubatzkarte: Zonen, in denen öffentlicher Cannabis-Konsum verboten ist (Konsumcannabisgesetz § 5).
// Verboten u. a. in Sichtweite von Schulen, Kinder- und Jugendeinrichtungen, öffentlich zugänglichen
// Kinderspielplätzen und Sportstätten – Sichtweite gilt bis 100 m um den Eingangsbereich als gegeben;
// in Fußgängerzonen zwischen 7 und 20 Uhr. Angaben ohne Gewähr – Kommunen können strenger sein.
//
// Genauigkeit: Eingänge sind in OSM fast nie eingetragen. Die Zone wird deshalb als 100-m-Puffer um die
// Grundstücksgrenze gezeichnet (Minkowski-Summe mit einem 100-m-Kreis). Das ist eher großzügig, aber
// auf der sicheren Seite – und viel genauer als ein Kreis um das ganze Gelände.

export const BUFFER_M = 100;

export const BUBATZ_CATS = {
  school: { label: "Schule", color: "#c62828" },
  kids: { label: "Kita / Kinder- & Jugendeinrichtung", color: "#ad1457" },
  playground: { label: "Spielplatz", color: "#ef6c00" },
  sport: { label: "Öffentliche Sportstätte", color: "#6a1b9a" },
  pedestrian: { label: "Fußgängerzone (7–20 Uhr)", color: "#1565c0" },
};

const NOT_PUBLIC = /^(private|no|customers|members|permit)$/;

export function classifyBubatz(t) {
  if (NOT_PUBLIC.test(t.access || "")) return null;
  if (t.amenity === "school") return "school";
  if (/^(kindergarten|childcare|youth_centre)$/.test(t.amenity || "")) return "kids";
  if (t.amenity === "community_centre" && /youth/.test(t.community_centre || "")) return "kids";
  if (t.amenity === "social_facility" && /child|juvenile|youth/.test(t["social_facility:for"] || "")) return "kids";
  if (t.leisure === "playground") return "playground";
  if (/^(sports_centre|stadium|pitch|sports_hall|track)$/.test(t.leisure || "")) return "sport";
  if (t.highway === "pedestrian" || (t.area === "yes" && t["area:highway"] === "pedestrian")) return "pedestrian";
  return null;
}

/** Meter pro Bildschirmpixel (Web-Mercator) bei Breitengrad und Zoomstufe. */
export function metersPerPixel(lat, zoom) {
  return (40075016.686 * Math.cos((lat * Math.PI) / 180)) / 2 ** (zoom + 8);
}

/** Strichbreite in Pixeln, damit ein Strich auf der Grenze genau `m` Meter nach außen reicht. */
export function bufferWeightPx(lat, zoom, m = BUFFER_M) {
  return Math.max(1, (2 * m) / metersPerPixel(lat, zoom));
}

const samePt = (a, b) => Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;

/**
 * Teilstücke einer Multipolygon-Grenze (Wege der Relation) zu geschlossenen Ringen zusammensetzen.
 * @param parts Array von Punktlisten [[lat, lon], …]
 * @returns { rings: geschlossene Ringe, open: übrig gebliebene offene Stücke }
 */
export function stitchRings(parts) {
  const pool = parts.filter((p) => p.length >= 2).map((p) => [...p]);
  const rings = [], open = [];
  while (pool.length) {
    let ring = pool.shift();
    let grown = true;
    while (!samePt(ring[0], ring[ring.length - 1]) && grown) {
      grown = false;
      for (let i = 0; i < pool.length; i++) {
        const p = pool[i], end = ring[ring.length - 1], start = ring[0];
        if (samePt(end, p[0])) ring = ring.concat(p.slice(1));
        else if (samePt(end, p[p.length - 1])) ring = ring.concat([...p].reverse().slice(1));
        else if (samePt(start, p[p.length - 1])) ring = p.concat(ring.slice(1));
        else if (samePt(start, p[0])) ring = [...p].reverse().concat(ring.slice(1));
        else continue;
        pool.splice(i, 1);
        grown = true;
        break;
      }
    }
    (samePt(ring[0], ring[ring.length - 1]) && ring.length >= 4 ? rings : open).push(ring);
  }
  return { rings, open };
}

/**
 * Overpass-Element (out geom) → Form für die Karte.
 * @returns {{shape:"point", center} | {shape:"area", rings} | {shape:"line", lines} | null}
 */
export function elementShape(e) {
  if (e.type === "node") return e.lat != null ? { shape: "point", center: [e.lat, e.lon] } : null;
  if (e.type === "way" && e.geometry?.length) {
    const pts = e.geometry.map((p) => [p.lat, p.lon]);
    return pts.length >= 4 && samePt(pts[0], pts[pts.length - 1]) ? { shape: "area", rings: [pts] } : { shape: "line", lines: [pts] };
  }
  if (e.type === "relation" && e.members?.length) {
    const parts = e.members.filter((m) => m.type === "way" && m.geometry?.length).map((m) => m.geometry.map((p) => [p.lat, p.lon]));
    const { rings, open } = stitchRings(parts);
    if (rings.length) return { shape: "area", rings, extraLines: open };
    if (open.length) return { shape: "line", lines: open };
  }
  return null;
}

/** Gilt das Verbot in Fußgängerzonen gerade? (7–20 Uhr, deutsche Zeit) */
export function pedestrianBanActive(date = new Date()) {
  const h = +new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Berlin" }).formatToParts(date).find((x) => x.type === "hour").value;
  return h >= 7 && h < 20;
}

export function bubatzQuery(bbox) {
  return `[out:json][timeout:30][bbox:${bbox}];
(
  nwr["amenity"~"^(school|kindergarten|childcare|youth_centre)$"];
  nwr["amenity"="community_centre"]["community_centre"~"youth"];
  nwr["amenity"="social_facility"]["social_facility:for"~"child|juvenile|youth"];
  nwr["leisure"="playground"];
  nwr["leisure"~"^(sports_centre|stadium|pitch|sports_hall|track)$"]["access"!~"^(private|no|customers|members|permit)$"];
  way["highway"="pedestrian"];
  nwr["area:highway"="pedestrian"];
);
out tags geom;`;
}
