// Settings (spec §8) and attribution.
import { h, iconButton } from './dom.js';
import { wakeSupported } from '../platform/wake.js';
import { MET_CREDIT } from '../platform/weather.js';
import { arrivalJudged, arrivalState, arrivalNote } from '../engine/judge.js';

const opt = (value, label, current) => h('option', { value, selected: value === current }, label);

// K7 (docs/k7-blind-run.md, ADR 0037): the roadmap's kill, "after two rounds, publish the honest figure in Settings and
// stop". The fresh blind run of record of 16 Dec, scored once and published as it came, beside the first blind run.
const BLIND_FIGURE = "Tested blind: two outside AI models (OpenAI's Codex and Google's Gemini), which never saw Kerb, "
  + 'wrote 150 trips the way drivers type them. The right place was among the first three suggestions for '
  + "124 of 150 (82.7%). The first such test, before this version's fixes, found 121 of 150 (80.7%). The aim is 90%.";

export function settings(S, A, parts) {
  const st = S.settings;
  return [
    h('header', { class: 'top' }, iconButton('back', 'Back', A.back, 'nav-back'), h('span', { class: 'clock' }, parts.time)),
    h('main', { class: 'sheet', 'data-test': 'settings' },
      h('h2', {}, 'Settings'),
      h('label', {}, 'Navigation app for Go',
        h('select', { 'data-test': 'set-nav', onchange: (e) => A.setSetting('nav', e.target.value) },
          opt('google', 'Google Maps', st.nav), opt('apple', 'Apple Maps', st.nav), opt('waze', 'Waze', st.nav), opt('geo', "Phone's default map app", st.nav))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-test': 'set-permit', checked: st.permit, onchange: (e) => A.setSetting('permit', e.target.checked) }),
        'I hold a daa permit (show Dublin Airport ranks)'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-test': 'set-autolog', checked: st.autoLog !== false, onchange: (e) => A.setSetting('autoLog', e.target.checked) }),
        'Log rank waits automatically (after 2 minutes at a rank, while Kerb is on screen; same as the Auto / Manual switch)'),
      ...arrivalSetting(S, A),
      h('label', {}, 'M50 toll account (prices the M50 chip in Fare)', // ADR 0031: TII's 2026 tolls for a car
        h('select', { 'data-test': 'set-m50', onchange: (e) => A.setSetting('m50', e.target.value) },
          opt('tag', 'Tag account', st.m50 || 'tag'), opt('video', 'Video account', st.m50 || 'tag'), opt('none', 'No account', st.m50 || 'tag'))),
      S.placeRecents && S.placeRecents.length // ADR 0033: his recent places stay on this phone, out of the backup
        ? h('button', { class: 'btn', type: 'button', 'data-test': 'set-clear-recents', onclick: A.clearRecents },
          `Forget my ${S.placeRecents.length} recent place${S.placeRecents.length === 1 ? '' : 's'}`) : null,
      h('label', {}, 'Theme',
        h('select', { 'data-test': 'set-theme', onchange: (e) => A.setSetting('theme', e.target.value) },
          opt('auto', 'Automatic (dark after sunset)', st.theme), opt('dark', 'Night', st.theme), opt('light', 'Day / low sun', st.theme))),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-test': 'set-awake', checked: st.keepAwake, disabled: !wakeSupported(), onchange: (e) => A.setSetting('keepAwake', e.target.checked) }),
        wakeSupported() ? 'Keep the screen on while on shift' : "Keeping the screen on isn't supported on this browser"),
      h('label', {}, 'Live trains and trams relay (optional, empty = off)',
        h('input', { type: 'url', 'data-test': 'set-relay', value: st.relay || '', placeholder: 'https://…', onchange: (e) => A.setSetting('relay', e.target.value.trim()) })),
      h('h3', {}, 'Phone check'),
      h('p', {}, 'Check this phone is ready for a shift: installed, works with no signal, location sharp enough to tell ranks apart.'),
      h('button', { class: 'btn', 'data-test': 'set-phonecheck', onclick: A.openCheck }, 'Check this phone'),
      h('p', { class: 'note', 'data-test': 'device-code' },
        `Device code: ${String(S.device || '').slice(0, 8)}. It labels your backups.`),
      h('h3', {}, 'Show a driver'),
      h('p', {}, "Another driver can point their phone's camera here to open Kerb."),
      h('img', { class: 'qr', src: 'icons/show-a-driver.svg', alt: 'QR code that opens truffle-hunter.github.io/kerb', width: 222, height: 222, 'data-test': 'show-a-driver' }),
      h('p', { class: 'note', 'data-test': 'show-a-driver-url' }, 'truffle-hunter.github.io/kerb'),
      h('h3', {}, 'About the estimates'),
      h('p', {}, "Kerb shows where demand is likely, never how long you'll wait: no one has measured waits at Dublin ranks yet. Every weight is a guess until drivers log real waits."),
      h('h3', {}, 'How well Where to finds places'),
      h('p', { 'data-test': 'where-to-blind' }, BLIND_FIGURE),
      h('h3', {}, 'Data'),
      h('ul', {},
        h('li', {}, 'Stands: Dublin City Council Taxi Bye-Laws 2015 (all four schedules); S.I. 546/2002 for the counties (status unconfirmed).'),
        h('li', {}, 'Map and road network: © OpenStreetMap contributors, ODbL. The derived road graph is available on request.'),
        h('li', {}, 'Timetables: Transport for Ireland GTFS (CC BY 4.0). Ferries: Dublin Port slot times 2026.'),
        h('li', { 'data-test': 'met-credit' }, 'Rain and weather warnings: Met Éireann.', MET_CREDIT.map((s) => h('p', { class: 'note' }, s))),
        h('li', {}, 'Pubs and nightclubs: Tailte Éireann valuation list (CC BY). Hotel rooms: Fáilte Ireland register (CC BY).'),
        h('li', {}, `Data bundle ${S.data.meta.bundle_version}, built ${S.data.meta.built_at}; events list updated ${S.data.meta.events.updated}.`))),
  ];
}

/** ADR 0022: judging ranks for when he'd get there, which Kerb switches off once if it loses; his choice stands. */
function arrivalSetting(S, A) {
  const P = S.data.params;
  if (!arrivalJudged(P)) return [];
  const note = arrivalNote(S.arrivalLog, P);
  return [h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-test': 'set-arrival', checked: arrivalState(S.arrivalLog).on,
    onchange: (e) => A.setArrival(e.target.checked) }), `Judge ranks for when you'd get there, not now (Kerb guesses ${P.rank.drive_kmh} km/h)`),
  note ? h('p', { class: 'note', 'data-test': 'set-arrival-note' }, note) : null];
}
