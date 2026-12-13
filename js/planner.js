// Gruppenbildung (ausgeglichenes k-Means) und Routenoptimierung (TSP mit 2-opt / Or-opt)

import { haversine } from './geo.js';
import { osrmBase } from './config.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SPEED = { foot: 1.25, bike: 4.0, car: 8.5 }; // m/s, für Schätzungen
const DETOUR = 1.35; // Umwegfaktor Luftlinie -> Straße

/* ---------------- Zufallsgenerator (reproduzierbar) ---------------- */
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------- Clustering ---------------- */

function project(points) {
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  return points.map((p) => [p.lon * kx, p.lat * ky]);
}

const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

function kmeansPP(xy, k, rand) {
  const centers = [xy[Math.floor(rand() * xy.length)]];
  const dist = xy.map((p) => d2(p, centers[0]));
  while (centers.length < k) {
    const sum = dist.reduce((a, b) => a + b, 0);
    let r = rand() * sum, idx = 0;
    for (; idx < xy.length - 1; idx++) { r -= dist[idx]; if (r <= 0) break; }
    centers.push(xy[idx]);
    for (let i = 0; i < xy.length; i++) dist[i] = Math.min(dist[i], d2(xy[i], xy[idx]));
  }
  return centers.map((c) => [...c]);
}

/** Zuordnung mit Kapazitätsgrenze (Regret-Heuristik) */
function assignBalanced(xy, centers, caps) {
  const n = xy.length, k = centers.length;
  const order = [];
  for (let i = 0; i < n; i++) {
    const ds = centers.map((c, j) => [d2(xy[i], c), j]).sort((a, b) => a[0] - b[0]);
    order.push({ i, ds, regret: (ds[1] ? ds[1][0] : 0) - ds[0][0] });
  }
  order.sort((a, b) => b.regret - a.regret);
  const load = new Array(k).fill(0);
  const assign = new Array(n);
  for (const o of order) {
    for (const [, j] of o.ds) {
      if (load[j] < caps[j]) { assign[o.i] = j; load[j]++; break; }
    }
  }
  return assign;
}

function assignNearest(xy, centers) {
  return xy.map((p) => {
    let best = 0, bd = Infinity;
    centers.forEach((c, j) => { const d = d2(p, c); if (d < bd) { bd = d; best = j; } });
    return best;
  });
}

function recompute(xy, assign, k, old) {
  const sum = Array.from({ length: k }, () => [0, 0, 0]);
  xy.forEach((p, i) => { const s = sum[assign[i]]; s[0] += p[0]; s[1] += p[1]; s[2]++; });
  return sum.map((s, j) => (s[2] ? [s[0] / s[2], s[1] / s[2]] : old[j]));
}

/** Gruppen unter Mindestgröße mit den nächstgelegenen Punkten größerer Gruppen auffüllen */
function fillUp(xy, assign, centers, min) {
  const k = centers.length;
  const size = new Array(k).fill(0); assign.forEach((g) => size[g]++);
  for (let g = 0; g < k; g++) {
    while (size[g] < min) {
      let best = -1, bd = Infinity;
      for (let i = 0; i < xy.length; i++) {
        if (size[assign[i]] <= min) continue;
        const d = d2(xy[i], centers[g]);
        if (d < bd) { bd = d; best = i; }
      }
      if (best < 0) break;
      size[assign[best]]--; assign[best] = g; size[g]++;
    }
  }
}

/** Ausgleich durch Tausch an Gruppengrenzen: verbessert Kompaktheit ohne Lastverschiebung */
function swapImprove(xy, assign, centers) {
  const n = xy.length;
  for (let pass = 0; pass < 3; pass++) {
    let improved = false;
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        const ga = assign[a], gb = assign[b];
        if (ga === gb) continue;
        const before = d2(xy[a], centers[ga]) + d2(xy[b], centers[gb]);
        const after = d2(xy[a], centers[gb]) + d2(xy[b], centers[ga]);
        if (after < before - 1e-6) { assign[a] = gb; assign[b] = ga; improved = true; }
      }
    }
    if (!improved) break;
  }
}

/**
 * Teilt Punkte in k Gruppen.
 * balance: 'count' = gleich viele Hydranten je Gruppe, 'compact' = möglichst kompakte Gebiete
 * Rückgabe: Array von Index-Arrays
 */
export function clusterPoints(points, k, balance = 'count') {
  const n = points.length;
  k = Math.max(1, Math.min(k, n));
  if (k === 1) return [points.map((_, i) => i)];
  const xy = project(points);
  const base = Math.floor(n / k), extra = n % k;
  const caps = new Array(k).fill(base + (extra ? 1 : 0));
  let best = null, bestCost = Infinity;
  const restarts = n > 3000 ? 3 : 8;
  for (let r = 0; r < restarts; r++) {
    const rand = rng(1234 + r * 7919);
    let centers = kmeansPP(xy, k, rand);
    let assign;
    for (let it = 0; it < 40; it++) {
      assign = balance === 'count' ? assignBalanced(xy, centers, caps) : assignNearest(xy, centers);
      const next = recompute(xy, assign, k, centers);
      const moved = next.reduce((s, c, j) => s + d2(c, centers[j]), 0);
      centers = next;
      if (moved < 1) break;
    }
    if (balance === 'count') {
      assign = assignBalanced(xy, centers, caps);
      fillUp(xy, assign, centers, base);
      if (n <= 1500) swapImprove(xy, assign, centers);
    }
    const cost = xy.reduce((s, p, i) => s + d2(p, centers[assign[i]]), 0);
    const sizes = new Array(k).fill(0); assign.forEach((g) => sizes[g]++);
    if (sizes.some((s) => s === 0)) continue;
    if (cost < bestCost) { bestCost = cost; best = assign.slice(); }
  }
  if (!best) best = points.map((_, i) => i % k);
  const groups = Array.from({ length: k }, () => []);
  best.forEach((g, i) => groups[g].push(i));
  return groups.filter((g) => g.length);
}

/* ---------------- Entfernungsmatrix ---------------- */

function estimateMatrix(points, mode) {
  const n = points.length, v = SPEED[mode] || SPEED.foot;
  const dist = [], dur = [];
  for (let i = 0; i < n; i++) {
    dist.push(new Float64Array(n)); dur.push(new Float64Array(n));
    for (let j = 0; j < n; j++) {
      const d = i === j ? 0 : haversine(points[i], points[j]) * DETOUR;
      dist[i][j] = d; dur[i][j] = d / v;
    }
  }
  return { dist, dur, estimated: true };
}

// Nach einer Drosselung (HTTP 429) den Routing-Server einige Minuten schonen
let blockedUntil = 0;
export const routingBlocked = () => Date.now() < blockedUntil;

async function fetchJson(url, ctl) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (ctl?.cancelled) throw new Error('Abgebrochen');
    if (routingBlocked()) throw new Error('Routing-Server drosselt Anfragen');
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 30000);
      const res = await fetch(url, { signal: ac.signal }).finally(() => clearTimeout(timer));
      if (res.status === 429) {
        blockedUntil = Date.now() + 5 * 60 * 1000;
        throw new Error('Routing-Server drosselt Anfragen');
      }
      const data = await res.json();
      if (data.code !== 'Ok') throw new Error(data.message || data.code);
      return data;
    } catch (e) {
      if (attempt === 1 || routingBlocked()) throw e;
      await sleep(800);
    }
  }
}

const coordStr = (pts) => pts.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');

/** Reisezeit-/Distanzmatrix über OSRM, Blöcke à 50×50; Ausweich auf Luftlinienschätzung */
export async function travelMatrix(points, mode, ctl) {
  const n = points.length;
  if (n <= 1) return estimateMatrix(points, mode);
  const est = estimateMatrix(points, mode);
  const base = osrmBase(mode);
  const B = n <= 100 ? n : 50;
  const blocks = Math.ceil(n / B);
  if (blocks * blocks > 81) return est; // zu groß für den öffentlichen Server
  try {
    for (let bi = 0; bi < blocks; bi++) {
      for (let bj = 0; bj < blocks; bj++) {
        const si = [...Array(Math.min(B, n - bi * B)).keys()].map((x) => x + bi * B);
        const dj = [...Array(Math.min(B, n - bj * B)).keys()].map((x) => x + bj * B);
        let idx, srcParam, dstParam;
        if (blocks === 1) { idx = si; srcParam = ''; dstParam = ''; }
        else if (bi === bj) { idx = si; srcParam = ''; dstParam = ''; }
        else {
          idx = [...si, ...dj];
          srcParam = '&sources=' + si.map((_, x) => x).join(';');
          dstParam = '&destinations=' + dj.map((_, x) => x + si.length).join(';');
        }
        const url = `${base}/table/v1/driving/${coordStr(idx.map((i) => points[i]))}?annotations=distance,duration${srcParam}${dstParam}`;
        const data = await fetchJson(url, ctl);
        const srcs = blocks === 1 || bi === bj ? si : si;
        const dsts = blocks === 1 || bi === bj ? si : dj;
        srcs.forEach((gi, a) => dsts.forEach((gj, b) => {
          const d = data.distances?.[a]?.[b], t = data.durations?.[a]?.[b];
          if (d != null && t != null) { est.dist[gi][gj] = d; est.dur[gi][gj] = t; }
          else { est.dist[gi][gj] *= 3; est.dur[gi][gj] *= 3; } // nicht routbar -> bestrafen
        }));
        if (blocks > 1) await sleep(250);
      }
    }
    est.estimated = false;
  } catch (e) {
    if (e.message === 'Abgebrochen') throw e;
    console.warn('OSRM-Matrix nicht verfügbar, nutze Schätzung', e);
    return estimateMatrix(points, mode);
  }
  return est;
}

/* ---------------- TSP ---------------- */

/**
 * Optimiert die Reihenfolge.
 * cost: n×n Matrix der Hydranten; startCost/endCost: optionale Arrays (Start -> i, i -> Ende)
 * Rückgabe: Indexreihenfolge
 */
export function solveTsp(cost, startCost = null, endCost = null, timeBudgetMs = 1500) {
  const n = cost.length;
  if (n <= 1) return n ? [0] : [];
  const S = n, E = n + 1; // virtuelle Knoten
  const C = (a, b) => {
    if (a === S) return b === E ? 0 : startCost ? startCost[b] : 0;
    if (b === E) return endCost ? endCost[a] : 0;
    if (a === E || b === S) return 0;
    return cost[a][b];
  };
  const pathCost = (p) => { let s = 0; for (let i = 0; i < p.length - 1; i++) s += C(p[i], p[i + 1]); return s; };

  // Konstruktion: nächster Nachbar, bei freiem Start mehrere Startknoten probieren
  const nn = (first) => {
    const used = new Uint8Array(n); const order = [];
    let cur = first;
    if (first !== S) { order.push(first); used[first] = 1; }
    while (order.length < n) {
      let best = -1, bd = Infinity;
      for (let j = 0; j < n; j++) if (!used[j]) { const d = C(cur, j); if (d < bd) { bd = d; best = j; } }
      used[best] = 1; order.push(best); cur = best;
    }
    return [S, ...order, E];
  };
  let path;
  if (startCost) path = nn(S);
  else {
    const cands = [...Array(n).keys()];
    const step = Math.max(1, Math.floor(n / 12));
    let bc = Infinity;
    for (let i = 0; i < n; i += step) {
      const p = nn(cands[i]); const c = pathCost(p);
      if (c < bc) { bc = c; path = p; }
    }
  }

  const t0 = performance.now();
  let improved = true;
  while (improved && performance.now() - t0 < timeBudgetMs) {
    improved = false;
    // 2-opt (asymmetrisch, inkrementelle Segmentkosten)
    for (let i = 1; i < path.length - 2; i++) {
      let fwd = 0, rev = 0;
      for (let j = i + 1; j < path.length - 1; j++) {
        fwd += C(path[j - 1], path[j]);
        rev += C(path[j], path[j - 1]);
        const delta = C(path[i - 1], path[j]) + C(path[i], path[j + 1]) - C(path[i - 1], path[i]) - C(path[j], path[j + 1]) + rev - fwd;
        if (delta < -1e-6) {
          const seg = path.slice(i, j + 1).reverse();
          path.splice(i, seg.length, ...seg);
          improved = true;
          fwd = 0; rev = 0;
          for (let k = i + 1; k <= j; k++) { fwd += C(path[k - 1], path[k]); rev += C(path[k], path[k - 1]); }
        }
      }
    }
    // Or-opt: Segmente der Länge 1–3 verschieben (auch umgedreht)
    for (let L = 1; L <= 3; L++) {
      for (let i = 1; i + L - 1 < path.length - 1; i++) {
        const segEnd = i + L - 1;
        const a = path[i - 1], f = path[i], l = path[segEnd], b = path[segEnd + 1];
        let inner = 0, innerRev = 0;
        for (let k = i; k < segEnd; k++) { inner += C(path[k], path[k + 1]); innerRev += C(path[k + 1], path[k]); }
        const removeGain = C(a, f) + inner + C(l, b) - C(a, b);
        let bestDelta = -1e-6, bestPos = -1, bestRev = false;
        for (let p = 0; p < path.length - 1; p++) {
          if (p >= i - 1 && p <= segEnd) continue;
          const x = path[p], y = path[p + 1];
          const ins = C(x, f) + inner + C(l, y) - C(x, y);
          const insR = C(x, l) + innerRev + C(f, y) - C(x, y);
          if (ins - removeGain < bestDelta) { bestDelta = ins - removeGain; bestPos = p; bestRev = false; }
          if (insR - removeGain < bestDelta) { bestDelta = insR - removeGain; bestPos = p; bestRev = true; }
        }
        if (bestPos >= 0) {
          const seg = path.splice(i, L);
          if (bestRev) seg.reverse();
          const pos = bestPos < i ? bestPos + 1 : bestPos + 1 - L;
          path.splice(pos, 0, ...seg);
          improved = true;
        }
      }
    }
  }
  return path.filter((x) => x !== S && x !== E);
}

/* ---------------- Routengeometrie ---------------- */

/** Straßengenaue Linie durch alle Wegpunkte; liefert {coords:[[lat,lon]], distance, duration, legs:[{distance,duration}]} */
export async function routeGeometry(waypoints, mode, ctl) {
  if (waypoints.length < 2) return { coords: waypoints.map((p) => [p.lat, p.lon]), distance: 0, duration: 0, legs: [], estimated: false };
  const base = osrmBase(mode);
  const CH = 90;
  const coords = []; const legs = [];
  let distance = 0, duration = 0;
  try {
    for (let s = 0; s < waypoints.length - 1; s += CH - 1) {
      const chunk = waypoints.slice(s, s + CH);
      if (chunk.length < 2) break;
      const url = `${base}/route/v1/driving/${coordStr(chunk)}?overview=full&geometries=geojson&steps=false&continue_straight=false`;
      const data = await fetchJson(url, ctl);
      const r = data.routes[0];
      const line = r.geometry.coordinates.map((c) => [c[1], c[0]]);
      if (coords.length) line.shift();
      coords.push(...line);
      r.legs.forEach((lg) => legs.push({ distance: lg.distance, duration: lg.duration }));
      distance += r.distance; duration += r.duration;
      if (waypoints.length > CH) await sleep(200);
    }
    return { coords, distance, duration, legs, estimated: false };
  } catch (e) {
    if (e.message === 'Abgebrochen') throw e;
    console.warn('OSRM-Route nicht verfügbar, nutze Luftlinie', e);
    const v = SPEED[mode] || SPEED.foot;
    const lg = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const d = haversine(waypoints[i], waypoints[i + 1]) * DETOUR;
      lg.push({ distance: d, duration: d / v });
    }
    return {
      coords: waypoints.map((p) => [p.lat, p.lon]),
      distance: lg.reduce((s, l) => s + l.distance, 0),
      duration: lg.reduce((s, l) => s + l.duration, 0),
      legs: lg,
      estimated: true,
    };
  }
}

/* ---------------- Gesamtablauf ---------------- */

/**
 * Optimiert eine einzelne Gruppe.
 * hydrants: Array von Hydranten, start: {lat,lon}|null
 */
export async function optimizeGroup(hydrants, { mode, start, roundTrip }, ctl) {
  const pts = start ? [start, ...hydrants] : hydrants;
  const m = await travelMatrix(pts, mode, ctl);
  const off = start ? 1 : 0;
  const n = hydrants.length;
  const cost = [];
  for (let i = 0; i < n; i++) { cost.push(new Float64Array(n)); for (let j = 0; j < n; j++) cost[i][j] = m.dur[i + off][j + off]; }
  const startCost = start ? [...Array(n).keys()].map((j) => m.dur[0][j + off]) : null;
  const endCost = start && roundTrip ? [...Array(n).keys()].map((i) => m.dur[i + off][0]) : null;
  const order = solveTsp(cost, startCost, endCost, n > 200 ? 3000 : 1500);
  return { order, matrixEstimated: m.estimated };
}

/** Route (Geometrie + Kennzahlen) für eine geordnete Gruppe berechnen */
export async function buildRoute(orderedHydrants, { mode, start, roundTrip }, ctl) {
  const wps = [...(start ? [start] : []), ...orderedHydrants, ...(start && roundTrip ? [start] : [])];
  return routeGeometry(wps, mode, ctl);
}
