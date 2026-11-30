import test from "node:test";
import assert from "node:assert/strict";

// Eigene Daten im Format von tools/build_poi.py; fetch wird nachgebildet. Overpass darf NICHT gefragt werden.
const files = {
  "data/poi/index.json": { zoom: 12, layers: ["places", "free", "areas", "infra", "lines"], tiles: ["2173/1371"], generated: "2026-11-30T03:00Z", count: 3 },
  "data/poi/12/2173/1371.json": [
    ["way/1", 50.975, 11.04, { bridge: "yes", highway: "tertiary", name: "Überführung", _overMotorway: "1", _motorwayRef: "A 71" }],
    ["node/2", 50.976, 11.041, { power: "generator", "generator:source": "wind" }],
    ["relation/3", 50.974, 11.039, { leisure: "park", name: "Großer Park" }, [50.97, 11.03, 50.978, 11.048]],
  ],
  "data/lines/index.json": { zoom: 10, tiles: ["543/342"] },
  "data/lines/10/543/342.json": [
    ["way/10", { highway: "motorway", maxspeed: "none", ref: "A 71" }, [50.96, 11.03, 50.99, 11.05]],
    ["way/11", { railway: "rail", maxspeed: "300" }, [50.96, 11.04, 50.99, 11.04]],
    ["way/12", { power: "line", voltage: "380000" }, [50.96, 11.045, 50.99, 11.045]],
    ["way/10", { highway: "motorway", maxspeed: "none", ref: "A 71" }, [50.96, 11.03, 50.99, 11.05]], // doppelt (zweite Kachel)
  ],
};
const asked = [];
globalThis.fetch = async (url) => {
  asked.push(String(url));
  if (/overpass|nominatim/.test(url)) throw new Error(`Overpass/Nominatim gefragt: ${url}`);
  const body = files[String(url)];
  return { ok: Boolean(body), status: body ? 200 : 404, json: async () => body };
};
globalThis.navigator ??= { onLine: true };

test("YouTuber und Parks kommen aus den eigenen Daten, ohne Overpass", async () => {
  const { infraPlaces, freePlaces } = await import("../js/api/overpass.js");
  const { classifyInfra } = await import("../js/planner/infra.js");
  const center = { lat: 50.975, lon: 11.04 };
  const bbox = "50.95,11.0,51.0,11.08";
  const r = await infraPlaces(center, bbox, { withLines: true });
  assert.equal(r.points.length, 3);
  const bridge = r.points.find((p) => p.id === "way/1");
  assert.equal(classifyInfra(bridge.tags).kind, "Brücke über die Autobahn A 71");
  assert.deepEqual(r.speed.map((l) => l.id).sort(), ["way/10", "way/11"]); // ohne Doppelte
  assert.deepEqual(r.lines.map((l) => l.id), ["way/12"]);
  assert.deepEqual(r.speed[0].coords[0], [50.96, 11.03]);
  // Enger Ausschnitt, in dem kein Eckpunkt der Linien liegt – sie laufen trotzdem hindurch
  const narrow = await infraPlaces(center, "50.97,11.0,50.98,11.08", { withLines: true });
  assert.deepEqual(narrow.speed.map((l) => l.id).sort(), ["way/10", "way/11"]);
  const noLines = await infraPlaces(center, bbox, { withLines: false });
  assert.equal(noLines.lines.length, 0);

  const parks = await freePlaces(center, bbox);
  const park = parks.find((p) => p.id === "relation/3");
  assert.ok(park && park.bounds.maxlat === 50.978);
  assert.ok(!asked.some((u) => /overpass/.test(u)));
});
