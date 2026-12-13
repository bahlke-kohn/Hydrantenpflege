// Hydrantenpflege – Hauptanwendung

import { pointInGeometry, geometryAreaKm2, haversine, fmtDistance, fmtDuration } from './geo.js';
import { searchPlace, fetchHydrants, reverseGeocode } from './osm.js';
import { parseHydrantFile } from './importers.js';
import { clusterPoints, optimizeGroup, buildRoute } from './planner.js';
import { stateToXml, xmlToState } from './xml.js';
import { renderStaticMap } from './staticmap.js';
import { buildPdf, buildDocx, buildOdt, download, groupMapHeightMm, CONTENT_WIDTH_MM } from './export.js';
import { getConfig, saveConfig, resetConfig, DEFAULTS } from './config.js';
import { offsetRuns, offsetPoints } from './lineoffset.js';
import { loadIndex, covers, estimateCount, hydrantsFromList, fmtSync } from './hydrantdb.js';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PALETTE = ['#d7191c', '#2c7bb6', '#1a9641', '#f28e00', '#7b3294', '#008b8b', '#c51b7d', '#8c510a', '#4d4d4d', '#e7298a',
  '#66a61e', '#1f3a93', '#b8860b', '#a50f15', '#006d2c', '#54278f', '#0868ac', '#d95f02', '#7570b3', '#e6ab02'];
const MODE_LABEL = { foot: 'zu Fuß', car: 'Fahrzeug', bike: 'Fahrrad' };
const MODE_ICON = { foot: '🚶', car: '🚒', bike: '🚲' };
const DEFAULT_PACE = { foot: 12, bike: 4, car: 2 }; // Minuten je km
const STORE_KEY = 'hydrantenpflege.state.v1';

/* ======================= Zustand ======================= */

const state = {
  settings: { groupCount: 3, mode: 'foot', roundTrip: false, minutesPerHydrant: 10, pace: { ...DEFAULT_PACE }, balance: 'count', title: '', start: null },
  area: null,
  areaName: '',
  hydrants: [],
  groups: [], // {name,color,mode,hydrantIds,geometry,distance,duration,legs,estimated}
  view: 'overview', // oder Gruppenindex
};

const byId = () => new Map(state.hydrants.map((h) => [h.id, h]));
const inScope = (h) => !h.excluded && (!state.area || pointInGeometry(h.lat, h.lon, state.area));
const groupOf = (id) => state.groups.findIndex((g) => g.hydrantIds.includes(id));

function persist() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { console.warn('Speichern im Browser nicht möglich', e); }
}
function restore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && s.settings) Object.assign(state, s, { settings: { ...state.settings, ...s.settings } });
  } catch { /* ignorieren */ }
  normalize();
}
/** fehlende Felder älterer Stände ergänzen */
function normalize() {
  state.settings.pace = { ...DEFAULT_PACE, ...(state.settings.pace || {}) };
  state.groups.forEach((g) => { if (!MODE_LABEL[g.mode]) g.mode = state.settings.mode; });
}
const groupMode = (g) => (g && MODE_LABEL[g.mode] ? g.mode : state.settings.mode);
const travelLabel = (mode) => (mode === 'car' ? 'Fahrzeit' : 'Wegzeit');

/* ======================= UI-Helfer ======================= */

// Unerwartete Fehler sichtbar machen statt still zu scheitern
function reportError(msg) {
  console.error(msg);
  try { toast('Unerwarteter Fehler: ' + msg + ' – bitte die Seite neu laden (Strg+F5).', 'error'); } catch { alert(msg); }
}
window.addEventListener('error', (e) => reportError(e.message));
window.addEventListener('unhandledrejection', (e) => reportError(e.reason?.message || String(e.reason)));

function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('toasts').appendChild(el);
  setTimeout(() => el.remove(), type === 'error' ? 7000 : 4000);
}

let busyCtl = null;
function busy(text, progress = null, cancellable = false) {
  $('busy').classList.remove('hidden');
  $('busyText').textContent = text;
  $('busyBar').style.width = progress == null ? '0' : Math.round(progress * 100) + '%';
  $('btnBusyCancel').classList.toggle('hidden', !cancellable);
}
function idle() { $('busy').classList.add('hidden'); busyCtl = null; }
$('btnBusyCancel').onclick = () => { if (busyCtl) busyCtl.cancelled = true; };

function mapHint(text) {
  $('mapHint').textContent = text || '';
  $('mapHint').classList.toggle('hidden', !text);
}

/* ======================= Karte ======================= */

const map = L.map('map', { preferCanvas: true, zoomControl: true }).setView([51.16, 10.45], 6);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 19,
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende',
}).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
map.pm.setLang('de');
map.pm.setGlobalOptions({ pathOptions: { color: '#c8102e', weight: 2, fillOpacity: 0.06 } });

const areaLayer = L.geoJSON(null, { style: { color: '#c8102e', weight: 2, fillOpacity: 0.05, dashArray: '6 4' }, interactive: false }).addTo(map);
const routeLayer = L.layerGroup().addTo(map);
const hydrantLayer = L.layerGroup().addTo(map);
const startLayer = L.layerGroup().addTo(map);
const canvasRenderer = L.canvas({ padding: 0.3 });
let markerIndex = new Map();

/** Polylinie mit seitlichem Versatz in Bildschirmpixeln (für nebeneinander liegende Routen) */
const OffsetPolyline = L.Polyline.extend({
  _projectLatlngs(latlngs, result, projectedBounds) {
    const n0 = result.length;
    L.Polyline.prototype._projectLatlngs.call(this, latlngs, result, projectedBounds);
    const d = this.options.offset;
    if (d && latlngs[0] instanceof L.LatLng) {
      for (let i = n0; i < result.length; i++) result[i] = offsetPoints(result[i], d).map((p) => L.point(p.x, p.y));
    }
  },
});

let runCache = { lines: [], runs: [] };
function cachedRuns(lines) {
  if (lines.length !== runCache.lines.length || lines.some((l, i) => l !== runCache.lines[i])) runCache = { lines, runs: offsetRuns(lines) };
  return runCache.runs;
}
/** Linien zeichnen; mehrfach befahrene Abschnitte werden nebeneinander versetzt */
function drawLines(lines, { weight, spacing, opacity = 0.9, casing = 0 }) {
  const runs = cachedRuns(lines.map((l) => l.coords));
  const passes = casing ? [['#fff', weight + casing, 0.8], [null, weight, opacity]] : [[null, weight, opacity]];
  for (const [col, w, op] of passes) {
    lines.forEach((l, li) => runs[li].forEach((r) => {
      new OffsetPolyline(r.coords, { color: col || l.color, weight: w, opacity: op, offset: r.slot * spacing, interactive: false, lineJoin: 'round' }).addTo(routeLayer);
    }));
  }
}

/* ======================= Rendering ======================= */

function renderAll(fit = false) {
  renderArea();
  renderTabs();
  renderMap(fit);
  renderStats();
  renderGroupSummary();
  renderGroupDetail();
  renderPrintScope();
  renderStart();
  syncSettingsInputs();
  persist();
}

function renderArea() {
  areaLayer.clearLayers();
  if (state.area) areaLayer.addData(state.area);
  $('areaInfo').textContent = state.area
    ? `${state.areaName || 'Gezeichnetes Gebiet'} – ca. ${geometryAreaKm2(state.area).toFixed(1).replace('.', ',')} km²`
    : 'Noch kein Gebiet gewählt.';
}

function renderTabs() {
  const tabs = $('viewTabs');
  tabs.innerHTML = '';
  const mk = (label, view, color) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = (color ? `<span class="dot" style="background:${color}"></span>` : '') + escHtml(label);
    b.classList.toggle('active', state.view === view);
    b.onclick = () => setView(view);
    tabs.appendChild(b);
  };
  mk('Gesamtübersicht', 'overview');
  state.groups.forEach((g, i) => mk(`${g.name} (${g.hydrantIds.length})`, i, g.color));
}

function setView(view) {
  state.view = view;
  renderAll(true);
  if (view !== 'overview') $('panelGroupDetail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function hydrantColor(h) {
  const gi = groupOf(h.id);
  if (gi >= 0) return state.groups[gi].color;
  return inScope(h) ? '#c8102e' : '#9aa1a9';
}

function numberIcon(n, color, size = 24) {
  const s = String(n).length > 2 ? size + 6 : size;
  return L.divIcon({
    className: '',
    html: `<div class="num-marker" style="background:${color};width:${s}px;height:${s}px;font-size:${s > 26 || size < 22 ? 10 : 11}px">${n}</div>`,
    iconSize: [s, s], iconAnchor: [s / 2, s / 2], popupAnchor: [0, -s / 2],
  });
}

function renderMap(fit) {
  hydrantLayer.clearLayers();
  routeLayer.clearLayers();
  markerIndex = new Map();
  const bounds = [];
  const isGroupView = state.view !== 'overview' && state.groups[state.view];
  const hmap = byId();

  if (isGroupView) {
    const g = state.groups[state.view];
    // übrige Hydranten blass im Hintergrund
    state.hydrants.forEach((h) => {
      if (g.hydrantIds.includes(h.id)) return;
      const m = L.circleMarker([h.lat, h.lon], { renderer: canvasRenderer, radius: 3, color: '#888', weight: 1, fillColor: '#bbb', fillOpacity: 0.6 });
      m.bindPopup(() => popupContent(h), { minWidth: 250 });
      m.on('popupopen', (e) => wirePopup(e.popup, h));
      m.addTo(hydrantLayer);
    });
    if (g.geometry?.length > 1) {
      drawLines([{ coords: g.geometry, color: g.color }], { weight: 4.5, spacing: 6, opacity: 0.95, casing: 3.5 });
      bounds.push(...g.geometry);
    }
    g.hydrantIds.forEach((id, i) => {
      const h = hmap.get(id); if (!h) return;
      const m = L.marker([h.lat, h.lon], { icon: numberIcon(i + 1, g.color), riseOnHover: true, zIndexOffset: 1000 - i });
      m.bindTooltip(`${i + 1}. ${h.ref ? 'Hydrant ' + h.ref : 'ohne Nummer'}${h.address ? ' – ' + h.address : ''}`, { direction: 'top', offset: [0, -10] });
      m.bindPopup(() => popupContent(h), { minWidth: 250 });
      m.on('popupopen', (e) => wirePopup(e.popup, h));
      m.addTo(hydrantLayer);
      markerIndex.set(id, m);
      bounds.push([h.lat, h.lon]);
    });
  } else {
    drawLines(state.groups.filter((g) => g.geometry?.length > 1).map((g) => ({ coords: g.geometry, color: g.color })), { weight: 3.5, spacing: 4.5, opacity: 0.9 });
    state.hydrants.forEach((h) => {
      const scoped = inScope(h);
      const gi = groupOf(h.id);
      if (gi >= 0) {
        // eingeplante Hydranten mit Stoppnummer in Gruppenfarbe
        const g = state.groups[gi], nr = g.hydrantIds.indexOf(h.id) + 1;
        const m = L.marker([h.lat, h.lon], { icon: numberIcon(nr, g.color, 20), riseOnHover: true, zIndexOffset: 500 });
        m.bindTooltip(`${g.name}, Stopp ${nr}${h.ref ? ' · Hydrant ' + h.ref : ''}${h.address ? ' – ' + h.address : ''}`, { direction: 'top', offset: [0, -9] });
        m.bindPopup(() => popupContent(h), { minWidth: 250 });
        m.on('popupopen', (e) => wirePopup(e.popup, h));
        m.addTo(hydrantLayer);
        markerIndex.set(h.id, m);
        bounds.push([h.lat, h.lon]);
        return;
      }
      const m = L.circleMarker([h.lat, h.lon], {
        renderer: canvasRenderer,
        radius: scoped ? 6 : 4,
        color: '#fff', weight: 1.5,
        fillColor: hydrantColor(h), fillOpacity: scoped ? 0.95 : 0.6,
      });
      m.bindTooltip(`${h.ref ? 'Hydrant ' + h.ref : 'Hydrant'}${h.excluded ? ' (ausgeschlossen)' : scoped ? ' (noch keiner Gruppe zugeordnet)' : ''}`);
      m.bindPopup(() => popupContent(h), { minWidth: 250 });
      m.on('popupopen', (e) => wirePopup(e.popup, h));
      m.addTo(hydrantLayer);
      markerIndex.set(h.id, m);
      if (scoped) bounds.push([h.lat, h.lon]);
    });
  }
  renderLegend();
  if (fit) {
    if (bounds.length) map.fitBounds(bounds, { padding: [30, 30], maxZoom: 17 });
    else if (state.area) map.fitBounds(areaLayer.getBounds(), { padding: [20, 20] });
  }
}

function renderLegend() {
  const el = $('legend');
  if (!state.groups.length || state.view !== 'overview') { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.innerHTML = state.groups.map((g) => `<div><span class="sw" style="background:${g.color}"></span>${escHtml(g.name)} (${g.hydrantIds.length})</div>`).join('')
    + (state.hydrants.some((h) => !inScope(h)) ? '<div><span class="sw" style="background:#9aa1a9"></span>nicht eingeplant</div>' : '');
}

function renderStart() {
  startLayer.clearLayers();
  const s = state.settings.start;
  $('startInfo').textContent = s
    ? `Startpunkt: ${s.name || s.lat.toFixed(5) + ', ' + s.lon.toFixed(5)}`
    : 'Kein Startpunkt – jede Route beginnt am günstigsten Hydranten.';
  if (!s) return;
  const m = L.marker([s.lat, s.lon], {
    draggable: true,
    zIndexOffset: 2000,
    icon: L.divIcon({ className: '', html: '<div class="start-marker" style="width:26px;height:26px">S</div>', iconSize: [26, 26], iconAnchor: [13, 13] }),
  }).bindTooltip('Startpunkt (verschiebbar)');
  m.on('dragend', () => {
    const p = m.getLatLng();
    state.settings.start = { lat: p.lat, lon: p.lng, name: '' };
    markRoutesDirty();
    renderAll();
  });
  m.addTo(startLayer);
}

function renderStats() {
  const total = state.hydrants.length;
  const scoped = state.hydrants.filter(inScope).length;
  const excluded = state.hydrants.filter((h) => h.excluded).length;
  const imported = state.hydrants.filter((h) => h.source === 'import').length;
  const noAddr = state.hydrants.filter((h) => inScope(h) && !h.address).length;
  $('hydrantStats').innerHTML = total
    ? `<div class="stat"><b>${scoped}</b>eingeplant</div><div class="stat"><b>${total}</b>gesamt</div>`
      + (imported ? `<div class="stat"><b>${imported}</b>importiert</div>` : '')
      + (excluded ? `<div class="stat"><b>${excluded}</b>ausgeschlossen</div>` : '')
      + (noAddr ? `<div class="stat"><b>${noAddr}</b>ohne Adresse</div>` : '')
    : '<span class="muted small">Noch keine Hydranten geladen.</span>';
}

/** Wegzeit aus Streckenlänge und eingestelltem Tempo (min/km) + Zeit je Hydrantenstopp */
function groupTotals(g) {
  const pace = state.settings.pace?.[groupMode(g)] ?? DEFAULT_PACE[groupMode(g)];
  const travel = ((g.distance || 0) / 1000) * pace * 60;
  const work = g.hydrantIds.length * state.settings.minutesPerHydrant * 60;
  return { travel, total: travel + work };
}

function renderGroupSummary() {
  const el = $('groupSummary');
  if (!state.groups.length) { el.innerHTML = ''; return; }
  const est = state.groups.some((g) => g.estimated);
  el.innerHTML = state.groups.map((g, i) => {
    const t = groupTotals(g);
    return `<div class="group-card" data-g="${i}"><span class="swatch" style="background:${g.color}"></span>
      <div><b>${escHtml(g.name)}</b> <span title="${MODE_LABEL[groupMode(g)]}">${MODE_ICON[groupMode(g)]}</span><br><span class="muted">${g.hydrantIds.length} Hydranten · ${fmtDistance(g.distance)}</span></div>
      <div style="text-align:right">${fmtDuration(t.total)}<br><span class="muted small">Weg ${fmtDuration(t.travel)}</span></div></div>`;
  }).join('') + (est ? '<p class="small muted">⚠ Teilweise Luftlinien-Schätzung (Routing-Server nicht erreichbar).</p>' : '');
  el.querySelectorAll('.group-card').forEach((c) => (c.onclick = () => setView(+c.dataset.g)));
}

function renderGroupDetail() {
  const panel = $('panelGroupDetail');
  const g = state.view !== 'overview' ? state.groups[state.view] : null;
  if (!g) { panel.classList.add('hidden'); return; }
  panel.classList.remove('hidden');
  $('groupDetailTitle').innerHTML = `<span class="step" style="background:${g.color}">${state.view + 1}</span> <span id="groupName" title="Zum Umbenennen klicken" style="cursor:pointer">${escHtml(g.name)}</span>`;
  $('groupName').onclick = () => {
    const name = prompt('Name der Gruppe:', g.name);
    if (name && name.trim()) { g.name = name.trim(); renderAll(); }
  };
  const t = groupTotals(g);
  $('groupDetailStats').innerHTML = `<div class="stat"><b>${g.hydrantIds.length}</b>Hydranten</div><div class="stat"><b>${fmtDistance(g.distance)}</b>Strecke</div>`
    + `<div class="stat"><b>${fmtDuration(t.travel)}</b>${travelLabel(groupMode(g))}</div><div class="stat"><b>${fmtDuration(t.total)}</b>inkl. Spülen</div>`;
  $('selGroupMode').value = groupMode(g);
  const hmap = byId();
  const list = $('stopList');
  list.innerHTML = g.hydrantIds.map((id, i) => {
    const h = hmap.get(id) || {};
    const leg = g.legs?.[state.settings.start ? i : i - 1];
    return `<li data-id="${escHtml(id)}"><span class="num" style="background:${g.color}">${i + 1}</span>
      <div><b>${escHtml(h.ref || '–')}</b> ${escHtml(h.address || '')}<div class="meta">${escHtml(h.description || '')}${leg ? ' · +' + fmtDistance(leg.distance) : ''}</div></div>
      <span class="moves"><button data-mv="-1" title="nach oben">▲</button><button data-mv="1" title="nach unten">▼</button></span></li>`;
  }).join('');
  list.querySelectorAll('li').forEach((li) => {
    li.onclick = (e) => {
      const mv = e.target.dataset?.mv;
      const id = li.dataset.id;
      if (mv) { e.stopPropagation(); moveStop(state.view, id, +mv); return; }
      const m = markerIndex.get(id);
      if (m) { map.setView(m.getLatLng(), Math.max(map.getZoom(), 17)); m.openPopup(); }
    };
  });
}

function renderPrintScope() {
  const sel = $('selPrintScope');
  const prev = sel.value;
  sel.innerHTML = `<option value="all">Übersicht + alle Gruppen</option>` + state.groups.map((g, i) => `<option value="${i}">${escHtml(g.name)}</option>`).join('');
  if (state.view !== 'overview' && state.groups[state.view]) sel.value = String(state.view);
  else if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function syncSettingsInputs() {
  const s = state.settings;
  $('inpGroups').value = s.groupCount;
  $('selMode').value = s.mode;
  if (document.activeElement !== $('inpMinutes')) $('inpMinutes').value = s.minutesPerHydrant;
  $('btnTimes').title = 'Tempo einstellen – aktuell: ' + Object.keys(MODE_LABEL).map((m) => `${MODE_LABEL[m]} ${s.pace[m]} min/km`).join(', ');
  $('selBalance').value = s.balance;
  $('chkRoundTrip').checked = s.roundTrip;
  $('chkRoundTrip').disabled = !s.start;
  $('inpTitle').value = s.title || '';
}

/* ======================= Popup ======================= */

function popupContent(h) {
  const gi = groupOf(h.id);
  const tags = h.tags ? Object.entries(h.tags).map(([k, v]) => `${escHtml(k)}=${escHtml(v)}`).join('<br>') : '';
  const opts = ['<option value="-1">– keine –</option>', ...state.groups.map((g, i) => `<option value="${i}" ${i === gi ? 'selected' : ''}>${escHtml(g.name)}</option>`)].join('');
  return `<form class="popup-form" onsubmit="return false">
    <label>Hydrantennummer<input name="ref" value="${escHtml(h.ref)}"></label>
    <label>Adresse<input name="address" value="${escHtml(h.address)}"></label>
    <label>Beschreibung<textarea name="description">${escHtml(h.description)}</textarea></label>
    ${state.groups.length ? `<label>Gruppe<select name="group">${opts}</select></label>` : ''}
    <div class="small muted">${h.lat.toFixed(6)}, ${h.lon.toFixed(6)} · ${h.source === 'osm' ? `<a href="https://www.openstreetmap.org/node/${h.id.replace('osm-', '')}" target="_blank" rel="noopener">OSM</a>` : 'Import'}${!inScope(h) && !h.excluded ? ' · außerhalb des Gebiets' : ''}</div>
    ${tags ? `<details><summary class="small muted">OSM-Tags</summary><div class="tags">${tags}</div></details>` : ''}
    <div class="row wrap">
      <button type="button" class="btn" data-act="save">Speichern</button>
      <button type="button" class="btn btn-ghost" data-act="exclude">${h.excluded ? 'Wieder einplanen' : 'Ausschließen'}</button>
      ${h.source === 'import' ? '<button type="button" class="btn btn-ghost" data-act="delete">Löschen</button>' : ''}
    </div></form>`;
}

function wirePopup(popup, h) {
  const root = popup.getElement();
  const f = root.querySelector('form');
  root.querySelector('[data-act=save]').onclick = async () => {
    h.ref = f.ref.value.trim();
    h.address = f.address.value.trim();
    h.description = f.description.value.trim();
    const sel = f.group;
    const from = groupOf(h.id);
    map.closePopup();
    if (sel && +sel.value !== from) await reassign(h, from, +sel.value);
    else renderAll();
  };
  root.querySelector('[data-act=exclude]').onclick = async () => {
    h.excluded = !h.excluded;
    map.closePopup();
    const gi = groupOf(h.id);
    if (h.excluded && gi >= 0) await reassign(h, gi, -1);
    else renderAll();
  };
  const del = root.querySelector('[data-act=delete]');
  if (del) del.onclick = async () => {
    const gi = groupOf(h.id);
    map.closePopup();
    if (gi >= 0) await reassign(h, gi, -1, false);
    state.hydrants = state.hydrants.filter((x) => x !== h);
    renderAll();
  };
}

/* ======================= Gebiet ======================= */

$('formSearch').onsubmit = async (e) => {
  e.preventDefault();
  const q = $('inpSearch').value.trim();
  if (!q) return;
  busy('Suche nach „' + q + '“ …');
  try {
    const res = await searchPlace(q);
    const list = $('searchResults');
    list.innerHTML = '';
    if (!res.length) toast('Keine Treffer gefunden.', 'error');
    res.forEach((r) => {
      const li = document.createElement('li');
      li.innerHTML = `<b>${escHtml(r.name)}</b>${escHtml(r.displayName)}<br><span class="muted">${escHtml(r.type || '')}${r.geojson ? ' · mit Grenze' : ' · nur Umgebung (5 km²)'}</span>`;
      li.onclick = () => chooseArea(r);
      list.appendChild(li);
    });
  } catch (err) {
    toast(err.message, 'error');
  } finally { idle(); }
};

function chooseArea(r) {
  let geom = r.geojson;
  if (!geom && r.bbox) {
    const { s, w, n, e } = r.bbox;
    geom = { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
  }
  if (!geom) { toast('Für diesen Treffer ist keine Fläche verfügbar.', 'error'); return; }
  setArea(geom, r.name);
  $('searchResults').innerHTML = '';
  if (geometryAreaKm2(geom) > 600) toast('Großes Gebiet – das Laden kann etwas dauern.', '');
}

function setArea(geom, name) {
  state.area = geom;
  state.areaName = name || '';
  if (state.groups.length) { state.groups = []; state.view = 'overview'; toast('Gebiet geändert – Gruppen wurden zurückgesetzt.'); }
  renderAll(true);
}

let drawMode = null;
function startDraw(shape) {
  if (drawMode === shape) { map.pm.disableDraw(); return; }
  map.pm.disableDraw();
  drawMode = shape;
  map.pm.enableDraw(shape, { snappable: false, continueDrawing: false, finishOn: shape === 'Polygon' ? 'dblclick' : null });
  $('btnDrawPolygon').classList.toggle('active', shape === 'Polygon');
  $('btnDrawRect').classList.toggle('active', shape === 'Rectangle');
  mapHint(shape === 'Polygon' ? 'Eckpunkte anklicken, ersten Punkt erneut anklicken oder doppelklicken zum Abschließen (Esc = Abbruch)' : 'Rechteck aufziehen: klicken, ziehen, klicken (Esc = Abbruch)');
}
map.on('pm:drawend', () => {
  drawMode = null;
  $('btnDrawPolygon').classList.remove('active');
  $('btnDrawRect').classList.remove('active');
  mapHint('');
});
map.on('pm:create', (e) => {
  const gj = e.layer.toGeoJSON().geometry;
  map.removeLayer(e.layer);
  setArea(gj, 'Gezeichnetes Gebiet');
});
$('btnDrawPolygon').onclick = () => startDraw('Polygon');
$('btnDrawRect').onclick = () => startDraw('Rectangle');
$('btnClearArea').onclick = () => { state.area = null; state.areaName = ''; renderAll(); };

/* ======================= Hydranten ======================= */

function mergeHydrants(incoming, mergeDuplicates) {
  let merged = 0, added = 0;
  for (const h of incoming) {
    if (state.hydrants.some((x) => x.id === h.id)) {
      if (h.source === 'osm') {
        const x = state.hydrants.find((y) => y.id === h.id);
        // OSM-Aktualisierung: manuelle Änderungen behalten
        x.lat = h.lat; x.lon = h.lon; x.tags = h.tags;
        if (!x.ref) x.ref = h.ref;
        if (!x.description) x.description = h.description;
      }
      continue;
    }
    if (mergeDuplicates) {
      const dup = state.hydrants.find((x) => haversine(x, h) <= 10);
      if (dup) {
        // importierte Daten haben Vorrang vor OSM, OSM ergänzt nur Leerfelder
        if (h.source === 'import') {
          dup.ref = h.ref || dup.ref; dup.address = h.address || dup.address; dup.description = h.description || dup.description;
          if (dup.source === 'osm') { dup.lat = h.lat; dup.lon = h.lon; }
        } else {
          dup.ref = dup.ref || h.ref; dup.description = dup.description || h.description; dup.tags = dup.tags || h.tags;
        }
        merged++;
        continue;
      }
    }
    state.hydrants.push(h);
    added++;
  }
  return { added, merged };
}

$('btnLoadOsm').onclick = async () => {
  if (!state.area) { toast('Bitte zuerst ein Gebiet festlegen (Suche oder Zeichnen).', 'error'); return; }
  const useList = !$('chkLive').checked && await covers(state.area);
  if (useList) {
    const est = await estimateCount(state.area);
    if (est > 20000 && !confirm(`Im gewählten Gebiet liegen bis zu ${est.toLocaleString('de-DE')} Hydranten. So viele lassen sich kaum sinnvoll planen und können den Browser verlangsamen. Trotzdem laden?`)) return;
  }
  busy(useList ? 'Hydranten werden aus der Hydrantenliste geladen …' : 'Hydranten werden live aus OpenStreetMap geladen …', useList ? 0 : null);
  try {
    let list, source;
    if (useList) {
      list = await hydrantsFromList(state.area, (p) => busy('Hydranten werden aus der Hydrantenliste geladen …', p));
      source = `aus der Hydrantenliste, Stand ${fmtSync((await loadIndex()).synced)}`;
    } else {
      list = await fetchHydrants(state.area);
      source = 'live aus OpenStreetMap';
    }
    const { added, merged } = mergeHydrants(list, $('chkMerge').checked);
    toast(`${list.length} Hydranten ${source} (${added} neu${merged ? ', ' + merged + ' zusammengeführt' : ''}).`, 'ok');
    renderAll(true);
  } catch (err) {
    toast('Fehler beim Laden: ' + err.message, 'error');
  } finally { idle(); }
};

$('fileHydrantImport').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const text = await file.text();
    const list = parseHydrantFile(file.name, text);
    if (!list.length) { toast('In der Datei wurden keine Koordinaten erkannt.', 'error'); return; }
    const { added, merged } = mergeHydrants(list, $('chkMerge').checked);
    const outside = state.area ? list.filter((h) => !pointInGeometry(h.lat, h.lon, state.area)).length : 0;
    toast(`${list.length} Hydranten importiert (${added} neu${merged ? ', ' + merged + ' zusammengeführt' : ''})${outside ? ` – ${outside} liegen außerhalb des Gebiets` : ''}.`, 'ok');
    renderAll(true);
  } catch (err) {
    toast('Import fehlgeschlagen: ' + err.message, 'error');
  }
};

$('btnClearHydrants').onclick = () => {
  if (!state.hydrants.length || !confirm('Alle Hydranten und Gruppen entfernen?')) return;
  state.hydrants = []; state.groups = []; state.view = 'overview';
  renderAll();
};

$('btnGeocode').onclick = async () => {
  const grouped = new Set(state.groups.flatMap((g) => g.hydrantIds));
  const todo = state.hydrants.filter((h) => inScope(h) && !h.address).sort((a, b) => grouped.has(b.id) - grouped.has(a.id));
  if (!todo.length) { toast('Alle eingeplanten Hydranten haben bereits eine Adresse.', 'ok'); return; }
  if (todo.length > 30 && !confirm(`${todo.length} Adressen werden abgefragt. Wegen der Nutzungsregeln von Nominatim dauert das ca. ${Math.ceil(todo.length * 1.1 / 60)} Minute(n). Fortfahren?`)) return;
  const ctl = (busyCtl = { cancelled: false });
  let done = 0;
  try {
    for (const h of todo) {
      if (ctl.cancelled) break;
      busy(`Adressen werden ermittelt … ${done}/${todo.length}`, done / todo.length, true);
      try { h.address = await reverseGeocode(h.lat, h.lon); } catch (e) { console.warn(e); }
      done++;
      if (done % 10 === 0) persist();
      await sleep(1100);
    }
    toast(`${done} Adressen ergänzt.`, 'ok');
  } finally { idle(); renderAll(); }
};

/* ======================= Startpunkt ======================= */

let pickingStart = false;
$('btnSetStart').onclick = () => {
  pickingStart = !pickingStart;
  $('btnSetStart').classList.toggle('active', pickingStart);
  mapHint(pickingStart ? 'Klicken Sie auf die Karte, um den Startpunkt (z. B. Gerätehaus) zu setzen' : '');
  map.getContainer().style.cursor = pickingStart ? 'crosshair' : '';
};
map.on('click', async (e) => {
  if (!pickingStart) return;
  pickingStart = false;
  $('btnSetStart').classList.remove('active');
  map.getContainer().style.cursor = '';
  mapHint('');
  state.settings.start = { lat: e.latlng.lat, lon: e.latlng.lng, name: '' };
  markRoutesDirty();
  renderAll();
  try {
    const name = await reverseGeocode(e.latlng.lat, e.latlng.lng);
    if (state.settings.start) { state.settings.start.name = name; renderAll(); }
  } catch { /* egal */ }
});
$('btnClearStart').onclick = () => { state.settings.start = null; state.settings.roundTrip = false; markRoutesDirty(); renderAll(); };

let dirty = false;
function markRoutesDirty() {
  if (state.groups.length && !dirty) { dirty = true; toast('Startpunkt geändert – bitte Routen neu berechnen.'); }
}

/* ======================= Einstellungen ======================= */

$('inpGroups').onchange = (e) => { state.settings.groupCount = Math.max(1, Math.min(30, parseInt(e.target.value, 10) || 1)); persist(); };
$('selMode').onchange = async (e) => {
  const mode = e.target.value;
  state.settings.mode = mode;
  persist();
  const other = state.groups.filter((g) => g.mode !== mode);
  if (!other.length || !confirm(`Fortbewegung „${MODE_LABEL[mode]}“ für alle Gruppen übernehmen und deren Routen neu berechnen?\n\n(Abbrechen: gilt nur für neu gebildete Gruppen. Einzelne Gruppen lassen sich in der Gruppenansicht umstellen.)`)) return;
  const ctl = (busyCtl = { cancelled: false });
  try {
    for (let gi = 0; gi < state.groups.length; gi++) {
      const g = state.groups[gi];
      if (g.mode === mode) continue;
      if (ctl.cancelled) throw new Error('Abgebrochen');
      busy(`${g.name}: Route „${MODE_LABEL[mode]}“ wird berechnet …`, gi / state.groups.length, true);
      g.mode = mode;
      await rebuildGroupRoute(gi, true);
    }
    toast('Alle Routen neu berechnet.', 'ok');
  } catch (err) {
    toast(err.message === 'Abgebrochen' ? 'Berechnung abgebrochen.' : 'Fehler: ' + err.message, 'error');
  } finally { idle(); renderAll(); }
};
$('inpMinutes').onchange = (e) => {
  const v = parseFloat(String(e.target.value).replace(',', '.'));
  state.settings.minutesPerHydrant = v >= 0 ? Math.min(v, 600) : 0;
  renderAll();
};
$('selGroupMode').onchange = async (e) => {
  const gi = state.view, g = state.groups[gi];
  if (!g) return;
  g.mode = e.target.value;
  busyCtl = { cancelled: false };
  busy(`${g.name}: Route „${MODE_LABEL[g.mode]}“ wird berechnet …`, null, true);
  try { await rebuildGroupRoute(gi, true); toast(`${g.name}: Fortbewegung ${MODE_LABEL[g.mode]}, Reihenfolge neu optimiert.`, 'ok'); }
  catch (err) { toast(err.message === 'Abgebrochen' ? 'Berechnung abgebrochen.' : 'Fehler: ' + err.message, 'error'); }
  finally { idle(); renderAll(); }
};
$('selBalance').onchange = (e) => { state.settings.balance = e.target.value; persist(); };
$('chkRoundTrip').onchange = (e) => { state.settings.roundTrip = e.target.checked; markRoutesDirty(); persist(); };
$('inpTitle').onchange = (e) => { state.settings.title = e.target.value; persist(); };

/* ======================= Planung ======================= */

const routeOpts = (mode) => ({ mode, start: state.settings.start, roundTrip: !!(state.settings.start && state.settings.roundTrip) });

async function planAll() {
  const pts = state.hydrants.filter(inScope);
  if (!pts.length) { toast('Keine Hydranten im Gebiet. Bitte zuerst Hydranten laden oder importieren.', 'error'); return; }
  const k = Math.min(state.settings.groupCount, pts.length);
  const ctl = (busyCtl = { cancelled: false });
  try {
    busy('Gruppen werden gebildet …', 0.02, true);
    await sleep(30);
    const clusters = clusterPoints(pts, k, state.settings.balance);
    // Gruppen im Uhrzeigersinn um den Mittelpunkt sortieren -> stabile, nachvollziehbare Nummerierung
    const cLat = pts.reduce((s, p) => s + p.lat, 0) / pts.length, cLon = pts.reduce((s, p) => s + p.lon, 0) / pts.length;
    const ang = (c) => { const la = c.reduce((s, i) => s + pts[i].lat, 0) / c.length, lo = c.reduce((s, i) => s + pts[i].lon, 0) / c.length; return Math.atan2(lo - cLon, la - cLat); };
    clusters.sort((a, b) => ang(a) - ang(b));
    const groups = [];
    for (let gi = 0; gi < clusters.length; gi++) {
      if (ctl.cancelled) throw new Error('Abgebrochen');
      const members = clusters[gi].map((i) => pts[i]);
      busy(`Gruppe ${gi + 1}/${clusters.length}: Reihenfolge wird optimiert (${members.length} Hydranten) …`, (gi + 0.2) / clusters.length, true);
      const mode = state.settings.mode;
      const { order, matrixEstimated } = await optimizeGroup(members, routeOpts(mode), ctl);
      const ordered = order.map((i) => members[i]);
      busy(`Gruppe ${gi + 1}/${clusters.length}: Route wird berechnet …`, (gi + 0.7) / clusters.length, true);
      const route = await buildRoute(ordered, routeOpts(mode), ctl);
      groups.push({
        name: `Gruppe ${gi + 1}`,
        color: PALETTE[gi % PALETTE.length],
        mode,
        hydrantIds: ordered.map((h) => h.id),
        geometry: route.coords,
        distance: route.distance,
        duration: route.duration,
        legs: route.legs,
        estimated: route.estimated || matrixEstimated,
      });
    }
    state.groups = groups;
    state.view = 'overview';
    dirty = false;
    toast(`${groups.length} Gruppen mit insgesamt ${pts.length} Hydranten geplant.`, 'ok');
    renderAll(true);
  } catch (err) {
    toast(err.message === 'Abgebrochen' ? 'Berechnung abgebrochen.' : 'Fehler: ' + err.message, 'error');
  } finally { idle(); }
}
$('btnPlan').onclick = planAll;

async function rebuildGroupRoute(gi, reoptimize = false) {
  const g = state.groups[gi];
  const hmap = byId();
  let members = g.hydrantIds.map((id) => hmap.get(id)).filter(Boolean);
  if (reoptimize && members.length > 1) {
    const { order } = await optimizeGroup(members, routeOpts(groupMode(g)), busyCtl);
    members = order.map((i) => members[i]);
  }
  g.hydrantIds = members.map((h) => h.id);
  const route = await buildRoute(members, routeOpts(groupMode(g)), busyCtl);
  Object.assign(g, { geometry: route.coords, distance: route.distance, duration: route.duration, legs: route.legs, estimated: route.estimated });
}

/** Hydrant in andere Gruppe verschieben (to = -1: aus Gruppen entfernen) */
async function reassign(h, from, to, render = true) {
  busyCtl = { cancelled: false };
  busy('Route wird aktualisiert …');
  try {
    if (from >= 0) state.groups[from].hydrantIds = state.groups[from].hydrantIds.filter((id) => id !== h.id);
    if (to >= 0) {
      // günstigste Einfügeposition (Luftlinie)
      const g = state.groups[to];
      const hmap = byId();
      const seq = g.hydrantIds.map((id) => hmap.get(id));
      const s = state.settings.start;
      let best = seq.length, bc = Infinity;
      for (let i = 0; i <= seq.length; i++) {
        const prev = i > 0 ? seq[i - 1] : s, next = i < seq.length ? seq[i] : (s && state.settings.roundTrip ? s : null);
        const c = (prev ? haversine(prev, h) : 0) + (next ? haversine(h, next) : 0) - (prev && next ? haversine(prev, next) : 0);
        if (c < bc) { bc = c; best = i; }
      }
      g.hydrantIds.splice(best, 0, h.id);
    }
    for (const gi of new Set([from, to])) if (gi >= 0) await rebuildGroupRoute(gi);
    // leere Gruppen entfernen
    if (state.groups.some((g) => !g.hydrantIds.length)) {
      state.groups = state.groups.filter((g) => g.hydrantIds.length);
      if (state.view !== 'overview' && !state.groups[state.view]) state.view = 'overview';
    }
  } catch (err) {
    toast('Fehler: ' + err.message, 'error');
  } finally { idle(); if (render) renderAll(); }
}

async function moveStop(gi, id, dir) {
  const g = state.groups[gi];
  const i = g.hydrantIds.indexOf(id), j = i + dir;
  if (j < 0 || j >= g.hydrantIds.length) return;
  [g.hydrantIds[i], g.hydrantIds[j]] = [g.hydrantIds[j], g.hydrantIds[i]];
  busyCtl = { cancelled: false };
  busy('Route wird aktualisiert …');
  try { await rebuildGroupRoute(gi); } catch (e) { toast(e.message, 'error'); } finally { idle(); renderAll(); }
}

$('btnReoptimize').onclick = async () => {
  if (state.view === 'overview') return;
  busyCtl = { cancelled: false };
  busy('Reihenfolge wird optimiert …', null, true);
  try { await rebuildGroupRoute(state.view, true); toast('Reihenfolge optimiert.', 'ok'); } catch (e) { toast(e.message, 'error'); } finally { idle(); renderAll(); }
};

/* ======================= XML ======================= */

$('btnXmlExport').onclick = () => {
  if (!state.hydrants.length && !state.area) { toast('Es gibt noch nichts zu speichern.', 'error'); return; }
  const scope = state.view === 'overview' ? 'all' : state.view;
  const xml = stateToXml(state, scope);
  const base = (state.areaName || 'Hydrantenplanung').replace(/[^\wäöüÄÖÜß-]+/g, '_');
  const name = scope === 'all' ? `${base}_Gesamt.xml` : `${base}_${state.groups[scope].name.replace(/\s+/g, '-')}.xml`;
  download(xml, name, 'application/xml');
  toast(scope === 'all' ? 'Gesamtplanung als XML gespeichert.' : `${state.groups[scope].name} als XML gespeichert.`, 'ok');
};

$('fileXmlImport').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const s = xmlToState(await file.text());
    if (state.hydrants.length && !confirm('Die aktuelle Planung wird durch den Inhalt der Datei ersetzt. Fortfahren?')) return;
    state.settings = { ...state.settings, ...s.settings };
    state.area = s.area;
    state.areaName = s.areaName;
    state.hydrants = s.hydrants;
    const known = new Set(s.hydrants.map((h) => h.id));
    state.groups = s.groups.map((g, i) => ({ ...g, name: g.name || `Gruppe ${i + 1}`, color: g.color || PALETTE[i % PALETTE.length], hydrantIds: g.hydrantIds.filter((id) => known.has(id)) }));
    normalize();
    const m = /^gruppe-(\d+)$/.exec(s.view);
    state.view = m && state.groups.length === 1 ? 0 : 'overview';
    dirty = false;
    toast(`Planung geladen: ${state.hydrants.length} Hydranten, ${state.groups.length} Gruppe(n).`, 'ok');
    renderAll(true);
  } catch (err) {
    toast('XML konnte nicht geladen werden: ' + err.message, 'error');
  }
};

/* ======================= Laufzettel ======================= */

async function groupSheet(g, gi, title) {
  const hmap = byId();
  const members = g.hydrantIds.map((id) => hmap.get(id)).filter(Boolean);
  const s = state.settings.start;
  const markers = members.map((h, i) => ({ lat: h.lat, lon: h.lon, label: i + 1, color: g.color }));
  if (s) markers.unshift({ lat: s.lat, lon: s.lon, label: 'S', color: '#1d2430', shape: 'square' });
  const map = await renderStaticMap({
    width: 900, height: Math.round(900 * groupMapHeightMm(members.length) / CONTENT_WIDTH_MM), scale: 2,
    lines: g.geometry?.length > 1 ? [{ coords: g.geometry, color: g.color, width: 4 }] : [],
    offsetSpacing: 5,
    markers,
  });
  const t = groupTotals(g);
  return {
    kind: 'group',
    title: `${title} – ${g.name}`,
    subtitle: state.areaName || '',
    color: g.color,
    facts: [
      ['Hydranten', members.length],
      ['Strecke', fmtDistance(g.distance) + (g.estimated ? ' (geschätzt)' : '')],
      ['Fortbewegung', MODE_LABEL[groupMode(g)]],
      [travelLabel(groupMode(g)), fmtDuration(t.travel)],
      ['Gesamtzeit inkl. Spülen', fmtDuration(t.total)],
      ['Start', s ? (s.name ? s.name.split(',').slice(0, 2).join(',') : 'Startpunkt S') : 'Stopp 1'],
    ],
    map,
    rows: members.map((h, i) => ({
      nr: i + 1,
      ref: h.ref || '–',
      address: h.address || `GPS ${h.lat.toFixed(5)}, ${h.lon.toFixed(5)}`,
      description: h.description || '',
    })),
  };
}

async function overviewSheet(title) {
  const hmap = byId();
  const markers = [];
  const count = state.groups.reduce((a, g) => a + g.hydrantIds.length, 0);
  const labelled = count <= 150; // bei sehr vielen Punkten nur farbige Punkte
  state.groups.forEach((g) => g.hydrantIds.forEach((id, i) => {
    const h = hmap.get(id);
    if (h) markers.push(labelled ? { lat: h.lat, lon: h.lon, color: g.color, label: i + 1, radius: count > 80 ? 7 : 8 } : { lat: h.lat, lon: h.lon, color: g.color, radius: 5 });
  }));
  const s = state.settings.start;
  if (s) markers.push({ lat: s.lat, lon: s.lon, label: 'S', color: '#1d2430', shape: 'square', radius: 9 });
  const map = await renderStaticMap({
    width: 900, height: Math.round(900 * 165 / CONTENT_WIDTH_MM), scale: 2,
    lines: state.groups.filter((g) => g.geometry?.length > 1).map((g) => ({ coords: g.geometry, color: g.color, width: 3.5 })),
    offsetSpacing: 4,
    markers,
  });
  const total = state.groups.reduce((a, g) => a + g.hydrantIds.length, 0);
  const dist = state.groups.reduce((a, g) => a + (g.distance || 0), 0);
  return {
    kind: 'overview',
    title: `${title} – Gesamtübersicht`,
    subtitle: state.areaName || '',
    color: '#c8102e',
    facts: [
      ['Gruppen', state.groups.length],
      ['Hydranten', total],
      ['Gesamtstrecke', fmtDistance(dist)],
      ['Fortbewegung', new Set(state.groups.map(groupMode)).size > 1 ? 'gemischt' : MODE_LABEL[groupMode(state.groups[0])]],
      ['Min. je Hydrant', state.settings.minutesPerHydrant],
      ['Stand', new Date().toLocaleDateString('de-DE')],
    ],
    map,
    summary: state.groups.map((g) => ({ name: `${g.name} (${MODE_LABEL[groupMode(g)]})`, color: g.color, count: g.hydrantIds.length, distance: fmtDistance(g.distance), time: fmtDuration(groupTotals(g).total) })),
  };
}

async function exportSheets(format) {
  if (!state.groups.length) { toast('Bitte zuerst Gruppen bilden und Routen berechnen.', 'error'); return; }
  const scope = $('selPrintScope').value;
  const title = state.settings.title || 'Hydrantenspülung';
  const sel = scope === 'all' ? state.groups.map((g, i) => i) : [+scope];
  busyCtl = { cancelled: false };
  try {
    const sheets = [];
    if (scope === 'all' && state.groups.length > 1) {
      busy('Übersichtskarte wird erstellt …', 0.05);
      sheets.push(await overviewSheet(title));
    }
    for (let k = 0; k < sel.length; k++) {
      busy(`Karte für ${state.groups[sel[k]].name} wird erstellt …`, (k + 1) / (sel.length + 1));
      sheets.push(await groupSheet(state.groups[sel[k]], sel[k], title));
    }
    busy('Dokument wird erzeugt …', 0.98);
    await sleep(20);
    const base = 'Laufzettel_' + (scope === 'all' ? 'alle_Gruppen' : state.groups[+scope].name.replace(/\s+/g, '-'));
    if (format === 'pdf') download(buildPdf(sheets), base + '.pdf');
    if (format === 'docx') download(await buildDocx(sheets), base + '.docx');
    if (format === 'odt') download(await buildOdt(sheets), base + '.odt');
    toast('Laufzettel erstellt.', 'ok');
  } catch (err) {
    console.error(err);
    toast('Export fehlgeschlagen: ' + err.message, 'error');
  } finally { idle(); }
}
document.querySelectorAll('[data-export]').forEach((b) => (b.onclick = () => exportSheets(b.dataset.export)));

/* ======================= Sonstiges ======================= */

$('btnToggleSidebar').onclick = () => { $('sidebar').classList.toggle('collapsed'); setTimeout(() => map.invalidateSize(), 50); };

// Breite der Seitenleiste per Ziehen anpassen (Doppelklick = Standard)
const SIDEBAR_KEY = 'hydrantenpflege.sidebarWidth';
function setSidebarWidth(w, save = true) {
  if (w == null) { document.documentElement.style.removeProperty('--sidebar-w'); localStorage.removeItem(SIDEBAR_KEY); }
  else {
    w = Math.round(Math.max(300, Math.min(w, window.innerWidth * 0.7)));
    document.documentElement.style.setProperty('--sidebar-w', w + 'px');
    if (save) localStorage.setItem(SIDEBAR_KEY, w);
  }
  map.invalidateSize();
}
{
  const saved = parseInt(localStorage.getItem(SIDEBAR_KEY), 10);
  if (saved) setSidebarWidth(saved, false);
  const rz = $('sidebarResizer');
  let dragging = false;
  rz.addEventListener('pointerdown', (e) => { dragging = true; rz.setPointerCapture(e.pointerId); rz.classList.add('active'); document.body.classList.add('resizing'); e.preventDefault(); });
  rz.addEventListener('pointermove', (e) => { if (dragging) setSidebarWidth(e.clientX - $('sidebar').getBoundingClientRect().left, false); });
  const end = (e) => {
    if (!dragging) return;
    dragging = false; rz.classList.remove('active'); document.body.classList.remove('resizing');
    setSidebarWidth(e.clientX - $('sidebar').getBoundingClientRect().left);
  };
  rz.addEventListener('pointerup', end);
  rz.addEventListener('pointercancel', end);
  rz.addEventListener('dblclick', () => setSidebarWidth(null));
}

const SETTINGS_FIELDS = { setOverpass: 'overpass', setNominatim: 'nominatim', setOsrmFoot: 'osrmFoot', setOsrmCar: 'osrmCar', setOsrmBike: 'osrmBike', setTiles: 'tiles' };
const PACE_FIELDS = { setPaceFoot: 'foot', setPaceBike: 'bike', setPaceCar: 'car' };
function showKmh() {
  for (const id of Object.keys(PACE_FIELDS)) {
    const v = parseFloat($(id).value.replace(',', '.'));
    $(id + 'Kmh').textContent = v > 0 ? `≈ ${(60 / v).toFixed(1).replace('.', ',')} km/h` : '';
  }
}
function openSettings() {
  const c = getConfig();
  for (const [id, k] of Object.entries(SETTINGS_FIELDS)) $(id).value = c[k];
  for (const [id, m] of Object.entries(PACE_FIELDS)) $(id).value = state.settings.pace[m];
  $('setMinutes').value = state.settings.minutesPerHydrant;
  showKmh();
  showListInfo();
  $('dlgSettings').showModal();
}
Object.keys(PACE_FIELDS).forEach((id) => $(id).addEventListener('input', showKmh));
$('btnSettings').onclick = openSettings;
$('btnSettingsTop').onclick = openSettings;
$('btnTimes').onclick = openSettings;
$('dlgSettings').addEventListener('close', () => {
  const v = $('dlgSettings').returnValue;
  if (v === 'ok') {
    const c = getConfig();
    for (const [id, k] of Object.entries(SETTINGS_FIELDS)) c[k] = $(id).value.trim() || DEFAULTS[k];
    saveConfig(c);
    for (const [id, m] of Object.entries(PACE_FIELDS)) {
      const p = parseFloat($(id).value.replace(',', '.'));
      state.settings.pace[m] = p > 0 ? Math.min(p, 120) : DEFAULT_PACE[m];
    }
    const min = parseFloat($('setMinutes').value.replace(',', '.'));
    state.settings.minutesPerHydrant = min >= 0 ? Math.min(min, 600) : 10;
    renderAll();
    toast('Einstellungen gespeichert.', 'ok');
  } else if (v === 'reset') {
    resetConfig();
    state.settings.pace = { ...DEFAULT_PACE };
    state.settings.minutesPerHydrant = 10;
    renderAll();
    toast('Einstellungen zurückgesetzt.', 'ok');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    map.pm.disableDraw();
    if (pickingStart) { pickingStart = false; $('btnSetStart').classList.remove('active'); map.getContainer().style.cursor = ''; mapHint(''); }
  }
});

/** Stand der mitgelieferten Hydrantenliste anzeigen */
async function showListInfo() {
  const idx = await loadIndex();
  if (!idx) {
    $('setListInfo').textContent = 'Keine Hydrantenliste vorhanden – Hydranten werden immer live von OpenStreetMap geladen.';
    $('listInfo').textContent = '';
    return;
  }
  $('setListInfo').innerHTML = `${escHtml(idx.region)}: <b>${idx.total.toLocaleString('de-DE')}</b> Hydranten<br>`
    + `Zuletzt mit OpenStreetMap synchronisiert: <b>${fmtSync(idx.synced)}</b>`
    + '<br><span class="muted">Für Gebiete außerhalb Deutschlands oder mit Häkchen „Live“ wird direkt bei OpenStreetMap abgefragt.</span>';
  $('listInfo').textContent = `Hydrantenliste ${idx.region}: Stand ${fmtSync(idx.synced)}`;
}

/* ======================= Start ======================= */

restore();
showListInfo();
if (typeof state.view === 'number' && !state.groups[state.view]) state.view = 'overview';
renderAll(true);
