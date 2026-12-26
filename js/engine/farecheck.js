// "Meter?" (K4, docs/roadmap-k.md; design 2026-12-14 §8): a priced Where-to trip becomes one meter reading. The quote is
// frozen on the phone while the open Fare sheet prices a pick and kept once the sheet shuts, so a trip repriced later
// (another rate, new data) is judged by what he was shown. It holds numbers only: no place, no point, no typed text
// (§9); the place's name is held in memory by main.js until he answers, never stored.
import { distM } from './geo.js';
import { wholeEuros } from './fare.js';
import { WINDOW } from './fareverdict.js';

export const DUE_MS = 3 * 3600000; // the box is offered within 3 hours of the pick (§8)
export const SOONEST_MS_KM = 30000; // no trip is over sooner than half a minute a km after the pick
export const NEAR_M = 500; // K4 review: parked this near the place he picked is at the drop-off; this far from the pick, driven

/** The quote his meter will be judged by, or null when nothing is priced: Kerb's own meter range for the trip in
 * whole euros (extras and tolls apart, as the verdict scores the meter less extras), its floor, the extras and tolls
 * Kerb priced, the km to the half (ADR 0029's rule), the rate line and order, and the state he was shown. */
export function freeze(model, km, now, shown) {
  const half = Math.round(km * 2) / 2;
  if (!model || !model.ok || !model.meter || !(half >= 0.5)) return null; // K4 review: never a 0 km quote
  const { low, high } = wholeEuros(model.meter.lowCents, model.meter.highCents);
  const tolls = (model.tolls || []).reduce((a, c) => a + (c.on ? c.low || 0 : 0), 0);
  return { t: new Date(now).toISOString(), km: half, rate: model.rate, order: model.order,
    floor: Math.floor(model.meter.lowCents / 100), low, high, shown, extras_cents: model.extras || 0, tolls_cents: tolls };
}

/** The quote after the sheet prices again: while it is open he is still choosing, so it follows; once shut, what he
 * was shown stands (K4 start: a repriced trip leaves the frozen quote unchanged). An unpriced moment keeps it. */
export function refreeze(prev, model, km, now, shown, open) {
  const q = open ? freeze(model, km, now, shown) : null;
  if (!q) return prev;
  return prev && JSON.stringify({ ...q, t: prev.t }) === JSON.stringify(prev) ? prev : q; // the same numbers: kept
}

/** His meter as typed, in cents: "23.40", "23,4", "€23", up to €999.99; null for anything else. */
export function euros(text) {
  const m = /^\s*€?\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*$/.exec(text || '');
  return m ? +m[1] * 100 + (m[2] ? +m[2].padEnd(2, '0') : 0) : null;
}

/** Parked at the place he picked: within NEAR_M of it. False without a fix, or once Kerb no longer holds the place. */
export const nearPlace = (here, to) => !!(to && here) && distM(here, to) <= NEAR_M;

/** The trip was driven since the pick: the lock saw the car move after it, or he is NEAR_M from where the trip was priced
 * from; with that point lost (Kerb was reloaded), Kerb opened again after the pick. */
export function driven(quote, movedAt, bootAt, here, pick) {
  const t = Date.parse(quote.t);
  return (movedAt != null && movedAt > t) || (pick ? !!here && distM(here, pick) >= NEAR_M : bootAt != null && bootAt > t);
}

/** Whether to ask now (K4 review, Fable 2026-12-15): a quote under 3 hours old, the lock open (he is parked), the trip
 * driven since the pick, and the trip over. Over: parked
 * NEAR_M from the place he picked and at least half a minute a km since the pick; anywhere else (he went somewhere else,
 * or Kerb no longer holds the place), two minutes a km (30 km/h), so a red light on the way asks nothing. The pick and
 * the place are [lon, lat] held in memory only; `here` is the last fix. */
export function due(quote, lock, movedAt, bootAt, now, here = null, pick = null, to = null) {
  if (!quote || lock !== 'open') return false;
  const since = now - Date.parse(quote.t);
  if (since > DUE_MS) return false;
  return driven(quote, movedAt, bootAt, here, pick) && since >= quote.km * (nearPlace(here, to) ? SOONEST_MS_KM : 120000);
}

/** The row his answer makes, in its own list beside the receipts: the frozen quote with the meter in cents, or a
 * skip (null), and his "we went somewhere else" tick. */
export function reading(quote, meterCents, changed) {
  return { kind: 'fare_check', ...quote, meter_cents: meterCents, changed: !!changed, ...(meterCents == null ? { skipped: true } : {}) };
}

export const LABEL_FLOOR = 'The least the meter can read for this distance. Traffic adds to it.';

/** The priced model as his readings say to show it (design §3): Floor gives "From €N", the least the meter can read,
 * with its label (and no "from 20:00" range); Checked keeps the range and names the count; Guess is as priced. */
export function shownAs(m, v) {
  if (!m || !m.ok || v.state === 'guess') return m;
  if (v.state === 'floor') return { ...m, from: m.range.low, label: LABEL_FLOOR, soon: null };
  return { ...m, label: `Checked: ${v.inside} of your last ${v.n} inside` };
}

/** Stats' line on his readings (design §8), in the past tense: how many, inside, above the top, below, the median
 * miss, the boxes skipped (many skipped means unproven), and what the state is; null when there are none. */
export function checksLine(v) {
  if (!v.n && !v.skipped) return null;
  const skipped = v.skipped ? `${v.skipped} box${v.skipped === 1 ? '' : 'es'} skipped` : '';
  if (!v.n) return `${skipped}, no meter readings yet.`;
  const head = v.n >= WINDOW ? `Your last ${v.n} meter readings` : `${v.n} meter reading${v.n === 1 ? '' : 's'}`;
  const miss = v.miss_cents != null ? `; the median miss was €${(v.miss_cents / 100).toFixed(2)}` : '';
  const state = v.state === 'checked' ? 'The range shows as checked.'
    : v.state === 'floor' ? `Too many fell outside, so Kerb shows only the least the meter can read until 16 of the last ${WINDOW} are inside and at most 2 above.`
    : v.n < WINDOW ? `Under ${WINDOW} readings, so the range stays a guess.` : `The range stays a guess until 16 of the last ${WINDOW} are inside.`;
  return `${head}: ${v.inside} ${v.inside === 1 ? 'was' : 'were'} inside Kerb's range, ${v.above || 'none'} above its top, `
    + `${v.below || 'none'} below${miss}.${skipped ? ` ${skipped}.` : ''} ${state}`;
}
