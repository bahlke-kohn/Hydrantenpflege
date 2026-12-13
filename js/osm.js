// Zugriff auf Nominatim (Suche/Adressen) und Overpass (Hydranten)

import { getConfig } from './config.js';
import { geometryBBox, pointInGeometry } from './geo.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

/** Gemeinde/Stadt suchen, liefert Treffer mit Umriss */
export async function searchPlace(query) {
  const base = getConfig().nominatim;
  const url = `${base}/search?format=jsonv2&polygon_geojson=1&polygon_threshold=0.0002&addressdetails=1&limit=8&accept-language=de&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Suche fehlgeschlagen (${res.status})`);
  const data = await res.json();
  return data.map((d) => ({
    name: d.name || d.display_name.split(',')[0],
    displayName: d.display_name,
    type: d.addresstype || d.type,
    osmType: d.osm_type,
    osmId: d.osm_id,
    lat: +d.lat,
    lon: +d.lon,
    bbox: d.boundingbox ? { s: +d.boundingbox[0], n: +d.boundingbox[1], w: +d.boundingbox[2], e: +d.boundingbox[3] } : null,
    geojson: d.geojson && /Polygon/.test(d.geojson.type) ? d.geojson : null,
  }));
}

/** Freie Adresssuche (z. B. für Startpunkt) */
export async function geocodeAddress(query) {
  const base = getConfig().nominatim;
  const url = `${base}/search?format=jsonv2&limit=1&accept-language=de&q=${encodeURIComponent(query)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Adresssuche fehlgeschlagen (${res.status})`);
  const d = (await res.json())[0];
  return d ? { lat: +d.lat, lon: +d.lon, name: d.display_name } : null;
}

/** Adresse zu Koordinate */
export async function reverseGeocode(lat, lon) {
  const base = getConfig().nominatim;
  const url = `${base}/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=de&lat=${lat}&lon=${lon}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Adressabfrage fehlgeschlagen (${res.status})`);
  const d = await res.json();
  return formatAddress(d.address || {});
}

export function formatAddress(a) {
  const street = a.road || a.pedestrian || a.footway || a.path || a.residential || a.square || a.place || '';
  const line1 = [street, a.house_number].filter(Boolean).join(' ');
  const city = a.village || a.town || a.city || a.hamlet || a.suburb || a.municipality || '';
  const line2 = [a.postcode, city].filter(Boolean).join(' ');
  return [line1, line2].filter(Boolean).join(', ');
}

/** Overpass-Abfrage: probiert nacheinander mehrere Server */
async function overpass(query) {
  const cfg = getConfig();
  const endpoints = [cfg.overpass, ...OVERPASS_MIRRORS].filter((v, i, a) => v && a.indexOf(v) === i);
  const errors = [];
  for (const ep of endpoints) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 60000);
    try {
      const res = await fetch(ep, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal: ctl.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new Error('HTTP ' + res.status);
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('ungültige Antwort'); }
      if (data.error) throw new Error(data.error);
      if (!Array.isArray(data.elements)) throw new Error('keine Daten');
      if (data.remark && /error|runtime/i.test(data.remark) && !data.elements.length) throw new Error(data.remark);
      return data;
    } catch (e) {
      errors.push(`${new URL(ep).host}: ${e.name === 'AbortError' ? 'Zeitüberschreitung' : e.message}`);
      console.warn('Overpass-Server fehlgeschlagen', ep, e);
    } finally {
      clearTimeout(timer);
    }
    await sleep(300);
  }
  throw new Error('Kein Overpass-Server erreichbar (' + errors.join('; ') + ')');
}

const TYPE_DE = {
  pillar: 'Überflurhydrant',
  underground: 'Unterflurhydrant',
  wall: 'Wandhydrant',
  pipe: 'Saugrohr/Steigleitung',
  pond: 'Löschteich',
};
const POS_DE = {
  lane: 'Fahrbahn',
  sidewalk: 'Gehweg',
  green: 'Grünfläche',
  parking_lot: 'Parkplatz',
};

/** Hydranten-Tags in Beschreibung übersetzen */
export function describeTags(t) {
  const parts = [];
  const type = t['fire_hydrant:type'];
  if (type) parts.push(TYPE_DE[type] || type);
  const dn = t['fire_hydrant:diameter'] || t.diameter;
  if (dn) parts.push('DN ' + dn);
  const pos = t['fire_hydrant:position'] || t.location;
  if (pos) parts.push('Lage: ' + (POS_DE[pos] || pos));
  if (t.couplings) parts.push(t.couplings + ' Kupplung(en)' + (t['couplings:type'] ? ' ' + t['couplings:type'] : ''));
  if (t['fire_hydrant:pressure'] || t.pressure) parts.push('Druck: ' + (t['fire_hydrant:pressure'] || t.pressure));
  if (t.water_source) parts.push('Wasser: ' + t.water_source);
  if (t.operator) parts.push('Betreiber: ' + t.operator);
  if (t.description) parts.push(t.description);
  if (t.note) parts.push(t.note);
  return parts.join(', ');
}

function addressFromTags(t) {
  const line1 = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(' ');
  const line2 = [t['addr:postcode'], t['addr:city']].filter(Boolean).join(' ');
  return [line1, line2].filter(Boolean).join(', ');
}

/** Alle Hydranten (Knoten) im Gebiet laden */
export async function fetchHydrants(area) {
  const bb = geometryBBox(area);
  const q = `[out:json][timeout:120];
(
  node["emergency"="fire_hydrant"](${bb.s},${bb.w},${bb.n},${bb.e});
);
out body;`;
  const data = await overpass(q);
  return data.elements
    .filter((el) => el.type === 'node' && pointInGeometry(el.lat, el.lon, area))
    .map((el) => osmHydrant(el.id, el.lat, el.lon, el.tags));
}

/** OSM-Knoten -> Hydrant der App */
export function osmHydrant(id, lat, lon, tags) {
  const t = tags || {};
  return {
    id: 'osm-' + id,
    lat,
    lon,
    ref: t.ref || t['fire_hydrant:ref'] || t['ref:hydrant'] || t.name || '',
    address: addressFromTags(t),
    description: describeTags(t),
    source: 'osm',
    excluded: false,
    tags: t,
  };
}
