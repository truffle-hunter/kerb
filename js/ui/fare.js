// Fare by km on screen (C12, ADR 0031, design §7-8): the bar under the glance header (folded to a header icon on a
// short screen), the sheet, and the receipts level. It maps engine/fare.js onto nodes and does no arithmetic of its own.
import { h } from './dom.js';
import { byKm, parseKm, scoreReceipt } from '../engine/fare.js';
import { dublinParts, hhmm } from '../engine/time.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const euros = (c) => `€${(c / 100).toFixed(2)}`;
const span = (lo, hi) => (lo === hi ? euros(lo) : `${euros(lo)}–${euros(hi)}`);
const exact = (c) => (c % 100 ? euros(c) : `€${c / 100}`); // a statutory charge: cents only when it has them
const exactSpan = (lo, hi) => (lo === hi ? exact(lo) : `${exact(lo)}–${exact(hi)}`);
const LOCKED = 'Fare · pull in to type';
const PARKED = { unsure: 'Only when parked.', locked: 'Moving: pull in to type.', open: '' };

/** What he typed, priced now: byKm's model, {error} for a box that holds no distance yet, or null for an empty box. */
export function fareModel(S) {
  const f = S.fare;
  if (!f || !f.kmText.trim()) return null;
  const k = parseKm(f.kmText, S.data.params.fare.max_km);
  if (k.error) return { error: k.error };
  return { km: k.km, ...byKm({ km: k.km, t: S.now, tariffs: S.data.tariffs, params: S.data.params, meta: S.data.meta,
    adults: f.adults, booked: f.booked, tolls: f.tolls, m50: S.settings.m50 || 'tag' }) };
}

/** The estimate the bar keeps after Close (design §7: a glance answers a passenger who asks again), recomputed for
 * now, for params.fare.keep_min minutes after he last changed it; null when there is none. */
export function keptLine(S) {
  if (!S.fare || S.now.getTime() - S.fare.at > S.data.params.fare.keep_min * 60000) return null;
  const m = fareModel(S);
  return m && m.ok ? `${m.km} km · €${m.range.low}–€${m.range.high} guess` : null;
}

/** The Fare bar: one 56 px row under the header, on and off shift. Locked while Kerb has seen the car moving. */
export function fareBar(S, A) {
  const kept = keptLine(S);
  if (S.fareLock === 'locked') {
    return h('button', { class: 'farebar locked', type: 'button', 'data-test': 'fare-bar', 'aria-disabled': 'true', onclick: A.lockedTap,
      'aria-label': kept ? `${kept}. Pull in to type a new one.` : 'Fare. Pull in to type.' }, kept || LOCKED);
  }
  return h('button', { class: 'farebar', type: 'button', 'data-test': 'fare-bar', onclick: () => A.openFare() }, kept || 'Fare by km');
}

/** A screen under 700 px high (ADR 0032): there the bar follows the pick and Go instead of sitting above them. At
 * 360 x 640 the glance has 14 px to spare above the pick, less than any 44 px target costs, header or not. */
export const SHORT = '(max-height: 699px)';
export const shortScreen = () => matchMedia(SHORT).matches;

const sheet = (test, title, onClose, ...children) => h('div', { class: 'overlay why fare', role: 'dialog', 'aria-modal': 'true',
  'aria-labelledby': `${test}-title`, 'data-test': test, onclick: (ev) => { if (ev.target === ev.currentTarget) onClose(); } }, // the backdrop
h('div', { class: 'card' }, h('h2', { id: `${test}-title` }, title), ...children));

const parked = (S) => h('p', { class: 'fareparked', 'data-test': 'fare-parked', 'aria-live': 'polite' }, PARKED[S.fareLock] || '');

/** Lock changes reach a sheet whose input has focus without a rebuild (which would drop the keyboard): its boxes go
 * read-only, Save is disabled and the parked line says why. */
export function lockInPlace(root, S, A) {
  const locked = S.fareLock === 'locked';
  for (const el of root.querySelectorAll('[data-test=fare-sheet] input, [data-test=receipt-sheet] input')) el.readOnly = locked;
  // final review R6: every control but Close and Back waits for him to pull in; the result is redrawn with them
  for (const el of root.querySelectorAll('[data-test=receipt-save], [data-test=fare-receipt-open], [data-test=receipt-remove]')) el.disabled = locked;
  const result = root.querySelector('[data-test=fare-result]');
  if (result) result.replaceWith(fareResult(S, A));
  const line = root.querySelector('[data-test=fare-parked]');
  if (line) line.textContent = PARKED[S.fareLock] || '';
}

/** The sheet (or its receipts level). */
export function fareSheet(S, A) {
  if (S.fare.receipt) return receiptSheet(S, A);
  const locked = S.fareLock === 'locked';
  return sheet('fare-sheet', 'Fare by km', A.closeFare,
    h('div', { class: 'farehead' }, // the box sits at the top so the keyboard never covers the result (design §7)
      h('label', { class: 'farekm' }, 'Km on your sat nav',
        h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'done', 'data-test': 'fare-km',
          value: S.fare.kmText, readonly: locked, oninput: (e) => A.fareInput(e.target.value) })),
      parked(S)),
    h('div', { class: 'whybody farebody', 'data-test': 'fare-body' }, fareResult(S, A),
      h('button', { class: 'btn quiet', type: 'button', 'data-test': 'fare-receipt-open', disabled: locked, onclick: () => A.openReceipt() }, 'Add a receipt')),
    h('button', { class: 'btn big', type: 'button', 'data-test': 'fare-close', onclick: () => A.closeFare() }, 'Close'));
}

/** Everything under the km box; replaced in place while he types. */
export function fareResult(S, A) {
  const m = fareModel(S);
  const wrap = (...c) => h('div', { class: 'fareresult', 'data-test': 'fare-result' }, ...c);
  if (!m) return wrap(h('p', { class: 'note' }, 'The km from your sat nav or the passenger’s. Kerb gives the least the meter can read, up to its guess for heavy traffic.'));
  if (m.error) return wrap(h('p', { 'data-test': 'fare-note' }, m.error));
  if (!m.ok) return wrap(...m.lines.map((l) => h('p', { 'data-test': 'fare-note' }, l)));
  const f = S.fare, locked = S.fareLock === 'locked'; // R6: readable while moving, not touchable
  const tolls = m.tolls.filter((c) => c.on && c.low != null);
  // the meter part in whole euros, rounded as the range is: the heavy figure is a guess, never shown to the cent (R2)
  const breakdown = [`Meter €${Math.floor(m.meter.lowCents / 100)} in light traffic to €${Math.ceil(m.meter.highCents / 100)} in heavy`,
    m.extras ? `extras ${exact(m.extras)}` : null,
    tolls.length ? `tolls ${exactSpan(tolls.reduce((a, c) => a + c.low, 0), tolls.reduce((a, c) => a + c.high, 0))}` : null].filter(Boolean).join(' · ');
  return wrap(
    h('p', { class: 'farerange', 'data-test': 'fare-range' }, `€${m.range.low}–€${m.range.high}`),
    m.soon ? h('p', { 'data-test': 'fare-soon' }, m.soon) : null,
    h('p', { 'data-test': 'fare-rate' }, m.rate),
    h('p', { class: 'note', 'data-test': 'fare-breakdown' }, breakdown),
    h('div', { class: 'farectl' },
      h('span', { class: 'farectllabel', id: 'fare-adults-label' }, 'Passengers'),
      h('div', { class: 'stepper', role: 'group', 'aria-labelledby': 'fare-adults-label' },
        h('button', { class: 'btn', type: 'button', 'data-test': 'fare-adults-minus', 'aria-label': 'One passenger fewer', disabled: locked || f.adults <= 1,
          onclick: () => A.fareSet({ adults: f.adults - 1 }) }, '−'),
        h('output', { 'data-test': 'fare-adults', 'aria-live': 'polite' }, f.adults),
        h('button', { class: 'btn', type: 'button', 'data-test': 'fare-adults-plus', 'aria-label': 'One passenger more', disabled: locked || f.adults >= 8,
          onclick: () => A.fareSet({ adults: f.adults + 1 }) }, '+')),
      h('button', { class: 'btn chip', type: 'button', 'data-test': 'fare-booked', 'aria-pressed': String(!!f.booked), disabled: locked,
        onclick: () => A.fareSet({ booked: !f.booked }) }, 'Booked')),
    h('div', { class: 'farechips', role: 'group', 'aria-label': 'Tolls on the way' }, m.tolls.map((c) => h('button', {
      class: 'btn chip', type: 'button', 'data-test': 'fare-toll', 'data-key': c.id, 'aria-pressed': String(c.on), disabled: locked || c.low == null,
      onclick: () => A.fareSet({ tolls: { ...f.tolls, [c.id]: !c.on } }) }, c.low == null ? `${c.label} · ${c.note}` : `${c.label} ${span(c.low, c.high)}`))),
    h('p', { class: 'farelabel', 'data-test': 'fare-label' }, m.label),
    h('p', { 'data-test': 'fare-decides' }, m.decides),
    ...m.notes.map((n) => h('p', { class: 'note', 'data-test': 'fare-note' }, n)),
    h('p', { class: 'note', 'data-test': 'fare-source' }, m.source));
}

const when = (iso) => { const p = dublinParts(new Date(iso)); return `${+p.date.slice(8)} ${MONTHS[+p.date.slice(5, 7) - 1]} ${hhmm(new Date(iso))}`; };
export const receiptKey = (r) => `${r.t}|${r.start}`;

function receiptSheet(S, A) {
  const f = S.fare.form, locked = S.fareLock === 'locked';
  const box = (label, name, attrs) => h('label', {}, label, h('input', { 'data-test': `receipt-${name}`, value: f[name], readonly: locked,
    autocomplete: 'off', oninput: (e) => A.receiptField(name, e.target.value),
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); A.addReceipt(); } }, ...attrs }));
  const rows = [...S.receipts].reverse().map((r) => {
    const sc = scoreReceipt(r, S.data.tariffs, S.data.params, S.data.meta);
    const verdict = sc ? `${sc.where} €${sc.low}–€${sc.high}` : 'not scored';
    return h('div', { class: 'receiptrow', 'data-test': 'receipt-row' },
      h('span', {}, `${when(r.start)} · ${r.km} km · ${euros(r.fare_cents)} · ${verdict}`),
      h('button', { class: 'btn small', type: 'button', 'data-test': 'receipt-remove', 'data-key': receiptKey(r), disabled: S.fareLock === 'locked',
        'aria-label': `Remove the receipt of ${when(r.start)}`, onclick: () => A.removeReceipt(receiptKey(r)) }, 'Remove'));
  });
  return sheet('receipt-sheet', 'Add a receipt', A.closeReceipt,
    h('div', { class: 'farehead' },
      h('p', { class: 'note' }, "From your meter's receipt: Kerb checks it against its By-km range. No place is kept, and it never touches your shifts."),
      parked(S)),
    h('div', { class: 'whybody farebody', 'data-test': 'receipt-body' },
      h('div', { class: 'receiptform' },
        box('When it started', 'start', { type: 'datetime-local' }),
        box('Km on the receipt', 'km', { type: 'text', inputmode: 'decimal', enterkeyhint: 'next' }),
        box('Fare without extras, €', 'fare', { type: 'text', inputmode: 'decimal', enterkeyhint: 'next' }),
        box('Finished (optional)', 'end', { type: 'datetime-local' })),
      h('p', { class: 'note', 'data-test': 'receipt-msg', 'aria-live': 'polite' }, S.fare.msg || ''),
      h('button', { class: 'btn primary', type: 'button', 'data-test': 'receipt-save', disabled: locked, onclick: () => A.addReceipt() }, 'Save receipt'),
      rows.length ? [h('h3', {}, 'Your receipts'), ...rows] : null),
    h('button', { class: 'btn big', type: 'button', 'data-test': 'receipt-back', onclick: () => A.closeReceipt() }, 'Back'));
}
