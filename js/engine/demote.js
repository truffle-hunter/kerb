// ADR 0023: his own report demotes a rank. A rank he left empty this shift, or whose last count of cabs ahead reached
// its legal capacity, sits below the other stands shown for rank.demote_min minutes. Pure: the log in, demotions out.
// Nothing here touches a demand, a score or a level (ADR 0002); recommend() only reorders the picks it would show.

import { twins } from './demand.js';

// Whole minutes since t, as minutesAgo in ui/dom.js (the engine cannot import UI code).
const minsAgo = (t, now) => Math.max(0, Math.round((now - Date.parse(t)) / 60000));

/** The demotions in force at `now`: at most one per stand id, its latest trigger. [] off shift or when demote_min is 0. */
export function demotions(waits, reports, byId, now, shiftStart, params) {
  if (!shiftStart) return [];
  const span = params.rank.demote_min * 60000, from = Date.parse(shiftStart);
  const latest = new Map();
  for (const w of waits) {
    if (w.outcome !== 'left_empty' || w.off_shift || !byId[w.stand] || Date.parse(w.ended_at) < from) continue;
    const t = Date.parse(w.ended_at);
    if (!(t <= now && now < t + span)) continue;
    const prev = latest.get(w.stand);
    if (!prev || Date.parse(prev.t) < t) latest.set(w.stand, { id: w.stand, kind: 'left_empty', t: w.ended_at, cabsAhead: null, capacity: byId[w.stand].capacity });
  }
  for (const r of reports) {
    const s = byId[r.stand], t = Date.parse(r.t);
    if (!s || s.capacity == null || r.cabsAhead == null || r.cabsAhead < s.capacity || t < from) continue;
    if (!(t <= now && now < t + span)) continue;
    const prev = latest.get(r.stand);
    if (!prev || Date.parse(prev.t) < t) latest.set(r.stand, { id: r.stand, kind: 'cabs_ahead', t: r.t, cabsAhead: r.cabsAhead, capacity: s.capacity });
  }
  // a fare at that stand or the one beside it since the trigger clears it (the wait the count was made in included)
  const cleared = (d) => waits.some((w) => w.outcome === 'fare' && byId[w.stand] && Date.parse(w.ended_at) >= Date.parse(d.t)
    && (w.stand === d.id || twins(byId[w.stand], byId[d.id])));
  return [...latest.values()].filter((d) => !cleared(d));
}

/** The last report of each join, in log order: [{joined_at, stand, cabsAhead, t}]. The open wait's counts too; a join
 *  cancelled or voided is dropped, as deriveWaits drops its wait (the sibling of countsAt in carry.js). The stand is
 *  the join's as deriveWaits ends it: a count made before "Other stand" or a Log stand edit was made at the corrected one. */
export function lastReports(events) {
  const out = [], byJoin = new Map(), voided = new Set();
  let cur = null;
  for (const e of events) {
    if (e.type === 'void') voided.add(e.wait);
    if (e.type === 'edit' && e.field === 'stand' && byJoin.has(e.wait)) byJoin.get(e.wait).stand = e.value;
    if (e.type === 'join') { cur = { joined_at: e.t, stand: e.stand, last: null }; out.push(cur); byJoin.set(e.t, cur); }
    else if (!cur) continue;
    else if (e.type === 'report') cur.last = { cabsAhead: e.cabsAhead, t: e.t };
    else if (e.type === 'switch_stand') cur.stand = e.stand;
    else if (e.type === 'cancel') { out.pop(); byJoin.delete(cur.joined_at); cur = null; }
    else if (e.type === 'outcome') cur = null;
  }
  return out.filter((j) => j.last && !voided.has(j.joined_at))
    .map((j) => ({ joined_at: j.joined_at, stand: j.stand, cabsAhead: j.last.cabsAhead, t: j.last.t }));
}

/** The reason on the demoted stand's row (spec §3). */
export function demoteLine(d, standId, now) {
  const m = minsAgo(d.t, now), beside = d.id !== standId;
  if (d.kind === 'left_empty') return `You left ${beside ? 'the stand beside this' : 'this'} empty ${m} min ago`;
  return `You saw ${d.cabsAhead} ${d.cabsAhead === 1 ? 'cab' : 'cabs'} ahead${beside ? ' at the stand beside this' : ''}, it holds ${d.capacity} · ${m} min ago`;
}

/** The same reason in the Why sheet's sentence: "this" read as "it", lower case. */
export function demoteWhy(d, standId, now) {
  const line = demoteLine(d, standId, now).replace(/\bthis\b/g, 'it');
  return line[0].toLowerCase() + line.slice(1);
}
