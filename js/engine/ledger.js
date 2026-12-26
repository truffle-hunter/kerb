// The Next fare ledger (ADR 0029): every drop-off (Free) to the next hire, logged with two parked taps. Pure functions:
// stillness from fixes and ticks, the ledger's mode this shift, spells derived from the event stream (never stored),
// the event builders, and the past-tense lines Stats shows (ADR 0008). No coordinates are stored (ADR 0006).
import { distM } from './geo.js';
import { recommend } from './demand.js';
import { SOONEST_MS_KM } from './farecheck.js';

const MIN = 60000;
const ms = (x) => (typeof x === 'number' ? x : Date.parse(x));
const CHANNELS = ['hail', 'app', 'phone', 'priced']; // priced: a trip from Where to, logged by one answer (ADR 0039)

export const STILL0 = Object.freeze({ anchor: null, lastT: null, still: false });

/** Is the car still? A fix farther from the anchor than still_m plus its own accuracy means he moved: a good fix
 * (accuracy <= max_accuracy_m) becomes the new anchor, a coarse one clears it. A good fix also re-anchors with no anchor
 * or at a reported speed of move_mps or more, and refreshes lastT. A tick (fix null) changes nothing. Still once still_s
 * have passed since the anchor was set, while the last good fix is at most fix_max_age_s old: a parked phone may send
 * none. fastT is when Fare's lock last saw a fix at speed (fare.js fareLock, which believes a reported speed at any
 * accuracy, where this rule ignores a coarse fix): an anchor set at or before it is void, so a stop is proved again
 * from fixes after it (ADR 0034: the old anchor reopened the lock on the next speedless fix, and on a tick). A move
 * seen only as a shift between fixes stays this rule's own business: its radius absorbs GPS jitter. */
export function stillness(state, fix, now, P, fastT = null) {
  let { anchor, lastT } = state;
  if (anchor && fastT != null && anchor.since <= fastT) anchor = null;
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

/** The stop the car is in (ADR 0039): {p, since, uncertain} or null. It outlives stillness's anchor, which a parked
 * phone's wandering can move: a new anchor within same_stop_m is the same stop, unless the lock saw the car at speed
 * since (fastT) or a good fix puts it farther away. `gap` is the ms since the fix before this one: a stop first seen
 * after more than fix_max_age_s without fixes (Kerb was behind the sat nav) began at some time before, so it is marked. */
export function holdStop(held, still, fix, fastT, gap, P) {
  const near = P.trip ? P.trip.same_stop_m : 0;
  const left = held && ((fastT != null && fastT >= held.since)
    || (fix && fix.accuracy <= P.max_accuracy_m && distM(held.p, [fix.lon, fix.lat]) > near + fix.accuracy));
  if (held && !left) return held;
  return still.anchor ? { p: still.anchor.p, since: still.anchor.since, uncertain: gap > P.fix_max_age_s * 1000 } : null;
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

/** The latest a stop can begin and still be the priced trip's end (ADR 0039), in ms. */
export const tripLimit = (pickedAt, km, T) => ms(pickedAt) + (T.min_per_km * km + T.plus_min) * MIN;

/** What one tap writes about a priced trip (ADR 0039), in time order, each marked with when it was written. The tap is
 * his answer to the Meter box (`stop`: the stop he is in when he answers at the place, null anywhere else or when he says
 * they went somewhere else; `sure`: he gave a meter reading, so there was a trip) or Dropped off (`freeAt`). `pickedAt`
 * is when he picked the place, null when no trip was priced and driven.
 * - The hire, at the pick, unless one lies between the drop-off before the pick and the next one: a hail, app or phone
 *   tap or a rank fare is the same passenger's.
 * - The drop-off at the stop's start, when that is after the pick and inside the time limit and none is logged since.
 * - A drop-off tapped sooner after the pick than the trip could end is the passenger before's: it ends no trip here.
 * - By hand past the limit, with no trip, or with the hire already there: exactly the event a tap wrote before. */
export function tripEvents({ pickedAt, km, stop, freeAt, sure, events, waits, shift, now, near, shown, P }) {
  const T = P.trip, plain = freeAt ? [freeEvent(freeAt, shown)] : [];
  if (!T || !T.on || !shift || pickedAt == null) return plain;
  const pick = ms(pickedAt), limit = tripLimit(pickedAt, km, T), soonest = pick + km * SOONEST_MS_KM;
  if (pick < ms(shift.start) || (freeAt && (freeAt.getTime() > limit || freeAt.getTime() < soonest))) return plain;
  const inTime = !!stop && stop.since > pick && stop.since <= limit;
  if (!freeAt && !inTime && !sure) return [];
  const log = dropUndone(events), marks = (type) => log.filter((e) => e.type === type).map((e) => ms(e.t));
  const frees = marks('free'), hires = [...marks('hired'), ...waits.filter((w) => w.outcome === 'fare' && w.ended_at).map((w) => ms(w.ended_at))];
  const from = Math.max(ms(shift.start), ...frees.filter((t) => t <= pick)), next = Math.min(Infinity, ...frees.filter((t) => t > pick && t >= soonest));
  const at = isoOf(now), out = [];
  if (!hires.some((t) => t >= from && t < next)) out.push({ ...hiredEvent(new Date(pick), 'priced', null, near), detected_at: at });
  if (freeAt) return out.length ? [...out, { ...freeEvent(freeAt, shown), priced: true, detected_at: at }] : plain;
  if (inTime && next === Infinity) {
    out.push({ ...freeEvent(new Date(stop.since), shown), priced: true, detected_at: at, ...(stop.uncertain ? { start_uncertain: true } : {}) });
  }
  return out;
}

const priced = (e) => (e.type === 'free' && e.priced === true) || (e.type === 'hired' && e.channel === 'priced');

/** "Not a drop-off" (ADR 0039): takes back the priced drop-off at `since` and the hire written with it, or null when the
 * drop-off there is not a priced one. It names times, and only priced events answer to it. */
export function undoEvent(now, events, since) {
  const log = dropUndone(events), last = log.findLast((e) => e.type === 'free' && priced(e) && e.t === since);
  return last ? { type: 'undo', t: isoOf(now), of: log.filter((e) => priced(e) && e.detected_at === last.detected_at).map((e) => e.t) } : null;
}

/** The log without what he took back, and without the taking back: what every reader of drop-offs and hires reads. An
 * undo reaches only what was written before it, so the same trip logged again later stays. */
export function dropUndone(events) {
  const undos = events.filter((e) => e.type === 'undo');
  if (!undos.length) return events;
  return events.filter((e) => e.type !== 'undo' && !(priced(e) && undos.some((u) => u.of.includes(e.t) && ms(e.detected_at) <= ms(u.t))));
}

/** The meter's figures for the shift that ended at `t`; `writtenAt` when he typed them later than that. */
export function meterEvent(t, hires, faresEur, writtenAt = null) {
  const h = whole(hires, 'hires'), f = whole(faresEur, 'fares_eur');
  if (h === null && f === null) throw new Error('ledger: a meter entry needs hires or fares');
  return { type: 'meter', t: isoOf(t), hires: h, fares_eur: f, ...(writtenAt ? { detected_at: isoOf(writtenAt) } : {}) };
}

/** The meter's figures of each ended shift that has them: the latest typed for exactly its end, so one typed before Still
 * on shift is not taken for the whole shift. */
export function shiftFigures(shifts, events) {
  const at = new Map();
  for (const e of events) if (e.type === 'meter') at.set(ms(e.t), e);
  return new Map(shifts.filter((s) => s.end && at.has(ms(s.end))).map((s) => [s, at.get(ms(s.end))]));
}

/** The last shift that ended, while it has no meter figure at its end and for showH hours after Kerb ended it (as the
 * bar's summary), else null: a shift that ended by itself never showed End shift's boxes. */
export function meterMissing(shifts, events, now, showH) {
  const last = shifts.findLast((s) => s.end);
  if (!last || now - ms(last.end_written || last.end) > showH * 60 * MIN) return null;
  return shiftFigures([last], events).size ? null : last;
}

const ORDER = ['hail', 'rank', 'app', 'phone', 'priced'];

/** "Your last N next fares came a median M min after the drop-off (h hail, r rank, ...)." Null under show_min. Then how
 * many gaps before a priced trip countable() left out, and why (ADR 0039). */
export function spellsLine(spells, P, leftOut = 0) {
  const out = leftOut ? `${leftOut} gap${leftOut === 1 ? '' : 's'} before a priced trip ${leftOut === 1 ? 'is left out: it counts' : 'are left out: they count'} `
    + `in shifts where your log holds ${Math.round(P.trip.cover * 10)} in 10 of the meter's hires.` : null;
  const hired = spells.filter((s) => s.ended === 'hired').slice(-P.last_n);
  if (hired.length < P.show_min) return out;
  const v = hired.map((s) => s.empty_min).sort((a, b) => a - b), k = v.length >> 1;
  const median = v.length % 2 ? v[k] : (v[k - 1] + v[k]) / 2;
  const by = ORDER.map((c) => [c, hired.filter((s) => s.channel === c).length]).filter(([, n]) => n > 0);
  return `Your last ${hired.length} next fares came a median ${median < 1 ? '<1' : Math.round(median)} min after the drop-off (${by.map(([c, n]) => `${n} ${c}`).join(', ')}).${out ? ` ${out}` : ''}`;
}

/** The latest meter hires figure of each shift that has one, by shift (the meter's t is the shift end). */
function meteredShifts(events, shifts) {
  const metered = new Map();
  for (const e of events) {
    if (e.type !== 'meter' || e.hires === null) continue;
    const sh = shiftOf(shifts, ms(e.t));
    if (sh && (!metered.has(sh) || ms(e.t) >= ms(metered.get(sh).t))) metered.set(sh, e);
  }
  return metered;
}

/** The spells a median, or ADR 0030's cap, may count (ADR 0039 rule 8). A fare he neither priced nor tapped makes the gap
 * before the next priced trip too long, so a spell ended by one counts only in a shift where the log holds at least
 * trip.cover of the next fares the meter counted. Every other spell stays. */
export function countable(spells, events, shifts, P) {
  const isPriced = (s) => s.ended === 'hired' && s.channel === 'priced';
  if (!spells.some(isPriced)) return spells;
  const metered = meteredShifts(events, shifts), logged = new Map();
  for (const s of spells) {
    const sh = s.ended === 'hired' && shiftOf(shifts, ms(s.hired_at));
    if (sh) logged.set(sh, (logged.get(sh) || 0) + 1);
  }
  const full = (sh) => metered.has(sh) && metered.get(sh).hires > 1 && logged.get(sh) >= P.trip.cover * (metered.get(sh).hires - 1);
  return spells.filter((s) => !isPriced(s) || full(shiftOf(shifts, ms(s.hired_at))));
}

/** "Logged x of y next fares (z%): ..." over the shifts with a meter hires figure (the latest per shift; the meter's t
 * is the shift end). A shift's first hire follows no drop-off, so y is the meter's hires less one per shift. Null when
 * no shift has a figure, or y is 0. */
export function coverageLine(spells, events, shifts) {
  const metered = meteredShifts(events, shifts);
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
/** The fares box in whole euro: the meter shows cents, so "212.50" and "212,5" are read and rounded. "1,010" is not: it
 * could be a thousand or a slip. */
export function meterEuro(text) {
  const m = /^\s*€?\s*(\d+)(?:[.,](\d{1,2}))?\s*$/.exec(String(text));
  return m ? Math.round(Number(`${m[1]}.${m[2] || 0}`)) : null;
}
