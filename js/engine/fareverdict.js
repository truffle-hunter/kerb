// The fare verdict over his "Meter?" readings (K4, docs/roadmap-k.md; design 2026-12-14 §3 and §8): computed on the
// phone, identical to the laptop scorer's tools/score/fare_verdict.py on tests/fixtures/fare/verdict.json.
//
// A reading is a fare_check row in the receipts list: Kerb's own range for the trip in whole euros (low, high),
// worked out in every state, and what the meter read (meter_cents) with the extras Kerb priced (extras_cents).
// Inside means the meter less the extras is from low to high, ends included. Tolls may or may not be keyed onto the
// meter (K4 review): above means above the top even with Kerb's tolls taken off; below, under the floor with them left
// on. A skipped box (meter_cents null) and a trip he marked "we went somewhere else" (changed) are left out of the
// window; skips are counted. A row whose time is not Kerb's own UTC form is not a reading.
//
// The rule, replayed in order over his last 20 readings once he has 20: 16 or more inside and at most 2 above earns
// 'checked'; fewer than 15 inside or more than 2 above sends it to 'floor'; exactly 15 with at most 2 above keeps the
// state. Before 20 it stays 'guess'.

export const WINDOW = 20;

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const metered = (r) => r.meter_cents - (r.extras_cents || 0);
const untolled = (r) => metered(r) - (r.tolls_cents || 0);
const where = (r) => (untolled(r) > r.high * 100 ? 'above' : metered(r) < r.low * 100 ? 'below' : 'inside');
const miss = (r) => Math.max(untolled(r) - r.high * 100, r.low * 100 - metered(r), 0);

function next(window, prev) {
  const inside = window.filter((r) => where(r) === 'inside').length, above = window.filter((r) => where(r) === 'above').length;
  if (inside >= 16 && above <= 2) return 'checked';
  if (inside < 15 || above > 2) return 'floor';
  return prev;
}

/** {state, n, inside, above, below, skipped, miss_cents} over the receipts list's fare_check rows, taken in time order
 * (t, when the quote was frozen) whatever the list's order: Array.prototype.sort is stable, as Python's sorted. */
export function verdict(list) {
  const rows = list.filter((r) => r && r.kind === 'fare_check' && typeof r.t === 'string' && ISO.test(r.t)).sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
  const used = rows.filter((r) => r.meter_cents != null && !r.changed);
  let state = 'guess';
  for (let i = WINDOW; i <= used.length; i++) state = next(used.slice(i - WINDOW, i), state);
  const window = used.slice(-WINDOW), at = window.map(where);
  const misses = window.filter((r) => where(r) !== 'inside').map(miss).sort((a, b) => a - b);
  return {
    state, n: window.length, inside: at.filter((w) => w === 'inside').length, above: at.filter((w) => w === 'above').length,
    below: at.filter((w) => w === 'below').length, skipped: rows.filter((r) => r.meter_cents == null).length,
    miss_cents: misses.length ? misses[Math.floor((misses.length - 1) / 2)] : null,
  };
}
