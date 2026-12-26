// Fare by km (C12, ADR 0031, design §3-4 and §7): what the sheet shows for a typed distance. Pure; reads no clock.
// The low end is the floor (meter.js's floorCents: no meter on that distance can read less); the high end is Kerb's own
// heavy-traffic guess (params.fare.traffic), priced at the dearest rate the trip can reach. Euros are whole: the low
// end rounded down, the high end up, at least 2 apart. Nothing of the official estimator's is used (design, Constraints).
import { meter, floorCents, rateAt, nextChange, orderAt, covers, extras, VC } from './meter.js';
import { dublinParts, dublinTime, addDays, hhmm } from './time.js';
import { distM } from './geo.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMonYear = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const NAME = { standard: 'Standard', premium: 'Premium', special: 'Special' };
const DEAR = { standard: 0, premium: 1, special: 2 }; // dearer per km at every running total (S.I. 479/2024)

export const LABEL_GUESS = 'Guess · not yet checked against your meter';
export const DECIDES = 'The meter decides.';

/** Kerb's heavy-traffic trip over km: driven at the changeover speed (the slowest the meter still charges by
 * distance), then the lost seconds as standing time: s[0] per km up to taper_km, s[1] per km after. */
export function heavyLegs(km, traffic, order) {
  const [near, far] = traffic.heavy_s_per_km, m = km * 1000;
  const lost = Math.min(km, traffic.taper_km) * near + Math.max(0, km - traffic.taper_km) * far;
  return [{ m, s: m / VC(order) }, { m: 0, s: lost }];
}

/** The rates in force from t for spanS seconds, as [{rate, from: Date}], from the NTA calendar. */
function ratesOver(t, spanS, cal) {
  const end = t.getTime() + spanS * 1000, out = [{ rate: rateAt(t, cal), from: t }];
  for (let c = nextChange(t, cal); c && c.getTime() < end; c = nextChange(c, cal)) out.push({ rate: rateAt(c, cal), from: c });
  return out;
}

/** "Standard rate", or "Standard till 20:00, then Premium" when the trip can cross a change. */
function rateLine(rates) {
  if (rates.length === 1) return `${NAME[rates[0].rate]} rate`;
  return rates.map((r, i) => (i < rates.length - 1 ? `${NAME[r.rate]} till ${hhmm(rates[i + 1].from)}` : NAME[r.rate])).join(', then ');
}

/** A typed distance: a number of km over 0 and up to maxKm, with a comma or a point, "km" optional. */
export function parseKm(text, maxKm) {
  const m = /^\s*(\d+(?:[.,]\d+)?)\s*(?:km)?\s*$/i.exec(text || '');
  const again = { error: 'Type the km from your sat nav, e.g. 12.5.' };
  if (!m) return again;
  const km = +m[1].replace(',', '.');
  if (!(km > 0)) return again;
  if (km > maxKm) return { error: `Kerb prices trips up to ${maxKm} km.` }; // a guess: params.fare.max_km
  return { km };
}

/** The meter's range for km from t, in cents, without extras or tolls: the floor, and the heavy trip at the dearest
 * rate it can reach. spanS is the heavy trip's length in seconds; rates the calendar's rates over it. */
export function meterRange(km, t, tariffs, params) {
  const order = orderAt(t, tariffs), cal = tariffs.calendar;
  const legs = heavyLegs(km, params.fare.traffic, order), spanS = legs.reduce((a, l) => a + l.s, 0);
  const rates = ratesOver(t, spanS, cal);
  const dearest = rates.map((r) => r.rate).reduce((a, b) => (DEAR[b] > DEAR[a] ? b : a));
  return { lowCents: floorCents(km * 1000, t, order, cal), highCents: meter(legs, t, order, { fixed: dearest }).cents, rates, spanS, order };
}

const TUNNEL = [['tunnel_s', 'Tunnel south', 'south'], ['tunnel_n', 'Tunnel north', 'north']];
const tableFor = (t, tariffs, id) => {
  const d = dublinParts(t).date;
  return tariffs.tolls.find((x) => x.id === id && x.from <= d && d <= x.to) || null;
};
const pad = (n) => String(n).padStart(2, '0');

/** The Port Tunnel's prices one direction can charge on [t, t + spanS]: the price only changes at the peak's start
 * and end hours, so it is read at t and at each of those inside the span. */
function tunnelPrices(t, spanS, table, dir) {
  const end = t.getTime() + spanS * 1000;
  const price = (u) => {
    const p = dublinParts(u), peak = dir.days.includes(p.weekday) && p.hour >= dir.hours[0] && p.hour < dir.hours[1]
      && !table.holidays.includes(p.date);
    return peak ? dir.peak_cents : dir.other_cents;
  };
  const seen = new Set([price(t)]), last = dublinParts(new Date(end)).date;
  for (let d = dublinParts(t).date; d <= last; d = addDays(d, 1)) {
    for (const h of dir.hours) {
      const u = dublinTime(d, `${pad(h)}:00`);
      if (u > t && u.getTime() <= end) seen.add(price(u));
    }
  }
  return [...seen];
}

/** The toll chips for a trip from t lasting up to spanS seconds (C12 plan decision 7): the M50 at his account's price,
 * and the Port Tunnel each way as a range when the trip could enter it in or out of its peak. A year whose tolls are
 * not in the bundle gives no price and says so. */
const M50_KIND = { tag: 'tag', video: 'video', none: 'no account' };
export function tollChips(t, spanS, tariffs, m50 = 'tag', meta = null) {
  const m = tableFor(t, tariffs, 'm50'), pt = tableFor(t, tariffs, 'port-tunnel');
  const label = `M50 (${M50_KIND[m50]})`; // plan decision 6: the chip names the account it prices (final review R5)
  const chips = [m ? { id: 'm50', label, low: m.cents[m50], high: m.cents[m50] }
    : { id: 'm50', label, low: null, high: null, note: missingToll(t, 'm50', meta) }];
  for (const [id, label, dir] of TUNNEL) {
    if (!pt) { chips.push({ id, label, low: null, high: null, note: missingToll(t, 'port-tunnel', meta) }); continue; }
    const seen = tunnelPrices(t, spanS, pt, pt[dir]);
    chips.push({ id, label, low: Math.min(...seen), high: Math.max(...seen) });
  }
  return chips;
}

/** Why a toll has no price at t (K2): the daily refresh reads which years TII has published a charge notice for
 * (meta.tolls, tools/fare/check_order.py). A year TII had not published, on a reading at most a week older than t and
 * in the year's first week (after that the gate is red: the notice may be under a title the reader misses), is "not
 * published yet"; otherwise Kerb is behind, or cannot tell: "not loaded". Never a price carried from another year. */
const WEEK = 7 * 86400000;
function missingToll(t, id, meta) {
  const date = dublinParts(t).date, year = +date.slice(0, 4), r = meta && meta.tolls;
  const fresh = r && r.years && r.years[id] != null && Date.parse(date) - Date.parse(r.looked) <= WEEK
    && Date.parse(date) - Date.parse(`${year}-01-01`) <= WEEK;
  return `${year} toll ${fresh && r.years[id] < year ? 'not published yet' : 'not loaded'}`;
}

/** Cents to whole euros, the low end down and the high end up, at least 2 apart (design §3). */
export function wholeEuros(lowCents, highCents) {
  const low = Math.floor(lowCents / 100), high = Math.max(Math.ceil(highCents / 100), low + 2);
  return { low, high };
}

/** A fares order meta.json names (the daily refresh, C12 task 8) that the bundle does not hold, or null. */
export function newOrder(meta, tariffs) {
  const f = meta && meta.fares;
  return f && f.order && f.from && !tariffs.orders.some((o) => o.id === f.order) ? f : null;
}
const newOrderLine = (f) => `New fares from ${dayMonYear(f.from)}: Kerb isn't updated yet.`;
/** A newer order the refresh read without its start date (final review R4): Kerb keeps pricing on the order it
 * carries, since an order is made weeks before it starts, but says so (Fable 5.2's ruling). */
function undatedLine(meta, tariffs) {
  const f = meta && meta.fares;
  return f && f.order && !f.from && !tariffs.orders.some((o) => o.id === f.order)
    ? `A new fares order (${f.order}) is out; Kerb can't yet tell when it starts.` : null;
}

/** What the sheet shows for km typed at t. `soon` is the range from the next rate change when that is within
 * params.fare.soon_min minutes (design §3: he is quoting for a trip that has not started), else null. */
export function byKm(q) {
  const m = price(q), c = nextChange(q.t, q.tariffs.calendar);
  if (m.ok && c && c.getTime() - q.t.getTime() <= q.params.fare.soon_min * 60000) {
    const later = price({ ...q, t: c });
    m.soon = later.ok ? `from ${hhmm(c)}: €${later.range.low}–€${later.range.high}` : null;
  } else if (m.ok) m.soon = null;
  return m;
}

/** A trip known only as a span of km, lowKm to highKm around km (C13, ADR 0033: off the road map, or somewhere along a
 * street): priced as byKm at km, but the range and `soon` run from the low end's floor to the high end's heavy guess. */
export function bySpan(q) {
  const mid = byKm(q);
  if (!mid.ok || (q.lowKm === q.km && q.highKm === q.km)) return mid;
  const lo = price({ ...q, km: q.lowKm }), hi = price({ ...q, km: q.highKm });
  if (!lo.ok || !hi.ok) return mid;
  const out = { ...mid, range: { low: lo.range.low, high: hi.range.high }, meter: { lowCents: lo.meter.lowCents, highCents: hi.meter.highCents } };
  if (mid.soon) {
    const c = nextChange(q.t, q.tariffs.calendar);
    const a = price({ ...q, km: q.lowKm, t: c }), b = price({ ...q, km: q.highKm, t: c });
    out.soon = a.ok && b.ok ? `from ${hhmm(c)}: €${a.range.low}–€${b.range.high}` : null;
  }
  return out;
}

function price({ km, t, tariffs, params, meta, adults = 1, children = 0, booked = false, tolls = {}, m50 = 'tag' }) {
  const pending = newOrder(meta, tariffs);
  if (pending && dublinParts(t).date >= pending.from) return { ok: false, lines: [newOrderLine(pending)] };
  if (!orderAt(t, tariffs)) return { ok: false, lines: ['No fares order loaded for that date.'] };
  const r = meterRange(km, t, tariffs, params);
  const add = extras({ adults, children, booked }, r.order);
  const chips = tollChips(t, r.spanS, tariffs, m50, meta).map((c) => ({ ...c, on: !!tolls[c.id] }));
  const undated = undatedLine(meta, tariffs);
  const notes = pending ? [newOrderLine(pending)] : undated ? [undated] : [];
  if (!covers(new Date(t.getTime() + r.spanS * 1000), tariffs.calendar)) notes.push('holiday dates not loaded'); // weekly rule only
  const tollLow = chips.reduce((a, c) => a + (c.on ? c.low || 0 : 0), 0), tollHigh = chips.reduce((a, c) => a + (c.on ? c.high || 0 : 0), 0);
  return {
    ok: true,
    range: wholeEuros(r.lowCents + add + tollLow, r.highCents + add + tollHigh),
    meter: { lowCents: r.lowCents, highCents: r.highCents },
    extras: add,
    tolls: chips,
    notes,
    rate: rateLine(r.rates),
    order: r.order.id, // K4: a "Meter?" reading records the order it was priced on
    label: LABEL_GUESS,
    decides: DECIDES,
    source: `Maximum fares: ${r.order.id} · fares checked ${dayMonYear(checkedOn(meta, tariffs))}`,
  };
}

/** The day Kerb's fares were last known current: the daily refresh's reading of the Statute Book when it names an
 * order Kerb carries and is newer than the table's own date (ADR 0032); a reading of an order Kerb lacks vouches for
 * nothing. */
function checkedOn(meta, tariffs) {
  const f = meta && meta.fares;
  return f && f.looked > tariffs.checked && tariffs.orders.some((o) => o.id === f.order) ? f.looked : tariffs.checked;
}

/** The lock's memory (design §7): when Kerb last saw the car moving, stopped, or any sign it could judge by, and the
 * fix it measures movement from. */
export const LOCK0 = { movedAt: null, stoppedAt: null, signAt: null, last: null, fastT: null };

/** Fare's lock after one fix (or a tick with none). 'locked': seen moving and not seen stopped since; 'open': seen
 * stopped since the last move (ADR 0029's stillness, computed by the caller as `still`); 'unsure': neither. */
export function fareLock(state, fix, still, now, P, maxAcc) {
  let { movedAt, stoppedAt, signAt, last, fastT = null } = state;
  let movedNow = false;
  if (fix && fix.accuracy != null) {
    const moving = (fix.speed != null && fix.speed > P.move_mps)
      || (!!last && distM([last.lon, last.lat], [fix.lon, fix.lat]) > last.accuracy + fix.accuracy);
    if (moving) { movedAt = now; movedNow = true; }
    // ADR 0034: a fix at speed voids ADR 0029's stillness anchor up to it, so a stop is proved from fixes after it
    if (fix.speed != null && fix.speed > P.move_mps) fastT = fix.t != null ? +fix.t : now;
    if (moving || fix.accuracy <= maxAcc) signAt = now;
    // measured from the last place it moved to, or a sharper fix of where it sits, so a slow crawl adds up
    if (!last || moving || fix.accuracy < last.accuracy) last = { lon: fix.lon, lat: fix.lat, accuracy: fix.accuracy };
  }
  // a fix saying moving wins its own step (final review R7: a rough fast fix the stillness rule ignores left it open);
  // after that, ADR 0029's stillness is the authority on stopped
  if (still && !movedNow) stoppedAt = now;
  const movingSinceStop = movedAt != null && (stoppedAt == null || movedAt > stoppedAt);
  const lock = movingSinceStop ? (now - signAt <= P.unknown_min * 60000 ? 'locked' : 'unsure') : stoppedAt != null ? 'open' : 'unsure';
  return { state: { movedAt, stoppedAt, signAt, last, fastT }, lock };
}

/** A receipt he typed in (design §8), scored against the range By km gives for its km and start, in whole euros and
 * without extras or tolls (he types the fare without extras): 'inside', 'above' its top or 'below' its floor. Null
 * when no order Kerb holds covers its start, or a newer one meta.json names does: the same gate as By km. */
export function scoreReceipt(r, tariffs, params, meta) {
  const start = new Date(r.start), pending = newOrder(meta, tariffs);
  if (!orderAt(start, tariffs) || (pending && dublinParts(start).date >= pending.from)) return null;
  const { lowCents, highCents } = meterRange(r.km, start, tariffs, params);
  const { low, high } = wholeEuros(lowCents, highCents);
  return { low, high, where: r.fare_cents > high * 100 ? 'above' : r.fare_cents < low * 100 ? 'below' : 'inside' };
}

/** Stats' receipts line (design §8), in the past tense; null when there are none. */
export function receiptsLine(receipts, tariffs, params, meta) {
  if (!receipts.length) return null;
  const n = { inside: 0, above: 0, below: 0, none: 0 };
  for (const r of receipts) n[scoreReceipt(r, tariffs, params, meta)?.where || 'none'] += 1;
  const s = receipts.length === 1 ? '' : 's';
  // above the top is the costly miss (design §3), so its count is always said; a zero below is not
  const above = n.above ? `${n.above} ${n.above === 1 ? 'was' : 'were'} above it` : 'none above it';
  const head = `${receipts.length} receipt${s} typed in: ${n.inside} fell inside Kerb's By-km range, ${above}${n.below ? `, ${n.below} below` : ''}`;
  if (!n.none) return `${head}.`;
  return `${head}; ${n.none} ${n.none === 1 ? 'was from a date' : 'were from dates'} Kerb has no fares for, so not scored.`;
}

/** Whether to ask the phone for precise fixes (design §7.1): while a rank wait is open or a rank is within 500 m (as
 * before), while the Fare sheet is open, until highUntil (30 s after a tap on the locked bar), and near the place of the
 * priced trip he is on (ADR 0039). */
export const wantHigh = ({ waiting, nearRank, fareOpen, highUntil, nearPriced = false }, now) => waiting || nearRank || fareOpen || nearPriced || now < highUntil;
