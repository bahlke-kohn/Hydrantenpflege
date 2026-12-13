// Geometrie-Hilfsfunktionen (WGS84)

const R = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;

/** Luftlinie in Metern */
export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Punkt-in-Ring (Ray casting), ring = [[lon,lat],...] */
function inRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat)) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygonCoords(lon, lat, poly) {
  if (!poly.length || !inRing(lon, lat, poly[0])) return false;
  for (let k = 1; k < poly.length; k++) if (inRing(lon, lat, poly[k])) return false;
  return true;
}

/** Liegt der Punkt in einer GeoJSON-Geometrie (Polygon/MultiPolygon)? */
export function pointInGeometry(lat, lon, geom) {
  if (!geom) return true;
  if (geom.type === 'Polygon') return inPolygonCoords(lon, lat, geom.coordinates);
  if (geom.type === 'MultiPolygon') return geom.coordinates.some((p) => inPolygonCoords(lon, lat, p));
  if (geom.type === 'Feature') return pointInGeometry(lat, lon, geom.geometry);
  if (geom.type === 'FeatureCollection') return geom.features.some((f) => pointInGeometry(lat, lon, f.geometry));
  if (geom.type === 'GeometryCollection') return geom.geometries.some((g) => pointInGeometry(lat, lon, g));
  return false;
}

/** Bounding box {s,w,n,e} einer Geometrie */
export function geometryBBox(geom) {
  let s = 90, w = 180, n = -90, e = -180;
  const visit = (c) => {
    if (typeof c[0] === 'number') {
      w = Math.min(w, c[0]); e = Math.max(e, c[0]);
      s = Math.min(s, c[1]); n = Math.max(n, c[1]);
    } else c.forEach(visit);
  };
  const walk = (g) => {
    if (!g) return;
    if (g.type === 'Feature') return walk(g.geometry);
    if (g.type === 'FeatureCollection') return g.features.forEach((f) => walk(f.geometry));
    if (g.type === 'GeometryCollection') return g.geometries.forEach(walk);
    visit(g.coordinates);
  };
  walk(geom);
  return { s, w, n, e };
}

/** Fläche in km² (grobe sphärische Näherung) */
export function geometryAreaKm2(geom) {
  const ringArea = (ring) => {
    let a = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const p1 = ring[i], p2 = ring[i + 1];
      a += rad(p2[0] - p1[0]) * (2 + Math.sin(rad(p1[1])) + Math.sin(rad(p2[1])));
    }
    return Math.abs((a * R * R) / 2);
  };
  const polyArea = (p) => ringArea(p[0]) - p.slice(1).reduce((s, r) => s + ringArea(r), 0);
  if (!geom) return 0;
  if (geom.type === 'Polygon') return polyArea(geom.coordinates) / 1e6;
  if (geom.type === 'MultiPolygon') return geom.coordinates.reduce((s, p) => s + polyArea(p), 0) / 1e6;
  return 0;
}

export function fmtDistance(m) {
  if (m == null || isNaN(m)) return '–';
  return m >= 1000 ? (m / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(m) + ' m';
}

export function fmtDuration(sec) {
  if (sec == null || isNaN(sec)) return '–';
  const min = Math.round(sec / 60);
  if (min < 60) return min + ' min';
  return Math.floor(min / 60) + ' h ' + String(min % 60).padStart(2, '0') + ' min';
}
