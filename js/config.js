// Server-Konfiguration (in localStorage überschreibbar)

export const DEFAULTS = {
  overpass: 'https://overpass-api.de/api/interpreter',
  nominatim: 'https://nominatim.openstreetmap.org',
  osrmFoot: 'https://routing.openstreetmap.de/routed-foot',
  osrmCar: 'https://routing.openstreetmap.de/routed-car',
  osrmBike: 'https://routing.openstreetmap.de/routed-bike',
  tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
};

const KEY = 'hydrantenpflege.servers';

export function getConfig() {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY)) || {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveConfig(cfg) {
  const diff = {};
  for (const k of Object.keys(DEFAULTS)) if (cfg[k] && cfg[k] !== DEFAULTS[k]) diff[k] = cfg[k];
  localStorage.setItem(KEY, JSON.stringify(diff));
}

export function resetConfig() {
  localStorage.removeItem(KEY);
}

export function osrmBase(mode) {
  const c = getConfig();
  return mode === 'car' ? c.osrmCar : mode === 'bike' ? c.osrmBike : c.osrmFoot;
}
