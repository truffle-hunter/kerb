// ADR 0020: what a restart carries. The invariant: a restart yields the same `shown.*` on the next join as an
// uninterrupted run would. The phone may kill the page while he drives to the rank; the pick memo (ADR 0014), the latest
// hand-off to his nav app and his count are what the next join would have been stamped with, so they are kept in one
// settings key, `carry` = {saved_at, pick, handoff}, and restored at boot only while they can still be his: saved at most
// CARRY_MAX_MIN ago (the scorer's HANDOFF_FOLLOW_MIN) and with no join in the log after the save.

export const CARRY_MAX_MIN = 60;
const MAX_MS = CARRY_MAX_MIN * 60000;
const FROM = new Set(['glance', 'detail', 'row', 'long']);

const isoOf = (d) => (d instanceof Date ? d.toISOString() : d);
const parses = (s) => typeof s === 'string' && Number.isFinite(Date.parse(s));
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

/** The pick memo ({here, memo}, Dates) and the hand-off, as stored: Dates to ISO, undefined to null. */
export function packCarry(pick, handoff, savedAt) {
  const here = pick && pick.here, memo = pick && pick.memo;
  return {
    saved_at: isoOf(savedAt),
    pick: pick ? {
      here: here ? { ...here, since: isoOf(here.since), pick: here.pick ? { ...here.pick, t: isoOf(here.pick.t) } : null } : null,
      memo: memo ? { ...memo, t: isoOf(memo.t) } : null,
    } : null,
    handoff: handoff ? { ...handoff, t: isoOf(handoff.t) } : null,
  };
}

function revivePick(pick) {
  if (pick === null) return null;
  if (!isObj(pick)) return undefined;
  const { here, memo } = pick;
  if (here != null && !(isObj(here) && parses(here.since) && (here.pick == null || (isObj(here.pick) && parses(here.pick.t))))) return undefined;
  if (memo != null && !(isObj(memo) && parses(memo.t))) return undefined;
  return {
    here: here ? { ...here, since: new Date(here.since), pick: here.pick ? { ...here.pick, t: new Date(here.pick.t) } : null } : null,
    memo: memo ? { ...memo, t: new Date(memo.t) } : null,
  };
}

const handoffOk = (h) => h === null || (isObj(h) && parses(h.t) && typeof h.stand === 'string' && FROM.has(h.from));

/**
 * The carry to restore at `now` (a Date), or null: missing or malformed, saved over CARRY_MAX_MIN ago or after now, or
 * a join in `events` (by when it was recorded, `detected_at || t`) after the save. The pick has its Dates revived; the
 * hand-off is as stored (ISO `t`).
 */
export function unpackCarry(saved, now, events) {
  if (!isObj(saved) || !parses(saved.saved_at)) return null;
  const savedAt = Date.parse(saved.saved_at), age = +now - savedAt;
  if (age < 0 || age > MAX_MS) return null;
  if (events.some((e) => e.type === 'join' && Date.parse(e.detected_at || e.t) > savedAt)) return null;
  const pick = revivePick(saved.pick ?? null), handoff = saved.handoff ?? null;
  if (pick === undefined || !handoffOk(handoff)) return null;
  return { pick, handoff };
}

/** The join's `shown.handoff`: the held hand-off when it is 0 to CARRY_MAX_MIN old at `now`, else null. */
export function handoffStamp(handoff, now) {
  if (!handoff) return null;
  const age = +now - Date.parse(handoff.t);
  return age >= 0 && age <= MAX_MS ? { t: handoff.t, stand: handoff.stand, from: handoff.from } : null;
}

/**
 * His count as an uninterrupted run would hold it: `cabsAhead` from the last report after the open wait's join (the
 * join whose `t` is `joinT`; null when no wait is open or he hasn't reported in it), and `lastReport`, the log's last
 * report whatever the wait.
 */
export function countsAt(events, joinT) {
  let cabsAhead = null, lastReport = null, inWait = false;
  for (const e of events) {
    if (e.type === 'join') { inWait = joinT != null && e.t === joinT; cabsAhead = null; }
    if (e.type === 'report') {
      lastReport = { stand: e.stand, cabsAhead: e.cabsAhead, people: e.people, t: new Date(e.t) };
      if (inWait) cabsAhead = e.cabsAhead;
    }
  }
  return { cabsAhead, lastReport };
}
