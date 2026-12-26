// Your hours (ADR 0040): his ended shifts at the Standard rate against those at the Premium rate, from the meter figures he
// types at End shift. Past tense only: counts side by side, and a comparison word only when its test passes. Pure; loaded
// after the first price with the warnings (main.js loadLater). Never part of score() or the pick.
import { rateAt, nextChange } from './meter.js';
import { shiftFigures } from './ledger.js';

const MIN = 60000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const ms = (iso) => Date.parse(iso);
const NAMES = { standard: 'Standard', premium: 'Premium' };
const HEADS = { standard: 'Standard-rate shifts (Mon to Sat, 08:00 to 20:00)', premium: 'Premium-rate shifts (nights, Sundays, public holidays)' };

/** Minutes of a shift at each of the NTA's three rates, by the calendar with its holiday dates. */
export function rateMinutes(shift, cal) {
  const out = { standard: 0, premium: 0, special: 0 }, end = ms(shift.end);
  for (let t = ms(shift.start); t < end;) {
    const c = nextChange(new Date(t), cal), to = c ? Math.min(+c, end) : end;
    out[rateAt(new Date(t), cal)] += (to - t) / MIN;
    t = to;
  }
  return out;
}

/** A shift is Standard-rate or Premium-rate (Special counts there) from share_of of its minutes, else mixed. */
export function shiftGroup({ standard, premium, special }, P) {
  const [a, b] = P.share_of, all = standard + premium + special;
  if (standard * b >= all * a) return 'standard';
  return (premium + special) * b >= all * a ? 'premium' : 'mixed';
}

const empty = () => ({ shifts: 0, hours: 0, hires: 0, hireH: 0, hireRates: [], euro: 0, euroH: 0, euroRates: [], gaps: [] });

/** Everything the section shows: his ended shifts of min_shift_h or more from the last `weeks` weeks, by group. `spells`
 * are those a median may count (ledger.js countable()). */
export function hoursTable({ shifts, events, spells, cal, now, P }) {
  const figs = shiftFigures(shifts, events);
  const t = { standard: empty(), premium: empty(), mixed: 0, short: 0, noFigure: 0, shifts: 0, figures: 0 };
  for (const s of shifts) {
    if (!s.end || now - ms(s.end) > P.weeks * 7 * DAY) continue;
    const h = (ms(s.end) - ms(s.start)) / HOUR, f = figs.get(s);
    t.shifts += 1;
    if (f) t.figures += 1;
    if (h < P.min_shift_h) { t.short += 1; continue; }
    const kind = shiftGroup(rateMinutes(s, cal), P);
    if (kind === 'mixed') { t.mixed += 1; continue; }
    const g = t[kind];
    g.shifts += 1;
    g.hours += h;
    for (const x of spells) if (x.ended === 'hired' && ms(x.free_at) >= ms(s.start) && ms(x.free_at) <= ms(s.end)) g.gaps.push(x.empty_min);
    if (!f) { t.noFigure += 1; continue; }
    if (f.hires !== null) { g.hires += f.hires; g.hireH += h; g.hireRates.push(f.hires / h); }
    if (f.fares_eur !== null) { g.euro += f.fares_eur; g.euroH += h; g.euroRates.push(f.fares_eur / h); }
  }
  return t;
}

/** ln Γ(x), Lanczos (g = 7, n = 9). */
function lnGamma(x) {
  const C = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  const y = x - 1, t = y + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (y + 0.5) * Math.log(t) - t + Math.log(C.reduce((s, c, i) => (i ? s + c / (y + i) : c), 0));
}

/** The regularised incomplete beta function, by its continued fraction (Lentz). */
function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - incompleteBeta(b, a, 1 - x);
  const TINY = 1e-300, near0 = (v) => (Math.abs(v) < TINY ? TINY : v);
  let c = 1, d = 1 / near0(1 - (a + b) * x / (a + 1)), f = d;
  for (let m = 1; m <= 300; m++) {
    for (const n of [m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)), -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))]) {
      d = 1 / near0(1 + n * d);
      c = near0(1 + n / c);
      f *= c * d;
    }
    if (Math.abs(c * d - 1) < 1e-12) break;
  }
  return Math.exp(lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) * f / a;
}

/** Two groups by each shift's own rate (hires and takings cluster by shift, so a shift is one figure): Welch's t, two-sided.
 * null under `min` shifts in either. `more` is the group with more, only when the test passes at alpha and the two
 * figures he reads, which differ by `shown`, differ the same way. alpha is strict because he looks again after every
 * shift: it holds a wrong sentence to 1 log in 20 over 26 weeks of looks, not at one (ADR 0040). */
function compare(std, prem, min, shown, P) {
  if (Math.min(std.length, prem.length) < min) return null;
  const [x, y] = [std, prem].map((v) => {
    const mean = v.reduce((s, r) => s + r, 0) / v.length;
    return { mean, se2: v.reduce((s, r) => s + (r - mean) ** 2, 0) / (v.length - 1) / v.length, df: v.length - 1 };
  });
  const se2 = x.se2 + y.se2, diff = y.mean - x.mean;
  let p = diff ? 0 : 1; // no spread at all in either group
  if (se2 > 0) { const t2 = diff * diff / se2, df = se2 * se2 / (x.se2 ** 2 / x.df + y.se2 ** 2 / y.df); p = incompleteBeta(df / 2, 0.5, df / (df + t2)); }
  return { p, more: p <= P.alpha && shown * diff > 0 ? (diff > 0 ? 'premium' : 'standard') : null };
}

/** Hires an hour, read to one decimal. */
export const compareHires = (std, prem, P) => compare(std.hireRates, prem.hireRates, P.hire_min_shifts,
  Math.round(10 * prem.hires / prem.hireH) - Math.round(10 * std.hires / std.hireH), P);
/** Euro an hour, read in whole euro. */
export const compareEuro = (std, prem, P) => compare(std.euroRates, prem.euroRates, P.eur_min_shifts,
  Math.round(prem.euro / prem.euroH) - Math.round(std.euro / std.euroH), P);

const n1 = (x) => x.toFixed(1), eur = (x) => `€${Math.round(x).toLocaleString('en-IE')}`, hrs = (h) => `${Math.round(h)} h`;
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
function median(v) {
  const s = [...v].sort((a, b) => a - b), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

function groupLines(kind, g, P) {
  if (!g.shifts) return [{ kind: 'text', text: `No ${NAMES[kind]}-rate shifts of ${P.min_shift_h} h or more in the last ${P.weeks} weeks.` }];
  const text = [`${count(g.shifts, 'shift')} · ${hrs(g.hours)} on shift`];
  const totals = [g.hireH ? count(g.hires, 'hire') : null, g.euroH ? eur(g.euro) : null].filter(Boolean).join(', ');
  if (totals) text.push([`Meter: ${totals}`, g.hireH ? `${n1(g.hires / g.hireH)} hires an hour` : null, g.euroH ? `${eur(g.euro / g.euroH)} an hour` : null].filter(Boolean).join(' · '));
  if (g.gaps.length >= P.spell_min) {
    const m = median(g.gaps);
    text.push(`Next fare a median ${m < 1 ? '<1' : Math.round(m)} min after a drop-off (${g.gaps.length} logged)`);
  }
  return [{ kind: 'group', text: HEADS[kind] }, ...text.map((x) => ({ kind: 'text', text: x }))];
}

/** The section's lines under its heading, in order; [] when no shift ended in the window. */
export function hoursLines(table, P) {
  if (!table.shifts) return [];
  if (!table.figures) return [{ kind: 'text', text: "No shift with a meter figure yet. Type the meter's hires and fares at End shift and this fills itself." }];
  const { standard: std, premium: prem } = table, out = [...groupLines('standard', std, P), ...groupLines('premium', prem, P)];
  const left = [table.mixed ? `Mixed shifts: ${table.mixed}, left out.` : null,
    table.noFigure ? `${count(table.noFigure, 'shift')} had no meter figure and ${table.noFigure === 1 ? 'is' : 'are'} left out of the rates.` : null,
    table.short ? `${count(table.short, 'shift')} under ${P.min_shift_h} h ${table.short === 1 ? 'is' : 'are'} left out.` : null].filter(Boolean);
  if (left.length) out.push({ kind: 'note', text: left.join(' ') });
  if (std.shifts && prem.shifts) {
    const by = { standard: [std, prem], premium: [prem, std] };
    const say = (text) => out.push({ kind: 'verdict', text });
    const undecided = (what, min, x, y) => say(Math.min(x.length, y.length) < min ? `${what} are side by side only. Kerb compares them from ${min} shifts in each.`
      : `Too close to call on ${what.toLowerCase()}, over ${x.length} and ${y.length} shifts.`);
    const h = compareHires(std, prem, P), e = compareEuro(std, prem, P);
    if (h && h.more) {
      const [a, b] = by[h.more];
      say(`In your log, ${NAMES[h.more]}-rate shifts brought more hires an hour: ${n1(a.hires / a.hireH)} against ${n1(b.hires / b.hireH)}, over ${hrs(a.hireH)} and ${hrs(b.hireH)}. Your past shifts, not a forecast.`);
    } else undecided('Hires', P.hire_min_shifts, std.hireRates, prem.hireRates);
    if (e && e.more) {
      const [a, b] = by[e.more];
      say(`In your log, ${NAMES[e.more]}-rate shifts took more an hour: ${eur(a.euro / a.euroH)} against ${eur(b.euro / b.euroH)}, over ${a.euroRates.length} and ${b.euroRates.length} shifts.`);
    } else undecided('Takings', P.eur_min_shifts, std.euroRates, prem.euroRates);
  }
  out.push({ kind: 'note', text: `Shifts of the last ${P.weeks} weeks. Meter takings before fuel, commission and the drive home. Kerb can only compare hours you have worked.` });
  return out;
}
