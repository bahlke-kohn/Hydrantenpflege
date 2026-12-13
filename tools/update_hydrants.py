#!/usr/bin/env python3
"""
Lädt alle Hydranten (emergency=fire_hydrant) in Deutschland aus OpenStreetMap
und speichert sie gekachelt unter data/hydrants/ für die Web-App.

Aufruf (im Ordner Hydrantenpflege):
    python tools/update_hydrants.py

Nur Python-Standardbibliothek. Bereits geladene Kacheln werden in
tools/.cache/ zwischengespeichert; ein abgebrochener Lauf setzt dort fort.
Mit --fresh wird der Zwischenspeicher verworfen, mit --offline wird nur aus dem
Zwischenspeicher gebaut (ohne neue Abfragen).

Daten © OpenStreetMap-Mitwirkende, verfügbar unter der ODbL.
"""

import json
import math
import os
import shutil
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data", "hydrants")
CACHE = os.path.join(ROOT, "tools", ".cache")

ENDPOINTS = [
    "https://z.overpass-api.de/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
]
GERMANY_AREA = 3600051477          # Relation 51477 (Deutschland) als Overpass-Area
BBOX = (47, 5, 56, 16)             # s, w, n, e – grob um Deutschland
QUERY_STEP = 1.0                   # Abfragekacheln (Grad)
TILE = 0.25                        # Ausgabekacheln (Grad), muss zu js/hydrantdb.js passen

# Behaltene OSM-Tags mit Kurzschlüssel (spart Platz; die App liest die Zuordnung aus index.json)
KEYS = {
    "ref": "r", "fire_hydrant:ref": "fr", "ref:hydrant": "rh", "name": "n",
    "fire_hydrant:type": "t", "fire_hydrant:diameter": "d", "diameter": "dm",
    "fire_hydrant:position": "p", "location": "l", "couplings": "c", "couplings:type": "ct",
    "fire_hydrant:pressure": "pr", "pressure": "ps", "water_source": "w", "operator": "o",
    "description": "ds", "note": "no",
    "addr:street": "as", "addr:housenumber": "ah", "addr:postcode": "ap", "addr:city": "ac",
}
# häufige Werte als Kürzel
VALUES = {
    "t": {"underground": "U", "pillar": "P", "wall": "W", "pipe": "I", "pond": "O"},
    "p": {"lane": "L", "sidewalk": "S", "green": "G", "parking_lot": "K"},
}


def query(s, w, n, e):
    q = (f'[out:json][timeout:300];area(id:{GERMANY_AREA})->.de;'
         f'node["emergency"="fire_hydrant"](area.de)({s},{w},{n},{e});out body;')
    body = urllib.parse.urlencode({"data": q}).encode()
    wait = 20
    for attempt in range(12):
        ep = ENDPOINTS[attempt % len(ENDPOINTS)]
        try:
            req = urllib.request.Request(ep, data=body, headers={"User-Agent": "Hydrantenpflege-Datenexport/1.0"})
            with urllib.request.urlopen(req, timeout=360) as r:
                text = r.read().decode("utf-8")
            data = json.loads(text)
            remark = data.get("remark", "")
            if "runtime error" in remark or "timed out" in remark:
                raise RuntimeError(remark)
            return data
        except Exception as ex:  # noqa: BLE001
            print(f"    {ep.split('/')[2]}: {str(ex)[:120]} – neuer Versuch in {wait}s", flush=True)
            time.sleep(wait)
            wait = min(wait * 2, 300)
    raise RuntimeError(f"Kachel {s},{w} konnte nicht geladen werden")


def main():
    if "--fresh" in sys.argv and os.path.isdir(CACHE):
        shutil.rmtree(CACHE)
    os.makedirs(CACHE, exist_ok=True)
    s0, w0, n0, e0 = BBOX
    cells = [(la, lo) for la in range(s0, n0) for lo in range(w0, e0)]
    tiles = {}
    stamps = []
    seen = set()
    for i, (la, lo) in enumerate(cells, 1):
        path = os.path.join(CACHE, f"{la}_{lo}.json")
        if not os.path.exists(path) and "--offline" in sys.argv:
            continue  # nur Zwischenspeicher verwenden (Test)
        if os.path.exists(path):
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        else:
            print(f"[{i}/{len(cells)}] lade {la}..{la + 1} N, {lo}..{lo + 1} O", flush=True)
            data = query(la, lo, la + QUERY_STEP, lo + QUERY_STEP)
            with open(path, "w", encoding="utf-8") as f:
                json.dump(data, f)
            time.sleep(3)
        stamps.append(data.get("osm3s", {}).get("timestamp_osm_base", ""))
        for el in data.get("elements", []):
            if el.get("type") != "node" or el["id"] in seen:
                continue
            seen.add(el["id"])
            tags = {}
            for k, v in (el.get("tags") or {}).items():
                if k in KEYS:
                    sk = KEYS[k]
                    tags[sk] = VALUES.get(sk, {}).get(v, v)
            row = [el["id"], round(el["lat"], 5), round(el["lon"], 5)]
            if tags:
                row.append(tags)
            key = f"{math.floor(el['lat'] / TILE)}_{math.floor(el['lon'] / TILE)}"
            tiles.setdefault(key, []).append(row)

    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(os.path.join(OUT, "t"))
    for key, rows in tiles.items():
        rows.sort(key=lambda r: r[0])
        with open(os.path.join(OUT, "t", key + ".json"), "w", encoding="utf-8") as f:
            json.dump(rows, f, ensure_ascii=False, separators=(",", ":"))
    stamps = sorted(s for s in stamps if s)
    index = {
        "version": 2,
        "synced": stamps[0] if stamps else datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "region": "Deutschland",
        "tileSize": TILE,
        "total": len(seen),
        "tiles": {k: len(v) for k, v in sorted(tiles.items())},
        "keys": {v: k for k, v in KEYS.items()},
        "values": {sk: {c: v for v, c in m.items()} for sk, m in VALUES.items()},
        "license": "Daten © OpenStreetMap-Mitwirkende, ODbL 1.0",
    }
    with open(os.path.join(OUT, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, separators=(",", ":"))
    print(f"Fertig: {len(seen)} Hydranten in {len(tiles)} Kacheln, OSM-Stand {index['synced']}")


if __name__ == "__main__":
    main()
