#!/usr/bin/env python3
"""Test der Daten-Pipeline: osmium-Filter + build_poi.py mit tests/fixtures/mini.osm.
Aufruf: python3 tests/build_poi_test.py  (braucht osmium-tool und pip-Paket osmium)"""
import json, os, subprocess, sys, tempfile

here = os.path.dirname(os.path.abspath(__file__))
root = os.path.dirname(here)
tmp = tempfile.mkdtemp()
expr = os.path.join(tmp, "expr.txt")
with open(os.path.join(root, "tools", "filter-tags.txt")) as f, open(expr, "w") as g:
    g.write("\n".join(l for l in f.read().splitlines() if l.strip() and not l.startswith("#")))
filtered = os.path.join(tmp, "filtered.osm.pbf")
subprocess.run(["osmium", "tags-filter", os.path.join(here, "fixtures", "mini.osm"), f"--expressions={expr}", "-o", filtered, "--overwrite"], check=True)
subprocess.run([sys.executable, os.path.join(root, "tools", "build_poi.py"), filtered, os.path.join(tmp, "poi"), os.path.join(tmp, "lines")], check=True)

def load_all(d):
    idx = json.load(open(os.path.join(d, "index.json")))
    items = []
    for t in idx["tiles"]:
        items += json.load(open(os.path.join(d, str(idx["zoom"]), f"{t}.json")))
    return idx, items

pidx, points = load_all(os.path.join(tmp, "poi"))
lidx, lines = load_all(os.path.join(tmp, "lines"))
by_id = {p[0]: p for p in points}
fails = []
def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond: fails.append(msg)

check("infra" in pidx["layers"] and "areas" in pidx["layers"], "Index nennt die Ebenen infra und areas")
check("way/101" in by_id and by_id["way/101"][3].get("_overMotorway") == "1", "Brücke über der Autobahn erkannt")
check(by_id.get("way/101", [0, 0, 0, {}])[3].get("_motorwayRef") == "A 9", "Autobahnnummer an der Brücke")
check("way/102" not in by_id, "Brücke daneben nicht aufgenommen")
check("way/103" in by_id, "hohe Brücke aufgenommen")
check("relation/900" in by_id and len(by_id["relation/900"]) == 5, "Park-Multipolygon mit Rechteck")
check(abs(by_id["relation/900"][1] - 50.055) < 1e-6 if "relation/900" in by_id else False, "Mittelpunkt des Parks")
check("node/30" in by_id, "Windrad aufgenommen")
check("node/31" not in by_id and "node/32" not in by_id, "Solaranlage und Bank nicht aufgenommen")
ids = {l[0] for l in lines}
check({"way/100", "way/110", "way/112", "way/113"} <= ids, "Linien: Autobahn, Bahn mit Tempo, Leitung, stillgelegt")
check("way/111" not in ids, "Nebengleis (service) nicht als Tempo-Linie")
rail = next(l for l in lines if l[0] == "way/110")
check(rail[1].get("maxspeed") == "300" and len(rail[2]) == 4, "Bahnlinie mit Tempo und flachen Koordinaten")
check(len([l for l in lines if l[0] == "way/110"]) >= 2, "lange Linie liegt in mehreren Kacheln")
sys.exit(1 if fails else 0)
