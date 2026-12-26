// Kerb: boot, state, recompute and render (spec §5, §8, §10). One render per state change; no animation loops.
import { now as clockNow, advance as clockAdvance, dev } from './platform/clock.js';
import { watch, setDevWhere } from './platform/location.js';
import * as store from './platform/store.js';
import { setKeepAwake, awakeHeld } from './platform/wake.js';
import { exportFile } from './platform/share.js';
import { dublinParts, dublinTime, hhmm, daysBetween } from './engine/time.js';
import { status, isUsable } from './engine/legal.js';
import { distM } from './engine/geo.js';
import { recommend, score, nextPickMemo, twins } from './engine/demand.js';
import { upcoming, nextImportant, triggersAround, timetableStatus } from './engine/triggers.js';
import { initial as loggerInitial, step as loggerStep, deriveWaits, detectStand, autoStartFor } from './engine/logger.js';
import { deriveShifts, currentShift, activityOf, lastActivity, shiftDue, tagWaits, onShiftMinutes } from './engine/shift.js';
import { STILL0, stillness, holdStop, ledgerState, deriveSpells, hiredEvent, meterEvent, shownRecord, nearIds, meterInput, meterEuro, meterMissing, tripLimit, tripEvents, undoEvent,
  dropUndone, countable } from './engine/ledger.js';
import { nextFare } from './engine/nextfare.js';
import { toJSON, toCSV } from './engine/export.js';
import { arrivalCheck, arrivalOption, arrivalState } from './engine/judge.js';
import { demotions, lastReports } from './engine/demote.js';
import { shadowOrder } from './engine/history.js';
import { parseBackup, mergeEvents, closeDanglingWaits, closeDanglingShifts, hasOwnLog, mergeOpens, validArrival, mergeArrival, validReceipt, mergeReceipts, receiptsAdded, validFareCheck, mergeChecks } from './engine/backup.js';
import { freeze, refreeze, reading as fareReading, euros, nearPlace, driven, DUE_MS as FARE_DUE_MS } from './engine/farecheck.js';
import { verdict as fareVerdict } from './engine/fareverdict.js';
import { PHONE0, noteLock, noteFix, notePick, noteBoot, noteInstalled, noteBattery, mergePhone, cleanPhone } from './engine/phonelog.js';
import { LOCK0, fareLock, wantHigh, parseKm, scoreReceipt } from './engine/fare.js';
import { fareSheet, fareResult, lockInPlace, keptLine, receiptKey, fareFrom, fareModel, AT_RANK_M } from './ui/fare.js';
import { readQuery } from './engine/places.js';
import { tonightCard, stillToCome, endShiftLine, waveKeysAt } from './engine/tonight.js';
import { longKindsAt, tripAsk } from './engine/longruns.js';
import { CARRY_MAX_MIN, packCarry, unpackCarry, handoffStamp, countsAt } from './engine/carry.js';
import { sunElevation } from './ui/dom.js';
import { glance, ledgerUp, adviceShown, meterUp } from './ui/glance.js';
import { detail } from './ui/detail.js';
import { why } from './ui/why.js';
import { tonightSheet } from './ui/tonight.js';
import { log } from './ui/log.js';
import { settings } from './ui/settings.js';
import { firstrun } from './ui/firstrun.js';
import { stats as statsView } from './ui/stats.js';
import { phoneCheck, gatherProbe } from './ui/phonecheck.js';
import { ranks } from './ui/ranks.js';
import { checkRows, reportText } from './engine/phonecheck.js';
import { drawDetailMap } from './ui/map.js';
import { nextHeading } from './engine/heading.js';
import { motionFlags, renderState, continueFlags, motionStyle } from './ui/motion.js';
import { fetchWeather, packForecast, unpackForecast } from './platform/weather.js';
import { liveItems } from './platform/relay.js';
import { pressGate } from './ui/press.js';

const OCB = [-6.2592, 53.3472]; // O'Connell Bridge: the reference point when location is off
const MODEL = 'kerb-demand-2'; // ADR 0014: timed pulses and legality judged for the driver's arrival
const FILES = ['stands', 'chains', 'rules', 'triggers', 'events', 'catchments', 'params', 'meta', 'tariffs']; // tariffs: C12, ADR 0031
const MOVE_M = 25;
const stats = { renders: 0, recomputes: 0, ticks: 0 };
const WEATHER_EVERY_MS = 30 * 60000;
const RELAY_EVERY_MS = 2 * 60000; // only when the driver has set a relay URL
// Dev mode runs on a fixed fake clock, so it only asks Met Éireann when the test or demo opts in (?weather=1).
const weatherOn = !dev || new URLSearchParams(location.search).get('weather') === '1';

const S = {
  ready: false, data: null, byId: {}, ctx: null, now: clockNow(), fix: null, loc: 'pending', km: null, kmRequested: null,
  recs: [], nowTop: null, pick: null, next: null, logger: loggerInitial(), events: [], waits: [], usableIds: new Set(),
  settings: { nav: 'google', permit: false, theme: 'auto', keepAwake: false, relay: '', autoLog: true, m50: 'tag' }, // m50: ADR 0031
  view: 'glance', detailId: null, weather: null, live: null, storageOk: true, firstRun: false, lastTop: null, changed: false,
  online: navigator.onLine, picker: false, openSource: null, timetable: { current: true, to: null }, eventsStale: false, updateReady: false, nearby: [], cabsAhead: null, lastReport: null, handoff: null, ocb: OCB, device: null,
  fixLog: [], offlineBootAt: null, lastBackup: null, persisted: null, check: null, swAsked: false, restoreMsg: null, rankQuery: '', detailFrom: 'glance', logFilter: null, scroll: {}, renderedView: null, lastRender: null, motion: {}, // Phone check, backup (ADR 0008)
  shifts: [], shift: null, shiftAnchor: null, shiftSeenAt: null, shiftView: null, shiftDue: null, // ADR 0010
  heading: null, mapView: 'kerb', // the rank map (ADR 0011): your heading, in memory only; Kerb or Area for the session
  why: null, renderedWhy: null, // "Why this rank?" (ADR 0013): {id} of the stand the open sheet explains
  later: null, warn: null, warning: null, // ADR 0038: the modules loaded after the first price; Met Éireann's warnings; the glance's one
  tonight: null, renderedTonight: false, forecast: null, planOpens: [], tonightCard: null, toCome: null, // "Tonight" (ADR 0015)
  reports: [], demoted: [], // ADR 0023: the last count of each join, and the demotions in force from his reports
  arrivalLog: [], // ADR 0022: arrival-judging records (Kerb's once-only switch-off, his own switch), beside the event log
  tripAsk: null, // ADR 0017: the fare the wait bar asks "long run (10 km+)?" about
  // ADR 0029: the Next fare ledger. Stillness and the Free point live in memory only (never in carry or settings)
  still: false, stillS: STILL0, freeP: null, ledger: { mode: 'none', since: null }, spells: [], counted: [], meterText: { hires: '', fares: '' }, late: { hires: '', fares: '', msg: '' },
  freeAnchor: null, // ADR 0030: the stillness anchor the last Free was tapped at, in memory only: the line shows only there
  // ADR 0031 (C12): Fare by km. What he typed and the lock live in memory only; receipts in settings, beside the log
  fare: null, fareLock: 'unsure', lockS: LOCK0, fareHighUntil: 0, receipts: [],
  // K4: "Meter?". The quote frozen at the pick (settings, numbers only), the place's name (memory only), what he types,
  // his readings (settings, beside the receipts) and their verdict, and when Kerb was last opened or brought back
  // ADR 0039: when he picked the priced place (settings, a time only); the stop the car is in; the drop-off "Not a
  // drop-off" would take back, while he is still there; and the trip it gave back (all three in memory only)
  tripAt: null, stop: null, tripFree: null, tripAgain: null,
  fareQuote: null, fareQuoteName: null, quoteAt: null, quoteTo: null, quotePick: null, quoteSeen: null, fareCheck: { text: '', changed: false }, checks: [], verdict: fareVerdict([]), shownAt: null,
  phone: PHONE0, // K5 (ADR 0035): the shift file, in settings beside the log; counts and timings only
  // ADR 0033 (C13): Where to. The index lives in the worker; its hubs and his recent places (settings, never the backup) here
  places: 'loading', roads: null, placesHubs: [], placeRecents: [], noPick: { n: 0, since: null },
};
const FARE0 = { open: false, receipt: false, kmText: '', adults: 1, booked: false, tolls: {}, at: 0, form: null, msg: '',
  text: '', to: null, number: null, trip: null, kmEdited: false, origin: 'auto', found: null, // ADR 0033: Where to
  searched: false, picked: false }; // design §5: a search that ends with no pick is counted, as a number only
const RECENTS_MAX = 50;
let searchSeq = 0, tripSeq = 0;
let worker = null, workerReady = false, workerFailed = false, loc = null, weatherAt = -Infinity, relayAt = -Infinity;
// A sheet's Close goes Back through history, which lands later: a sheet opened in between waits for it, or that late
// Back would close the new one (plan review C2). Cleared by the popstate, or after a second if none comes.
let backPending = false, reopen = null, backTimer = null;
// ADR 0020 (plan review C1): the pick memo holds from boot, and from the page being hidden, until the next fix. A
// recompute with no fresh fix (boot judges from O'Connell Bridge; a resume ticks from the drop-off fix) would otherwise
// re-stamp the pick, or make a pick he was never shown the memo
let pickHeld = true;
let hiddenAt = null; // Kerb's clock when the page was last hidden (final review I2)
function sheetBack() {
  backPending = true;
  clearTimeout(backTimer);
  backTimer = setTimeout(() => { if (backPending) settleBack(); }, 1000);
  history.back();
}
function settleBack() {
  backPending = false;
  clearTimeout(backTimer);
  const f = reopen;
  reopen = null;
  if (f) f();
}
const hooks = { afterRender: [] };

const from = () => (S.fix ? [S.fix.lon, S.fix.lat] : OCB);
const focusTest = (t) => { const el = document.querySelector(`[data-test="${t}"]`); if (el) el.focus(); return !!el; };

/** Closes "Why this rank?" (ADR 0013) and gives focus back to the line that opened it. */
function shutWhy() {
  S.why = null;
  render();
  if (!focusTest('why-open')) focusTest('rec-name');
}

/** Closes "Tonight" (ADR 0015) and gives focus back to what opened it: the off-shift card or the next-hour line. */
function shutTonight() {
  const opener = S.tonight ? S.tonight.from : null;
  S.tonight = null;
  render();
  if (!(opener && focusTest(opener))) focusTest('rec-name');
}

/** Steps a Tonight row's detail back to the list (ADR 0016) and gives focus back to that row, or to Close if it's gone. */
function shutTonightRow() {
  const key = S.tonight && S.tonight.row;
  if (!key) return;
  S.tonight = { ...S.tonight, row: null, rowTitle: null };
  render();
  const el = document.querySelector(`[data-test="tonight-row-open"][data-key="${CSS.escape(key)}"]`);
  if (el) el.focus(); else focusTest('tonight-close');
}

/** Closes the Fare sheet (ADR 0031); what he typed stays for the bar (keptLine) and focus goes back to the bar. */
function shutFare() {
  blurFare();
  // ADR 0033: how often search failed him decides OQ3; the words are never kept. Km he typed is not a failed search.
  if (S.fare.searched && !S.fare.picked && readQuery(S.fare.text).mode !== 'km') {
    S.noPick = { n: S.noPick.n + 1, since: S.noPick.since || S.now.toISOString() };
    store.setSetting('placesNoPick', S.noPick);
  }
  holdQuote(); // K4: what the sheet showed as it shut is what his meter is judged by
  refining = false; // K6 review: a pack's re-ask answered after the sheet shut moves nothing
  S.fare = { ...S.fare, open: false, receipt: false, searched: false };
  applyHigh();
  render();
  focusTest('fare-bar');
}

/** Steps the receipts level back to the Fare sheet and gives focus back to its button. */
function shutReceipt() {
  if (!S.fare || !S.fare.receipt) return;
  blurFare();
  S.fare = { ...S.fare, receipt: false };
  render();
  focusTest('fare-receipt-open');
}

/** Whether an input on the Fare sheet has focus: the render guard then leaves the screen alone (iOS drops the keyboard
 * when its input is replaced) and Fare's own actions change the sheet in place. */
const fareFocused = () => !!(S.fare && S.fare.open && document.activeElement && document.activeElement.tagName === 'INPUT'
  && /^(fare-km|fare-to|receipt-)/.test((document.activeElement.dataset && document.activeElement.dataset.test) || ''));
const blurFare = () => { if (fareFocused()) document.activeElement.blur(); };
function fareRefresh() {
  if (!fareFocused()) { render(); return; }
  resultInPlace();
}
/** K4: while the open sheet prices a picked place, its quote is frozen (numbers only, kept in settings) and the place's
 * name held in memory; once the sheet shuts, it stands. Past 3 hours an unanswered quote goes, unasked. */
// K4 review (Fable, 2026-12-15): the quote freezes on his own action in the sheet (a pick, his km, passengers, tolls,
// where the trip starts: each stamps S.fare.at), once that action is priced; Kerb pricing again as the car moves, or a
// kept place reopened, never moves it. A quote whose box he saw, replaced by a new pick, counts as skipped.
function holdQuote() {
  const f = S.fare, now = S.now.getTime();
  if (S.fareQuote && now - Date.parse(S.fareQuote.t) > FARE_DUE_MS) setQuote(null);
  if (!f || !f.open || !f.to || !S.data || f.at == null || f.at === S.quoteAt) return;
  const m = fareModel(S);
  if (!freeze(m, m && m.km, now, S.verdict.state)) return; // not priced yet: this action's quote comes with its price
  const q = refreeze(S.fareQuote, m, m.km, now, S.verdict.state, true); // the same numbers keep the quote as it was
  if (q !== S.fareQuote) {
    if (S.fareQuote && S.quoteSeen === S.fareQuote.t) {
      S.checks = mergeChecks(S.checks, [fareReading(S.fareQuote, null, false)]);
      store.setSetting('fareChecks', S.checks);
      S.verdict = fareVerdict(S.checks);
    }
    setQuote(q);
  }
  S.quoteAt = f.at;
  S.tripAt = f.pickedAt || null; // ADR 0039: the pick itself, not a later change of passengers or tolls
  S.tripAgain = null;
  store.setSetting('fareQuoteAt', S.tripAt);
  S.fareQuoteName = f.to.name;
  S.quoteTo = [f.to.lon, f.to.lat]; // in memory only, as the name: where the box asks once he is near it
  S.quotePick = f.tripFrom ? f.tripFrom.p : S.fix ? [S.fix.lon, S.fix.lat] : null;
}
function setQuote(q) {
  S.fareQuote = q;
  if (!q) { S.fareQuoteName = null; S.quoteTo = null; S.quotePick = null; S.tripAt = null; store.setSetting('fareQuoteAt', null); }
  S.fareCheck = { text: '', changed: false };
  store.setSetting('fareQuote', q);
}
/** K4: his answer to "Meter?" (a reading, or a skip) joins his readings, and the quote and the name go. A tap landing
 * after the box changed writes nothing (ADR 0020). */
function answerQuote(t, cents) {
  if (!S.fareQuote || S.fareQuote.t !== t || !meterUp(S)) {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    render();
    return;
  }
  if (performance.now() - (S.ledgerChangedAt || 0) < 600) return; // ADR 0020: the row just changed under his finger
  S.checks = mergeChecks(S.checks, [fareReading(S.fareQuote, cents, S.fareCheck.changed)]);
  store.setSetting('fareChecks', S.checks);
  S.verdict = fareVerdict(S.checks);
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  // ADR 0039: the same answer logs the trip; the stop is the drop-off only where he said he was going
  S.now = at();
  const there = !S.fareCheck.changed && nearPlace(here(), S.quoteTo), trip = pricedTrip();
  let wrote = false; // a bug here never costs the reading, nor leaves the box up
  try { wrote = logTrip({ stop: there ? S.stop : null, sure: cents !== null }); } catch (e) { setTimeout(() => { throw e; }); }
  setQuote(null);
  if (wrote) recompute();
  else S.tripAgain = trip; // rule 5: the box stood where the strip does, so his Dropped off, next, still finds the trip
  render();
}

const here = () => (S.fix ? [S.fix.lon, S.fix.lat] : null);
/** The trip he priced and has driven since: {pickedAt, km}, or null. After "Not a drop-off", or an answer that logged
 * nothing, the one that left. */
function pricedTrip() {
  if (!S.fareQuote || !S.tripAt) return S.tripAgain;
  return driven({ t: S.tripAt }, S.lockS.movedAt, S.shownAt, here(), S.quotePick) ? { pickedAt: S.tripAt, km: S.fareQuote.km } : null;
}
/** ADR 0039: writes what one tap says about the trip he priced (his answer to the Meter box, or Dropped off with
 * freeAt), and with a drop-off the hidden shadow of what Kerb advised at that moment (ADR 0029) and the next-fare advice
 * shown in the strip, stored as shown (ADR 0030); an advice failure never loses the Free (it is null then). */
function logTrip({ stop = null, freeAt = null, sure = false }) {
  const trip = pricedTrip(), p = here(), P = S.data.params.ledger;
  if (!P || !(freeAt || (trip && S.shift))) return false;
  const km = S.km || fallbackKm(from()), opts = { permit: S.settings.permit, ...arrivalOption(S.arrivalLog), demote: S.demoted };
  const shown = shownRecord(S.data.stands, S.now, S.ctx, km, opts);
  let advice = null;
  try { advice = nextFare(S.data.stands, S.now, S.ctx, km, opts, S.counted); } catch (e) { setTimeout(() => { throw e; }); }
  const evs = tripEvents({ pickedAt: trip && trip.pickedAt, km: trip && trip.km, stop, freeAt, sure, events: S.events, waits: S.waits, shift: S.shift,
    now: S.now, near: S.quotePick ? nearIds(S.data.stands, S.quotePick, P.near_m) : [], shown: { ...shown, advice }, P });
  if (!evs.length) return false;
  for (const e of evs) record(e);
  const free = evs.find((e) => e.type === 'free');
  if (free) {
    S.freeAnchor = S.stillS.anchor ? S.stillS.anchor.since : null;
    S.freeP = p;
    S.tripFree = free.priced && p ? { t: free.t, p, trip } : null;
  }
  S.tripAgain = null;
  refreshLog();
  if (S.ledger.mode !== 'free') S.freeP = null;
  return true;
}

/** The open result, priced again for now, in place of the old one: the box he types in is left alone. */
function resultInPlace() {
  holdQuote();
  const old = document.querySelector('[data-test=fare-result]');
  if (old) old.replaceWith(fareResult(S, A));
}

/** ADR 0039: on shift, close to the place of the trip he is on, inside its time limit: the stop's start is worth a precise fix. */
function nearPriced(p) {
  const T = S.data.params.ledger && S.data.params.ledger.trip;
  return !!(T && T.on && p && S.shift && S.fareQuote && S.tripAt && S.quoteTo)
    && clockNow().getTime() <= tripLimit(S.tripAt, S.fareQuote.km, T) && distM(p, S.quoteTo) <= T.high_km * 1000;
}

let highTimer = null;
/** Precise fixes while a wait is open, near a rank, while the Fare sheet is open, and 30 s after a locked tap (ADR 0031). */
function applyHigh() {
  if (!loc || !S.data) return;
  const p = S.fix ? [S.fix.lon, S.fix.lat] : null;
  loc.setHigh(wantHigh({ waiting: S.logger.mode === 'waiting', nearRank: !!p && S.data.stands.some((s) => s.head && distM(p, s.head) <= 500),
    fareOpen: !!(S.fare && S.fare.open), highUntil: S.fareHighUntil, nearPriced: nearPriced(p) }, clockNow().getTime()));
}

/** ADR 0031: Fare's lock after a fix or a tick; returns whether its answer changed. A focused input learns of it in place. */
function feedLock(f) {
  const P = S.data && S.data.params;
  if (!P || !P.fare) return false;
  const r = fareLock(S.lockS, f, S.still, clockNow().getTime(), P.fare.lock, P.ledger.max_accuracy_m);
  S.lockS = r.state;
  if (r.lock === S.fareLock) return false;
  // K5; K4/K5 review: the stop began at the last fix that showed the car moving (stoppedAt is this very call)
  if (S.shift) { S.phone = noteLock(S.phone, S.fareLock, r.lock, f, S.lockS.movedAt, clockNow().getTime()); savePhone(true); }
  S.fareLock = r.lock;
  lockInPlace(document.getElementById('app'), S, A);
  return true;
}

/** K5 (ADR 0035): the shift file to settings, at most once a minute unless forced (a lock change, a pick, hiding). */
let phoneWritten = -Infinity;
function savePhone(force = false) {
  if (!force && performance.now() - phoneWritten < 60000) return;
  phoneWritten = performance.now();
  store.setSetting('phoneLog', S.phone);
}
/** K5: battery where the browser exposes it, at most once an hour on shift. */
let batteryAt = -Infinity;
function noteBatteryNow() {
  if (!S.shift || !navigator.getBattery || clockNow().getTime() - batteryAt < 3600000) return;
  batteryAt = clockNow().getTime();
  navigator.getBattery().then((b) => { S.phone = noteBattery(S.phone, { level: b.level, charging: b.charging }, clockNow().getTime()); savePhone(true); })
    .catch(() => {});
}

/** Steps Long runs back to Tonight's list (ADR 0017) and gives focus back to its button. */
function shutLong() {
  if (!S.tonight || !S.tonight.long) return;
  S.tonight = { ...S.tonight, long: false };
  render();
  if (!focusTest('tonight-long-open')) focusTest('tonight-close');
}

function fallbackKm(p) {
  const km = {};
  for (const s of S.data.stands) if (s.recommendable) km[s.id] = { km: (distM(p, s.head) * 1.3) / 1000, approx: true };
  return km;
}

function applyTheme() {
  const t = S.settings.theme === 'auto' ? (sunElevation(S.now, 53.35, -6.26) < 3 ? 'dark' : 'light') : S.settings.theme;
  if (document.documentElement.dataset.theme !== t) {
    document.documentElement.dataset.theme = t;
    document.querySelector('meta[name=theme-color]').setAttribute('content', t === 'dark' ? '#12100E' : '#F5F3F0');
  }
}

function recompute() {
  stats.recomputes++;
  S.now = clockNow();
  S.ctx = { ...S.data, weather: S.weather, live: S.live };
  const km = S.km || fallbackKm(from());
  // ADR 0023: a rank he left empty this shift, or counted at capacity, sits below the others shown (both calls see it)
  S.demoted = demotions(S.waits, S.reports, S.byId, S.now, S.shift ? S.shift.start : null, S.data.params);
  const recs = recommend(S.data.stands, S.now, S.ctx, km, { permit: S.settings.permit, n: S.data.params.rank.n, ...arrivalOption(S.arrivalLog), demote: S.demoted });
  const R = S.data.params.rank; // ADR 0022: the flag recommend resolved, logged at each join (recs[0] may not exist)
  S.byArrival = arrivalState(S.arrivalLog).on && R.arrival !== false && R.drive_kmh > 0;
  // ADR 0014: the pick Kerb would have made judging at now (for the Why sheet and the log), and the pick memo (the
  // logger's mode decides what counts: nothing while a wait is open, but an unanswered "Fare?" still records)
  S.nowTop = recs[0] && recs[0].byArrival
    ? recommend(S.data.stands, S.now, S.ctx, km, { permit: S.settings.permit, n: 1, arrival: false, demote: S.demoted })[0] || null : recs[0] || null;
  if (!pickHeld) {
    S.pick = nextPickMemo(S.pick, recs[0] ? { id: recs[0].stand.id, km: recs[0].km } : null,
      S.now, from(), S.nowTop ? S.nowTop.stand.id : null, { mode: S.logger.mode });
  }
  const top = recs[0] ? recs[0].stand.id : null;
  S.changed = S.lastTop !== null && top !== S.lastTop;
  S.lastTop = top;
  S.recs = recs;
  S.next = nextImportant(upcoming(S.now, S.ctx, 60), S.ctx, from());
  S.timetable = timetableStatus(S.now, S.ctx);
  S.eventsStale = daysBetween(S.data.meta.events.updated, dublinParts(S.now).date) > S.data.params.legal.events_stale_days;
  S.usableIds = new Set(S.data.stands.filter((s) => s.line && isUsable(status(s, S.now, S.ctx))).map((s) => s.id));
  // ADR 0015: off shift, the line into "Tonight"; on shift, what is still to come for End shift (never from the first
  // fatigue mark). A model that can't be built costs these two lines, never the glance (plan review C3).
  S.warning = S.later && S.warn ? S.later.glanceWarning(S.warn.list, S.now, S.data.params.warn) : null; // ADR 0038
  S.tonightCard = null;
  S.toCome = null;
  try {
    if (!S.shift) S.tonightCard = tonightCard(S.ctx, S.now, S.forecast); // rows and rain only: cheap on every tick (review I3)
    else if (endShiftLine(S.ctx, S.now, S.data.params, onShiftMinutes(S.shifts, S.now.getTime(), S.data.params.shift.fatigue_window_h))) {
      S.toCome = stillToCome(S.ctx, S.now, S.data.params);
    }
  } catch (e) {
    setTimeout(() => { throw e; });
  }
  refreshTrip(); // ADR 0017: a fare's question expires 6 hours after it, on the minute tick
  applyTheme();
}

function snapshot(id, t = S.now) {
  const order = S.recs.map((r) => r.stand.id);
  const r = S.recs.find((x) => x.stand.id === id);
  const P = S.data.params.demand;
  const d = r ? r.demand : score(S.byId[id], S.now, S.ctx, triggersAround(S.now, S.ctx, P.kernel_end_min, P.kernel_lead_min));
  // ADR 0014: the pick last shown at the stop he drove away from, the pick Kerb would have made at now, and the speed
  // guess in force, so realised speed and the effect can be measured from the log (twins count as the same place)
  const m = S.pick && S.pick.memo;
  const stamp = handoffStamp(S.handoff, clockNow());
  const differs = !!m && !!m.nowId && m.nowId !== m.id && !(S.byId[m.id] && S.byId[m.nowId] && twins(S.byId[m.id], S.byId[m.nowId]));
  // ADR 0017: the Long runs kinds open at this stand then; a bug here must never cost the wait (plan review I6)
  let long = [];
  try { long = S.byId[id] ? longKindsAt(S.byId[id], new Date(t), S.ctx, !!S.settings.permit) : []; } catch (e) { setTimeout(() => { throw e; }); }
  // ADR 0022 §5: his history as a ±1 tie-break on the order shown, scored on the laptop only; never costs the wait
  let shadow = null;
  try { shadow = shadowOrder(order, S.waits); } catch (e) { setTimeout(() => { throw e; }); }
  // ADR 0023 §5: the demotions in force, on the stands shown (`of` = the stand he reported, when it is the one beside)
  const demoted = S.recs.filter((x) => x.demoted).map((x) => ({ id: x.stand.id, ...(x.demoted.id !== x.stand.id ? { of: x.demoted.id } : {}),
    kind: x.demoted.kind, t: x.demoted.t, i: x.demoted.i }));
  return { demand_score: d.score, demand_level: d.level, reason: d.reason, rank_order: order,
    pick_id: m ? m.id : null, pick_km: m ? m.km : null, pick_t: m ? m.t.toISOString() : null, now_pick_id: m ? m.nowId : null,
    now_pick_differs: differs, drive_kmh: S.data.params.rank.drive_kmh, arrival: S.byArrival,
    ...(shadow ? { shadow_order: shadow } : {}), ...(demoted.length ? { demoted } : {}),
    waves: S.byId[id] ? waveKeysAt(S.byId[id], new Date(t), S.ctx) : [], long, // ADR 0015: the waves this wait began inside
    ...(stamp ? { handoff: stamp } : {}) }; // ADR 0020: the hand-off to his nav app made since the last join
}

function loggerCtx() {
  return { stands: S.data.stands, usableIds: S.usableIds, chains: S.data.chains, params: S.data.params, shown: snapshot,
    auto: S.settings.autoLog !== false, // ADR 0005: automatic joins unless switched off in Settings
    onShift: !!S.shift, // ADR 0010: off shift nothing is logged
    versions: { model: MODEL, params: S.data.params.version, bundle: S.data.meta.bundle_version }, device: S.device };
}

function feedLogger(input) {
  const before = S.logger;
  const r = loggerStep(S.logger, input, loggerCtx());
  S.logger = r.state;
  if (before.mode !== r.state.mode) S.shiftView = null; // a stray End shift never hides Fare?
  let joined = false;
  for (const ev of r.events) {
    record(ev);
    if (ev.type === 'join') { S.cabsAhead = null; S.openSource = ev.source; S.handoff = null; joined = true; }
    if (ev.type === 'report') S.lastReport = { stand: ev.stand, cabsAhead: ev.cabsAhead, people: ev.people, t: new Date(ev.t) };
  }
  if (joined) saveCarry();
  if (r.events.length) refreshLog(); else if (before.mode !== r.state.mode) refreshTrip();
  return r.events.length > 0 || before.mode !== r.state.mode || before.stand !== r.state.stand;
}

/**
 * ADR 0020: what a restart carries (the pick memo and the hand-off), written fire-and-forget like the log. While a wait is
 * open the stop he is at counts as one where a wait was open, even before a recompute has marked it, so a restart never
 * offers the rank's pre-join pick as the memo (plan review C10, final review M1); the pick in memory is not changed.
 */
function saveCarry() {
  const pick = S.logger.mode === 'waiting' && S.pick && S.pick.here ? { ...S.pick, here: { ...S.pick.here, waited: true } } : S.pick;
  store.setSetting('carry', packCarry(pick, S.handoff, clockNow())).catch(() => {});
}

function record(ev) {
  S.events.push(ev);
  store.append(ev).catch(() => { S.storageOk = false; render(); }); // e.g. quota or eviction: say so, never lose silently
}

/** Waits and shifts from the event log (ADR 0010): each wait tagged with its shift, or legacy, or off shift. */
function refreshLog() {
  S.shifts = deriveShifts(S.events);
  S.shift = currentShift(S.shifts);
  S.waits = tagWaits(deriveWaits(S.events), S.shifts);
  S.reports = lastReports(S.events); // ADR 0023
  const log = dropUndone(S.events), L = S.data && S.data.params.ledger; // ADR 0039: what he took back is not there
  S.ledger = S.shift ? ledgerState(log, S.waits, S.shift.start) : { mode: 'none', since: null }; // ADR 0029
  S.spells = deriveSpells(log, S.waits, S.shifts);
  S.counted = L && L.trip ? countable(S.spells, S.events, S.shifts, L) : S.spells; // those a median or the advice cap may count
  refreshTrip();
  checkArrival();
}

let arrivalSeen = null; // ADR 0022: what the arrival check last judged this session (the pairs' differences)
/** ADR 0022: on every log change, Kerb switches arrival judging off once if ADR 0014's effect verdict says it lost. */
function checkArrival() {
  let r;
  try { r = arrivalCheck(S.arrivalLog, S.waits, arrivalSeen, clockNow().toISOString()); } catch (e) { setTimeout(() => { throw e; }); return; }
  arrivalSeen = r.seen;
  if (!r.record) return;
  S.arrivalLog = [...S.arrivalLog, r.record];
  store.setSetting('arrivalLog', S.arrivalLog);
  if (S.ready) recompute(); // at boot, boot recomputes once everything is loaded
}

/** ADR 0017: the fare the wait bar asks about ("long run (10 km+)?"), only while a wait runs (plan review I1). */
function refreshTrip() {
  S.tripAsk = null;
  if (S.data && S.logger.mode === 'waiting') {
    try { S.tripAsk = tripAsk(S.waits, S.logger.joinT, S.now, S.data.params); } catch (e) { setTimeout(() => { throw e; }); }
  }
  // the question going (answered, or 6 hours on) shrinks the bar: paint() counts that as a bar change (final review C1)
}

// ---- Shifts (ADR 0010): one tap starts one; it ends by itself after the idle gap, backdated to the last sign of work.
const shiftP = () => S.data.params.shift;
let seenWritten = 0;
function beat(force = false) { // a sign of work: kept as a heartbeat (no coordinates), written at most once a minute
  S.shiftSeenAt = S.now.toISOString();
  if (force || performance.now() - seenWritten >= 60000) { seenWritten = performance.now(); store.setSetting('shiftSeenAt', S.shiftSeenAt); }
}
const applyAwake = () => setKeepAwake(!!(S.settings.keepAwake && S.shift));
function endShiftAt(t, source, uncertain) {
  if (S.shift) { batteryAt = -Infinity; noteBatteryNow(); } // K5 (ADR 0035): a battery reading at the shift's end
  feedLogger({ type: 'shift_end', t: new Date(t), uncertain }); // an open wait closes first: no shift event splits a wait
  record({ type: 'shift_end', t: new Date(t).toISOString(), detected_at: S.now.toISOString(), source, ...(uncertain ? { uncertain: true } : {}) });
  refreshLog();
  S.shiftView = null;
  S.shiftAnchor = null;
  applyAwake();
}
/** Ends the shift if it has gone idle (or hit the cap); runs at boot, on every tick and on resume. */
function checkShiftDue() {
  if (!S.shift) return false;
  const due = shiftDue(S.shift, lastActivity(S.events, S.shift, S.shiftSeenAt), S.now.getTime(), shiftP());
  S.shiftDue = null;
  if (!due) return false;
  // a wait still open after a gap (the screen locked in a long airport queue): Kerb couldn't see, so the next fix decides,
  // still in the queue = working, gone = the shift ended at the last sign of work (review fix). The cap is never deferred.
  if (due.source === 'idle' && S.logger.mode === 'waiting') { S.shiftDue = due; return false; }
  endShiftAt(due.t, due.source, true);
  return true;
}

function restoreLogger(events) {
  let open = null;
  for (const e of events) {
    if (open && e.type !== 'outcome' && e.type !== 'cancel' && e.type !== 'void') open.lastSeen = new Date(e.t); // last evidence of this wait
    // an automatic join is backdated; Kerb had seen the car until at least the moment it detected the wait
    if (e.type === 'join') open = { stand: e.stand, joinedAt: new Date(e.t), joinT: e.t, departAt: null, lastSeen: new Date(e.detected_at || e.t), source: e.source };
    else if (e.type === 'switch_stand' && open) open.stand = e.stand;
    else if (e.type === 'depart' && open) open.departAt = new Date(e.t);
    else if (e.type === 'resume' && open) open.departAt = null; // "Still waiting" undid the departure
    else if (e.type === 'outcome' || e.type === 'cancel' || (e.type === 'void' && open && e.wait === open.joinT)) open = null;
  }
  if (open) {
    const { source, ...rest } = open;
    // tapped waits decide their anchor again from the next good fix (waits without a kerb line depend on it)
    S.logger = { ...loggerInitial(), mode: open.departAt ? 'outcome' : 'waiting', ...rest, seenAt: rest.lastSeen,
      asserted: source !== 'auto', anchorPt: undefined };
    S.openSource = source;
  } else {
    // "Not a rank wait" tapped shortly before Kerb was closed: keep that stand quiet until the car has moved away
    const last = events[events.length - 1];
    if (last && last.type === 'void' && last.source === 'bar' && last.stand && clockNow() - Date.parse(last.t) < 30 * 60000) {
      S.logger = { ...loggerInitial(), suppressedIds: [last.stand] };
    }
  }
}

function requestKm() {
  if (!workerReady) return;
  S.kmRequested = from();
  worker.postMessage({ type: 'distances', from: S.kmRequested,
    stands: S.data.stands.filter((s) => s.recommendable).map((s) => ({ id: s.id, line: s.line, head: s.head })) });
}

function startWorker() {
  try {
    worker = new Worker(new URL('./route.worker.js', import.meta.url), { type: 'module' });
  } catch (e) {
    workerFailed = true; // straight-line distances (marked ~) remain
    S.places = 'failed'; // ADR 0033: no search; he can still type the km
    pageLoaded();
    return;
  }
  worker.onerror = () => {
    workerFailed = true;
    S.places = 'failed';
    pageLoaded();
    if (S.fare && S.fare.to && !S.fare.trip) S.fare = { ...S.fare, trip: NO_ROADS };
    fareRefresh();
  };
  worker.onmessage = (e) => {
    const d = e.data;
    if (d.type === 'loaded') {
      workerReady = true;
      requestKm();
      if (S.fare && S.fare.to && !S.fare.trip) { askTrip(); fareRefresh(); } // a recent he tapped before the roads loaded
      worker.postMessage({ type: 'places', url: new URL('../data/places.json', import.meta.url).href, stage: firstVisit() }); // after the roads
    }
    if (d.type === 'distances') { S.km = d.kmById; recompute(); render(); }
    if (d.type === 'placesFailed' || d.type === 'placesReady') askRoads(); // K6 (ADR 0036): then Greater Dublin's roads
    if (d.type === 'placesFailed') { S.places = 'failed'; fareRefresh(); }
    if (d.type === 'placesReady') { S.places = 'ready'; S.placesHubs = d.hubs; if (S.fare && S.fare.open) { askPlaces(); fareRefresh(); } }
    if (d.type === 'roadsReady' || d.type === 'roadsFailed') pageLoaded(); // the page's own downloads are done
    if (d.type === 'roadsReady') {
      S.roads = 'ready';
      // Fable's K6 review: the place in the open sheet is asked again from where it was priced (a km he typed stays
      // in the box); a shut sheet's kept estimate stands as he saw it, and is asked again when he opens it
      if (S.fare && S.fare.open && S.fare.to) { refining = askTrip(S.fare.tripFrom || fareFrom(S)) != null; fareRefresh(); }
    }
    if (d.type === 'roadsFailed') { // trips stay on the core map: beyond it, rough or no estimate
      S.roads = d.again ? 'failed' : 'refused';
      if (!d.again) console.warn(`Kerb: Greater Dublin's roads are not used: ${d.why}`); // e.g. plain http, no crypto.subtle
    }
    if (d.type === 'found' && S.fare && d.seq === searchSeq) { S.fare = { ...S.fare, found: { ...d.result, text: d.text } }; fareRefresh(); }
    if (d.type === 'trip' && S.fare && S.fare.to && d.seq === tripSeq) {
      const t = d.result; // the km box starts at the road km, a rough km whole, or empty when there is no estimate
      const kmText = S.fare.kmEdited ? S.fare.kmText : t.km == null ? '' : t.approx ? String(Math.round(t.km)) : t.km.toFixed(1);
      S.fare = { ...S.fare, trip: { ...t, from: S.fare.tripFrom }, kmText }; // a km he typed himself stays
      // Fable's K6 review (1): the same pick priced on the better map: while the sheet is open the quote follows what
      // he now sees (K4), his own km with the tolls on the new route included, unless he was already asked for his
      // meter. The first answer after the pack landed counts, even if a move asked again meanwhile (Fable's check).
      if (refining && S.fare.open && S.quoteAt === S.fare.at && !(S.fareQuote && S.quoteSeen === S.fareQuote.t)) S.quoteAt = null;
      refining = false;
      fareRefresh();
    }
  };
  // K6 task 5 (ADR 0036): index.html started the graph down the wire with the page; its bytes go to the worker
  const url = new URL('../data/graph.json', import.meta.url).href;
  const load = (bytes) => worker.postMessage({ type: 'load', url, bytes, stage: firstVisit() }, bytes ? [bytes] : []);
  if (self.kerbGraph) self.kerbGraph.then(load, () => load()); // a failed early fetch: the worker tries itself
  else load();
}
// K6 task 5: no worker in control yet, so what the route worker fetches is kept for its install (route.worker.js stage)
const firstVisit = () => 'serviceWorker' in navigator && !navigator.serviceWorker.controller;

/** ADR 0033: asks the worker for the places matching the box (words or an Eircode, from the second letter). */
function askPlaces() {
  const f = S.fare, q = readQuery(f.text);
  if (S.places !== 'ready' || q.mode === 'km' || (q.mode === 'words' && (q.letters < 2 || !q.words.length))) return;
  S.fare = { ...f, searched: true };
  worker.postMessage({ type: 'search', seq: ++searchSeq, text: f.text, from: fareFrom(S).p,
    recents: S.placeRecents.map(({ name, lon, lat }) => ({ name, lon, lat })) });
}

/** ADR 0033: asks the worker for the road km from where the trip starts (`o`, where he is now unless given) to the
 * place he picked; the ask's number, or undefined when nothing was asked. */
function askTrip(o = fareFrom(S)) { // the price names where it was worked from (C13 final review)
  if (!S.fare || !S.fare.to) return undefined;
  if (!workerReady) { S.fare = { ...S.fare, tripFrom: o, trip: workerFailed ? NO_ROADS : null }; return undefined; } // asked on 'loaded'
  S.fare = { ...S.fare, tripFrom: o };
  worker.postMessage({ type: 'trip', seq: ++tripSeq, from: o.p, to: [S.fare.to.lon, S.fare.to.lat], ends: S.fare.to.ends || null });
  return tripSeq;
}
/** K6 (ADR 0036): asks the worker for Greater Dublin's roads, once the places are in, and again on opening the sheet
 * after a fetch that failed (Fable's K6 review: a first run that lost the signal). S.roads: null until asked, then
 * 'loading', 'ready', 'failed' (asked again) or 'refused' (a pack for another graph). */
function askRoads() {
  if (!workerReady || S.roads === 'loading' || S.roads === 'ready' || S.roads === 'refused') return;
  S.roads = 'loading';
  worker.postMessage({ type: 'roads', url: new URL('../data/roads.json', import.meta.url).href, stage: firstVisit() });
}
/** K6 task 5 (ADR 0036, Fable's ruling): the offline copy is asked for once the page's own downloads are done (the
 * graph, the places, Greater Dublin's roads, each answered or failed), or 30 s after the start whatever happened, so it
 * never shares the signal with the first price; its install then takes those files from the browser's cache. */
function registerWorker() {
  if (S.swAsked || !('serviceWorker' in navigator)) return;
  S.swAsked = true;
  navigator.serviceWorker.register('sw.js').catch(() => {}); // offline after first load
}
const LATEST_MS = 30000;
/** The page's own downloads are done: now the offline copy, and what no first price needs. */
function pageLoaded() {
  registerWorker();
  loadLater();
}
/** ADR 0038: Met Éireann's warnings, their code included, never share the signal with the first price. A load that fails
 * is tried again with the next forecast. */
let laterAsked = false;
async function loadLater() {
  if (laterAsked) return;
  laterAsked = true;
  try {
    const [engine, fetcher, saved, hours] = await Promise.all([import('./engine/warnings.js'), import('./platform/warnings.js'), store.settings(),
      import('./engine/hours.js')]); // ADR 0040: Stats' Your hours
    S.later = { ...engine, ...fetcher, ...hours };
    S.warn = engine.unpackWarnings(saved.warnings);
  } catch (e) {
    laterAsked = false;
    return;
  }
  if (S.warn) recompute();
  if (S.warn || S.view === 'stats') render(); // else the sheet's words are the same: no redraw under his finger
  refreshWarnings();
}
const NO_ROADS = { km: null, approx: true, off: 'noroad' }; // no road map at all: he types the km
let refining = false; // K6 review: the trip was asked again when the roads pack came in, and no answer is in yet
// Fable's K6 review (3): a new place or start is a new route: the tolls he unticked were the last route's, and its own
// start ticked; the ones he ticked himself stay, as before K6
const ticked = (tolls) => Object.fromEntries(Object.entries(tolls || {}).filter(([, on]) => on));

/** C13 final review: while the sheet shows a price, a change of where the trip starts (the first fix after a cold
 * start, another rank, 100 m driven) asks for the km again; his own km stays his. */
function fareFollow() {
  const f = S.fare;
  if (!f || !f.open || !f.to || f.kmEdited || !f.tripFrom) return;
  const o = fareFrom(S), was = f.tripFrom;
  if (o.id !== was.id || (o.id == null && distM(o.p, was.p) >= AT_RANK_M)) { askTrip(); fareRefresh(); }
}

let stillTimer = null, lastFixT = -Infinity; // before the first fix nothing was seen: a stop found then is marked (ADR 0039)
/** ADR 0029: is the car still? Fed by every fix and tick, and by a one-shot timer at the moment it would become still
 * (a parked phone may send no fix). Returns whether it changed. */
function feedStill(f) {
  const P = S.data && S.data.params.ledger;
  if (!P) return false; // a data bundle from before p11 has no ledger: the strip never shows
  const was = S.still, now = clockNow().getTime();
  S.stillS = stillness(S.stillS, f ? { ...f, t: +f.t } : null, now, P, S.lockS.fastT); // ADR 0034
  S.still = S.stillS.still;
  S.stop = holdStop(S.stop, S.stillS, f, S.lockS.fastT, f ? +f.t - lastFixT : 0, P); // ADR 0039
  if (f) lastFixT = +f.t;
  clearTimeout(stillTimer);
  if (!S.still && S.stillS.anchor) {
    const wait = S.stillS.anchor.since + P.still_s * 1000 - now;
    if (wait >= 0) stillTimer = setTimeout(() => { const a = feedStill(null), b = feedLock(null); if (a || b) render(); }, wait + 50);
  }
  return S.still !== was;
}

function onFix(f) {
  pickHeld = false;
  const wasOk = S.loc === 'ok';
  S.fix = f;
  const stillChanged = feedStill(f), lockChanged = feedLock(f); // ADR 0031: the lock reads the stillness just fed
  const L = S.data && S.data.params.ledger; // ADR 0039: once he has left the stop, that drop-off stands
  const leftStop = !!S.tripFree && f.accuracy <= L.max_accuracy_m && distM(S.tripFree.p, [f.lon, f.lat]) > L.trip.same_stop_m;
  if (leftStop) S.tripFree = null;
  S.heading = nextHeading(S.heading, f); // the map's car (ADR 0011)
  S.fixLog.push({ accuracy: f.accuracy, speed: f.speed }); // Phone check: accuracy and speed only, in memory
  if (S.shift) { S.phone = noteFix(S.phone, f); savePhone(); } // K5: counted by accuracy band, nothing else
  if (S.fixLog.length > 60) S.fixLog.shift();
  S.loc = 'ok';
  const pending = S.shift ? S.shiftDue : null; // an idle end held back while a wait was open (checkShiftDue)
  const loggerChanged = feedLogger({ type: 'fix', fix: f });
  if (S.shift && pending) {
    S.shiftDue = null;
    if (S.logger.mode === 'waiting') beat(); // still in the queue after the gap: working
    else { endShiftAt(pending.t, pending.source, true); recompute(); render(); return; } // left during the gap
  } else if (S.shift) { // a move of 150 m or an open wait is a sign of work; a still car never is (ADR 0010)
    const a = activityOf({ anchor: S.shiftAnchor, fix: f, mode: S.logger.mode, locOk: true }, shiftP());
    S.shiftAnchor = a.anchor;
    if (a.active) beat();
  }
  const p = [f.lon, f.lat];
  fareFollow();
  applyHigh();
  const moved = !S.kmRequested || distM(S.kmRequested, p) >= MOVE_M;
  if (moved) requestKm();
  // the idle bar names the rank Kerb sees: re-render when that changes, not only every 25 m (review fix)
  let seenChanged = false;
  if (S.view === 'glance' && S.logger.mode === 'idle') {
    const d = detectStand(f, clockNow(), loggerCtx());
    const a = autoStartFor(S.logger, loggerCtx());
    seenChanged = !S.detected || d.stand !== S.detected.stand || d.detect !== S.detected.detect
      || JSON.stringify(a) !== JSON.stringify(S.autoStart);
  }
  if (moved || !wasOk) { recompute(); render(); } else if (loggerChanged || seenChanged || stillChanged || lockChanged || leftStop) render();
  else if (S.view === 'detail') drawDetailMap(document.getElementById('app'), S).catch(() => {}); // your car follows every fix: a blit, no render (ADR 0011)
}

function onLocError() {
  if (S.loc === 'ok') return; // keep the last good fix
  S.loc = 'off';
  recompute();
  render();
}

async function refreshWeather() {
  if (!weatherOn || !navigator.onLine) return;
  weatherAt = performance.now();
  const w = await fetchWeather((u) => fetch(u, { cache: 'no-store' }), clockNow());
  if (!w) return;
  S.weather = w;
  if (w.steps && w.steps.length) { // ADR 0015: every step, kept on the phone so Tonight shows rain offline too
    S.forecast = { steps: w.steps, issued: w.issued, fetched: w.fetched };
    store.setSetting('forecast', packForecast(S.forecast));
  }
  recompute();
  render();
}

/** ADR 0038: with every forecast. A good answer replaces the list, an empty one included; a failed one keeps the last. */
async function refreshWarnings() {
  if (!S.later) { if (performance.now() > LATEST_MS) loadLater(); return; }
  if (!weatherOn || !navigator.onLine) return;
  const w = await S.later.fetchWarnings((u) => fetch(u, { cache: 'no-store' }), clockNow(), S.data.params.warn);
  if (!w) return;
  S.warn = w;
  store.setSetting('warnings', S.later.packWarnings(w));
  recompute();
  render();
}

async function refreshRelay() {
  if (!S.settings.relay || !navigator.onLine) { S.live = null; return; }
  relayAt = performance.now();
  S.live = await liveItems((u) => fetch(u, { cache: 'no-store' }), S.settings.relay, clockNow());
  recompute();
  render();
}

function onResume() {
  if (document.visibilityState !== 'visible') return;
  // ADR 0020 (final review I2): hidden longer than a restart may carry, the pick memo goes, as a restart would drop it
  if (hiddenAt !== null && +clockNow() - hiddenAt > CARRY_MAX_MIN * 60000) S.pick = null;
  hiddenAt = null;
  S.shownAt = clockNow().getTime(); // K4: back in Kerb, perhaps after the trip: "Meter?" may ask once he is parked
  if (loc) loc.refresh(); // final review I1: one fresh fix, so the pick hold ends where he really is
  onTick(); // back from the nav app: re-evaluate legality and demand now, not at the next minute
  if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {});
}

function startTicking() {
  const sec = clockNow().getSeconds(), ms = clockNow().getMilliseconds();
  setTimeout(() => { onTick(); setInterval(onTick, 60000); }, (60 - sec) * 1000 - ms); // on the minute
}

function onTick() {
  stats.ticks++;
  S.now = clockNow();
  if (performance.now() - weatherAt >= WEATHER_EVERY_MS) { refreshWeather(); refreshWarnings(); }
  if (S.settings.relay && performance.now() - relayAt >= RELAY_EVERY_MS) refreshRelay();
  feedLogger({ type: 'tick', t: S.now });
  // ADR 0010: judge the gap before counting this minute (a phone back from hours hidden must not look busy), then
  // count it if Kerb can't see location (it can't tell) or a wait is open
  if (!checkShiftDue() && S.shift && !S.shiftDue && document.visibilityState === 'visible'
      && (S.loc !== 'ok' || S.logger.mode === 'waiting' || S.logger.mode === 'outcome')) beat();
  for (const f of hooks.tick || []) f();
  feedStill(null);
  feedLock(null); // ADR 0031: five minutes without a sign makes the lock unsure
  noteBatteryNow(); // K5
  recompute();
  render();
}

// ADR 0029: a ledger tap writes only while the strip it was drawn on is still the one Kerb would draw (parked on shift,
// no wait open, the same mark), and not within 600 ms of the strip changing under the finger (ADR 0020)
function ledgerTap(since) {
  if (!ledgerUp(S) || S.ledger.since !== since) { render(); return false; }
  if (performance.now() - (S.ledgerChangedAt || 0) < 600) return false;
  S.now = at();
  return true;
}

const at = () => clockNow();
const A = {
  // K4: "Meter?". What he types stays in S.fareCheck and the box is left alone (the render guard); Save enables in place
  fareCheckType(v) {
    S.fareCheck = { ...S.fareCheck, text: v };
    const b = document.querySelector('[data-test=farecheck-save]');
    if (b) b.disabled = euros(v) == null;
  },
  fareCheckChanged(on) { S.fareCheck = { ...S.fareCheck, changed: !!on }; },
  fareCheckSave(t) { const c = euros(S.fareCheck.text); if (c != null) answerQuote(t, c); },
  fareCheckSkip(t) { answerQuote(t, null); },
  detail(id, from = 'glance') { S.view = 'detail'; S.detailId = id; S.detailFrom = from; S.scroll[`detail:${id}`] = 0; render(); },
  back() { S.view = S.view === 'detail' && S.detailFrom === 'ranks' ? 'ranks' : 'glance'; render(); }, // detail returns where it came from
  toggleMapView() { S.mapView = S.mapView === 'area' ? 'kerb' : 'area'; render(); }, // the rank map, for the session (ADR 0011)
  openRanks() { S.view = 'ranks'; render(); },
  openLog() { S.view = 'log'; S.logFilter = null; render(); },
  openCheckLog() { S.view = 'log'; S.logFilter = 'check'; render(); }, // the review chip: only waits to check
  openSettings() { S.view = 'settings'; render(); },
  join(id) { feedLogger({ type: 'tap_join', stand: id, t: at() }); S.picker = false; render(); },
  startShift(source = 'tap') { // ADR 0010: the roof sign goes on
    if (S.shift) return;
    S.now = at();
    record({ type: 'shift_start', t: S.now.toISOString(), source });
    refreshLog();
    S.shiftAnchor = S.fix ? [S.fix.lon, S.fix.lat] : null; // moves are measured from where the shift started
    batteryAt = -Infinity; // K5: a battery reading at the start of each shift
    beat(true);
    S.shiftView = null;
    applyAwake();
    recompute();
    render();
  },
  openShift() { S.shiftView = 'end'; S.meterText = { hires: '', fares: '' }; render(); },
  keepGoing() { S.shiftView = null; render(); },
  endShift() {
    if (!S.shift) return;
    S.now = at();
    const hires = meterInput(S.meterText.hires), fares = meterEuro(S.meterText.fares);
    endShiftAt(S.now.getTime(), 'tap', false);
    // ADR 0029: the meter's figures, after the logger's shift_end step and at the shift's end; an unreadable box is ignored
    if (hires !== null || fares !== null) { record(meterEvent(S.now, hires, fares)); refreshLog(); }
    S.meterText = { hires: '', fares: '' };
    recompute();
    render();
  },
  // the meter for a shift that ended by itself, typed in Stats: written at that shift's end, with when he typed it
  lateMeter(end) {
    const last = meterMissing(S.shifts, S.events, at(), shiftP().summary_show_h);
    const hires = meterInput(S.late.hires), fares = meterEuro(S.late.fares);
    // the boxes go once a figure is written, so one he typed and Kerb cannot read stops the save, or it would be lost
    const unread = [hires === null && S.late.hires.trim() ? 'Meter hires: a whole number, for example 14.' : null,
      fares === null && S.late.fares.trim() ? 'Meter fares: euro only, for example 212 or 212.50.' : null].filter(Boolean);
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // render() leaves a box in use alone
    if (last && last.end === end) {
      if (unread.length) S.late.msg = unread.join(' ');
      else if (hires === null && fares === null) S.late.msg = "Type the meter's hires, its fares, or both.";
      else {
        record(meterEvent(new Date(end), hires, fares, at()));
        S.late = { hires: '', fares: '', msg: '' };
        refreshLog();
      }
    }
    render();
  },
  // ADR 0029: Dropped off (or again): a Free. ADR 0039: after a trip he priced and drove, the missing hire too
  free(since) {
    if (!ledgerTap(since)) return;
    logTrip({ freeAt: S.now });
    recompute();
    render();
  },
  // ADR 0039: "Not a drop-off": the priced trip's drop-off and hire are taken back; the trip can still be logged by hand
  undoTrip(since) {
    if (!S.tripFree || S.tripFree.t !== since || !ledgerTap(since)) { render(); return; }
    const ev = undoEvent(S.now, S.events, since);
    if (!ev) return;
    record(ev);
    S.tripAgain = S.tripFree.trip;
    S.tripFree = null;
    S.freeAnchor = null;
    S.freeP = null;
    refreshLog();
    recompute();
    render();
  },
  // ADR 0029: how the next fare came (a rank fare comes from the rank timer, never from here)
  hired(channel, since) {
    if (S.ledger.mode !== 'free') { render(); return; }
    if (!ledgerTap(since)) return;
    const p = S.fix ? [S.fix.lon, S.fix.lat] : null;
    record(hiredEvent(S.now, channel, S.freeP && p ? distM(S.freeP, p) / 1000 : null, p ? nearIds(S.data.stands, p, S.data.params.ledger.near_m) : []));
    S.freeP = null;
    S.tripFree = null; // ADR 0039: another mark is logged, so that drop-off stands
    S.tripAgain = null;
    refreshLog();
    recompute();
    render();
  },
  resumeShift() { // "Still on shift": undo an end within resume_max_min of when it happened
    const last = S.shifts[S.shifts.length - 1];
    if (S.shift || !last || !last.end || at() - Date.parse(last.end) > shiftP().resume_max_min * 60000) return;
    S.now = at();
    record({ type: 'shift_resume', t: S.now.toISOString(), end: last.end });
    refreshLog();
    S.shiftAnchor = S.fix ? [S.fix.lon, S.fix.lat] : null;
    beat(true);
    applyAwake();
    recompute();
    render();
  },
  start() { feedLogger({ type: 'tap_start', t: at() }); S.picker = false; render(); }, // ADR 0006: rank detected, no list
  still() { feedLogger({ type: 'tap_still', t: at() }); render(); },
  setMode(auto) { A.setSetting('autoLog', auto); },
  chooseRank(id) { feedLogger({ type: 'tap_switch', stand: id, t: at() }); S.picker = false; render(); },
  switchStand() { feedLogger({ type: 'tap_switch', t: at() }); render(); },
  dismiss() { feedLogger({ type: 'dismiss', t: at() }); render(); },
  discard(joinT) { // the one bar action that loses data: ignore it just after the bar changed (a double tap on Start lands here)
    if (joinT !== S.logger.joinT) { render(); return; } // ADR 0020: drawn for another wait
    if (performance.now() - (S.barChangedAt || 0) < 600) return;
    feedLogger({ type: 'tap_discard', t: at() }); recompute(); render();
  },
  openStats() { S.view = 'stats'; render(); },
  async openCheck() {
    S.view = 'check'; S.check = null; render();
    const probe = await gatherProbe(S, clockNow().toISOString());
    if (S.view !== 'check') return;
    const rows = checkRows(probe);
    S.check = { rows, text: reportText(rows, probe), copied: false };
    render();
  },
  async copyReport() {
    if (!S.check) return;
    try { await navigator.clipboard.writeText(S.check.text); S.check.copied = true; render(); } catch (e) {
      const t = document.querySelector('[data-test=check-report]'); // no clipboard access: select it for a long-press copy
      if (t) { t.focus(); t.select(); }
    }
  },
  // ADR 0020: Go, Navigate or a rank row hands off to his nav app: the hand-off is held for the next join and saved for a
  // restart. Never a render: it would detach the link mid-click, and a disconnected link doesn't navigate
  go(stand, from) {
    S.handoff = { t: clockNow().toISOString(), stand, from };
    saveCarry();
  },
  // ADR 0018: a rank row's link hands off to his nav app; this only records it (and, ADR 0020, holds it). Never a render
  handoff(stand, from, kind) {
    A.go(stand, from);
    S.planOpens = [...S.planOpens, { t: clockNow().toISOString(), on_shift: !!S.shift, why: 'go', stand, from, kind }].slice(-2000);
    store.setSetting('planOpens', S.planOpens);
  },
  trip(wait, long, source) { // ADR 0017: "long run (10 km+)?" for a fare, from the wait bar or the Log; the latest answer wins
    record({ type: 'trip', t: at().toISOString(), wait, long: long === true, source });
    refreshLog();
    render();
  },
  review(type, wait, field, value) { // Log review: confirm / edit / void a finished wait (append-only, ADR 0005)
    record({ type, t: at().toISOString(), wait, source: 'review', ...(field ? { field, value } : {}) });
    refreshLog();
    recompute(); // ADR 0023: an edit to or from left empty moves the pick at once
    render();
  },
  // ADR 0020: a bar's tap carries the wait it was drawn for; a tap drawn for another wait is ignored (a repaint shows
  // the bar that is true now)
  // ADR 0023: each recomputes, so a report or outcome moves the pick at once (plan review C2)
  fareIn(joinT) { if (joinT === S.logger.joinT) feedLogger({ type: 'tap_fare_in', t: at() }); recompute(); render(); },
  fare(joinT) { if (joinT === S.logger.joinT) feedLogger({ type: 'tap_fare', t: at() }); recompute(); render(); },
  left(joinT) { if (joinT === S.logger.joinT) feedLogger({ type: 'tap_left', t: at() }); recompute(); render(); },
  report(delta, joinT) {
    if (joinT !== S.logger.joinT || S.logger.mode !== 'waiting') { render(); return; } // before S.cabsAhead changes
    S.cabsAhead = Math.max(0, (S.cabsAhead ?? (delta > 0 ? 0 : 1)) + delta);
    feedLogger({ type: 'report', cabsAhead: S.cabsAhead, t: at() });
    recompute();
    render();
  },
  openPicker() {
    const p = from();
    S.nearby = S.data.stands.filter((s) => S.usableIds.has(s.id) && s.head && distM(p, s.head) <= 1000)
      .sort((a, b) => distM(p, a.head) - distM(p, b.head)).slice(0, 6);
    S.picker = true;
    render();
  },
  closePicker() { S.picker = false; render(); },
  setArrival(on) { // ADR 0022: his switch, stamped no earlier than the latest record, so a clock that went back can't hide it
    const last = arrivalState(S.arrivalLog).last, now = clockNow().getTime();
    S.arrivalLog = [...S.arrivalLog, { t: new Date(last ? Math.max(now, Date.parse(last.t)) : now).toISOString(), on: !!on, by: 'driver' }];
    store.setSetting('arrivalLog', S.arrivalLog);
    recompute();
    render();
  },
  setSetting(k, v) {
    S.settings[k] = v;
    store.setSetting(k, v);
    if (k === 'keepAwake') applyAwake();
    if (k === 'relay') refreshRelay();
    for (const f of hooks.setting || []) f(k, v);
    recompute();
    render();
  },
  async exportJSON() {
    const meta = { model: MODEL, params_version: S.data.params.version, bundle_version: S.data.meta.bundle_version, exported_at: at().toISOString() };
    const how = await exportFile(`kerb-waits-${dublinParts(at()).date}.json`,
      toJSON({ events: S.events, waits: S.waits, meta, device: S.device, shifts: S.shifts, planOpens: S.planOpens, arrival: S.arrivalLog,
        spells: S.spells, receipts: S.receipts, checks: S.checks, phone: S.phone }), 'application/json'); // ADR 0029; ADR 0031; K4; K5
    if (how !== 'cancelled') { S.lastBackup = at().toISOString(); store.setSetting('lastBackup', S.lastBackup); render(); }
  },
  async restore(file) { // ADR 0008: add the backup's events this phone doesn't have; the same file twice changes nothing
    if (!file) return;
    if (S.logger.mode !== 'idle') { S.restoreMsg = 'Finish the current wait first, then restore.'; render(); return; }
    let b;
    try { b = parseBackup(await file.text()); } catch (e) {
      S.restoreMsg = "This isn't a Kerb backup file. Nothing was changed."; render(); return;
    }
    const opens = mergeOpens(S.planOpens, b.planOpens); // ADR 0015: before "Nothing new", so a backup's openings still come in
    if (opens.length !== S.planOpens.length) { S.planOpens = opens; store.setSetting('planOpens', S.planOpens); }
    const arrival = mergeArrival(S.arrivalLog, b.arrival), arrivalNew = arrival.length !== S.arrivalLog.length; // ADR 0022
    if (arrivalNew) { S.arrivalLog = arrival; store.setSetting('arrivalLog', S.arrivalLog); }
    // ADR 0031: receipts too, before "Nothing new" (Codex plan review 9), so a backup of receipts alone still comes in
    const receipts = mergeReceipts(S.receipts, b.receipts), brought = receiptsAdded(S.receipts, receipts);
    if (brought > 0) { S.receipts = receipts; store.setSetting('fareReceipts', S.receipts); }
    S.phone = mergePhone(S.phone, b.phone); savePhone(true); // K5: the shift file, merged; it never counts as "new"
    const checks = mergeChecks(S.checks, b.checks), read = receiptsAdded(S.checks, checks); // K4: his meter readings too
    if (read > 0) { S.checks = checks; store.setSetting('fareChecks', S.checks); S.verdict = fareVerdict(S.checks); }
    const wasEmpty = !hasOwnLog(S.events), before = S.waits.length; // shift events alone aren't a log (ADR 0010)
    const trips = (evs) => evs.filter((e) => e.type === 'trip').length, tripsBefore = trips(S.events); // ADR 0017
    const m = mergeEvents(S.events, b.events, { localDevice: S.device, fileDevice: b.device });
    // a wait left open in the backup (taken mid-wait) is closed at its last sighting, not resumed weeks later
    m.events = closeDanglingShifts(closeDanglingWaits(m.events)); // and a shift left open before a later start ends (ADR 0010)
    if (!m.added) {
      if (arrivalNew) recompute();
      const got = [brought > 0 ? `${brought} receipt${brought === 1 ? '' : 's'}` : null,
        read > 0 ? `${read} meter reading${read === 1 ? '' : 's'}` : null].filter(Boolean);
      S.restoreMsg = got.length ? `Restored ${got.join(' and ')}.` : 'Nothing new: everything in this backup is already on this phone.';
      render();
      return;
    }
    try { await store.replaceAll(m.events); } catch (e) {
      S.restoreMsg = "Couldn't save the restored log on this phone. Nothing was changed."; render(); return;
    }
    S.events = m.events;
    refreshLog();
    checkShiftDue();
    if (m.device && m.device !== S.device) { S.device = m.device; store.setSetting('device', S.device); }
    if (wasEmpty && b.exportedAt) { S.lastBackup = b.exportedAt; store.setSetting('lastBackup', S.lastBackup); } // it is in that file
    const added = S.waits.length - before, already = Math.max(0, deriveWaits(b.events).length - added);
    const answers = trips(S.events) - tripsBefore; // plan review I7: a backup that brings only answers says so
    S.restoreMsg = !added && answers ? `Restored ${answers} answer${answers === 1 ? '' : 's'} about a fare's length.`
      : `Restored ${added} wait${added === 1 ? '' : 's'}${already ? ` (${already} ${already === 1 ? 'was' : 'were'} already here)` : ''}.`;
    if (arrivalNew) recompute();
    render();
  },
  async exportCSV() { await exportFile(`kerb-waits-${dublinParts(at()).date}.csv`, toCSV(S.waits), 'text/csv'); },
  firstRunOk() { S.firstRun = false; store.setSetting('seenFirstRun', true); render(); },
  // ADR 0013: "Why this rank?" opens on the top stand (or the stand the open sheet offers); the phone's Back closes it
  openWhy(id) {
    const target = id || (S.recs[0] && S.recs[0].stand.id);
    if (!target) return;
    if (backPending) { reopen = () => A.openWhy(id); return; } // the Back of a sheet just closed hasn't landed yet
    if (S.tonight) { S.tonight = null; history.replaceState({ kerbWhy: 1 }, ''); } // one sheet at a time, one history entry
    else if (!S.why) history.pushState({ kerbWhy: 1 }, '');
    S.why = { id: target };
    S.scroll[`why:${target}`] = 0;
    render();
    if (!focusTest('why-close')) focusTest('why-open');
  },
  closeWhy() {
    if (!S.why) return;
    if (history.state && history.state.kerbWhy) sheetBack(); // its popstate finds the sheet already shut
    shutWhy();
  },
  // ADR 0015: "Tonight" opens from the off-shift card or the next-hour line; Back, Escape and the backdrop close it
  openTonight(from = 'next-hour') {
    if (backPending) { reopen = () => A.openTonight(from); return; }
    if (S.why) { S.why = null; history.replaceState({ kerbTonight: 1 }, ''); }
    else if (!S.tonight) history.pushState({ kerbTonight: 1 }, '');
    S.tonight = { from, row: null, rowTitle: null, long: false };
    S.scroll.tonight = 0;
    // each opening is kept for the kill criterion (settings, not the event log: shifts and waits read every event)
    S.planOpens = [...S.planOpens, { t: clockNow().toISOString(), on_shift: !!S.shift }].slice(-2000);
    store.setSetting('planOpens', S.planOpens);
    render();
    if (!focusTest('tonight-close')) focusTest(from);
    if (from === 'glance-warning') { // it stands under the night's rows: open where he tapped to look
      const body = document.querySelector('[data-test=tonight-body]'), w = body && body.querySelector('[data-test=tonight-warning]');
      if (w) body.scrollTop += w.getBoundingClientRect().top - body.getBoundingClientRect().top;
    }
  },
  closeTonight() {
    if (!S.tonight) return;
    if (backPending) { // plan review I3: a row's Back hasn't landed; shut now, then step off Tonight's own entry once it has
      reopen = () => { if (history.state && history.state.kerbTonight) sheetBack(); };
      shutTonight();
      return;
    }
    if (history.state && history.state.kerbTonight) sheetBack();
    shutTonight();
  },
  // ADR 0016: a row drills the Tonight card into its reasons, one more history entry; every way back steps one level
  openTonightRow(key, title, kind) {
    if (!S.tonight) return; // plan review I3: a row deferred behind a Back that closed Tonight opens nothing
    if (backPending) { reopen = () => A.openTonightRow(key, title, kind); return; }
    if (S.tonight.row) history.replaceState({ kerbTonight: 1, kerbRow: 1 }, '');
    else history.pushState({ kerbTonight: 1, kerbRow: 1 }, '');
    S.tonight = { ...S.tonight, row: key, rowTitle: title, long: false };
    S.scroll[`tonight:${key}`] = 0;
    // each opening is kept for ADR 0016's kill criterion, apart from Tonight's own (they carry `why`)
    S.planOpens = [...S.planOpens, { t: clockNow().toISOString(), on_shift: !!S.shift, why: kind }].slice(-2000);
    store.setSetting('planOpens', S.planOpens);
    render();
    focusTest('tonight-back');
  },
  closeTonightRow() {
    if (!S.tonight || !S.tonight.row) return;
    if (history.state && history.state.kerbRow) sheetBack(); // its popstate finds the detail already shut
    shutTonightRow();
  },
  // ADR 0017: the button under Tonight's rows drills the card into Long runs, one more history entry, as a row does
  openLong() {
    if (!S.tonight) return; // a tap deferred behind a Back that closed Tonight opens nothing
    if (backPending) { reopen = () => A.openLong(); return; }
    if (S.tonight.row || S.tonight.long) history.replaceState({ kerbTonight: 1, kerbLong: 1 }, '');
    else history.pushState({ kerbTonight: 1, kerbLong: 1 }, '');
    S.tonight = { ...S.tonight, row: null, rowTitle: null, long: true };
    S.scroll['tonight:long'] = 0;
    S.planOpens = [...S.planOpens, { t: clockNow().toISOString(), on_shift: !!S.shift, why: 'long' }].slice(-2000);
    store.setSetting('planOpens', S.planOpens);
    render();
    focusTest('tonight-back');
  },
  closeLong() {
    if (!S.tonight || !S.tonight.long) return;
    if (history.state && history.state.kerbLong) sheetBack(); // its popstate finds the card already shut
    shutLong();
  },
  // ADR 0031 (C12): Fare by km. The bar opens the sheet with the keyboard up; Back, Escape and the backdrop close it
  openFare() {
    if (S.fareLock === 'locked') { A.lockedTap(); return; } // Kerb never invites a moving driver to type
    if (backPending) { reopen = () => A.openFare(); return; }
    if (!(S.fare && S.fare.open)) history.pushState({ kerbFare: 1 }, '');
    S.now = at();
    // a kept estimate reopens as it was; where the trip starts, as he chose it, holds for the session (ADR 0033)
    S.fare = { ...(keptLine(S) ? S.fare : FARE0), open: true, receipt: false, origin: (S.fare && S.fare.origin) || 'auto' };
    if (S.roads === 'failed') askRoads(); // K6 review: a lost pack is asked for again
    if (S.fare.to) askTrip(); // a kept place: the km from where he is now
    applyHigh();
    render();
    const box = document.querySelector('[data-test=fare-to]');
    if (box) { box.focus(); box.select(); } // what is kept is selected, so typing anew replaces it
  },
  closeFare() {
    if (!S.fare || !S.fare.open) return;
    if (backPending) { reopen = () => { if (history.state && history.state.kerbFare) sheetBack(); }; shutFare(); return; }
    if (history.state && history.state.kerbFare) sheetBack(); // its popstate finds the sheet already shut
    shutFare();
  },
  openReceipt() {
    if (!S.fare || !S.fare.open || S.fare.receipt) return;
    if (backPending) { reopen = () => A.openReceipt(); return; }
    blurFare();
    history.pushState({ kerbFare: 1, kerbReceipt: 1 }, '');
    S.fare = { ...S.fare, receipt: true, form: S.fare.form || receiptForm(), msg: '' };
    render();
    focusTest('receipt-back');
  },
  closeReceipt() {
    if (!S.fare || !S.fare.receipt) return;
    if (history.state && history.state.kerbReceipt) sheetBack();
    shutReceipt();
  },
  // ADR 0033: the box takes a place, a street, an Eircode or the km; typing in it again leaves the place he picked
  fareText(text) {
    if (!S.fare || !S.fare.open) return;
    if (S.fareLock === 'locked') { const el = document.querySelector('[data-test=fare-to]'); if (el) el.value = S.fare.text; return; }
    S.now = at();
    const km = readQuery(text).mode === 'km';
    const anew = S.fare.to ? { searched: false, picked: false } : {}; // typing again after a pick is a new search
    S.fare = { ...S.fare, ...anew, text, kmText: km ? text : '', to: null, trip: null, number: null, kmEdited: false, at: S.now.getTime() };
    askPlaces();
    fareRefresh();
  },
  fareEnter() { // Enter picks the first place shown
    const r = S.fare && S.fare.found;
    if (!S.fare || S.fare.to || !r || r.text !== S.fare.text || !r.rows.length) return;
    A.farePick(r.rows[0], r.number);
  },
  farePick(row, number = null) {
    if (!S.fare || !S.fare.open || S.fareLock === 'locked') return;
    S.now = at();
    blurFare(); // the keyboard goes down: the price is the answer
    const shown = S.fare.found && S.fare.found.text === S.fare.text ? S.fare.found.rows : null, i = shown ? shown.indexOf(row) : -1;
    if (S.shift && i >= 0) { S.phone = notePick(S.phone, i + 1, Math.min(999, S.fare.text.trim().length)); savePhone(true); } // K5: counts only
    S.fare = { ...S.fare, to: row, number, text: row.name, trip: null, kmText: '', kmEdited: false, picked: true, tolls: ticked(S.fare.tolls), at: S.now.getTime(),
      pickedAt: S.now.toISOString() }; // ADR 0039: the moment of the pick
    if (row.label !== 'Eircode') { // design §5: recents never hold an Eircode or a house number, and stay on the phone
      const same = (r) => r.name === row.name && r.lon === row.lon && r.lat === row.lat;
      S.placeRecents = [row, ...S.placeRecents.filter((r) => !same(r))].slice(0, RECENTS_MAX)
        .map(({ kind, name, label, area, lon, lat, spanM, ends }) => ({ kind, name, label, area, lon, lat, spanM, ends: ends || null }));
      store.setSetting('placeRecents', S.placeRecents);
    }
    askTrip();
    render();
    focusTest('fare-to-name');
  },
  fareKm(text) { // his own km for the place he picked: it replaces Kerb's
    if (!S.fare || !S.fare.to) return;
    if (S.fareLock === 'locked') { const el = document.querySelector('[data-test=fare-km]'); if (el) el.value = S.fare.kmText; return; }
    S.now = at();
    S.fare = { ...S.fare, kmText: text, kmEdited: text.trim() !== '', at: S.now.getTime() };
    fareRefresh();
  },
  fareOrigin(origin) {
    if (!S.fare || !S.fare.open || S.fareLock === 'locked') return;
    S.now = at();
    S.fare = { ...S.fare, origin, trip: null, kmEdited: false, tolls: ticked(S.fare.tolls), at: S.now.getTime() };
    if (S.fare.to) askTrip(); else askPlaces();
    render();
    focusTest('fare-origin-switch');
  },
  fareChange() { // back to the box, emptied, with the keyboard up
    if (!S.fare || !S.fare.open) return;
    S.fare = { ...S.fare, text: '', to: null, trip: null, number: null, kmText: '', kmEdited: false, found: null, searched: false, picked: false };
    render();
    focusTest('fare-to');
  },
  clearRecents() { S.placeRecents = []; store.setSetting('placeRecents', []); render(); },
  fareSet(patch) {
    if (!S.fare || !S.fare.open) return;
    S.now = at();
    S.fare = { ...S.fare, ...patch, at: S.now.getTime() };
    fareRefresh();
  },
  receiptField(name, value) { if (S.fare && S.fare.form && S.fareLock !== 'locked') S.fare.form = { ...S.fare.form, [name]: value }; },
  addReceipt() {
    if (!S.fare || !S.fare.receipt || S.fareLock === 'locked') return; // Enter in a box re-checks the lock too
    const f = S.fare.form, P = S.data.params.fare;
    const dt = (v) => (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v || '') ? dublinTime(v.slice(0, 10), v.slice(11, 16)) : null); // Dublin time
    const start = dt(f.start), end = f.end ? dt(f.end) : null, k = parseKm(f.km, P.max_km);
    const fare = /^\s*(\d+)(?:[.,](\d{1,2}))?\s*$/.exec(f.fare || '');
    const msg = !start ? 'Type when the trip started.' : k.error ? k.error : !fare ? 'Type the fare in euro, e.g. 23.40.'
      : f.end && (!end || end < start) ? 'The finish must be after the start.' : null;
    const r = msg ? null : { kind: 'receipt', t: at().toISOString(), start: start.toISOString(), km: k.km,
      fare_cents: +fare[1] * 100 + +(fare[2] || '0').padEnd(2, '0'), ...(end ? { end: end.toISOString() } : {}) };
    if (!r || !validReceipt(r)) { S.fare = { ...S.fare, msg: msg || 'That receipt does not add up: check the boxes.' }; fareMsgInPlace(); return; }
    S.receipts = mergeReceipts(S.receipts, [r]);
    store.setSetting('fareReceipts', S.receipts);
    const sc = scoreReceipt(r, S.data.tariffs, S.data.params, S.data.meta);
    S.fare = { ...S.fare, form: receiptForm(), msg: `Saved: ${k.km} km, €${(r.fare_cents / 100).toFixed(2)}`
      + (sc ? `, ${sc.where} Kerb's €${sc.low}–€${sc.high}.` : '. Not scored: Kerb has no fares for that date.') };
    blurFare();
    render();
    focusTest('receipt-km');
  },
  removeReceipt(key) {
    blurFare();
    S.receipts = S.receipts.filter((r) => receiptKey(r) !== key);
    store.setSetting('fareReceipts', S.receipts);
    render();
    if (!focusTest('receipt-remove')) focusTest('receipt-back');
  },
  // a tap on the locked bar asks for precise fixes for 30 s, so Kerb can see the car stop (design §7.1)
  lockedTap() {
    const ms = S.data.params.fare.lock.high_after_tap_s * 1000;
    S.fareHighUntil = clockNow().getTime() + ms;
    applyHigh();
    clearTimeout(highTimer);
    highTimer = setTimeout(applyHigh, ms + 50); // the window ends even when no fix comes (Codex plan review 8)
  },
};

/** A fresh receipt form: started now (Dublin time), the rest empty. */
function receiptForm() {
  const p = dublinParts(at());
  return { start: `${p.date}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`, km: '', fare: '', end: '' };
}
/** A receipt's message while one of its boxes has focus: set in place, so the keyboard stays. */
function fareMsgInPlace() {
  const el = document.querySelector('[data-test=receipt-msg]');
  if (el && fareFocused()) el.textContent = S.fare.msg; else render();
}

const viewKey = () => (S.view === 'detail' ? `detail:${S.detailId}` : S.view);
// ADR 0020: while a finger is down, a render only marks the paint as due, so the button under it is never replaced
const gate = pressGate({ paint, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (t) => clearTimeout(t) });

function render() {
  holdQuote(); // K4
  // K4: typing his meter: the box is left alone, Save enables in place
  if (S.view === 'glance' && document.activeElement && document.activeElement.dataset
      && document.activeElement.dataset.test === 'farecheck-eur') {
    if (meterUp(S)) return;
    document.activeElement.blur(); // K4 review: the box has gone (he drove off): the screen paints again
  }
  // Typing in the ranks filter: don't rebuild the screen under the keyboard (iOS drops it); the list filters in place.
  if (S.view === 'ranks' && S.renderedView === 'ranks' && document.activeElement
      && document.activeElement.dataset && document.activeElement.dataset.test === 'ranks-filter') return;
  // the same for End shift's meter boxes (ADR 0029): what he types is kept in S.meterText
  if (S.view === 'glance' && S.shiftView === 'end' && document.activeElement && document.activeElement.dataset
      && /^meter-/.test(document.activeElement.dataset.test || '')) return;
  if (S.view === 'stats' && document.activeElement && document.activeElement.dataset
      && /^late-(hires|fares)$/.test(document.activeElement.dataset.test || '')) return; // and Stats' boxes for a past shift
  // and the Fare sheet's boxes (ADR 0031): Fare's actions change it in place, and the clock still reprices the open
  // result (final review R1: typed at 07:30 and left focused, it showed Premium at 08:10)
  if (fareFocused()) { resultInPlace(); return; }
  gate.request();
}

/** Builds and swaps in the screen (spec §8); only ever called through the press gate. */
let bootNoted = false;
function paint() {
  stats.renders++;
  if (!bootNoted && S.view === 'glance' && S.data && S.recs && S.recs.length) { // K5: ms from the page's start to the first pick
    bootNoted = true;
    S.phone = noteBoot(S.phone, { t: clockNow().getTime(), paint_ms: performance.now(), controlled: !!(navigator.serviceWorker && navigator.serviceWorker.controller),
      standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true });
    savePhone(true);
  }
  // ADR 0020: a changed bar starts the 600 ms double-tap guard when it is painted, not when the state changed under a
  // held finger (the bar's mode, and the trip question, which moves "Not a rank wait" when it goes; final review C1)
  const bar = `${S.logger.mode}:${!!S.tripAsk}`;
  if (S.paintedBar != null && bar !== S.paintedBar) S.barChangedAt = performance.now();
  S.paintedBar = bar;
  // ADR 0029: the ledger strip's own guard: it coming, going or changing mode starts it (plan review I1); ADR 0030: and
  // the next-fare line coming or going, which moves the buttons under it (plan review M4)
  const strip = S.view === 'glance' && meterUp(S) ? `meter:${S.fareQuote.t}` // K4: "Meter?" in the ledger's row
    : S.view === 'glance' && ledgerUp(S) ? `${S.ledger.mode}:${S.ledger.since}:${adviceShown(S) ? 1 : 0}:${S.tripFree ? 1 : 0}` : 'off';
  if (S.paintedStrip != null && strip !== S.paintedStrip) S.ledgerChangedAt = performance.now();
  S.paintedStrip = strip;
  if (strip.startsWith('meter:')) S.quoteSeen = S.fareQuote.t; // K4 review: a box he saw, if a new pick replaces it, was skipped
  const root = document.getElementById('app');
  const before = root.querySelector(':scope > main'); // keep each screen's scroll position across re-renders (review fix)
  if (before && S.renderedView) S.scroll[S.renderedView] = before.scrollTop;
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.test : null;
  const focusedKey = focused && document.activeElement.dataset.key; // ADR 0016: Tonight's row buttons share one data-test
  const parts = { ...dublinParts(S.now), time: hhmm(S.now) };
  if (S.view === 'glance' && S.data) { // which rank the idle bar names, and whether Auto will start by itself
    S.detected = detectStand(S.fix, clockNow(), loggerCtx());
    S.autoStart = autoStartFor(S.logger, loggerCtx());
  }
  const view = S.view === 'detail' ? detail(S, A, S.detailId, parts) : S.view === 'log' ? log(S, A, parts)
    : S.view === 'stats' ? statsView(S, A, parts)
    : S.view === 'check' ? phoneCheck(S, A, parts)
    : S.view === 'ranks' ? ranks(S, A, parts)
    : S.view === 'settings' ? settings(S, A, parts) : glance(S, A, parts);
  // ADR 0013: the open sheet sits over the glance, which takes no taps or focus; its scroll survives the rebuild
  let sheet = null;
  if (S.fare && S.fare.open && S.view === 'glance' && !S.firstRun) sheet = fareSheet(S, A); // ADR 0031: one sheet at a time
  else if (S.why && S.view === 'glance' && !S.firstRun) {
    // a sheet that can't be built (e.g. data without params.explain) shuts and reports itself; the glance keeps updating
    try { sheet = why(S, A, from()); } catch (e) {
      S.why = null;
      if (history.state && history.state.kerbWhy) sheetBack();
      setTimeout(() => { throw e; });
    }
  } else if (S.tonight && S.view === 'glance' && !S.firstRun) { // ADR 0015: the same way, one sheet at a time
    try { sheet = tonightSheet(S, A); } catch (e) {
      if (S.tonight.row || S.tonight.long) { // plan review I4: a detail (or Long runs) that can't be built steps back one level
        S.tonight = { ...S.tonight, row: null, rowTitle: null, long: false };
        if (history.state && (history.state.kerbRow || history.state.kerbLong)) sheetBack();
        try { sheet = tonightSheet(S, A); } catch (e2) { S.tonight = null; sheetBack(); }
      } else {
        S.tonight = null;
        if (history.state && history.state.kerbTonight) sheetBack();
      }
      setTimeout(() => { throw e; });
    }
  }
  if (sheet) for (const el of view) el.inert = true;
  const whyBody = root.querySelector('[data-test=why-body]');
  if (whyBody && S.renderedWhy) S.scroll[`why:${S.renderedWhy}`] = whyBody.scrollTop;
  const tnBody = root.querySelector('[data-test=tonight-body]');
  if (tnBody && S.renderedTonight === 'list') S.scroll.tonight = tnBody.scrollTop;
  const tdBody = root.querySelector('[data-test=tonight-detail-body]'); // ADR 0016: a row's detail keeps its own scroll
  if (tdBody && typeof S.renderedTonight === 'string' && S.renderedTonight.startsWith('row:')) S.scroll[`tonight:${S.renderedTonight.slice(4)}`] = tdBody.scrollTop;
  const lgBody = root.querySelector('[data-test=long-body]'); // ADR 0017: Long runs keeps its own scroll
  if (lgBody && S.renderedTonight === 'long') S.scroll['tonight:long'] = lgBody.scrollTop;
  // ADR 0009: animate only what changed since the last render; a render mid-animation continues it from where it was
  const seen = renderState(S, viewKey()), t = performance.now();
  S.motion = continueFlags(S.motion, motionFlags(S.lastRender, seen), t);
  const m = motionStyle(S.motion, t);
  root.className = m.className;
  root.style.cssText = m.style;
  S.lastRender = seen;
  root.replaceChildren(...view, ...(S.firstRun ? [firstrun(A)] : []), ...(sheet ? [sheet] : []));
  S.renderedView = viewKey();
  S.renderedWhy = sheet && S.why ? S.why.id : null;
  S.renderedTonight = sheet && S.tonight ? (S.tonight.row ? `row:${S.tonight.row}` : S.tonight.long ? 'long' : 'list') : false;
  if (sheet && S.why) { const b = sheet.querySelector('[data-test=why-body]'); b.scrollTop = S.scroll[`why:${S.why.id}`] || 0; }
  if (sheet && S.tonight) {
    const b = sheet.querySelector(S.tonight.row ? '[data-test=tonight-detail-body]' : S.tonight.long ? '[data-test=long-body]' : '[data-test=tonight-body]');
    if (b) b.scrollTop = (S.tonight.row ? S.scroll[`tonight:${S.tonight.row}`] : S.tonight.long ? S.scroll['tonight:long'] : S.scroll.tonight) || 0;
  }
  const after = root.querySelector(':scope > main');
  if (after && S.scroll[S.renderedView]) after.scrollTop = S.scroll[S.renderedView];
  S.changed = false;
  if (focused) {
    const el = root.querySelector(focusedKey ? `[data-test="${focused}"][data-key="${CSS.escape(focusedKey)}"]` : `[data-test="${focused}"]`);
    if (el) el.focus();
  }
  if (S.view === 'detail') drawDetailMap(root, S).catch(() => {}); // map is an aid; the sheet works without it
  for (const f of hooks.afterRender) f(S, root);
}

async function boot() {
  const loaded = await Promise.all(FILES.map(async (f) => {
    const r = await fetch(`data/${f}.json`);
    if (!r.ok) throw new Error(`data/${f}.json: HTTP ${r.status}`);
    return r.json();
  }));
  const d = Object.fromEntries(FILES.map((f, i) => [f, loaded[i]]));
  S.data = { stands: d.stands.stands, chains: d.chains.chains, rules: d.rules.rules, triggers: d.triggers, events: d.events,
    catchments: d.catchments, params: d.params, meta: d.meta, tariffs: d.tariffs };
  S.byId = Object.fromEntries(S.data.stands.map((s) => [s.id, s]));
  // ADR 0012: the reviewed street photos (a committed asset beside the app, precached); none if the file can't load
  S.photos = await fetch('photos/photos.json').then((r) => (r.ok ? r.json() : {})).then((j) => j.photos || {}).catch(() => ({}));
  S.storageOk = await store.open();
  const saved = await store.settings();
  for (const k of Object.keys(S.settings)) if (saved[k] !== undefined) S.settings[k] = saved[k];
  S.firstRun = !saved.seenFirstRun;
  S.device = saved.device || (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
  if (!saved.device) store.setSetting('device', S.device);
  S.lastBackup = saved.lastBackup || saved.lastExport || null; // lastExport: the name before ADR 0008
  S.forecast = unpackForecast(saved.forecast); // ADR 0015: the last forecast, for Tonight offline (null if unreadable)
  S.planOpens = Array.isArray(saved.planOpens) ? saved.planOpens.filter((o) => o && typeof o.t === 'string') : [];
  S.arrivalLog = Array.isArray(saved.arrivalLog) ? saved.arrivalLog.filter(validArrival) : []; // before refreshLog (ADR 0022)
  S.receipts = Array.isArray(saved.fareReceipts) ? saved.fareReceipts.filter(validReceipt) : []; // ADR 0031
  S.checks = Array.isArray(saved.fareChecks) ? saved.fareChecks.filter(validFareCheck) : []; // K4
  S.phone = cleanPhone(saved.phoneLog); // K5
  S.verdict = fareVerdict(S.checks);
  const fq = saved.fareQuote; // K4: a quote that would not make a valid reading is dropped
  S.fareQuote = fq && typeof fq === 'object' && validFareCheck(fareReading(fq, null, false)) ? fq : null;
  S.tripAt = S.fareQuote && typeof saved.fareQuoteAt === 'string' && !Number.isNaN(Date.parse(saved.fareQuoteAt)) ? saved.fareQuoteAt : null; // ADR 0039
  S.shownAt = clockNow().getTime();
  S.placeRecents = Array.isArray(saved.placeRecents) ? saved.placeRecents.filter((r) => r && typeof r.name === 'string'
    && Number.isFinite(r.lon) && Number.isFinite(r.lat)).slice(0, RECENTS_MAX) : []; // ADR 0033
  const np = saved.placesNoPick;
  S.noPick = np && Number.isInteger(np.n) && np.n >= 0 ? { n: np.n, since: typeof np.since === 'string' ? np.since : null } : { n: 0, since: null };
  // Phone check: remember that Kerb has started with no signal (the offline test a driver does in aeroplane mode)
  S.offlineBootAt = navigator.onLine ? saved.offlineBootAt || null : clockNow().toISOString();
  if (!navigator.onLine) store.setSetting('offlineBootAt', S.offlineBootAt);
  S.events = await store.all();
  // ADR 0010: "Shift mode" (screen on) is now "Keep the screen on while on shift"
  if (saved.keepAwake === undefined && saved.shift !== undefined) { S.settings.keepAwake = !!saved.shift; store.setSetting('keepAwake', S.settings.keepAwake); }
  S.shiftSeenAt = saved.shiftSeenAt || null;
  refreshLog();
  restoreLogger(S.events);
  // ADR 0020: the pick memo and the hand-off while they can still be his, and his count as an uninterrupted run holds it
  const carry = unpackCarry(saved.carry, clockNow(), S.events);
  if (carry) { S.pick = carry.pick; S.handoff = carry.handoff; }
  ({ cabsAhead: S.cabsAhead, lastReport: S.lastReport } = countsAt(S.events, S.logger.mode === 'idle' ? null : S.logger.joinT));
  S.now = clockNow();
  checkShiftDue(); // a shift left on while Kerb was closed ends at its last sign of work
  for (const f of hooks.boot || []) await f(S);
  startWorker();
  loc = watch(onFix, onLocError);
  startTicking();
  document.addEventListener('visibilitychange', onResume);
  // ADR 0020: the press gate's events, captured on window so its click runs before the button's own handler
  addEventListener('pointerdown', (e) => gate.down(e), true);
  addEventListener('pointerup', (e) => gate.up(e), true);
  addEventListener('pointercancel', () => gate.cancel(), true);
  addEventListener('click', () => gate.click(), true);
  const hidden = () => { // ADR 0020: the phone may kill a hidden page
    gate.hidden();
    pickHeld = true;
    if (hiddenAt === null) hiddenAt = +clockNow();
    saveCarry();
    savePhone(true); // K5: the phone may kill a hidden page; the last minute's fix counts are kept
  };
  addEventListener('pagehide', hidden);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hidden(); });
  addEventListener('pageshow', (e) => { if (e.persisted) onResume(); });
  addEventListener('online', () => {
    S.online = true;
    render();
    if (!S.warn || clockNow() - S.warn.fetched > S.data.params.warn.stale_h * 3600000) refreshWarnings(); // ADR 0038
  });
  addEventListener('offline', () => { S.online = false; render(); });
  // ADR 0013/0015: the phone's Back and Escape close the open sheet; a sheet left open by a reload leaves no live entry
  if (history.state && (history.state.kerbWhy || history.state.kerbTonight || history.state.kerbFare)) history.replaceState(null, '');
  addEventListener('popstate', () => {
    if (backPending) { settleBack(); return; } // the Back a Close asked for: the sheet is already shut
    if (S.fare && S.fare.receipt) shutReceipt(); // ADR 0031: Back steps out of the receipts level first
    else if (S.fare && S.fare.open) shutFare();
    else if (S.tonight && S.tonight.row) shutTonightRow(); // ADR 0016: Back steps out of a row's detail first
    else if (S.tonight && S.tonight.long) shutLong(); // ADR 0017: and out of Long runs
    else if (S.why) shutWhy(); else if (S.tonight) shutTonight();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !(S.why || S.tonight || (S.fare && S.fare.open))) return;
    e.preventDefault();
    if (S.fare && S.fare.receipt) A.closeReceipt(); else if (S.fare && S.fare.open) A.closeFare(); // ADR 0031
    else if (S.why) A.closeWhy(); else if (S.tonight.row) A.closeTonightRow(); else if (S.tonight.long) A.closeLong(); else A.closeTonight();
  });
  applyAwake();
  recompute();
  render();
  S.ready = true;
  refreshWeather();
  refreshRelay();
  if (navigator.serviceWorker && navigator.serviceWorker.controller) loadLater(); // every file is on the phone already
  setTimeout(loadLater, LATEST_MS);
  // ADR 0008: whether the phone promises to keep Kerb's storage decides how soon the backup reminder comes
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().then((v) => { S.persisted = v; render(); }).catch(() => {});
  }
  if ('serviceWorker' in navigator) {
    let seen = !!navigator.serviceWorker.controller; // the first install's claim is not an update
    // K6 review (Fable): copies the route worker staged after the activation that deletes them (a hard reload, a link
    // slower than 30 s, a roads retry, a second tab) go on the next visit the worker controls; only the install reads them
    if (seen && self.caches) caches.delete('kerb-staging').catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (seen) { S.updateReady = true; render(); }
      seen = true;
    });
    setTimeout(registerWorker, LATEST_MS); // K6 task 5: else after the page's own downloads (registerWorker)
    // K5: the first time the offline copy is complete, for the install time
    navigator.serviceWorker.ready.then(() => { if (!S.phone.installed) { S.phone = noteInstalled(S.phone, clockNow().getTime()); savePhone(true); } })
      .catch(() => {});
    // ADR 0012: ask the worker to keep the photos for offline use, in their own cache, without holding up anything
    const urls = Object.values(S.photos).map((e) => `photos/${e.f}`);
    if (urls.length) navigator.serviceWorker.ready.then((reg) => reg.active && reg.active.postMessage({ type: 'photos', urls })).catch(() => {});
  }
}

export const kerb = { S, A, hooks, recompute, render, stats, now: clockNow };
window.__kerb = {
  get ready() { return S.ready; },
  get settled() { return S.ready && (S.km !== null || workerFailed); }, // road distances in (or unavailable)
  stats,
  ...(dev ? {
    S, advance(ms) { clockAdvance(ms); onTick(); },
    where(p) { setDevWhere(p); }, // where the phone is, for the fresh fix asked for on resume
    detail(id) { A.detail(id); },
    awake: () => awakeHeld(),
    fix(p) { onFix({ lon: p.lon, lat: p.lat, speed: p.speed ?? null, accuracy: p.accuracy ?? 10, heading: p.heading ?? null, t: clockNow() }); },
  } : {}),
};

// A rotation or resize changes the map's width: repaint it at the new size without waiting for a fix (review fix)
addEventListener('resize', () => { if (S.view === 'detail') drawDetailMap(document.getElementById('app'), S).catch(() => {}); });

boot().catch((e) => {
  document.getElementById('app').textContent = `Kerb couldn't start: ${e.message}. Reload when you have signal.`;
  throw e;
});
