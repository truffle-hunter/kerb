// Is a stand legally usable right now? (spec §7.1)
import { dublinParts, dublinTime, addDays, daysBetween, hhmm } from './time.js';

const USABLE = new Set(['open', 'event_active', 'hours_unknown']);
const MIN = 60000;

export const isUsable = (st) => USABLE.has(st.state);

function suspension(stand, now, rules) {
  const today = dublinParts(now).date;
  return rules.find((r) => r.kind === 'suspension' && r.stands.includes(stand.id)
    && (!r.from || r.from <= today) && (!r.to || today <= r.to));
}

function toMin(hm) { const [h, m] = hm.split(':').map(Number); return h * 60 + m; }

function nightly(hours, now) {
  const p = dublinParts(now);
  const t = p.hour * 60 + p.minute, from = toMin(hours.from), to = toMin(hours.to);
  if (t >= from) return { state: 'open', until: dublinTime(addDays(p.date, 1), hours.to), why: `Night stand, ${hours.from}–${hours.to}` };
  if (t < to) return { state: 'open', until: dublinTime(p.date, hours.to), why: `Night stand, ${hours.from}–${hours.to}` };
  return { state: 'closed', until: dublinTime(p.date, hours.from), why: `Night stand: opens ${hours.from}` };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dMon = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`;
const listUpdated = (ctx) => (ctx.meta && ctx.meta.events && ctx.meta.events.updated) || ctx.events.updated;

/** The events list as a whole passes today's rule: checked within events_stale_days and covering today (ADR 0019). */
export function eventsListFresh(today, ctx) {
  const { events, params } = ctx;
  const updated = listUpdated(ctx);
  if (!updated) return false; // a list that doesn't say when it was checked counts as not checked (plan review ruling 4)
  return !(daysBetween(updated, today) > params.legal.events_stale_days || today > events.to || today < events.from);
}

/** An event row counts (scoring, Tonight, Long runs, legality) only while the list is fresh and the row itself
 * was re-confirmed within events_stale_days. A row without `retrieved` (an older bundle) follows the list alone. */
export function eventCurrent(e, today, ctx) {
  return eventsListFresh(today, ctx)
    && (!e.retrieved || daysBetween(e.retrieved, today) <= ctx.params.legal.events_stale_days);
}

function eventStatus(hours, now, ctx) {
  const { events, params } = ctx;
  const L = params.legal;
  const today = dublinParts(now).date;
  if (!eventsListFresh(today, ctx)) {
    return { state: 'event_unknown', until: null, why: `Event stand: the events list (updated ${listUpdated(ctx)}) is out of date, so whether an event is on is unknown` };
  }
  const windows = events.items.filter((e) => e.venue === hours.venue).map((e) => ({
    e, current: eventCurrent(e, today, ctx),
    from: new Date(Date.parse(e.start) - L.event_before_min * MIN), to: new Date(Date.parse(e.end) + L.event_after_min * MIN),
  })).sort((a, b) => a.from - b.from);
  const inside = (w) => w.from <= now && now <= w.to;
  const on = windows.find((w) => w.current && inside(w));
  if (on) return { state: 'event_active', until: on.to, why: `Event stand: ${on.e.label}` };
  const stale = windows.find((w) => !w.current && inside(w));
  if (stale) {
    return { state: 'event_unknown', until: null,
      why: `Event stand: ${stale.e.label} hasn't been re-confirmed since ${dMon(stale.e.retrieved)}, so whether it is on is unknown` };
  }
  const next = windows.find((w) => w.current && w.from > now);
  return {
    state: 'event_inactive', until: next ? next.from : null,
    why: next ? `Event stand: next event ${next.e.label}, from ${hhmm(next.from)} on ${dublinParts(next.from).date}` : 'Event stand: no event listed',
  };
}

/** ADR 0028: the Garda closure in force at `now` for this stand, from its published start to the event's end +
 * event_after_min (the end of its Dublin date when the event isn't listed), or null. The Garda publishes no reopening
 * time, so the end is Kerb's own window and is never shown. */
export function gardaClosure(stand, now, ctx) {
  for (const rule of ctx.rules || []) {
    if (rule.kind !== 'garda_closure' || !rule.stands.includes(stand.id)) continue;
    const from = new Date(rule.from);
    const e = ((ctx.events && ctx.events.items) || []).find((x) => x.id === rule.event);
    const end = e ? new Date(Date.parse(e.end) + ctx.params.legal.event_after_min * MIN) : dublinTime(addDays(rule.date, 1), '00:00');
    if (from <= now && now < end) return { rule, from, end };
  }
  return null;
}

/** ADR 0028: a Garda closure dated today whose start is still ahead, for the glance's caution; else null. */
export function gardaToday(stand, now, ctx) {
  const today = dublinParts(now).date;
  const rule = (ctx.rules || []).find((r) => r.kind === 'garda_closure' && r.stands.includes(stand.id)
    && r.date === today && now < new Date(r.from));
  if (!rule) return null;
  const from = new Date(rule.from);
  return { rule, from, line: `Garda closes this street from ${hhmm(from)}` };
}

/** The rules a stand's detail lists: a Garda closure only from 7 days before its date through the date (ADR 0028). */
export function notesFor(stand, now, rules) {
  const today = dublinParts(now).date;
  return (rules || []).filter((r) => r.stands.includes(stand.id)
    && (r.kind !== 'garda_closure' || (daysBetween(today, r.date) >= 0 && daysBetween(today, r.date) <= 7)));
}

/** A detail note's text: a Garda closure names its day, so it never reads as a standing closure. */
export const noteLine = (r) => (r.kind === 'garda_closure' ? `${dMon(r.date)}: ${r.note}` : r.note);

/** {state, until: Date|null, why} — see spec §7.1 for the states. */
export function status(stand, now, ctx) {
  const s = suspension(stand, now, ctx.rules || []);
  if (s) return { state: 'suspended', until: s.to ? dublinTime(addDays(s.to, 1), '00:00') : null, why: s.note };
  const g = gardaClosure(stand, now, ctx);
  if (g) return { state: 'garda_closed', until: g.end, from: g.from, why: g.rule.note };
  if (stand.kind === 'county') {
    return { state: 'unconfirmed', until: null, why: '2002 Garda bye-law; whether it is still in force is unconfirmed (OQ1)' };
  }
  const h = stand.hours;
  switch (h.type) {
    case 'always': return { state: 'open', until: null, why: 'Open at all times' };
    case 'nightly': return nightly(h, now);
    case 'event': return eventStatus(h, now, ctx);
    case 'text': return { state: 'hours_unknown', until: null, why: `Hours as published: ${h.text}` };
    default: return { state: 'hours_unknown', until: null, why: 'Hours not published' };
  }
}
