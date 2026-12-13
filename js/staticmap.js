// Statische Kartenbilder (für Laufzettel) aus OSM-Kacheln + Routen + nummerierten Punkten

import { getConfig } from './config.js';
import { offsetRuns, offsetPoints } from './lineoffset.js';

const TILE = 256;
const lon2x = (lon, z) => ((lon + 180) / 360) * TILE * 2 ** z;
const lat2y = (lat, z) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z;
};

const tileCache = new Map();
function loadTile(url) {
  if (tileCache.has(url)) return tileCache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
  tileCache.set(url, p);
  return p;
}

function tileUrl(tpl, z, x, y) {
  const sub = 'abc'[(x + y) % 3];
  return tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{s}', sub);
}

/**
 * Rendert eine Karte.
 * opts: { width, height (CSS-Pixel), scale (Pixeldichte), lines:[{coords:[[lat,lon]], color, width}],
 *         markers:[{lat,lon,label,color,shape:'circle'|'square'}], padding }
 * Rückgabe: { dataUrl, widthPx, heightPx }
 */
export async function renderStaticMap(opts) {
  const W = opts.width || 900, H = opts.height || 620, scale = opts.scale || 2, pad = opts.padding ?? 40;
  const pts = [];
  (opts.lines || []).forEach((l) => l.coords.forEach((c) => pts.push(c)));
  (opts.markers || []).forEach((m) => pts.push([m.lat, m.lon]));
  if (!pts.length) pts.push([51.16, 10.45]);
  let s = 90, n = -90, w = 180, e = -180;
  pts.forEach(([la, lo]) => { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); });

  // größte Zoomstufe, bei der alles passt
  let z = 18;
  for (; z > 2; z--) {
    const dx = lon2x(e, z) - lon2x(w, z), dy = lat2y(s, z) - lat2y(n, z);
    if (dx <= W - 2 * pad && dy <= H - 2 * pad) break;
  }
  const cx = (lon2x(w, z) + lon2x(e, z)) / 2, cy = (lat2y(n, z) + lat2y(s, z)) / 2;
  const ox = cx - W / 2, oy = cy - H / 2; // Weltpixel der linken oberen Ecke
  const px = (lat, lon) => [lon2x(lon, z) - ox, lat2y(lat, z) - oy];

  const canvas = document.createElement('canvas');
  canvas.width = W * scale; canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#eef0f2'; ctx.fillRect(0, 0, W, H);

  // Kacheln
  const tpl = getConfig().tiles;
  const max = 2 ** z;
  const tx0 = Math.floor(ox / TILE), ty0 = Math.floor(oy / TILE);
  const tx1 = Math.floor((ox + W) / TILE), ty1 = Math.floor((oy + H) / TILE);
  const jobs = [];
  for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) {
    if (ty < 0 || ty >= max) continue;
    const wx = ((tx % max) + max) % max;
    jobs.push(loadTile(tileUrl(tpl, z, wx, ty)).then((img) => ({ img, tx, ty })));
  }
  const tiles = await Promise.all(jobs);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  let tainted = false;
  for (const { img, tx, ty } of tiles) {
    if (img) ctx.drawImage(img, tx * TILE - ox, ty * TILE - oy, TILE, TILE);
  }
  // leicht aufhellen, damit Route und Nummern hervorstechen
  ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(0, 0, W, H);

  // Linien – überlagernde Abschnitte nebeneinander versetzt
  const lines = opts.lines || [];
  const runs = offsetRuns(lines.map((l) => l.coords));
  const paths = lines.map((l, li) => runs[li].map((r) => {
    const spacing = opts.offsetSpacing ?? (l.width || 4) + 1;
    return offsetPoints(r.coords.map(([la, lo]) => { const [x, y] = px(la, lo); return { x, y }; }), r.slot * spacing);
  }));
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  const strokeAll = (style, extra) => lines.forEach((l, li) => paths[li].forEach((p) => {
    ctx.beginPath();
    p.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.strokeStyle = style || l.color || '#c8102e'; ctx.lineWidth = (l.width || 4) + extra; ctx.stroke();
  }));
  strokeAll('rgba(255,255,255,0.9)', 3);
  strokeAll(null, 0);

  // Marker
  const markers = opts.markers || [];
  const r = markers.length > 120 ? 6 : markers.length > 60 ? 8 : 10;
  for (const m of markers) {
    const [x, y] = px(m.lat, m.lon);
    const label = m.label != null ? String(m.label) : '';
    const rr = m.radius || (label.length > 2 ? r + 2 : r);
    ctx.beginPath();
    if (m.shape === 'square') ctx.rect(x - rr, y - rr, rr * 2, rr * 2);
    else ctx.arc(x, y, rr, 0, Math.PI * 2);
    ctx.fillStyle = m.color || '#c8102e'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke();
    if (label && rr >= 6) {
      ctx.fillStyle = '#fff';
      ctx.font = `bold ${Math.round(rr * (label.length > 2 ? 0.85 : 1.1))}px Arial, Helvetica, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label, x, y + 0.5);
    }
  }

  // Maßstab + Attribution
  const mPerPx = (40075016.686 * Math.cos(((n + s) / 2) * Math.PI / 180)) / (TILE * 2 ** z);
  const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].find((v) => v / mPerPx > 70) || 50000;
  const bw = nice / mPerPx;
  ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(8, H - 26, bw + 50, 18);
  ctx.fillStyle = '#222'; ctx.fillRect(12, H - 14, bw, 3);
  ctx.font = '11px Arial'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(nice >= 1000 ? nice / 1000 + ' km' : nice + ' m', 16 + bw, H - 13);
  const attr = '© OpenStreetMap-Mitwirkende';
  ctx.font = '10px Arial'; const tw = ctx.measureText(attr).width;
  ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillRect(W - tw - 10, H - 16, tw + 10, 16);
  ctx.fillStyle = '#333'; ctx.textAlign = 'right'; ctx.fillText(attr, W - 5, H - 8);

  let dataUrl;
  try { dataUrl = canvas.toDataURL('image/jpeg', 0.86); }
  catch { tainted = true; }
  if (tainted) throw new Error('Kartenbild konnte nicht erstellt werden (Kachelserver erlaubt keinen Zugriff).');
  return { dataUrl, widthPx: canvas.width, heightPx: canvas.height, width: W, height: H };
}

export function dataUrlToBytes(dataUrl) {
  const b64 = dataUrl.split(',')[1];
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
