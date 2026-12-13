// Mitgelieferte Hydrantenliste (Deutschland, aus OpenStreetMap, gekachelt unter data/hydrants/)
// Erzeugt mit tools/update_hydrants.py

import { geometryBBox, pointInGeometry } from './geo.js';
import { osmHydrant } from './osm.js';

const BASE = './data/hydrants/';
// Gebiet, für das die Liste vollständig ist (Deutschland, grob)
const COVER = { s: 47.2, w: 5.8, n: 55.1, e: 15.1 };

let indexPromise = null;

/** Index der Liste (Stand, Anzahl, Kacheln) oder null, wenn keine Liste vorhanden ist */
export function loadIndex() {
  if (!indexPromise) {
    indexPromise = fetch(BASE + 'index.json', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  }
  return indexPromise;
}

/** Liegt das Gebiet vollständig im Bereich der Liste? */
export async function covers(area) {
  const idx = await loadIndex();
  if (!idx) return false;
  const bb = geometryBBox(area);
  return bb.s >= COVER.s && bb.n <= COVER.n && bb.w >= COVER.w && bb.e <= COVER.e;
}

function tileKeys(idx, area) {
  const bb = geometryBBox(area);
  const T = idx.tileSize;
  const keys = [];
  for (let y = Math.floor(bb.s / T); y <= Math.floor(bb.n / T); y++) {
    for (let x = Math.floor(bb.w / T); x <= Math.floor(bb.e / T); x++) {
      const k = `${y}_${x}`;
      if (idx.tiles[k]) keys.push(k);
    }
  }
  return keys;
}

/** Ungefähre Anzahl Hydranten in den betroffenen Kacheln (für Warnungen bei Riesengebieten) */
export async function estimateCount(area) {
  const idx = await loadIndex();
  return idx ? tileKeys(idx, area).reduce((s, k) => s + idx.tiles[k], 0) : 0;
}

/** Kurzschlüssel/-werte der Liste in normale OSM-Tags zurückübersetzen */
function decodeTags(idx, short) {
  const tags = {};
  if (!short) return tags;
  for (const [k, v] of Object.entries(short)) {
    tags[idx.keys?.[k] || k] = idx.values?.[k]?.[v] ?? v;
  }
  return tags;
}

/** Hydranten im Gebiet aus der Liste laden */
export async function hydrantsFromList(area, onProgress) {
  const idx = await loadIndex();
  if (!idx) throw new Error('Keine Hydrantenliste vorhanden');
  const keys = tileKeys(idx, area);
  const out = [];
  let done = 0;
  const queue = [...keys];
  const worker = async () => {
    while (queue.length) {
      const k = queue.shift();
      const res = await fetch(`${BASE}t/${k}.json?s=${encodeURIComponent(idx.synced)}`);
      if (!res.ok) throw new Error(`Kachel ${k} nicht ladbar (${res.status})`);
      for (const [id, lat, lon, short] of await res.json()) {
        if (pointInGeometry(lat, lon, area)) out.push(osmHydrant(id, lat, lon, decodeTags(idx, short)));
      }
      onProgress?.(++done / keys.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, keys.length) }, worker));
  return out;
}

/** "13.12.2026, 18:51 Uhr" */
export function fmtSync(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return 'unbekannt';
  return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ', ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr';
}
