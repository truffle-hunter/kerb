// Position fixes. Real geolocation, or in dev mode a fixed `?pos=lon,lat` plus fixes pushed by tests.
import { dev, now } from './clock.js';

const q = new URLSearchParams(location.search);
export const devPos = dev && q.get('pos') ? q.get('pos').split(',').map(Number) : null;

// Dev mode: where the phone is, so tests can answer the fresh fix Kerb asks for on resume (none until a test sets it)
let devWhere = null;
export function setDevWhere(p) { devWhere = p; }
const fromDev = (onFix) => {
  const w = devWhere;
  if (w) queueMicrotask(() => onFix({ lon: w.lon, lat: w.lat, speed: 0, accuracy: 5, heading: null, t: now() }));
};

/**
 * watch(onFix, onError, {high}) -> {setHigh(bool), stop(), refresh()}; fixes are {lon, lat, speed, accuracy, heading, t}.
 * refresh() asks for one fresh fix now (ADR 0020, final review I1: a parked phone back from another app may send none
 * of its own, and Kerb's pick memo waits for one).
 */
export function watch(onFix, onError, { high = false } = {}) {
  if (devPos) {
    queueMicrotask(() => onFix({ lon: devPos[0], lat: devPos[1], speed: 0, accuracy: 5, t: now() }));
    return { setHigh() {}, stop() {}, refresh: () => fromDev(onFix) };
  }
  if (!('geolocation' in navigator)) {
    queueMicrotask(() => onError({ code: 0, message: 'This browser has no location service' }));
    return { setHigh() {}, stop() {}, refresh() {} };
  }
  let id = null, isHigh = high;
  const ok = (p) => onFix({ lon: p.coords.longitude, lat: p.coords.latitude, speed: p.coords.speed,
    accuracy: p.coords.accuracy, heading: p.coords.heading, t: now() }); // heading: the map's car (ADR 0011), memory only
  const start = () => {
    id = navigator.geolocation.watchPosition(ok, onError, { enableHighAccuracy: isHigh, maximumAge: 5000, timeout: 20000 });
  };
  start();
  return {
    setHigh(h) { if (h !== isHigh) { isHigh = h; navigator.geolocation.clearWatch(id); start(); } },
    stop() { navigator.geolocation.clearWatch(id); },
    refresh() { // an error here changes nothing: the watch goes on and reports its own errors
      if (dev && devWhere) fromDev(onFix);
      else navigator.geolocation.getCurrentPosition(ok, () => {}, { enableHighAccuracy: isHigh, maximumAge: 0, timeout: 20000 });
    },
  };
}
