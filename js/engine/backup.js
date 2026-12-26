import { cleanPhone } from './phonelog.js';

// Backup and restore (ADR 0008). The scoring export (schema kerb-log/1) doubles as the backup. Restore adds the
// file's events that this phone doesn't already have, so restoring the same file twice changes nothing.

/** The events and device id from a backup file's text; throws "not a Kerb backup" for anything else. */
export function parseBackup(text) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error('not a Kerb backup'); }
  if (!data || data.schema !== 'kerb-log/1' || !Array.isArray(data.events)
      || !data.events.every((e) => e && typeof e.type === 'string' && typeof e.t === 'string')) {
    throw new Error('not a Kerb backup');
  }
  const opens = Array.isArray(data.plan_opens) ? data.plan_opens : []; // ADR 0015; older backups have none
  return { events: data.events, device: typeof data.device === 'string' ? data.device : null,
    planOpens: opens.filter((o) => o && typeof o.t === 'string' && !Number.isNaN(Date.parse(o.t)))
      .map((o) => {
        if (typeof o.why !== 'string') return { t: o.t, on_shift: !!o.on_shift };
        const out = { t: o.t, on_shift: !!o.on_shift, why: o.why }; // ADR 0016: a row's detail
        for (const k of ['stand', 'from', 'kind']) if (typeof o[k] === 'string') out[k] = o[k]; // ADR 0018: a hand-off to his nav app
        return out;
      }),
    exportedAt: data.meta && typeof data.meta.exported_at === 'string' ? data.meta.exported_at : null,
    // ADR 0022: older backups have none; a malformed record is dropped, never fatal
    arrival: (Array.isArray(data.arrival) ? data.arrival : []).filter(validArrival)
      .map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v === null || ['string', 'boolean'].includes(typeof v) || Number.isFinite(v)))),
    // ADR 0031: receipts he typed in, beside the log; older backups have none; only a receipt's own fields come in
    receipts: (Array.isArray(data.fares && data.fares.receipts) ? data.fares.receipts : []).filter(validReceipt)
      .map((r) => Object.fromEntries(RECEIPT_KEYS.filter((k) => r[k] != null).map((k) => [k, r[k]]))),
    phone: cleanPhone(data.phone), // K5 (ADR 0035): the shift file; only its own keys and numbers come in
    // K4: "Meter?" readings, in their own list; only a reading's own keys come in, so no place ever does (design §9)
    checks: (Array.isArray(data.fares && data.fares.checks) ? data.fares.checks : []).filter(validFareCheck)
      .map((r) => Object.fromEntries(CHECK_KEYS.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]))) };
}

const CHECK_KEYS = ['kind', 't', 'km', 'rate', 'order', 'floor', 'low', 'high', 'shown', 'extras_cents', 'tolls_cents',
  'meter_cents', 'changed', 'skipped'];
const cents = (v) => Number.isInteger(v) && v >= 0;
// the rate line and the order as fare.js writes them (rateLine; S.I. numbers), so no other text rides in a reading
const RATE = /^(?:(?:Standard|Premium|Special) rate|(?:(?:Standard|Premium|Special) till \d{2}:\d{2}, then )+(?:Standard|Premium|Special))$/;
const ORDER = /^S\.I\. \d{1,4}\/\d{4}$/;

/** A "Meter?" reading (K4, design §8): {kind: 'fare_check', t, km, rate, order, floor, low, high, shown,
 * extras_cents, tolls_cents, meter_cents (null when skipped), changed, skipped?}: Kerb's own range in whole euros,
 * low to high, km over 0 and up to 300. No place is ever part of one. */
export function validFareCheck(r) {
  if (!r || typeof r !== 'object' || r.kind !== 'fare_check' || Number.isNaN(when(r.t))) return false;
  if (!(Number.isInteger(r.km * 2) && r.km > 0 && r.km <= 300)) return false; // to the half km, as frozen
  if (![r.floor, r.low, r.high].every(Number.isInteger) || r.low > r.high || !['guess', 'checked', 'floor'].includes(r.shown)) return false;
  if (!cents(r.extras_cents) || !cents(r.tolls_cents) || !(r.meter_cents === null || cents(r.meter_cents))) return false;
  if (!(r.skipped === undefined || (r.skipped === true && r.meter_cents === null))) return false;
  return typeof r.changed === 'boolean' && (r.rate == null || (typeof r.rate === 'string' && RATE.test(r.rate)))
    && (r.order == null || (typeof r.order === 'string' && ORDER.test(r.order)));
}

/** Two phones' readings merged (K4), as mergeArrival: each once, in time order (stable), the newest 2000 kept. */
export function mergeChecks(local, incoming) {
  const seen = new Set(), out = [];
  for (const r of [...(local || []), ...(incoming || [])]) {
    const k = canon(r);
    if (!seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out.sort((a, b) => Date.parse(a.t) - Date.parse(b.t)).slice(-2000);
}

const RECEIPT_KEYS = ['kind', 't', 'start', 'km', 'fare_cents', 'end'];
// K4 review: only the UTC form Kerb writes (toISOString); Date.parse alone takes text around a date
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const when = (v) => (typeof v === 'string' && ISO.test(v) ? Date.parse(v) : NaN);

/** A receipt (ADR 0031, design §8): {kind: 'receipt', t, start, km, fare_cents, end?}: km over 0 and up to 300 (By km's
 * cap), the fare in whole cents, the finish (if given) not before the start. No place is ever part of one. */
export function validReceipt(r) {
  if (!r || typeof r !== 'object' || r.kind !== 'receipt' || Number.isNaN(when(r.t)) || Number.isNaN(when(r.start))) return false;
  if (!(Number.isFinite(r.km) && r.km > 0 && r.km <= 300) || !(Number.isInteger(r.fare_cents) && r.fare_cents >= 0)) return false;
  return r.end == null || when(r.end) >= when(r.start);
}

/** An arrival-judging record (ADR 0022): {t, on, by: 'driver'}, or Kerb's switch-off {t, on: false, by: 'kerb', n, …}.
 *  Kerb never switches it on, and its record must say over how many waits (Stats quotes the count). */
export function validArrival(r) {
  if (!r || typeof r !== 'object' || typeof r.t !== 'string' || Number.isNaN(Date.parse(r.t)) || typeof r.on !== 'boolean') return false;
  if (r.by === 'driver') return true;
  return r.by === 'kerb' && r.on === false && Number.isFinite(r.n);
}

/** Two phones' arrival records merged (ADR 0022), as mergeOpens: each once, in time order (stable). Idempotent. */
export function mergeArrival(local, incoming) {
  const seen = new Set(), out = [];
  for (const r of [...(local || []), ...(incoming || [])]) {
    const k = canon(r);
    if (!seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
}

/** Two phones' receipts merged (ADR 0031), as mergeArrival: each once, by start (stable), the newest 2000 kept. */
export function mergeReceipts(local, incoming) {
  const seen = new Set(), out = [];
  for (const r of [...(local || []), ...(incoming || [])]) {
    const k = canon(r);
    if (!seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(-2000);
}

/** How many receipts a merge brought in. mergeReceipts keeps the phone's own objects, so whatever is not one of them
 * came from the file; a length difference would say 0 at the 2,000 cap (final review R8). */
export function receiptsAdded(local, merged) {
  const mine = new Set(local || []);
  return merged.filter((r) => !mine.has(r)).length;
}

/** Canonical JSON (sorted keys), so the same event from either log compares equal. */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

// When an event was written: an automatic join is backdated to the start of the stop but written at detected_at.
const emitted = (e) => Date.parse(e.detected_at || e.t);

/**
 * Merge two event logs. Each keeps its own order; the two are interleaved by when events were written (a stable
 * two-way merge, never a re-sort, because derived waits depend on stream order). The file's device id is adopted
 * only into an empty log, so a restored log keeps labelling its waits as before.
 */
export function mergeEvents(local, incoming, { localDevice = null, fileDevice = null } = {}) {
  const have = new Set(local.map(canon));
  const fresh = [];
  for (const e of incoming) {
    const k = canon(e);
    if (!have.has(k)) { have.add(k); fresh.push(e); }
  }
  const events = [];
  let i = 0, j = 0;
  while (i < local.length || j < fresh.length) {
    if (j >= fresh.length || (i < local.length && emitted(local[i]) <= emitted(fresh[j]))) events.push(local[i++]);
    else events.push(fresh[j++]);
  }
  // the backup's code is adopted only by a phone with no log of its own; shift events alone don't count (ADR 0010: a new
  // phone's driver may tap Start shift before restoring)
  return { events, added: fresh.length, device: !hasOwnLog(local) && fileDevice ? fileDevice : localDevice };
}

/**
 * Close waits left open in a log (review fix): a backup taken mid-wait, or two logs merged so that a wait is followed
 * by a newer join. Each gets an "unknown" outcome at its last sighting, marked uncertain, so it is neither dropped nor
 * resumed weeks later. Only for restore: on the phone, the open wait is the one being timed.
 */
// ADR 0029: the Next fare ledger's events, written only with the logger idle, so never part of a wait
const LEDGER = new Set(['free', 'hired', 'meter', 'undo']);

export function closeDanglingWaits(events) {
  const out = [];
  let open = null, last = null;
  const close = () => { out.push({ type: 'outcome', t: last, outcome: 'unknown', uncertain: true, source: 'restore' }); open = null; };
  for (const e of events) {
    if (e.type === 'join') {
      if (open) close();
      open = e.t; last = e.detected_at || e.t;
    } else if (open && (e.type === 'outcome' || e.type === 'cancel' || (e.type === 'void' && e.wait === open))) {
      open = null;
    } else if (open && !e.wait && !LEDGER.has(e.type)) {
      last = e.t; // events of the open wait itself (reviews of other waits carry `wait` and don't count; ledger taps are never in a wait)
    }
    out.push(e);
  }
  if (open) close();
  return out;
}

/**
 * A restore can merge in a shift that never ended, followed by another start (ADR 0010). Each such shift ends at the
 * last event before the next start (or at its own start), marked restore and uncertain. A trailing open shift is left
 * for the automatic end to judge. Idempotent: closing an already closed log changes nothing.
 */
export function closeDanglingShifts(events) {
  const out = [];
  let open = false, last = null, lastEnd = null, openStart = null;
  for (const e of events) {
    if (e.type === 'shift_start') {
      if (open) out.push({ type: 'shift_end', t: last, detected_at: last, source: 'restore', uncertain: true });
      open = true; last = e.t; openStart = e.t;
    } else if (e.type === 'shift_end') {
      if (open && e.t >= openStart) { open = false; lastEnd = e.t; } // an end from before this shift began is an older one's
    } else if (e.type === 'shift_resume') {
      if (!open && lastEnd && e.end === lastEnd) open = true;
    } else if (open) {
      last = e.detected_at && e.detected_at > e.t ? e.detected_at : e.t;
    }
    out.push(e);
  }
  return out;
}

/** A log of its own: any event other than shift start, end or resume, or a Next fare ledger event (ADR 0029). */
export const hasOwnLog = (events) => events.some((e) => !['shift_start', 'shift_end', 'shift_resume'].includes(e.type) && !LEDGER.has(e.type));

/** The Tonight openings of two logs merged by time, in order, the most recent `cap` kept (ADR 0015). Idempotent. */
export function mergeOpens(local, incoming, cap = 2000) {
  const byT = new Map();
  for (const o of [...(local || []), ...(incoming || [])]) { const k = `${o.t}|${o.why || ''}|${o.stand || ''}`; if (!byT.has(k)) byT.set(k, o); } // ADR 0016: a detail opening can share t
  return [...byT.values()].sort((a, b) => Date.parse(a.t) - Date.parse(b.t)).slice(-cap);
}
