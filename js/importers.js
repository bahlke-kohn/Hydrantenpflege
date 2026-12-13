// Import eigener Hydranten: CSV/TXT, GeoJSON, GPX, KML

let counter = 0;
const newId = () => 'imp-' + Date.now().toString(36) + '-' + (counter++).toString(36);

const norm = (s) => String(s || '').trim().toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');

const LAT_KEYS = ['lat', 'latitude', 'breite', 'breitengrad', 'y', 'nb'];
const LON_KEYS = ['lon', 'lng', 'long', 'longitude', 'laenge', 'laengengrad', 'x', 'el'];
const REF_KEYS = ['nummer', 'nr', 'ref', 'hydrantennummer', 'hydrantnummer', 'hydrantnr', 'hydrant', 'kennung', 'name', 'id', 'bezeichnung'];
const ADDR_KEYS = ['adresse', 'address', 'anschrift', 'strasse', 'street', 'standort', 'ort'];
const DESC_KEYS = ['beschreibung', 'description', 'desc', 'bemerkung', 'bemerkungen', 'notiz', 'note', 'info', 'typ', 'art'];

function pick(obj, keys) {
  const map = {};
  for (const k of Object.keys(obj)) map[norm(k)] = obj[k];
  for (const k of keys) if (map[k] != null && map[k] !== '') return map[k];
  return '';
}

const num = (v) => {
  if (typeof v === 'number') return v;
  const n = parseFloat(String(v).trim().replace(',', '.'));
  return isNaN(n) ? NaN : n;
};

function make(lat, lon, ref = '', address = '', description = '') {
  lat = num(lat); lon = num(lon);
  if (!isFinite(lat) || !isFinite(lon)) return null;
  // vertauschte Koordinaten (Mitteleuropa) automatisch korrigieren
  if (Math.abs(lat) <= 90 && Math.abs(lon) > 90) [lat, lon] = [lon, lat];
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { id: newId(), lat, lon, ref: String(ref || '').trim(), address: String(address || '').trim(), description: String(description || '').trim(), source: 'import', excluded: false };
}

/* ---------- CSV ---------- */
function splitCsvLine(line, delim) {
  const out = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function detectDelimiter(lines) {
  const cands = [';', '\t', ','];
  let best = ',', bestScore = -1;
  for (const d of cands) {
    const counts = lines.slice(0, 10).map((l) => splitCsvLine(l, d).length);
    const min = Math.min(...counts);
    if (min > 1 && min > bestScore) { best = d; bestScore = min; }
  }
  // "53.76,9.84" mit Komma als Trenner und Punkt als Dezimalzeichen ist Standardfall
  return best;
}

export function parseCsv(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  const delim = detectDelimiter(lines);
  const first = splitCsvLine(lines[0], delim);
  const hasHeader = first.some((c) => isNaN(num(c)) && c !== '');
  const result = [];
  if (hasHeader) {
    const header = first;
    for (const line of lines.slice(1)) {
      const cells = splitCsvLine(line, delim);
      const obj = {};
      header.forEach((h, i) => (obj[h] = cells[i]));
      // kombinierte Koordinatenspalte "lat,lon"
      let lat = pick(obj, LAT_KEYS), lon = pick(obj, LON_KEYS);
      if (lat === '' || lon === '') {
        const coord = pick(obj, ['koordinaten', 'coordinates', 'coords', 'position', 'latlon']);
        const m = String(coord).match(/(-?\d+[.,]\d+)\s*[,; ]\s*(-?\d+[.,]\d+)/);
        if (m) { lat = m[1]; lon = m[2]; }
      }
      const h = make(lat, lon, pick(obj, REF_KEYS), pick(obj, ADDR_KEYS), pick(obj, DESC_KEYS));
      if (h) result.push(h);
    }
  } else {
    // ohne Kopfzeile: lat, lon, nummer, adresse, beschreibung
    for (const line of lines) {
      const c = splitCsvLine(line, delim);
      const h = make(c[0], c[1], c[2], c[3], c[4]);
      if (h) result.push(h);
    }
  }
  return result;
}

/* ---------- GeoJSON ---------- */
export function parseGeoJson(text) {
  const gj = JSON.parse(text);
  const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [];
  const out = [];
  for (const f of feats) {
    const g = f.geometry; const p = f.properties || {};
    if (!g) continue;
    const pts = g.type === 'Point' ? [g.coordinates] : g.type === 'MultiPoint' ? g.coordinates : [];
    for (const c of pts) {
      const h = make(c[1], c[0], pick(p, REF_KEYS), pick(p, ADDR_KEYS), pick(p, DESC_KEYS));
      if (h) out.push(h);
    }
  }
  // Fallback: einfache Listen [{lat,lon,...}] oder {locations:[{location:[lon,lat]}]}
  if (!out.length) {
    const arr = Array.isArray(gj) ? gj : Array.isArray(gj.locations) ? gj.locations : Array.isArray(gj.hydrants) ? gj.hydrants : [];
    for (const o of arr) {
      let h = null;
      if (Array.isArray(o.location)) h = make(o.location[1], o.location[0], pick(o, REF_KEYS), pick(o, ADDR_KEYS), pick(o, DESC_KEYS));
      else h = make(pick(o, LAT_KEYS), pick(o, LON_KEYS), pick(o, REF_KEYS), pick(o, ADDR_KEYS), pick(o, DESC_KEYS));
      if (h) out.push(h);
    }
  }
  return out;
}

/* ---------- GPX / KML ---------- */
const txt = (el, tag) => {
  const n = el.getElementsByTagName(tag)[0];
  return n ? n.textContent.trim() : '';
};

export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  return [...doc.getElementsByTagName('wpt')]
    .map((w) => make(w.getAttribute('lat'), w.getAttribute('lon'), txt(w, 'name'), '', txt(w, 'desc') || txt(w, 'cmt')))
    .filter(Boolean);
}

export function parseKml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const out = [];
  for (const pm of doc.getElementsByTagName('Placemark')) {
    const pt = pm.getElementsByTagName('Point')[0];
    if (!pt) continue;
    const c = txt(pt, 'coordinates').split(',');
    const desc = txt(pm, 'description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const h = make(c[1], c[0], txt(pm, 'name'), txt(pm, 'address'), desc);
    if (h) out.push(h);
  }
  return out;
}

/** Datei anhand der Endung/Inhalt einlesen */
export function parseHydrantFile(name, text) {
  const ext = name.toLowerCase().split('.').pop();
  const t = text.trim();
  if (ext === 'gpx' || t.includes('<gpx')) return parseGpx(text);
  if (ext === 'kml' || t.includes('<kml')) return parseKml(text);
  if (ext === 'geojson' || ext === 'json' || t.startsWith('{') || t.startsWith('[')) return parseGeoJson(text);
  return parseCsv(text);
}
