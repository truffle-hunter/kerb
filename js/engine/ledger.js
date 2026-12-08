// The Next fare ledger (ADR 0029): every drop-off (Free) to the next hire, logged with two parked taps. Pure functions:
// stillness from fixes and ticks, the ledger's mode this shift, spells derived from the event stream (never stored),
// the event builders, and the past-tense lines Stats shows (ADR 0008). No coordinates are stored (ADR 0006).
import { distM } from './geo.js';
import { recommend } from './demand.js';

const MIN = 60000;
const ms = (x) => (typeof x === 'number' ? x : Date.parse(x));
const CHANNELS = ['hail', 'app', 'phone'];

export const STILL0 = Object.freeze({ anchor: null, lastT: null, still: false });

/** Is the car still? A fix farther from the anchor than still_m plus its own accuracy means he moved: a good fix
 * (accuracy <= max_accuracy_m) becomes the new anchor, a coarse one clears it. A good fix also re-anchors with no anchor
 * or at a reported speed of move_mps or more, and refreshes lastT. A tick (fix null) changes nothing. Still once still_s
 * have passed since the anchor was set, while the last good fix is at most fix_max_age_s old: a parked phone may send
 * none. */
export function stillness(state, fix, now, P) {
  let { anchor, lastT } = state;
  if (fix && fix.accuracy != null) {
    const p = [fix.lon, fix.lat];
    const moved = !!anchor && distM(anchor.p, p) > P.still_m + fix.accuracy;
    if (fix.accuracy <= P.max_accuracy_m) {
      if (!anchor || moved || (fix.speed != null && fix.speed >= P.move_mps)) anchor = { p, since: fix.t };
      lastT = fix.t;
    } else if (moved) anchor = null;
  }
  const still = !!anchor && now - anchor.since >= P.still_s * 1000 && now - lastT <= P.fix_max_age_s * 1000;
  return { anchor, lastT, still };
}

/** The ledger's mode this shift, from its latest mark: a free, a hired, or a rank wait that ended in a fare. */
export function ledgerState(events, waits, shiftStart) {
  const from = ms(shiftStart);
  const marks = [
    ...events.filter((e) => e.type === 'free' || e.type === 'hired').map((e) => ({ mode: e.type, t: e.t })),
    ...waits.filter((w) => w.outcome === 'fare' && w.ended_at).map((w) => ({ mode: 'hired', t: w.ended_at })),
  ].filter((m) => ms(m.t) >= from);
  if (!marks.length) return { mode: 'none', since: null };
  const last = marks.reduce((a, b) => (ms(b.t) >= ms(a.t) ? b : a));
  return { mode: last.mode, since: last.t };
}

const shiftOf = (shifts, t) => shifts.findLast((s) => ms(s.start) <= t && (!s.end || t <= ms(s.end)));

/** Spells, one per free in time order. Each ends at the first after it of: a hired tap; a rank wait that ended in a
 * fare after the Free (channel rank, near its stand, no distance; its join may be backdated before the Free, ADR 0029); the next free (unpaired); the end of the
 * shift that holds the Free (shift_end). Otherwise it is open (ended null). Only hired spells have an empty_min.
 * Every time is parsed once and the hires and rank fares are searched in time order, so a long log stays fast (C10
 * final review I2). On a tie the earlier kind wins, as listed: hires in log order, then rank fares, then the next free,
 * then the shift end. */
export function deriveSpells(events, waits, shifts) {
  const frees = events.filter((e) => e.type === 'free').map((e) => ({ e, t: ms(e.t) })).sort((a, b) => a.t - b.t);
  const ends = [
    ...events.filter((e) => e.type === 'hired').map((h) => ({ t: ms(h.t), hired_at: h.t, channel: h.channel, km_from_free: h.km_from_free, near: h.near })),
    ...waits.filter((w) => w.outcome === 'fare' && w.ended_at)
      .map((w) => ({ t: ms(w.ended_at), hired_at: w.ended_at, channel: 'rank', km_from_free: null, near: [w.stand] })),
  ].map((x, i) => ({ ...x, i })).sort((a, b) => a.t - b.t || a.i - b.i);
  const spans = shifts.map((s) => ({ start: ms(s.start), end: s.end ? ms(s.end) : null }));
  const shiftOf = (t) => spans.findLast((s) => s.start <= t && (s.end === null || t <= s.end));
  const after = (t) => { // the first hire or rank fare strictly after t
    let lo = 0, hi = ends.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid].t > t) hi = mid; else lo = mid + 1; }
    return ends[lo] || null;
  };
  return frees.map(({ e: f, t: ft }, i) => {
    const spell = { free_at: f.t, shown: f.shown, hired_at: null, channel: null, empty_min: null, km_from_free: null, near: [], ended: null };
    const sh = shiftOf(ft);
    let first = after(ft);
    if (frees[i + 1] && (!first || frees[i + 1].t < first.t)) first = { t: frees[i + 1].t, ended: 'unpaired' };
    const end = !sh ? ft : sh.end;
    if (end !== null && (!first || end < first.t)) first = { t: end, ended: 'shift_end' };
    if (!first) return spell;
    if (first.ended) return { ...spell, ended: first.ended };
    return { ...spell, ended: 'hired', hired_at: first.hired_at, channel: first.channel, km_from_free: first.km_from_free,
      near: first.near, empty_min: Math.round((first.t - ft) / MIN * 10) / 10 };
  });
}

// a drop-off is a passenger's destination: distances about it are kept to 0.5 km (ADR 0029)
const half = (km) => Math.round(km * 2) / 2;
const isoOf = (t) => {
  if (!(t instanceof Date) || Number.isNaN(t.getTime())) throw new Error(`ledger: expected a Date, got ${t}`);
  return t.toISOString();
};
const whole = (x, what) => {
  if (x === null) return null;
  if (!Number.isInteger(x) || x < 0) throw new Error(`ledger: ${what} must be a whole number of at least 0, got ${x}`);
  return x;
};

export function freeEvent(t, shown) {
  if (!shown || typeof shown !== 'object') throw new Error('ledger: a free needs its shown record');
  return { type: 'free', t: isoOf(t), shown };
}

export function hiredEvent(t, channel, kmFromFree, near) {
  if (!CHANNELS.includes(channel)) throw new Error(`ledger: channel must be one of ${CHANNELS.join(', ')}, got ${channel}`);
  if (kmFromFree !== null && !(Number.isFinite(kmFromFree) && kmFromFree >= 0)) throw new Error(`ledger: km_from_free must be a distance or null, got ${kmFromFree}`);
  if (!Array.isArray(near)) throw new Error('ledger: near must be a list of stand ids');
  return { type: 'hired', t: isoOf(t), channel, km_from_free: kmFromFree === null ? null : half(kmFromFree), near: near.slice(0, 5) };
}

export function meterEvent(t, hires, faresEur) {
  const h = whole(hires, 'hires'), f = whole(faresEur, 'fares_eur');
  if (h === null && f === null) throw new Error('ledger: a meter entry needs hires or fares');
  return { type: 'meter', t: isoOf(t), hires: h, fares_eur: f };
}

const ORDER = ['hail', 'rank', 'app', 'phone'];

/** "Your last N next fares came a median M min after the drop-off (h hail, r rank, ...)." Null under show_min. */
export function spellsLine(spells, P) {
  const hired = spells.filter((s) => s.ended === 'hired').slice(-P.last_n);
  if (hired.length < P.show_min) return null;
  const v = hired.map((s) => s.empty_min).sort((a, b) => a - b), k = v.length >> 1;
  const median = v.length % 2 ? v[k] : (v[k - 1] + v[k]) / 2;
  const by = ORDER.map((c) => [c, hired.filter((s) => s.channel === c).length]).filter(([, n]) => n > 0);
  return `Your last ${hired.length} next fares came a median ${median < 1 ? '<1' : Math.round(median)} min after the drop-off (${by.map(([c, n]) => `${n} ${c}`).join(', ')}).`;
}

/** "Logged x of y next fares (z%): ..." over the shifts with a meter hires figure (the latest per shift; the meter's t
 * is the shift end). A shift's first hire follows no drop-off, so y is the meter's hires less one per shift. Null when
 * no shift has a figure, or y is 0. */
export function coverageLine(spells, events, shifts) {
  const metered = new Map();
  for (const e of events) {
    if (e.type !== 'meter' || e.hires === null) continue;
    const sh = shiftOf(shifts, ms(e.t));
    if (sh && (!metered.has(sh) || ms(e.t) >= ms(metered.get(sh).t))) metered.set(sh, e);
  }
  const figs = [...metered.values()];
  const H = figs.reduce((n, e) => n + e.hires, 0), y = figs.reduce((n, e) => n + Math.max(0, e.hires - 1), 0);
  if (!y) return null;
  const x = spells.filter((s) => s.ended === 'hired' && metered.has(shiftOf(shifts, ms(s.hired_at)))).length;
  return `Logged ${x} of ${y} next fares (${Math.min(100, Math.round((100 * x) / y))}%): your meter counted ${H} hires, and a shift's first hire follows no drop-off.`;
}

/** The hidden shadow of Kerb's advice at a Free (ADR 0029): the glance's top pick, the top pick with the let-out weight
 * at 0 (away), and the nearest stand by road whose demand carries a let-out now. `opts` are the glance's recommend
 * options. Every km is kept to 0.5. Nothing about it is displayed. */
export function shownRecord(stands, now, ctx, kmById, opts) {
  const R = ctx.params.rank, D = ctx.params.demand;
  const top = recommend(stands, now, ctx, kmById, { ...opts, n: R.n })[0];
  const awayCtx = { ...ctx, params: { ...ctx.params, demand: { ...D, kind_weight: { ...D.kind_weight, event: 0 } } } };
  const away = recommend(stands, now, awayCtx, kmById, { ...opts, n: R.n })[0];
  const letout = recommend(stands, now, ctx, kmById, { ...opts, n: 400 })
    .filter((r) => r.demand.detail.triggers.some((t) => t.kind === 'event')).sort((a, b) => a.km - b.km)[0];
  const at = (r) => (r ? { id: r.stand.id, km: half(r.km) } : null);
  return { top: top ? { ...at(top), level: top.demand.level } : null, away: at(away), letout: at(letout),
    byArrival: top ? top.byArrival : null, reach_km: R.event_reach_km ?? null };
}

/** The stands a hire is near: ids of those whose head is within m metres of p ([lon, lat]), nearest first, at most 5. */
export function nearIds(stands, p, m) {
  return stands.filter((s) => s.head).map((s) => [s.id, distM(s.head, p)]).filter(([, d]) => d <= m)
    .sort((a, b) => a[1] - b[1]).slice(0, 5).map(([id]) => id);
}

/** A meter box's text as a whole number of at least 0, or null (empty or unreadable: ignored, ADR 0029). */
export const meterInput = (text) => (/^\d+$/.test(String(text).trim()) ? Number(String(text).trim()) : null);
