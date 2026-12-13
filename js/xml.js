// Speichern/Laden des Projektzustands als XML

export const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

const cdata = (s) => '<![CDATA[' + String(s).replace(/]]>/g, ']]]]><![CDATA[>') + ']]>';

/**
 * state -> XML-Text.
 * scope: 'all' oder Index einer Gruppe (dann nur diese Gruppe und ihre Hydranten)
 */
export function stateToXml(state, scope = 'all') {
  const s = state.settings;
  const groups = scope === 'all' ? state.groups : [state.groups[scope]].filter(Boolean);
  const ids = scope === 'all' ? null : new Set(groups.flatMap((g) => g.hydrantIds));
  const hydrants = ids ? state.hydrants.filter((h) => ids.has(h.id)) : state.hydrants;
  const L = [];
  L.push('<?xml version="1.0" encoding="UTF-8"?>');
  L.push(`<hydrantenplanung version="1" erstellt="${new Date().toISOString()}" ansicht="${scope === 'all' ? 'uebersicht' : 'gruppe-' + (scope + 1)}">`);
  L.push(`  <einstellungen gruppen="${s.groupCount}" modus="${esc(s.mode)}" rundtour="${!!s.roundTrip}" minutenJeHydrant="${s.minutesPerHydrant}" minutenJeKmFuss="${s.pace?.foot ?? ''}" minutenJeKmFahrrad="${s.pace?.bike ?? ''}" minutenJeKmFahrzeug="${s.pace?.car ?? ''}" ausgleich="${esc(s.balance)}" titel="${esc(s.title || '')}"/>`);
  if (s.start) L.push(`  <startpunkt lat="${s.start.lat}" lon="${s.start.lon}" name="${esc(s.start.name || '')}"/>`);
  if (state.area) L.push(`  <gebiet name="${esc(state.areaName || '')}">${cdata(JSON.stringify(state.area))}</gebiet>`);
  L.push(`  <hydranten anzahl="${hydrants.length}">`);
  for (const h of hydrants) {
    L.push(`    <hydrant id="${esc(h.id)}" lat="${h.lat}" lon="${h.lon}" nummer="${esc(h.ref)}" quelle="${esc(h.source)}" ausgeschlossen="${!!h.excluded}">`);
    if (h.address) L.push(`      <adresse>${esc(h.address)}</adresse>`);
    if (h.description) L.push(`      <beschreibung>${esc(h.description)}</beschreibung>`);
    L.push('    </hydrant>');
  }
  L.push('  </hydranten>');
  L.push(`  <gruppen anzahl="${groups.length}">`);
  for (const g of groups) {
    L.push(`    <gruppe name="${esc(g.name)}" farbe="${esc(g.color)}" modus="${esc(g.mode || s.mode)}" strecke="${Math.round(g.distance || 0)}" fahrzeit="${Math.round(g.duration || 0)}" geschaetzt="${!!g.estimated}">`);
    g.hydrantIds.forEach((id, i) => L.push(`      <stopp nr="${i + 1}" hydrant="${esc(id)}"/>`));
    if (g.geometry?.length) L.push(`      <linie>${g.geometry.map((c) => c[0].toFixed(6) + ',' + c[1].toFixed(6)).join(' ')}</linie>`);
    if (g.legs?.length) L.push(`      <abschnitte>${g.legs.map((l) => Math.round(l.distance) + ':' + Math.round(l.duration)).join(' ')}</abschnitte>`);
    L.push('    </gruppe>');
  }
  L.push('  </gruppen>');
  L.push('</hydrantenplanung>');
  return L.join('\n');
}

const attr = (el, name, def = '') => (el && el.hasAttribute(name) ? el.getAttribute(name) : def);
const bool = (v) => v === 'true' || v === '1';

/** XML-Text -> Zustandsobjekt (Teilmenge, wird von app.js übernommen) */
export function xmlToState(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('Die Datei ist kein gültiges XML.');
  const root = doc.documentElement;
  if (root.nodeName !== 'hydrantenplanung') throw new Error('Unbekanntes XML-Format (erwartet <hydrantenplanung>).');
  const e = root.getElementsByTagName('einstellungen')[0];
  const sp = root.getElementsByTagName('startpunkt')[0];
  const settings = {
    groupCount: parseInt(attr(e, 'gruppen', '3'), 10) || 3,
    mode: attr(e, 'modus', 'foot'),
    roundTrip: bool(attr(e, 'rundtour', 'false')),
    minutesPerHydrant: parseFloat(attr(e, 'minutenJeHydrant', '10')) || 0,
    pace: Object.fromEntries([['foot', 'minutenJeKmFuss'], ['bike', 'minutenJeKmFahrrad'], ['car', 'minutenJeKmFahrzeug']]
      .map(([k, a]) => [k, parseFloat(attr(e, a, ''))]).filter(([, v]) => v > 0)),
    balance: attr(e, 'ausgleich', 'count'),
    title: attr(e, 'titel', ''),
    start: sp ? { lat: +attr(sp, 'lat'), lon: +attr(sp, 'lon'), name: attr(sp, 'name') } : null,
  };
  const ge = root.getElementsByTagName('gebiet')[0];
  let area = null, areaName = '';
  if (ge) {
    try { area = JSON.parse(ge.textContent); } catch { area = null; }
    areaName = attr(ge, 'name');
  }
  const hydrants = [...root.getElementsByTagName('hydrant')].map((h) => ({
    id: attr(h, 'id'),
    lat: +attr(h, 'lat'),
    lon: +attr(h, 'lon'),
    ref: attr(h, 'nummer'),
    source: attr(h, 'quelle', 'import'),
    excluded: bool(attr(h, 'ausgeschlossen')),
    address: h.getElementsByTagName('adresse')[0]?.textContent || '',
    description: h.getElementsByTagName('beschreibung')[0]?.textContent || '',
  })).filter((h) => isFinite(h.lat) && isFinite(h.lon));
  const groups = [...root.getElementsByTagName('gruppe')].map((g) => {
    const line = g.getElementsByTagName('linie')[0]?.textContent.trim();
    const legs = g.getElementsByTagName('abschnitte')[0]?.textContent.trim();
    return {
      name: attr(g, 'name'),
      color: attr(g, 'farbe'),
      mode: attr(g, 'modus', ''),
      distance: +attr(g, 'strecke', '0'),
      duration: +attr(g, 'fahrzeit', '0'),
      estimated: bool(attr(g, 'geschaetzt')),
      hydrantIds: [...g.getElementsByTagName('stopp')].map((s) => attr(s, 'hydrant')),
      geometry: line ? line.split(/\s+/).map((p) => p.split(',').map(Number)) : [],
      legs: legs ? legs.split(/\s+/).map((p) => { const [d, t] = p.split(':').map(Number); return { distance: d, duration: t }; }) : [],
    };
  });
  return { settings, area, areaName, hydrants, groups, view: attr(root, 'ansicht', 'uebersicht') };
}
