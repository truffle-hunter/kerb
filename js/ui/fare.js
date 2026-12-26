// "Where to" (C13, ADR 0033) on Fare by km (C12, ADR 0031; design §5, §7-8): the field under the glance header, the
// sheet with its search, the place he picks priced from the road km, and the receipts level. It maps engine/fare.js
// and the worker's answers onto nodes and does no arithmetic of its own.
import { h, fmtKm } from './dom.js';
import { byKm, bySpan, parseKm, scoreReceipt } from '../engine/fare.js';
import { shownAs } from '../engine/farecheck.js';
import { readQuery } from '../engine/places.js';
import { distM, nearestOnLine } from '../engine/geo.js';
import { navUrl } from '../platform/nav.js';
import { dublinParts, hhmm } from '../engine/time.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const euros = (c) => `€${(c / 100).toFixed(2)}`;
const span = (lo, hi) => (lo === hi ? euros(lo) : `${euros(lo)}–${euros(hi)}`);
const exact = (c) => (c % 100 ? euros(c) : `€${c / 100}`); // a statutory charge: cents only when it has them
const exactSpan = (lo, hi) => (lo === hi ? exact(lo) : `${exact(lo)}–${exact(hi)}`);
const LOCKED = 'Where to? · pull in to type';
const PARKED = { unsure: 'Only when parked.', locked: 'Moving: pull in to type.', open: '' };

/** Where a trip starts (Q, 2026-12-15: the top of St Stephen's Green rank). At a rank, its head; elsewhere where he is;
 * with no fix, or when he chooses it, the top of the Green rank. */
export const GREEN = { id: 'S1#89', name: "St. Stephen's Green North", p: [-6.260171, 53.339793] };
export const AT_RANK_M = 100;
/** The often asked for, offered before he types: [the hub's name in the index, the chip's word]. */
const HUBS = [['Dublin Airport Terminal 1', 'Airport T1'], ['Dublin Airport Terminal 2', 'Airport T2'], ['Heuston Station', 'Heuston'],
  ['Connolly Station', 'Connolly'], ['Busáras', 'Busáras'], ['Dublin Port Terminal 1', 'Ferry port'], ['Beaumont Hospital', 'Beaumont'],
  ['Mater Hospital', 'Mater'], ["St. James's Hospital", "St James's"], ["St. Vincent's University Hospital", "Vincent's"]];

export function fareFrom(S) {
  const o = (S.fare && S.fare.origin) || 'auto';
  if (o === 'green' || !S.fix) return { p: GREEN.p, label: `From ${GREEN.name}`, id: GREEN.id };
  const here = [S.fix.lon, S.fix.lat];
  let best = null, bd = AT_RANK_M;
  for (const s of S.data.stands) {
    if (!s.head) continue;
    const d = s.line && s.line.length ? nearestOnLine(here, s.line).distM : distM(here, s.head);
    if (d <= bd) { bd = d; best = s; }
  }
  return best ? { p: best.head, label: `From ${best.name}`, id: best.id } : { p: here, label: 'From here', id: null };
}

// K6 (ADR 0036): the tolls on Kerb's shortest route start ticked; his own taps (S.fare.tolls) win
const CHIP = { m50: () => 'm50', 'port-tunnel': (t) => (t.north ? 'tunnel_n' : 'tunnel_s') };
const TOLL_NAME = { m50: 'M50', 'port-tunnel': 'Port Tunnel', 'east-link': 'East-Link', m1: 'M1', m3: 'M3', m4: 'M4' };
const routeTolls = (f) => ((f.trip && f.trip.tolls) || []);
const routeOn = (f) => Object.fromEntries(routeTolls(f).filter((t) => CHIP[t.id]).map((t) => [CHIP[t.id](t), true]));
const quote = (S, km) => ({ km, t: S.now, tariffs: S.data.tariffs, params: S.data.params, meta: S.data.meta,
  adults: S.fare.adults, booked: S.fare.booked, tolls: { ...routeOn(S.fare), ...S.fare.tolls }, m50: S.settings.m50 || 'tag' });

/** K6: the tolls on Kerb's shortest route, in the order passed; one Kerb has no price for says so. */
function routeTollsLine(f) {
  const ts = routeTolls(f);
  if (!ts.length) return null;
  const name = (t) => `${TOLL_NAME[t.id] || t.id}${t.id === 'port-tunnel' ? (t.north ? ' northbound' : ' southbound') : ''}`;
  return `Tolls on Kerb's shortest route: ${ts.map((t) => (CHIP[t.id] ? name(t) : `${name(t)} (Kerb has no price for it)`)).join(', ')}.`;
}

/** What is priced now: a picked place's road km (a span off the map or along a street), else the km he typed; byKm's
 * model, {error} for a box that holds no distance yet, or null when there is nothing to price. */
export function fareModel(S) {
  const m = pricedModel(S);
  return m && m.ok && S.verdict ? shownAs(m, S.verdict) : m; // K4: Floor or Checked, as his readings say
}
function pricedModel(S) {
  const f = S.fare;
  if (!f) return null;
  const t = f.to && !f.kmEdited ? f.trip : null;
  if (f.to && !f.kmEdited && !t) return null; // the km for this start is on its way: no price from an older one
  if (t && t.km != null) { // where on a long street he stops is unknown: from its nearer end to its farther (alongKm)
    return { km: t.km, along: !!t.along, ...bySpan({ ...quote(S, t.km), lowKm: Math.max(0.1, t.lowKm), highKm: t.highKm }) };
  }
  if (!f.kmText || !f.kmText.trim()) return null;
  const k = parseKm(f.kmText, S.data.params.fare.max_km);
  if (k.error) return { error: k.error };
  return { km: k.km, ...byKm(quote(S, k.km)) };
}

/** The estimate the field keeps after Close (design §7: a glance answers a passenger who asks again), recomputed for
 * now, for params.fare.keep_min minutes after he last changed it; null when there is none. */
export function keptLine(S) {
  if (!S.fare || S.now.getTime() - S.fare.at > S.data.params.fare.keep_min * 60000) return null;
  const m = fareModel(S);
  if (!m || !m.ok) return null;
  const price = m.from != null ? `from €${m.from}` : `€${m.range.low}–€${m.range.high} ${S.verdict && S.verdict.state === 'checked' ? 'checked' : 'guess'}`;
  return `${S.fare.to ? S.fare.to.name : `${m.km} km`} · ${price}`;
}

const LENS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/></svg>';
const lens = () => { const i = h('span', { class: 'lens' }); i.innerHTML = LENS; return i; }; // static markup from this file

/** "Where to?" (Fable's ruling 1, ADR 0033): the first row under the icon row on every screen, drawn as a search box,
 * with where the trip starts under it. A tap opens the sheet with the keyboard up. Locked while the car moves. */
export function fareBar(S, A) {
  const kept = keptLine(S), locked = S.fareLock === 'locked';
  const priced = kept && S.fare.to && !S.fare.kmEdited && S.fare.trip && S.fare.trip.from; // where the kept price was from
  const from = priced ? S.fare.trip.from.label : fareFrom(S).label;
  return h('button', { class: `farebar where${locked ? ' locked' : ''}`, type: 'button', 'data-test': 'fare-bar',
    'aria-disabled': locked ? 'true' : null, onclick: locked ? A.lockedTap : () => A.openFare(),
    'aria-label': locked ? (kept ? `${kept}. Pull in to type a new one.` : 'Where to? Pull in to type.') : `${kept || 'Where to?'} ${from}` },
  lens(), h('span', { class: 'wherebody' },
    h('span', { class: 'whereto', 'data-test': 'fare-bar-text' }, kept || (locked ? LOCKED : 'Where to?')),
    h('span', { class: 'wherefrom', 'data-test': 'fare-from' }, from)));
}

const sheet = (test, title, onClose, ...children) => h('div', { class: 'overlay why fare', role: 'dialog', 'aria-modal': 'true',
  'aria-labelledby': `${test}-title`, 'data-test': test, onclick: (ev) => { if (ev.target === ev.currentTarget) onClose(); } }, // the backdrop
h('div', { class: 'card' }, h('h2', { id: `${test}-title` }, title), ...children));

const parked = (S) => h('p', { class: 'fareparked', 'data-test': 'fare-parked', 'aria-live': 'polite' }, PARKED[S.fareLock] || '');

/** Lock changes reach a sheet whose input has focus without a rebuild (which would drop the keyboard): its boxes go
 * read-only, its choices are disabled and the parked line says why. */
export function lockInPlace(root, S, A) {
  const locked = S.fareLock === 'locked';
  for (const el of root.querySelectorAll('[data-test=fare-sheet] input, [data-test=receipt-sheet] input')) el.readOnly = locked;
  // final review R6: every control but Close, Back and Navigate waits for him to pull in; the result is redrawn with them
  for (const el of root.querySelectorAll('[data-test=receipt-save], [data-test=fare-receipt-open], [data-test=receipt-remove], '
    + '[data-test=fare-origin-switch]')) el.disabled = locked;
  const result = root.querySelector('[data-test=fare-result]');
  if (result) result.replaceWith(fareResult(S, A));
  const line = root.querySelector('[data-test=fare-parked]');
  if (line) line.textContent = PARKED[S.fareLock] || '';
}

/** The sheet (or its receipts level): one box for a place, a street, an Eircode or the km; where the trip starts. */
export function fareSheet(S, A) {
  if (S.fare.receipt) return receiptSheet(S, A);
  const f = S.fare, locked = S.fareLock === 'locked', o = fareFrom(S), auto = fareFrom({ ...S, fare: { ...f, origin: 'auto' } });
  // the other start is offered only when it is another place: no fix, or at the Green rank already, leaves nothing to switch
  const other = f.origin === 'green' ? (S.fix && auto.id !== GREEN.id ? 'From where I am' : null) : (o.id !== GREEN.id ? 'From the Green' : null);
  return sheet('fare-sheet', 'Where to?', A.closeFare,
    h('div', { class: 'farehead' }, // the box sits at the top so the keyboard never covers the result (design §7)
      h('label', { class: 'whereinput' }, lens(), h('span', { class: 'sr' }, 'A place, a street, an Eircode or the km'),
        h('input', { type: 'text', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'search',
          'data-test': 'fare-to', value: f.text, placeholder: 'Place, street, Eircode or km', readonly: locked,
          oninput: (e) => A.fareText(e.target.value), onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); A.fareEnter(); } } })),
      h('div', { class: 'farefrom' },
        h('span', { 'data-test': 'fare-origin' }, o.label),
        other ? h('button', { class: 'btn chip', type: 'button', 'data-test': 'fare-origin-switch', disabled: locked,
          onclick: () => A.fareOrigin(f.origin === 'green' ? 'auto' : 'green') }, other) : null),
      parked(S)),
    h('div', { class: 'whybody farebody', 'data-test': 'fare-body' }, fareResult(S, A),
      h('button', { class: 'btn quiet', type: 'button', 'data-test': 'fare-receipt-open', disabled: locked, onclick: () => A.openReceipt() }, 'Add a receipt')),
    h('button', { class: 'btn big', type: 'button', 'data-test': 'fare-close', onclick: () => A.closeFare() }, 'Close'));
}

/** Everything under the box, by what it holds: a place he picked, the km, what matches his words, or, before he types,
 * the often asked for and his recent places. Replaced in place while he types. */
export function fareResult(S, A) {
  const f = S.fare, wrap = (...c) => h('div', { class: 'fareresult', 'data-test': 'fare-result' }, ...c);
  if (f.to) return wrap(...picked(S, A));
  const q = readQuery(f.text);
  if (q.mode === 'km') return wrap(...priced(S, A, fareModel(S)));
  if (q.mode === 'eircode' || (q.letters >= 2 && q.words.length)) return wrap(...found(S, A));
  return wrap(...suggestions(S, A));
}

const nearKm = (S, row) => fmtKm((distM(fareFrom(S).p, [row.lon, row.lat]) / 1000) * 1.3, true); // ADR 0003's rough road km

function placeRow(S, A, row, number) {
  const what = [row.label, row.area, nearKm(S, row)].filter(Boolean).join(' · ');
  return h('button', { class: 'placerow', type: 'button', 'data-test': 'place-row', disabled: S.fareLock === 'locked',
    'aria-label': `${row.name}, ${what}`, onclick: () => A.farePick(row, number) },
  h('span', { class: 'placename' }, row.name), h('span', { class: 'placewhat' }, what));
}

const PLACES_NOTE = { loading: 'Loading places…', failed: "Kerb can't search places on this phone. Type the km from your sat nav." };

function suggestions(S, A) {
  const locked = S.fareLock === 'locked';
  const hubs = HUBS.map(([name, word]) => [(S.placesHubs || []).find((r) => r.name === name), word]).filter(([r]) => r);
  const recent = (S.placeRecents || []).slice(0, 5);
  return [
    h('p', { class: 'note', 'data-test': 'fare-hint' }, PLACES_NOTE[S.places] || 'A place, a street, an Eircode, or the km from your sat nav.'),
    hubs.length ? h('div', { class: 'farechips', role: 'group', 'aria-label': 'Often asked for', 'data-test': 'fare-hubs' },
      hubs.map(([r, word]) => h('button', { class: 'btn chip', type: 'button', 'data-test': 'fare-hub', 'aria-label': r.name, disabled: locked,
        onclick: () => A.farePick(r) }, word))) : null,
    recent.length ? [h('h3', {}, 'Recent'), ...recent.map((r) => placeRow(S, A, r))] : null,
  ];
}

function found(S, A) {
  const f = S.fare, r = f.found;
  if (S.places !== 'ready') return [h('p', { class: 'note', 'data-test': 'fare-hint' }, PLACES_NOTE[S.places])];
  if (!r) return [];
  if (!r.rows.length) {
    if (r.text !== f.text) return []; // the answer for the words before: the next is on its way
    return [h('p', { 'data-test': 'fare-none' }, r.note || `Kerb can't find “${f.text.trim()}”. Check the spelling, or type the km from your sat nav.`)];
  }
  return [h('div', { class: 'placerows', 'data-test': 'place-rows' }, r.rows.map((row) => placeRow(S, A, row, r.number)))];
}

/** The range and what makes it, for a priced model; `after` goes under the range (a picked place's Navigate). */
function priced(S, A, m, after = null) {
  if (!m) return [h('p', { class: 'note' }, 'The km from your sat nav or the passenger’s. Kerb gives the least the meter can read, up to its guess for heavy traffic.')];
  if (m.error) return [h('p', { 'data-test': 'fare-note' }, m.error), after];
  if (!m.ok) return [...m.lines.map((l) => h('p', { 'data-test': 'fare-note' }, l)), after];
  const f = S.fare, locked = S.fareLock === 'locked'; // R6: readable while moving, not touchable
  const tolls = m.tolls.filter((c) => c.on && c.low != null);
  // the meter part in whole euros, rounded as the range is: the heavy figure is a guess, never shown to the cent (R2)
  const breakdown = [`Meter €${Math.floor(m.meter.lowCents / 100)} in light traffic to €${Math.ceil(m.meter.highCents / 100)} in heavy`,
    m.extras ? `extras ${exact(m.extras)}` : null,
    tolls.length ? `tolls ${exactSpan(tolls.reduce((a, c) => a + c.low, 0), tolls.reduce((a, c) => a + c.high, 0))}` : null].filter(Boolean).join(' · ');
  return [
    h('p', { class: 'farerange', 'data-test': 'fare-range' }, m.from != null ? `From €${m.from}` : `€${m.range.low}–€${m.range.high}`),
    after,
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
    h('p', { class: 'note', 'data-test': 'fare-source' }, m.source)];
}

/** How the km was found (Fable's rulings, ADR 0033): by road on Kerb's map, roughly beyond it, or not at all. */
function tripLine(S, f) {
  const t = f.trip, to = f.to, why = t && (t.off === 'noroad' ? `no road on Kerb's map reaches ${to.name}` : `${to.name} is beyond Kerb's road map`);
  if (!t) return 'Working out the km…';
  if (!t.approx) return `${fmtKm(t.km, false)} by road ${(t.from || fareFrom(S)).label.replace(/^From/, 'from')}`;
  if (t.km == null) return `No estimate: ${why}. Enter the km from your sat nav.`;
  return `~${Math.round(t.km)} km · Rough: ${why}`;
}

function picked(S, A) {
  const f = S.fare, to = f.to, t = f.trip, locked = S.fareLock === 'locked', m = fareModel(S);
  const none = t && t.km == null;
  const kmBox = h('label', { class: 'farekm' }, none ? 'Km on your sat nav' : 'Km (yours, if your sat nav says other)',
    h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', enterkeyhint: 'done', 'data-test': 'fare-km', value: f.kmText, readonly: locked,
      oninput: (e) => A.fareKm(e.target.value) }));
  const acts = h('div', { class: 'fareacts' },
    h('a', { class: 'go', 'data-test': 'fare-nav', href: navUrl(S.settings.nav, [to.lon, to.lat], to.name), target: '_blank', rel: 'noopener' }, 'Navigate'),
    h('button', { class: 'btn quiet', type: 'button', 'data-test': 'fare-change', onclick: () => A.fareChange() }, 'Another place'));
  const notes = [
    m && m.along ? `Somewhere on ${to.name}: priced from one end of it to the other.` : null,
    f.number && to.label === 'Street' ? `No. ${f.number.toUpperCase()} isn't on Kerb's map: priced along the street.` : null];
  const onRoute = routeTollsLine(f);
  return [
    h('p', { class: 'placename', 'data-test': 'fare-to-name', tabindex: '-1' }, to.name), // focus lands here after a pick
    h('p', { class: 'placewhat', 'data-test': 'fare-to-what' }, [to.label, to.area].filter(Boolean).join(' · ')),
    h('p', { 'data-test': 'fare-trip' }, tripLine(S, f)),
    ...notes.filter(Boolean).map((n) => h('p', { class: 'note', 'data-test': 'fare-along' }, n)),
    onRoute ? h('p', { class: 'note', 'data-test': 'fare-route-tolls' }, onRoute) : null,
    none ? kmBox : null,
    ...(m ? priced(S, A, m, acts) : [acts]),
    none ? null : kmBox];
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
