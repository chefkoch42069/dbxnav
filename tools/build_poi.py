#!/usr/bin/env python3
"""
Baut die Orts- und Liniendaten der App aus einem OpenStreetMap-Auszug.

    python3 tools/build_poi.py gefiltert.osm.pbf _site/data/poi [_site/data/lines]

Ergebnis:
    poi/index.json              Datenstand, Kachel-Zoom, Liste vorhandener Kacheln, enthaltene Ebenen
    poi/12/<x>/<y>.json         Orte je Kachel (Zoom 12 ≈ 6 × 6 km): [osm-id, lat, lon, {tags}, (bbox)]
    lines/index.json            wie oben für Linien
    lines/10/<x>/<y>.json       Linien je Kachel (Zoom 10 ≈ 25 km): [osm-id, {tags}, [lat, lon, lat, lon, …]]

Wege und Multipolygone werden auf ihren Mittelpunkt reduziert (+ umgebendes Rechteck für Flächengrößen).
„Brücke über eine Autobahn“ wird hier vorab berechnet (Schnitt der Brücke mit Autobahn-Abschnitten).
Welche Orte und Tags hineinkommen, steht unten – passend zu js/planner/*.
"""
import datetime
import json
import math
import os
import sys

import osmium

ZOOM = 12
LINE_ZOOM = 10
LAYERS = ["places", "free", "areas", "infra", "lines"]  # die App prüft das, bevor sie Overpass weglässt

AMENITY = {
    "drinking_water", "water_point", "toilets", "shower", "device_charging_station", "food_sharing",
    "give_box", "shelter", "social_facility", "library", "fast_food", "canteen",
    "locker", "lockers", "luggage_locker", "pharmacy", "atm",
}
SHOP = {"supermarket", "bakery", "convenience", "kiosk"}
TOURISM = {"hotel", "hostel", "guest_house", "motel", "apartment", "camp_site", "alpine_hut", "chalet", "wilderness_hut"}

# Homeless-Modus: Parks & kostenlose Orte (wie freePlacesQuery in js/api/overpass.js)
FREE_LEISURE_NAMED = {"park", "garden", "nature_reserve"}
FREE_LEISURE = {"fitness_station", "swimming_area"}
FREE_TOURISM = {"viewpoint", "attraction", "museum"}
FREE_HISTORIC_NAMED = {"castle", "ruins", "city_gate", "monument", "palace", "fort"}

# Nur diese Tags werden gespeichert (hält die Dateien klein).
KEEP_TAGS = {
    "name", "brand", "operator", "amenity", "shop", "tourism", "access", "fee", "charge",
    "opening_hours", "internet_access", "internet_access:fee", "power_supply",
    "social_facility", "social_facility:for", "drinking_water", "seasonal", "shelter_type",
    "stars", "price", "price:room", "price:bed", "website", "contact:website", "phone", "contact:phone",
    "addr:street", "addr:housenumber", "addr:city", "library", "vending", "wheelchair",
    "leisure", "historic", "natural", "garden:type", "building",
    # YouTuber-Modus
    "power", "plant:source", "plant:output:electricity", "generator:source", "generator:output:electricity", "voltage",
    "man_made", "bridge", "bridge:name", "bridge:structure", "tunnel", "tunnel:name", "waterway", "lock",
    "tower:type", "railway", "height", "start_date", "wikipedia", "description", "abandoned", "military",
    "abandoned:railway", "disused:railway", "highway", "ref", "_overMotorway", "_motorwayRef",
}
LINE_TAGS = {"highway", "railway", "power", "maxspeed", "maxspeed:conditional", "ref", "name", "voltage", "operator", "service", "usage"}


def wanted_free(tags):
    named = "name" in tags
    leisure, amenity = tags.get("leisure"), tags.get("amenity")
    if leisure in FREE_LEISURE or amenity == "public_bookcase" or tags.get("shop") == "mall":
        return True
    if tags.get("tourism") in FREE_TOURISM:
        return True
    if named and (leisure in FREE_LEISURE_NAMED or tags.get("historic") in FREE_HISTORIC_NAMED or tags.get("natural") == "beach"):
        return True
    return amenity == "place_of_worship" and tags.get("building") in ("cathedral", "church") and "wikipedia" in tags


def wanted_infra(tags):
    """Bauwerke für den YouTuber-Modus (wie infraQuery in js/api/overpass.js, Brücken siehe unten)."""
    named = "name" in tags
    if tags.get("power") in ("plant", "substation"):
        return True
    if tags.get("power") == "generator" and tags.get("generator:source") == "wind":
        return True
    if tags.get("waterway") in ("dam", "weir", "lock_gate") or (tags.get("lock") == "yes" and named):
        return True
    if tags.get("man_made") in ("water_tower", "water_works", "wastewater_plant", "tower"):
        return True
    if tags.get("railway") in ("signal_box", "turntable", "traverser", "roundhouse"):
        return True
    if tags.get("abandoned:railway") == "station" or tags.get("disused:railway") == "station":
        return True
    if tags.get("military") == "bunker" or tags.get("building") == "bunker":
        return True
    if named and (tags.get("abandoned") == "yes" or tags.get("building") == "ruins"):
        return True
    if "tunnel:name" in tags or (tags.get("tunnel") == "yes" and tags.get("railway") and named):
        return True
    return False


def bridge_kept(tags):
    """Brücken, die ohne „über Autobahn“-Prüfung behalten werden."""
    b = tags.get("bridge")
    if tags.get("man_made") == "bridge":
        return "name" in tags
    if not b or b == "no":
        return False
    return (b == "viaduct" or "bridge:name" in tags or "height" in tags
            or (tags.get("railway") and "name" in tags)
            or (tags.get("highway") == "motorway" and "name" in tags))


def wanted(tags):
    if wanted_free(tags) or wanted_infra(tags):
        return True
    if tags.get("amenity") in AMENITY or tags.get("shop") in SHOP or tags.get("tourism") in TOURISM:
        return True
    if "social_facility" in tags or tags.get("power_supply") == "yes":
        return True
    return tags.get("internet_access:fee") == "no" and tags.get("internet_access") in ("wlan", "yes", "wifi", "public")


def line_kind(tags):
    if tags.get("highway") == "motorway":
        return "motorway"
    r = tags.get("railway")
    if r in ("rail", "light_rail") and "maxspeed" in tags and "service" not in tags:
        return "rail"
    if r in ("abandoned", "disused"):
        return "abandoned"
    if tags.get("power") == "line":
        return "power"
    return None


def tile_of(lat, lon, z=ZOOM):
    n = 2 ** z
    x = int((lon + 180) / 360 * n)
    lat_r = math.radians(lat)
    y = int((1 - math.log(math.tan(lat_r) + 1 / math.cos(lat_r)) / math.pi) / 2 * n)
    return x, y


def simplify(pts, tol=0.00004):
    """Douglas-Peucker (iterativ) in Grad – ca. 4 m Toleranz, für die Kartenanzeige ausreichend."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (ay, ax), (by, bx) = pts[a], pts[b]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy) or 1e-12
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            py, px = pts[i]
            d = abs(dy * px - dx * py + bx * ay - by * ax) / norm
            if d > best:
                best, idx = d, i
        if best > tol and idx > 0:
            keep[idx] = True
            stack.append((a, idx))
            stack.append((idx, b))
    return [p for p, k in zip(pts, keep) if k]


def _orient(a, b, c):
    v = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])
    return 0 if abs(v) < 1e-14 else (1 if v > 0 else -1)


def segments_cross(p1, p2, q1, q2):
    """Schneiden sich die Strecken p1–p2 und q1–q2 (Punkte als (lat, lon))?"""
    o1, o2, o3, o4 = _orient(p1, p2, q1), _orient(p1, p2, q2), _orient(q1, q2, p1), _orient(q1, q2, p2)
    if o1 != o2 and o3 != o4:
        return True

    def on(a, b, c):  # c auf a–b (kollinear)
        return min(a[0], b[0]) - 1e-12 <= c[0] <= max(a[0], b[0]) + 1e-12 and min(a[1], b[1]) - 1e-12 <= c[1] <= max(a[1], b[1]) + 1e-12
    return (o1 == 0 and on(p1, p2, q1)) or (o2 == 0 and on(p1, p2, q2)) or (o3 == 0 and on(q1, q2, p1)) or (o4 == 0 and on(q1, q2, p2))


class SegmentGrid:
    """Rasterindex für Autobahn-Abschnitte (Zellgröße in Grad)."""

    def __init__(self, cell=0.01):
        self.cell = cell
        self.cells = {}

    def _cells(self, a, b):
        c = self.cell
        for y in range(math.floor(min(a[0], b[0]) / c), math.floor(max(a[0], b[0]) / c) + 1):
            for x in range(math.floor(min(a[1], b[1]) / c), math.floor(max(a[1], b[1]) / c) + 1):
                yield (y, x)

    def add_line(self, pts, ref):
        for a, b in zip(pts, pts[1:]):
            for k in self._cells(a, b):
                self.cells.setdefault(k, []).append((a, b, ref))

    def crossing(self, pts):
        """Ref der ersten Autobahn, die die Linie kreuzt, sonst None."""
        for a, b in zip(pts, pts[1:]):
            for k in self._cells(a, b):
                for q1, q2, ref in self.cells.get(k, ()):
                    if segments_cross(a, b, q1, q2):
                        return ref
        return None


class Collector(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.tiles = {}
        self.count = 0
        self.lines = {}  # Linien-Kachel → Liste
        self.line_count = 0
        self.motorways = SegmentGrid()
        self.bridge_candidates = []  # (id, tags, pts) – Straßen-/Bahnbrücken, ggf. über einer Autobahn

    def add(self, oid, lat, lon, tags, bounds=None):
        slim = {k: v for k, v in tags.items() if k in KEEP_TAGS}
        item = [oid, round(lat, 5), round(lon, 5), slim]
        if bounds and wanted_free(tags):
            item.append([round(v, 5) for v in bounds])  # [süd, west, nord, ost] → Parkgröße in der App
        self.tiles.setdefault(tile_of(lat, lon), []).append(item)
        self.count += 1

    def add_line(self, oid, tags, pts):
        pts = simplify(pts)
        if len(pts) < 2:
            return
        flat = [round(v, 5) for p in pts for v in p]
        slim = {k: v for k, v in tags.items() if k in LINE_TAGS}
        tiles = set()
        for lat, lon in pts:
            tiles.add(tile_of(lat, lon, LINE_ZOOM))
        # Kacheln, die ein langes Segment nur überquert, ebenfalls eintragen
        for (la1, lo1), (la2, lo2) in zip(pts, pts[1:]):
            steps = int(max(abs(la2 - la1), abs(lo2 - lo1)) / 0.1)
            for s in range(1, steps):
                f = s / steps
                tiles.add(tile_of(la1 + (la2 - la1) * f, lo1 + (lo2 - lo1) * f, LINE_ZOOM))
        for t in tiles:
            self.lines.setdefault(t, []).append([oid, slim, flat])
        self.line_count += 1

    def node(self, n):
        if not n.tags:
            return
        tags = {t.k: t.v for t in n.tags}
        if wanted(tags) and n.location.valid():
            self.add(f"node/{n.id}", n.location.lat, n.location.lon, tags)

    def way(self, w):
        tags = {t.k: t.v for t in w.tags}
        if not tags:
            return
        kind = line_kind(tags)
        bridge = tags.get("bridge") not in (None, "no") and (tags.get("highway") or tags.get("railway"))
        point = wanted(tags) or bridge_kept(tags)
        if not (kind or bridge or point):
            return
        pts = [(nd.location.lat, nd.location.lon) for nd in w.nodes if nd.location.valid()]
        if not pts:
            return
        oid = f"way/{w.id}"
        if kind:
            self.add_line(oid, tags, pts)
            if kind == "motorway":
                self.motorways.add_line(pts, tags.get("ref") or "")  # "" = Autobahn ohne Nummer, zählt trotzdem
        lats, lons = [p[0] for p in pts], [p[1] for p in pts]
        bounds = (min(lats), min(lons), max(lats), max(lons))
        center = ((bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2)
        if bridge and tags.get("highway") != "motorway":
            # Erst nach dem Durchlauf entscheidbar (Autobahnen müssen alle bekannt sein)
            self.bridge_candidates.append((oid, tags, pts, center, point))
        elif point:
            self.add(oid, center[0], center[1], tags, bounds)

    def area(self, a):
        # Geschlossene Wege kommen schon über way(); hier nur Multipolygon-Relationen
        if a.from_way():
            return
        tags = {t.k: t.v for t in a.tags}
        if not wanted(tags):
            return
        lats, lons = [], []
        for ring in a.outer_rings():
            for nd in ring:
                if nd.location.valid():
                    lats.append(nd.location.lat)
                    lons.append(nd.location.lon)
        if not lats:
            return
        bounds = (min(lats), min(lons), max(lats), max(lons))
        self.add(f"relation/{a.orig_id()}", (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2, tags, bounds)

    def finish_bridges(self):
        over = 0
        for oid, tags, pts, center, keep in self.bridge_candidates:
            ref = self.motorways.crossing(pts)
            crosses = ref is not None
            if crosses:
                over += 1
                tags = {**tags, "_overMotorway": "1"}
                if ref:  # Autobahnnummer, z. B. „A 9“
                    tags["_motorwayRef"] = ref
            if crosses or keep:
                self.add(oid, center[0], center[1], tags)
        return over


def write_tiles(out, zoom, tiles, count, src, extra=None):
    os.makedirs(out, exist_ok=True)
    for (x, y), items in tiles.items():
        d = os.path.join(out, str(zoom), str(x))
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, f"{y}.json"), "w", encoding="utf-8") as f:
            json.dump(items, f, ensure_ascii=False, separators=(",", ":"))
    index = {
        "generated": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"),
        "source": os.environ.get("POI_SOURCE", os.path.basename(src)),
        "license": "© OpenStreetMap-Mitwirkende, ODbL",
        "zoom": zoom,
        "count": count,
        "layers": LAYERS,
        "tiles": sorted(f"{x}/{y}" for x, y in tiles),
        **(extra or {}),
    }
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, separators=(",", ":"))


def main(src, out, lines_out=None):
    lines_out = lines_out or os.path.join(os.path.dirname(os.path.abspath(out)), "lines")
    c = Collector()
    c.apply_file(src, locations=True)
    over = c.finish_bridges()
    write_tiles(out, ZOOM, c.tiles, c.count, src)
    write_tiles(lines_out, LINE_ZOOM, c.lines, c.line_count, src)
    print(f"{c.count} Orte in {len(c.tiles)} Kacheln → {out}")
    print(f"{c.line_count} Linien in {len(c.lines)} Kacheln → {lines_out}")
    print(f"{over} Brücken über Autobahnen")


if __name__ == "__main__":
    if len(sys.argv) not in (3, 4):
        sys.exit(__doc__)
    main(*sys.argv[1:])
