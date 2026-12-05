// The driver's own history at a rank (ADR 0008): the only minutes Kerb shows. Past tense, with a count, from the
// driver's confirmed waits; never a forecast and never blended into the demand level (ADR 0002 as amended).
import { dublinParts } from './time.js';

const WEEKS = 12;     // older waits say little about the rank today
const LAST = 8;       // the most recent waits used
const MIN_N = 3;      // fewer than this: no summary line
const band = (d) => Math.floor(dublinParts(d).hour / 4); // the six 4-hour bands of Stats

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`);
// time at the rank only bounds the wait for a fare from below when it didn't end in one, or its start/end is unsure
const atLeastOne = (w) => w.outcome !== 'fare' || !!(w.end_uncertain || w.start_uncertain);

/**
 * Confirmed waits at `stand` from the last 12 weeks, most recent first. The summary uses the last 8 from the same
 * 4-hour band as `now` when there are 3 or more of those, otherwise the last 8 at any hour.
 */
export function ownHistory(waits, stand, now) {
  const since = now - WEEKS * 7 * 86400000;
  const all = waits.filter((w) => w.stand === stand && w.confirmed !== false && !w.off_shift && Number.isFinite(w.wait_min)
    && Date.parse(w.joined_at) >= since && Date.parse(w.joined_at) <= now)
    .sort((a, b) => Date.parse(b.joined_at) - Date.parse(a.joined_at));
  const sameBand = all.filter((w) => band(new Date(w.joined_at)) === band(now));
  const inBand = sameBand.length >= MIN_N;
  const used = (inBand ? sameBand : all).slice(0, LAST);
  return {
    n: used.length, all: all.length, inBand,
    median: used.length ? median(used.map((w) => w.wait_min)) : null,
    atLeast: used.length > 0 && used.filter(atLeastOne).length * 2 >= used.length,
    fares: used.filter((w) => w.outcome === 'fare').length,
    recent: all.slice(0, MIN_N - 1).map((w) => w.wait_min),
  };
}

/** "Your last 6 waits here: usually 12 min, 5 ended in a fare", or null under 3 waits. "At least" when half or more
 * didn't end in a fare (or had an unsure start or end): then the minutes only bound the wait for a fare. */
export function historyLine(h) {
  if (!h || h.n < MIN_N) return null;
  return `Your last ${h.n} waits here${h.inBand ? ' around this time' : ''}: usually ${h.atLeast ? 'at least ' : ''}${fmt(h.median)}`
    + `, ${h.fares} ended in a fare`;
}

/** For the detail sheet under 3 waits: "You've logged 2 waits here: 14 and 9 min." */
export function fewLine(h) {
  if (!h || h.all === 0 || h.n >= MIN_N) return null;
  const mins = h.recent.map((m) => Math.round(m));
  return h.all === 1 ? `You've logged 1 wait here: ${mins[0]} min.` : `You've logged ${h.all} waits here: ${mins.join(' and ')} min.`;
}

const SHADOW_OVERALL = 8; // waits in all before his overall usual exists (ADR 0022 §5)

/**
 * ADR 0022 §5: Kerb's order with his own history as a ±1 tie-break, logged at each join and scored on the laptop only
 * (nothing on screen changes). From his confirmed, on-shift waits with a length, any outcome: a stand whose usual (the
 * median of 3 or more there) is below his overall usual (the median of 8 or more) moves up one place, above it down
 * one. The sort is stable, so only opposing nudges swap two neighbours. Null without an overall usual, or when no stand
 * in `order` has a usual of its own.
 */
export function shadowOrder(order, waits) {
  const ok = waits.filter((w) => w.confirmed !== false && !w.off_shift && Number.isFinite(w.wait_min));
  if (ok.length < SHADOW_OVERALL) return null;
  const overall = median(ok.map((w) => w.wait_min));
  const nudge = new Map();
  for (const id of order) {
    const here = ok.filter((w) => w.stand === id).map((w) => w.wait_min);
    if (here.length >= MIN_N) nudge.set(id, Math.sign(median(here) - overall));
  }
  if (!nudge.size) return null;
  return order.map((id, i) => ({ id, i, key: i + (nudge.get(id) || 0) }))
    .sort((a, b) => a.key - b.key || a.i - b.i).map((x) => x.id);
}

const RANGE_MIN = 8; // waits before the detail sheet shows their range (ADR 0022 §6)

/** ADR 0022 §6, for the detail sheet only: "Your 14 waits here: 8–25 min.", the shortest and longest of his confirmed,
 * on-shift waits here in the last 12 weeks, any outcome, whose start and end Kerb saw, each rounded to the minute; null
 * under 8 of them. Past tense with its count, never a forecast. */
export function rangeLine(waits, stand, now) {
  const since = now - WEEKS * 7 * 86400000;
  const mins = waits.filter((w) => w.stand === stand && w.confirmed !== false && !w.off_shift && Number.isFinite(w.wait_min)
    && !w.start_uncertain && !w.end_uncertain && Date.parse(w.joined_at) >= since && Date.parse(w.joined_at) <= now)
    .map((w) => Math.round(w.wait_min));
  if (mins.length < RANGE_MIN) return null;
  const lo = Math.min(...mins), hi = Math.max(...mins);
  return `Your ${mins.length} waits here: ${hi >= 60 ? `${fmt(lo)} to ${fmt(hi)}` : `${lo}–${hi} min`}.`;
}
