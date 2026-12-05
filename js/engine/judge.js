// The phone judges itself (ADR 0022): what Stats and Settings say about Kerb's own verdicts, in plain words. The
// verdicts come from verdict.js (identical to the laptop's scorer); the words here never show C, an interval or a
// percent, and never a forecast. Pure: no DOM, no storage.
import { soloVerdict, effectVerdict, effectPairs, MIN_FARES, MIN_STANDS, EFFECT_MIN_N } from './verdict.js';
import { dublinParts } from './time.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ranks = (n) => `${n} ${n === 1 ? 'rank' : 'ranks'}`;

/** "12 Jan": the Dublin date of an ISO time. */
export function dayMon(iso) {
  const d = dublinParts(new Date(iso)).date;
  return `${+d.slice(8)} ${MONTHS[+d.slice(5, 7) - 1]}`;
}

let soloMemo = { waits: null, v: null };
/** ADR 0008's verdict on this log, computed once per log: refreshLog makes a new array, a render tick does not. */
export function soloFor(waits) {
  if (soloMemo.waits !== waits) soloMemo = { waits, v: soloVerdict(waits) };
  return soloMemo.v;
}

/** Stats' line for ADR 0008's verdict: how many more waits it needs, or what it says. */
export function soloCopy(v) {
  const from = `From ${v.n_fares} waits that ended in a fare, at ${ranks(v.n_stands)}.`;
  if (v.kind === 'too_few') {
    const f = Math.max(0, MIN_FARES - v.n_fares), s = Math.max(0, MIN_STANDS - v.n_stands);
    const more = f === 1 ? '1 more wait needed' : `${f} more waits needed`, moreRanks = s === 1 ? '1 more rank' : `${s} more ranks`;
    const need = f && s ? `${more}, and ${moreRanks}.` : f ? `${more}.` : `${moreRanks} needed.`;
    return `Too early to say. Kerb judges itself after ${MIN_FARES} waits that ended in a fare, at ${MIN_STANDS} or more ranks. `
      + `So far: ${v.n_fares} at ${ranks(v.n_stands)}. ${need} A wait counts from your fourth at a rank.`;
  }
  if (v.kind === 'no_pairs') return "Too early to say: Kerb can't compare your waits with each other yet.";
  if (v.kind === 'better') {
    return `So far Kerb's demand guess has told your short waits from your long ones better than your own usual at each rank. ${from}`;
  }
  if (v.kind === 'worse') { // shown only: ending the product is Q's call (ADR 0022)
    return `So far your own usual at each rank has told your short waits from your long ones better than Kerb's demand guess. ${from}`;
  }
  return "Can't tell yet: Kerb's demand guess and your own usual have done about as well as each other.";
}

/** Is arrival judging on? The latest record by time (equal times: the later one in the list); none means on. The
 *  records are the only state, so a restored phone inherits the decision and nothing can disagree with it. */
export function arrivalState(log) {
  let last = null;
  for (const r of log || []) if (!last || Date.parse(r.t) >= Date.parse(last.t)) last = r;
  return { on: last ? last.on : true, last };
}

/** What recommend() is told: nothing while on (params.rank.arrival and drive_kmh still rule), arrival: false while off. */
export const arrivalOption = (log) => (arrivalState(log).on ? {} : { arrival: false });

/**
 * ADR 0022's kill switch, run whenever the log changes: when ADR 0014's effect verdict says waits at picks judging for
 * his arrival made were not shorter than his usual, Kerb switches it off, once. It writes only into an empty record
 * list: that is "at most once ever" and "never after he has touched the switch" (Kerb never switches it on, so it can
 * only be on with records if his switch-on is the latest). The bootstrap runs only from 40 pairs, and only when the
 * pairs' differences changed since `seen`: the verdict depends on them alone, and an edit to a wait that is not a pair
 * can move his usual without changing the count (Fable final review I1). Returns the pair count, what was judged (pass
 * it back as `seen`) and the record to append, or null.
 */
export function arrivalCheck(log, waits, seen, t) {
  const { diffs } = effectPairs(waits), n = diffs.length, judged = diffs.join(',');
  if (n < EFFECT_MIN_N || judged === seen || (log && log.length)) return { n, seen: judged, record: null };
  const e = effectVerdict(waits);
  if (e.kind !== 'not_shorter') return { n, seen: judged, record: null };
  return { n, seen: judged, record: { t, on: false, by: 'kerb', n: e.n, median: e.median, lo: e.lo, hi: e.hi, sentence: e.sentence, seed: 1, reps: 200 } };
}

/** Is there anything to judge? Not when the bundle switched arrival judging off, or has no speed guess. */
export const arrivalJudged = (params) => params.rank.arrival !== false && params.rank.drive_kmh > 0;

let effectMemo = { waits: null, v: null };
/** ADR 0014's effect verdict on this log, once per log array (Stats' render tick never bootstraps). */
export function effectFor(waits) {
  if (effectMemo.waits !== waits) effectMemo = { waits, v: effectVerdict(waits) };
  return effectMemo.v;
}

/** Stats' arrival line. While Kerb's switch-off stands it quotes Kerb's record (its count and date), not a
 *  recomputation: the log may have been edited since. Null when there is nothing to judge. */
export function arrivalCopy({ log, effect, params }) {
  if (!arrivalJudged(params)) return null;
  const { on, last } = arrivalState(log);
  if (!on) {
    return last.by === 'kerb'
      ? `Kerb has stopped judging ranks for when you'd get there. Over ${last.n} waits it did not shorten your wait, so since ${dayMon(last.t)} Kerb judges every rank as it is now. You can turn it back on in Settings.`
      : "You turned off judging ranks for when you'd get there. Kerb judges every rank as it is now.";
  }
  if (effect.kind === 'too_few') return `Judging ranks for when you'd get there: ${effect.n} of ${EFFECT_MIN_N} waits needed before Kerb checks it.`;
  if (effect.kind === 'shorter') return "Judging ranks for when you'd get there has paid: those waits were shorter than your usual there. Kerb keeps it on.";
  if (effect.kind === 'cant_tell') return `Judging ranks for when you'd get there: can't tell yet whether it shortens your wait. From ${effect.n} waits.`;
  // not shorter, and on: his switch-on is the latest record (Kerb never fires over it), or Kerb has yet to act on it
  return `Judging ranks for when you'd get there did not shorten your wait over ${effect.n} waits.`
    + (last && last.by === 'driver' ? ' You turned it back on, so Kerb keeps it on.' : '');
}

/** The note under Settings' checkbox while Kerb's switch-off stands. */
export function arrivalNote(log, params) {
  if (!arrivalJudged(params)) return null;
  const { on, last } = arrivalState(log);
  return !on && last.by === 'kerb' ? `Kerb turned this off on ${dayMon(last.t)}: over ${last.n} waits it didn't shorten your wait.` : null;
}
