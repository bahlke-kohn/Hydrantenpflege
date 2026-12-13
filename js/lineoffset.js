// Überlagernde Linien erkennen und nebeneinander (versetzt) darstellen.
//
// Jede Linie wird in Segmente zerlegt. Liegt ein Punkt einer anderen Linie auf einem Segment,
// wird dort geteilt, damit gemeinsame Straßenabschnitte exakt gleiche Segmente ergeben.
// Für jedes Segment, das von mehreren Linien (Gruppen) befahren wird,
// bekommt jede Linie eine eigene "Spur" (slot); gleiche Linien überlappen sich. Der Versatz wird erst beim Zeichnen
// in Bildschirmpixeln angewendet, damit er bei jeder Zoomstufe gleich breit ist.

const vkey = (c) => c[0].toFixed(6) + ',' + c[1].toFixed(6);

/**
 * lines: Array von Koordinatenlisten [[lat,lon], ...]
 * Rückgabe: je Linie ein Array von Abschnitten { coords:[[lat,lon]], slot }
 *           slot = Versatz in Spurbreiten, positiv = rechts in Fahrtrichtung
 */
export function offsetRuns(lines) {
  const all = lines.filter((l) => l && l.length > 1);
  if (!all.length) return lines.map(() => []);
  const lat0 = all.reduce((s, l) => s + l[0][0], 0) / all.length;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  const xy = (c) => [c[1] * kx, c[0] * ky];

  // Raster aller Punkte (Zellgröße 25 m)
  const CELL = 25, TOL = 1.0;
  const grid = new Map();
  const seen = new Set();
  for (const l of all) for (const c of l) {
    const k = vkey(c);
    if (seen.has(k)) continue;
    seen.add(k);
    const [x, y] = xy(c);
    const gk = Math.floor(x / CELL) + ':' + Math.floor(y / CELL);
    if (!grid.has(gk)) grid.set(gk, []);
    grid.get(gk).push({ c, k, x, y });
  }

  // Linien an fremden Punkten teilen, die auf einem Segment liegen
  const split = lines.map((l) => {
    if (!l || l.length < 2) return [];
    const out = [l[0]];
    for (let i = 0; i < l.length - 1; i++) {
      const a = l[i], b = l[i + 1];
      const ka = vkey(a), kb = vkey(b);
      if (ka === kb) continue;
      const [ax, ay] = xy(a), [bx, by] = xy(b);
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
      const hits = [];
      const x0 = Math.floor((Math.min(ax, bx) - TOL) / CELL), x1 = Math.floor((Math.max(ax, bx) + TOL) / CELL);
      const y0 = Math.floor((Math.min(ay, by) - TOL) / CELL), y1 = Math.floor((Math.max(ay, by) + TOL) / CELL);
      if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 400) {
        for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
          const cell = grid.get(gx + ':' + gy);
          if (!cell) continue;
          for (const v of cell) {
            if (v.k === ka || v.k === kb) continue;
            const t = ((v.x - ax) * dx + (v.y - ay) * dy) / len2;
            if (t * len < 0.5 || (1 - t) * len < 0.5) continue;
            const px = ax + t * dx - v.x, py = ay + t * dy - v.y;
            if (px * px + py * py <= TOL * TOL) hits.push([t, v.c]);
          }
        }
      }
      hits.sort((p, q) => p[0] - q[0]);
      for (const [, c] of hits) if (vkey(out[out.length - 1]) !== vkey(c)) out.push(c);
      out.push(b);
    }
    return out;
  });

  // Befahrungen je (ungerichtetem) Segment sammeln
  const segs = new Map();
  const segInfo = split.map((l, li) => {
    const info = [];
    for (let i = 0; i < l.length - 1; i++) {
      const ka = vkey(l[i]), kb = vkey(l[i + 1]);
      const fwd = ka < kb;
      const key = fwd ? ka + '|' + kb : kb + '|' + ka;
      if (!segs.has(key)) segs.set(key, []);
      const entry = { li, fwd, slot: 0 };
      segs.get(key).push(entry);
      info.push(entry);
    }
    return info;
  });
  // Nur verschiedene Linien bekommen eigene Spuren; Hin- und Rückweg derselben Linie liegen übereinander
  for (const list of segs.values()) {
    const owners = [...new Set(list.map((e) => e.li))];
    const n = owners.length;
    if (n < 2) continue;
    list.forEach((e) => {
      const s = owners.indexOf(e.li) - (n - 1) / 2; // Spur in kanonischer Richtung
      e.slot = e.fwd ? s : -s;                      // in eigene Fahrtrichtung umrechnen
    });
  }

  // zusammenhängende Abschnitte mit gleichem Versatz bilden
  return split.map((l, li) => {
    const runs = [];
    let cur = null;
    segInfo[li].forEach((e, i) => {
      if (cur && cur.slot === e.slot) cur.coords.push(l[i + 1]);
      else { cur = { slot: e.slot, coords: [l[i], l[i + 1]] }; runs.push(cur); }
    });
    return runs;
  });
}

/** Versetzt eine Pixel-Polylinie um d Pixel (positiv = rechts in Laufrichtung, y nach unten) */
export function offsetPoints(pts, d) {
  const n = pts.length;
  if (!d || n < 2) return pts.map((p) => ({ x: p.x, y: p.y }));
  const nx = new Array(n - 1), ny = new Array(n - 1);
  let first = -1;
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dy = pts[i + 1].y - pts[i].y, l = Math.hypot(dx, dy);
    if (l > 1e-9) { nx[i] = -dy / l; ny[i] = dx / l; if (first < 0) first = i; }
    else if (i > 0) { nx[i] = nx[i - 1]; ny[i] = ny[i - 1]; }
  }
  if (first < 0) return pts.map((p) => ({ x: p.x, y: p.y }));
  for (let i = 0; i < first; i++) { nx[i] = nx[first]; ny[i] = ny[first]; }
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 2, i);
    let mx = nx[a] + nx[b], my = ny[a] + ny[b];
    const ml = Math.hypot(mx, my);
    let k = 1;
    if (ml < 1e-6) { mx = nx[b]; my = ny[b]; }
    else { mx /= ml; my /= ml; k = 1 / Math.max(mx * nx[b] + my * ny[b], 0.5); } // Gehrung, begrenzt
    out.push({ x: pts[i].x + mx * d * k, y: pts[i].y + my * d * k });
  }
  return out;
}
