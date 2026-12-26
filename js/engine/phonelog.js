// The shift file (K5, ADR 0035): how Kerb behaved on this phone, recorded on the phone for the phone test. Lock changes
// with the fix's accuracy and speed and, on open, when the stop began; fix counts by accuracy; starts and install
// time; which "Where to" row was picked and how many letters were typed; battery. Counts and timings only: no place,
// point, query or name ever goes in, and a restore keeps only these keys and numbers. Kept in settings beside the log,
// never in it; the backup carries it as `phone`.

export const PHONE0 = { first_seen: null, installed: null, lock: [], boot: [], fixes: { n: 0, speed: 0, acc: {} },
  picks: { row: {}, letters: {} }, battery: [] };
const CAP = 2000;
const LOCKS = ['locked', 'open', 'unsure'];
const ACC = [[10, '10'], [20, '20'], [30, '30'], [65, '65']];
const iso = (ms) => new Date(ms).toISOString();
const push = (list, x) => [...list, x].slice(-CAP);
const bump = (o, k) => ({ ...o, [k]: (o[k] || 0) + 1 });
const num = (v) => (Number.isFinite(v) ? v : null);

/** A change of Fare's lock (`from` to `to`), with the fix that made it; on open, when the stop began (lockS.stoppedAt). */
export function noteLock(rec, from, to, fix, stoppedAt, now) {
  if (from === to) return rec;
  const e = { t: iso(now), to, acc: num(fix && fix.accuracy), speed: num(fix && fix.speed) };
  return { ...rec, lock: push(rec.lock, to === 'open' && stoppedAt != null ? { ...e, stoppedAt: iso(stoppedAt) } : e) };
}

/** One fix, counted by accuracy band and whether it gave a speed. */
export function noteFix(rec, fix) {
  const band = (ACC.find(([m]) => fix.accuracy <= m) || [0, 'more'])[1];
  return { ...rec, fixes: { n: rec.fixes.n + 1, speed: rec.fixes.speed + (num(fix.speed) != null ? 1 : 0), acc: bump(rec.fixes.acc, band) } };
}

/** A "Where to" pick: its row (1 is the top) and how many letters he had typed. */
export function notePick(rec, row, letters) {
  return { ...rec, picks: { row: bump(rec.picks.row, row), letters: bump(rec.picks.letters, letters) } };
}

/** A start: ms to the first painted pick, from the home screen or not, under a service worker or not. The first start
 * is the first visit. */
export function noteBoot(rec, { t, paint_ms, standalone, controlled }) {
  return { ...rec, first_seen: rec.first_seen || iso(t),
    boot: push(rec.boot, { t: iso(t), paint_ms: paint_ms == null ? null : Math.round(paint_ms), standalone: !!standalone, controlled: !!controlled }) };
}

/** The first time the offline copy was complete. */
export function noteInstalled(rec, now) {
  return rec.installed ? rec : { ...rec, installed: iso(now) };
}

/** Battery level (0 to 1) and charging, where the browser exposes them. */
export function noteBattery(rec, b, now) {
  return { ...rec, battery: push(rec.battery, { t: iso(now), level: b.level, charging: !!b.charging }) };
}

// K4 review: only the UTC form iso() writes; Date.parse alone takes text around a date
const when = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) && !Number.isNaN(Date.parse(v));
const list = (l, f) => (Array.isArray(l) ? l : []).map(f).filter(Boolean).slice(-CAP);
const counts = (o, ok) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {})
  .filter(([k, v]) => ok(k) && Number.isInteger(v) && v >= 0));
const whole = (k) => /^\d{1,3}$/.test(k);

/** A record from a backup or settings with only its own keys and numbers; PHONE0 when there is none. */
export function cleanPhone(x) {
  if (!x || typeof x !== 'object') return PHONE0;
  const f = x.fixes && typeof x.fixes === 'object' ? x.fixes : {}, p = x.picks && typeof x.picks === 'object' ? x.picks : {};
  return {
    first_seen: when(x.first_seen) ? x.first_seen : null, installed: when(x.installed) ? x.installed : null,
    lock: list(x.lock, (r) => (r && when(r.t) && LOCKS.includes(r.to) ? { t: r.t, to: r.to, acc: num(r.acc), speed: num(r.speed),
      ...(when(r.stoppedAt) ? { stoppedAt: r.stoppedAt } : {}) } : null)),
    boot: list(x.boot, (b) => (b && when(b.t) && (b.paint_ms === null || Number.isFinite(b.paint_ms)) && typeof b.standalone === 'boolean'
      && typeof b.controlled === 'boolean' ? { t: b.t, paint_ms: b.paint_ms, standalone: b.standalone, controlled: b.controlled } : null)),
    fixes: { n: Number.isInteger(f.n) ? f.n : 0, speed: Number.isInteger(f.speed) ? f.speed : 0,
      acc: counts(f.acc, (k) => ['10', '20', '30', '65', 'more'].includes(k)) },
    picks: { row: counts(p.row, whole), letters: counts(p.letters, whole) },
    battery: list(x.battery, (b) => (b && when(b.t) && Number.isFinite(b.level) && b.level >= 0 && b.level <= 1
      && typeof b.charging === 'boolean' ? { t: b.t, level: b.level, charging: b.charging } : null)),
  };
}

const canon = (o) => JSON.stringify(o, Object.keys(o).sort());
const union = (a, b) => {
  const seen = new Set(), out = [];
  for (const r of [...a, ...b]) { const k = canon(r); if (!seen.has(k)) { seen.add(k); out.push(r); } }
  return out.sort((x, y) => Date.parse(x.t) - Date.parse(y.t)).slice(-CAP);
};
const most = (a, b) => Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, Math.max(a[k] || 0, b[k] || 0)]));
const first = (a, b) => (a && b ? (Date.parse(a) <= Date.parse(b) ? a : b) : a || b || null);

/** Two records merged (a restore): each list entry once, in time order; counts from the fuller side, so a later backup
 * of the same phone counts nothing twice; the earliest first visit and install. Idempotent. */
export function mergePhone(a, b) {
  return { first_seen: first(a.first_seen, b.first_seen), installed: first(a.installed, b.installed),
    lock: union(a.lock, b.lock), boot: union(a.boot, b.boot),
    fixes: a.fixes.n >= b.fixes.n ? a.fixes : b.fixes,
    picks: { row: most(a.picks.row, b.picks.row), letters: most(a.picks.letters, b.picks.letters) },
    battery: union(a.battery, b.battery) };
}
