// The meter (C12, ADR 0031, design §2): S.I. 479/2024 replayed to the click, in integer cents. Pure; reads no clock.
// The order's exact parameters are the monetary unit, the tariff per km and the changeover speed (21.2 km/h); every
// other figure in its schedule follows from those three and is printed rounded. A leg {m, s} (metres, seconds, at one
// speed) counts max(m, s × changeover speed) "effective metres": at or above the changeover speed the meter charges
// distance, below it time, and a second at the changeover speed is worth as much as the metres it covers.
// Rates are 'standard' | 'premium' | 'special'. Weekdays are dublinParts' (0 = Monday).
import { dublinParts, dublinTime, addDays } from './time.js';

const EPS = 1e-9;
const CHEAPER = { standard: 0, premium: 1, special: 2 }; // a dearer rate costs more per km in tariff A and in B
const toMin = (hhmm) => +hhmm.slice(0, 2) * 60 + +hhmm.slice(3, 5);

/** The changeover speed in metres per second. */
export const VC = (order) => order.changeover_kmh / 3.6;

const byDate = new WeakMap();
/** The calendar's exception rows for one Dublin date, as [fromMin, toMin, rate]. */
function exceptionsOn(cal, date) {
  let m = byDate.get(cal);
  if (!m) {
    m = new Map();
    for (const [d, a, b, r] of cal.exceptions) {
      if (!m.has(d)) m.set(d, []);
      m.get(d).push([toMin(a), toMin(b), r]);
    }
    byDate.set(cal, m);
  }
  return m.get(date) || [];
}

function weekly(cal, weekday, minute) {
  const { special: sp, standard: st } = cal.weekly;
  if (sp.days.includes(weekday) && minute >= sp.hours[0] * 60 && minute < sp.hours[1] * 60) return 'special';
  if (st.days.includes(weekday) && minute >= st.hours[0] * 60 && minute < st.hours[1] * 60) return 'standard';
  return 'premium';
}

/** The rate in force at t: a calendar exception covering t, else the weekly rule (also beyond the calendar's end). */
export function rateAt(t, cal) {
  const p = dublinParts(t), minute = p.hour * 60 + p.minute;
  for (const [a, b, r] of exceptionsOn(cal, p.date)) if (minute >= a && minute < b) return r;
  return weekly(cal, p.weekday, minute);
}

/** Whether t's Dublin date is inside the calendar (after it, only the weekly rule is known: "holiday dates not loaded"). */
export const covers = (t, cal) => dublinParts(t).date <= cal.to;

/** The first instant after t at which the rate differs from the rate at t (looked for over 8 days), or null. */
export function nextChange(t, cal) {
  const r0 = rateAt(t, cal), ms = t.getTime(), date0 = dublinParts(t).date;
  for (let i = 0; i <= 8; i++) {
    const date = addDays(date0, i);
    const mins = new Set([0, 240, 480, 1200]);
    for (const [a, b] of exceptionsOn(cal, date)) { mins.add(a); if (b < 1440) mins.add(b); }
    const cands = [...mins].sort((a, b) => a - b)
      .map((m) => dublinTime(date, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`))
      .filter((c) => c.getTime() > ms);
    for (const c of cands) if (rateAt(c, cal) !== r0) return c;
  }
  return null;
}

/** The newest order in force on t's Dublin date, or null. */
export function orderAt(t, tariffs) {
  const date = dublinParts(t).date;
  return tariffs.orders.filter((o) => o.from <= date).sort((a, b) => (a.from < b.from ? 1 : -1))[0] || null;
}

// A clock tells the meter which rate is in force: at(t) the rate at the start, next(t, endMs, current) the next change
// after t up to endMs as {t: ms, rate}, or null.
const realClock = (cal) => ({
  at: (t) => rateAt(t, cal),
  next(t, endMs) {
    const c = nextChange(t, cal);
    return c && c.getTime() <= endMs ? { t: c.getTime(), rate: rateAt(c, cal) } : null;
  },
});
const fixedClock = (rate) => ({ at: () => rate, next: () => null });
// The floor's clock (C12 plan, decision 5a): the real calendar, but a change to a dearer rate is never taken.
const fallingClock = (cal) => ({
  at: (t) => rateAt(t, cal),
  next(t, endMs, current) {
    for (let c = nextChange(t, cal); c && c.getTime() <= endMs; c = nextChange(c, cal)) {
      const r = rateAt(c, cal);
      if (CHEAPER[r] < CHEAPER[current]) return { t: c.getTime(), rate: r };
    }
    return null;
  },
});

function run(legs, startT, order, clock) {
  const vc = VC(order), u = order.unit_cents;
  const table = (r) => order.rates[r];
  // the allowance one click buys at running total `total` in rate r's table: tariff A up to its last click, then B
  const sizeFor = (r, total) => {
    const x = table(r), a = !x.b || total <= x.initial_cents + x.a.clicks * u;
    return (1000 * u) / (a ? x.a : x.b).per_km_cents;
  };
  let T = startT.getTime();
  const endMs = T + legs.reduce((a, l) => a + l.s, 0) * 1000;
  let rate = clock.at(startT), pending = null, initial = true;
  const rates = [{ from: new Date(T), rate }];
  let total = table(rate).initial_cents, clicks = 0;
  let size = table(rate).initial_m, need = size; // effective metres left in the allowance being used
  let next = clock.next(new Date(T), endMs, rate);
  for (const leg of legs) {
    let E = Math.max(leg.m, leg.s * vc);
    const perMs = leg.s > 0 ? E / (leg.s * 1000) : Infinity; // effective metres per millisecond of clock
    while (E > EPS) {
      if (next && next.t <= T && perMs !== Infinity) { // a rate change now
        if (initial) pending = next.rate; // never during the initial charge (NTA guidelines §3.4)
        else if (next.rate !== rate) { // carry the part-used allowance as a fraction (C12 plan, decision 1)
          const f = need / size;
          rate = next.rate;
          size = sizeFor(rate, total);
          need = f * size;
          rates.push({ from: new Date(next.t), rate });
        }
        next = clock.next(new Date(next.t), endMs, pending || rate);
        continue;
      }
      if (need <= EPS) { // the allowance is used up and more is being consumed: the meter clicks
        if (initial) {
          initial = false;
          if (pending && pending !== rate) { rate = pending; rates.push({ from: new Date(T), rate }); }
          pending = null;
        }
        total += u;
        clicks += 1;
        size = sizeFor(rate, total);
        need = size;
      }
      const toChange = next && perMs !== Infinity ? (next.t - T) * perMs : Infinity;
      if (toChange <= Math.min(E, need)) { E -= toChange; need -= toChange; T = next.t; continue; }
      const take = Math.min(E, need);
      E -= take;
      need -= take;
      if (perMs !== Infinity) T += take / perMs;
    }
  }
  return { cents: total, clicks, rates };
}

/** The meter for `legs` started at startT under `order`: on the real calendar `cal`, or at one rate ({fixed: rate}).
 * The fare is the initial charge plus one unit per allowance begun after it (500 m on Standard is 440, 5,000 m 1040). */
export function meter(legs, startT, order, cal) {
  return run(legs, startT, order, cal.fixed ? fixedClock(cal.fixed) : realClock(cal));
}

/** The least any meter can read for m metres started at startT, whatever the traffic (design §2, C12 plan decision 5a):
 * a car held at exactly the changeover speed, on the calendar with every change to a dearer rate ignored. A faster car
 * covers more metres at a dearer rate before a cheaper one begins and a slower one pays for the time; and any car can
 * finish before a later, dearer rate begins. */
export function floorCents(m, startT, order, cal) {
  return run([{ m, s: m / VC(order) }], startT, order, fallingClock(cal)).cents;
}

/** Extras (S.I. 479/2024; NTA guidelines §3.2): the booking fee, each adult after the first, and after the first free
 * child each further two children (rounded down), capped. */
export function extras({ adults = 1, children = 0, booked = false } = {}, order) {
  const e = order.extras;
  const cents = (booked ? e.booking_cents : 0) + Math.max(0, adults - 1) * e.adult_cents
    + Math.floor(Math.max(0, children - 1) / 2) * e.children_pair_cents;
  return Math.min(e.cap_cents, cents);
}
