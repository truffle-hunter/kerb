// Stats (spec §8b): the driver's own history on this phone. Past only; never a prediction (ADR 0002, ADR 0005).
import { h, iconButton, METER_PAD } from './dom.js';
import { computeStats } from '../engine/stats.js';
import { dublinTime, dublinParts, hhmm } from '../engine/time.js';
import { onShiftMinutes, fatigueStage } from '../engine/shift.js';
import { wavesSplit } from '../engine/tonight.js';
import { soloFor, soloCopy, effectFor, arrivalCopy } from '../engine/judge.js';
import { spellsLine, coverageLine, meterMissing } from '../engine/ledger.js';
import { receiptsLine } from '../engine/fare.js';
import { checksLine } from '../engine/farecheck.js';
import { verdict as fareVerdict } from '../engine/fareverdict.js';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtMin = (m) => (m == null ? '–' : m >= 60 ? `${Math.floor(m / 60)} h ${Math.round(m % 60)} min` : `${Math.round(m)} min`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function dayName(date) {
  const wd = (new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7;
  return `${DAYS[wd]} ${+date.slice(8)} ${MONTHS[+date.slice(5, 7) - 1]}`;
}

export function stats(S, A, parts) {
  const st = computeStats(S.waits, S.now, { params: S.data.params, byId: S.byId, shifts: S.shifts });
  const head = h('header', { class: 'top' }, iconButton('back', 'Back', A.back, 'nav-back'), h('span', { class: 'clock' }, parts.time));
  const note = h('p', { class: 'note' }, "Kerb only sees ranks while it's on screen, so waits while another app was open are missing.");
  if (!st.total && !st.lastShift && !st.thisShift) {
    return [head, h('main', { class: 'sheet', 'data-test': 'stats' }, h('h2', {}, 'Your stats'), note,
      h('p', {}, 'No waits yet. Leave Kerb on screen at a rank: it logs the wait by itself after 2 minutes.'), fares(S))];
  }
  const ls = st.lastShift, ts = st.thisShift;
  const maxBand = Math.max(...st.byBand.map((b) => b.median || 0), 1);
  const P = S.data.params.shift;
  const tired = fatigueStage(onShiftMinutes(S.shifts, S.now.getTime(), P.fatigue_window_h), P) >= 3;
  // a shift's line (ADR 0010): time on shift where it was a real shift, then the waits as before
  const line = (x) => `${x.on_min != null ? `${fmtMin(x.on_min)} on shift, ` : ''}${plural(x.waits, 'wait')}, ${fmtMin(x.minutes)} at ranks, `
    + `${plural(x.fares, 'fare')} of ${x.answered} answered.`
    + (x.longest ? ` Longest: ${x.longest.name}, ${x.longest.uncertain ? 'at least ' : ''}${fmtMin(x.longest.min)}. `
      + `Shortest: ${x.shortest.name}, ${fmtMin(x.shortest.min)}.` : '');
  return [head, h('main', { class: 'sheet', 'data-test': 'stats' },
    h('h2', {}, 'Your stats'),
    note,
    tired ? h('p', { class: 'warn', 'data-test': 'stats-fatigue' }, `${P.fatigue_h[2]} h on shift. The NTA rule is no more than ${P.fatigue_h[2]} h `
      + "carrying passengers on 3 days running. Kerb can't see fares, so this counts all your time on shift.") : null,
    ts ? h('div', { 'data-test': 'stats-this-shift' }, h('h3', {}, `This shift: since ${hhmm(new Date(ts.start))}`), h('p', {}, line(ts))) : null,
    ls ? h('h3', {}, ls.start ? `Last shift: ${dayName(ls.date)}, ${hhmm(new Date(ls.start))}–${hhmm(new Date(ls.end))}` : `Last shift: ${dayName(ls.date)}`) : null,
    ls ? h('p', { 'data-test': 'stats-last-shift' }, line(ls)) : null,
    ls && ls.start ? lateMeter(S, A, ls) : null,
    yourHours(S, parts),
    dropOffs(S), // ADR 0029: outside the rank-wait block, so a driver with no rank waits still sees his spells
    fares(S), // ADR 0031: receipts are typed in apart from waits, so they show with no waits too
    st.total ? [
    h('h3', {}, 'By rank'),
    h('div', {}, st.byStand.map((b) => h('div', { class: 'statrow', 'data-test': 'stats-stand-row' },
      h('span', { class: 'statname' }, b.name),
      h('span', {}, `${plural(b.n, 'wait')}, usually ${fmtMin(b.median)}${b.answered ? `, fares on ${b.fares} of ${b.answered} answered` : ''}`
        + (b.fareMedian && b.fareMedian.median != null && b.fares ? `; a fare came after about ${b.fareMedian.atLeast ? 'over ' : ''}${fmtMin(b.fareMedian.median)}` : '')
        + (b.uncertain ? ` (${b.uncertain} with an uncertain end)` : ''))))),
    h('h3', {}, 'By time of day (time at the rank)'),
    h('div', { class: 'bands' }, st.byBand.map((b) => h('div', { class: 'band', 'data-test': 'stats-band' },
      h('span', { class: 'bandlabel' }, b.band),
      h('span', { class: 'bandbar', role: 'img', 'aria-label': b.n ? `${b.band}: ${fmtMin(b.median)} over ${plural(b.n, 'wait')}` : `${b.band}: no waits` },
        h('i', { style: `width:${b.n ? Math.max(4, (100 * b.median) / maxBand) : 0}%` })),
      h('span', { class: 'bandval' }, b.n ? `${fmtMin(b.median)} (${b.n})` : '–')))),
    ...(wavesLine(S) || []), // h() flattens one level only
    h('h3', {}, 'All waits'),
    h('p', {}, `${plural(st.total, 'wait')} logged, usually ${fmtMin(st.overallMedian)} at the rank; ${plural(st.fares, 'fare')} of ${st.answered} answered.`
      + (st.unconfirmed ? ` ${st.unconfirmed} logged automatically and not yet confirmed: open the Log to confirm or delete them.` : '')),
    verdictSection(S),
    ] : null,
    h('p', { class: 'note' }, 'These are your past waits. They are not a forecast.'))];
}

/** The meter for a shift that ended by itself, in End shift's two boxes: his hours, and how much of his log is complete,
 * run on it. Kerb never ends or opens a shift from here. */
function lateMeter(S, A, ls) {
  const last = S.data.params.ledger && meterMissing(S.shifts, S.events, S.now, S.data.params.shift.summary_show_h);
  if (!last || last.start !== ls.start) return null;
  const box = (key, label) => h('label', {}, label, h('input', { type: 'text', ...METER_PAD[key], autocomplete: 'off',
    'data-test': `late-${key}`, value: S.late[key], oninput: (e) => { S.late[key] = e.target.value; } }));
  return h('div', { class: 'latemeter', 'data-test': 'late-meter' },
    h('div', { class: 'meter' }, box('hires', 'Meter hires'), box('fares', 'Meter fares €')),
    h('button', { class: 'btn small', 'data-test': 'late-save', onclick: () => A.lateMeter(last.end) }, 'Save'),
    h('p', { class: 'note', 'data-test': 'late-msg', role: 'status' }, S.late.msg));
}

/** ADR 0040: his Standard-rate shifts against his Premium-rate ones. Its code comes after the first price, so Stats opened
 * before that has no section yet. Worked out again only when the log or the date changes: 150 shifts take 15 ms on a Mac. */
let hoursMemo = null;
function yourHours(S, parts) {
  const P = S.data.params.hours;
  if (!P || !S.later || !S.later.hoursTable) return null;
  if (!hoursMemo || hoursMemo.spells !== S.counted || hoursMemo.n !== S.events.length || hoursMemo.date !== parts.date) {
    const { hoursTable, hoursLines } = S.later;
    hoursMemo = { spells: S.counted, n: S.events.length, date: parts.date,
      lines: hoursLines(hoursTable({ shifts: S.shifts, events: S.events, spells: S.counted, cal: S.data.tariffs.calendar, now: S.now, P }), P) };
  }
  const { lines } = hoursMemo;
  return lines.length ? h('div', { class: 'yourhours', 'data-test': 'stats-hours' }, h('h3', {}, 'Your hours'),
    lines.map((l) => (l.kind === 'group' ? h('h4', {}, l.text) : h('p', l.kind === 'text' ? {} : { class: l.kind },
      l.text.split(' · ').flatMap((x, i, a) => [h('span', { class: a.length > 1 ? 'nowrap' : null }, x + (i < a.length - 1 ? ' ·' : '')), ' ']))))) : null; // breaks only at a dot
}

/** ADR 0031: his receipts against Kerb's By-km range, in the past tense. */
function fares(S) {
  const line = receiptsLine(S.receipts || [], S.data.tariffs, S.data.params, S.data.meta);
  const np = S.noPick && S.noPick.n ? S.noPick : null; // ADR 0033 (design §5): a count only, never what he typed
  const miss = np ? `Where to: ${np.n} search${np.n === 1 ? '' : 'es'} ended without a place picked${np.since ? ` since ${dayMonth(np.since)}` : ''}.` : null;
  const checks = checksLine(S.verdict || fareVerdict(S.checks || [])); // K4: his "Meter?" readings
  if (!line && !miss && !checks) return null;
  return h('div', { 'data-test': 'stats-fares' }, h('h3', {}, line ? 'Fares you typed in' : checks ? 'Meter readings' : 'Where to'),
    line ? h('p', { 'data-test': 'stats-receipts' }, line) : null, checks ? h('p', { 'data-test': 'stats-checks' }, checks) : null,
    miss ? h('p', { 'data-test': 'stats-nopick' }, miss) : null);
}
const dayMonth = (iso) => { const p = dublinParts(new Date(iso)); return `${p.day} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.month - 1]}`; };

/** ADR 0029: his spells from drop-off to next fare, past tense with a count, and his coverage against the meter. */
function dropOffs(S) {
  const P = S.data.params.ledger;
  if (!P) return null;
  const a = spellsLine(S.counted, P, S.spells.length - S.counted.length), b = coverageLine(S.spells, S.events, S.shifts);
  if (!a && !b) return null;
  return h('div', { 'data-test': 'stats-dropoffs' }, h('h3', {}, 'Drop-offs'),
    a ? h('p', { 'data-test': 'stats-spells' }, a) : null, b ? h('p', { 'data-test': 'stats-coverage' }, b) : null);
}

/** ADR 0022: is Kerb helping? Plain words mapped from the verdict's kind; the report sentence stays in the log. */
function verdictSection(S) {
  return h('div', { 'data-test': 'stats-verdict' },
    h('h3', {}, 'Is Kerb helping?'),
    h('p', { 'data-test': 'verdict-solo' }, soloCopy(soloFor(S.waits))),
    arrivalLine(S));
}

function arrivalLine(S) {
  const line = arrivalCopy({ log: S.arrivalLog, effect: effectFor(S.waits), params: S.data.params });
  return line ? h('p', { 'data-test': 'verdict-arrival' }, line) : null;
}

/** ADR 0015: his waits that began during a big let-out or closing time against the rest, past tense with counts. Only
 * waits logged since Tonight carry the waves, so older ones are left out; nothing under 3 waits in all. */
function wavesLine(S) {
  const ws = wavesSplit(S.waits, S.data.params);
  if (ws.during.n + ws.other.n < 3) return null;
  const part = (x) => (x.n ? `${plural(x.n, 'wait')}, usually ${fmtMin(x.median)}, ${plural(x.fares, 'fare')}` : 'none yet');
  return [h('h3', {}, 'Let-outs and closing time'),
    h('p', { 'data-test': 'stats-waves' }, `During big let-outs and closing time: ${part(ws.during)}. At other times: ${part(ws.other)}.`)];
}
