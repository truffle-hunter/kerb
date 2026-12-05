// The phone judges itself (ADR 0022): ADR 0008's verdict and ADR 0014's effect verdict, ported line for line from
// tools/score/score_waits.py so that, on the shared fixtures (tests/fixtures/score), every count, bound and report
// sentence equals Python's to the bit and the byte. Pure: no DOM, no storage.

/** The bootstrap's generator, identical to score_waits.mulberry32: 32-bit unsigned draws from a 32-bit seed. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

/** An index below n from one draw, as Python's (u32 * n) >> 32: exact while u32 * n < 2^53 (n < 2^21). */
export const pickIndex = (u32, n) => Math.floor((u32 * n) / 4294967296);

/** Python's format(x, '+.{d}f'). toFixed rounds an exact binary tie away from zero and drops the sign of -0; Python
 *  rounds the tie half-to-even and prints -0.000. At d digits x is an exact tie iff x * 2^(d+1) is an odd integer. */
export function pyFixed(x, d) {
  const sign = x < 0 || Object.is(x, -0) ? '-' : '+';
  const ax = Math.abs(x), half = ax * 2 ** (d + 1);
  if (Number.isInteger(half) && half % 2 === 1) {
    const lo = Math.floor(ax * 10 ** d); // the tie sits between lo and lo + 1, both exact at these sizes
    return sign + ((lo % 2 ? lo + 1 : lo) / 10 ** d).toFixed(d);
  }
  return sign + ax.toFixed(d);
}

export const MIN_EARLIER = 3;  // his own usual at a stand needs this many earlier waits there
export const MIN_FARES = 100;  // ADR 0008's gate, counted over the waits that have an own usual
export const MIN_STANDS = 5;
export const EFFECT_MIN_N = 40; // ADR 0014: waits at picks judging at now wouldn't have made, before the effect is judged

export class NoPairs extends Error {}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The waits the scorer would load and score (score_waits.doc_waits, then wait_min present): on Kerb's list with
 *  what it showed, not an unconfirmed automatic wait (ADR 0005), not off shift (ADR 0010), with a length. */
export const scorable = (waits) => waits.filter((w) => w.stand != null && w.shown != null && w.confirmed !== false
  && w.off_shift !== true && w.wait_min != null);

/** Harrell's C where a higher score predicts a shorter wait: score_waits.harrell_c, line for line (the same pairs,
 *  ties and censoring rules; concordant only ever adds multiples of 0.5, so the sum is exact). Throws NoPairs. */
export function harrellC(scores, durations, observed) {
  const n = scores.length;
  if (durations.length !== n || observed.length !== n) {
    throw new Error(`lengths differ: scores ${n}, durations ${durations.length}, observed ${observed.length}`);
  }
  const ranks = new Map([...new Set(scores)].sort((a, b) => a - b).map((v, k) => [v, k + 1])); // -0 and +0 share a key
  const tree = new Array(ranks.size + 1).fill(0);
  const add = (r) => { for (; r < tree.length; r += r & -r) tree[r] += 1; };
  const upto = (r) => { let t = 0; for (; r > 0; r -= r & -r) t += tree[r]; return t; };
  const order = [...scores.keys()].sort((i, j) => durations[j] - durations[i]); // longest first; stable on ties
  let concordant = 0, comparable = 0, inserted = 0, k = 0;
  while (k < n) {
    const group = [order[k]];
    while (k + group.length < n && durations[order[k + group.length]] === durations[group[0]]) group.push(order[k + group.length]);
    const censoredHere = group.filter((j) => !observed[j]).map((j) => scores[j]);
    for (const i of group) {
      if (!observed[i]) continue;
      const r = ranks.get(scores[i]);
      const lower = upto(r - 1), same = upto(r) - upto(r - 1); // strictly longer waits seen so far
      concordant += lower + 0.5 * same;
      comparable += inserted;
      for (const sj of censoredHere) { // equal duration, censored: it lasted at least as long
        comparable += 1;
        concordant += scores[i] > sj ? 1 : scores[i] === sj ? 0.5 : 0;
      }
    }
    for (const j of group) add(ranks.get(scores[j]));
    inserted += group.length;
    k += group.length;
  }
  if (comparable === 0) throw new NoPairs('no comparable pairs');
  return concordant / comparable;
}

/** Per wait: minus the median length of his earlier waits at that stand (any outcome), from 3; else null. Waits are
 *  taken in join order (the phone's log is in close order), ties as given: score_waits.own_usual_scores. */
export function ownUsualScores(waits) {
  const order = [...waits.keys()].sort((i, j) => Date.parse(waits[i].joined_at) - Date.parse(waits[j].joined_at));
  const seen = new Map(), out = new Array(waits.length).fill(null);
  for (const i of order) {
    const w = waits[i];
    if (!seen.has(w.stand)) seen.set(w.stand, []);
    const earlier = seen.get(w.stand);
    if (earlier.length >= MIN_EARLIER) out[i] = -median(earlier);
    if (w.wait_min != null) earlier.push(w.wait_min);
  }
  return out;
}

/** Seeded percentile bootstrap of stat(indices), as score_waits.bootstrap_interval: n draws per resample from
 *  mulberry32(seed); a resample with no comparable pair is skipped; null under half the resamples. */
export function bootstrapInterval(n, stat, { seed = 1, reps = 200, level = 0.9 } = {}) {
  const next = mulberry32(seed), vals = [];
  for (let r = 0; r < reps; r++) {
    const idx = new Array(n);
    for (let i = 0; i < n; i++) idx[i] = pickIndex(next(), n);
    try { vals.push(stat(idx)); } catch (e) { if (!(e instanceof NoPairs)) throw e; }
  }
  if (vals.length < reps / 2) return null;
  vals.sort((a, b) => a - b);
  const m = vals.length - 1;
  return [vals[Math.floor((1 - level) / 2 * m)], vals[Math.ceil((1 + level) / 2 * m)]];
}

const verdictKind = (nFares, nStands, diff) => (nFares < MIN_FARES || nStands < MIN_STANDS ? 'too_few' : !diff ? 'no_pairs'
  : diff[0] > 0 ? 'better' : diff[1] < 0 ? 'worse' : 'cant_tell');
const effectKind = (n, ci) => (n < EFFECT_MIN_N || !ci ? 'too_few' : ci[1] < 0 ? 'shorter' : ci[0] >= 0 ? 'not_shorter' : 'cant_tell');

/** ADR 0008: does Kerb's demand score order his waits better than his own usual at each rank? The 90% interval of
 *  C(app) - C(own usual) over the waits that have an own usual, gated at 100 fares at 5 stands among those waits. The
 *  sentence is score_waits.verdict()'s, byte for byte (it goes in the log, never on screen). */
export function soloVerdict(waits) {
  const scored = scorable(waits), own = ownUsualScores(scored);
  const ownWaits = [], ownSc = [];
  scored.forEach((w, i) => { if (own[i] != null) { ownWaits.push(w); ownSc.push(own[i]); } });
  const n_fares = ownWaits.filter((w) => !w.censored).length;
  const n_stands = new Set(ownWaits.map((w) => w.stand)).size;
  let diff = null;
  if (n_fares >= MIN_FARES && n_stands >= MIN_STANDS && ownWaits.length) {
    const appSc = ownWaits.map((w) => w.shown.demand_score), dur = ownWaits.map((w) => w.wait_min), obs = ownWaits.map((w) => !w.censored);
    const c = (sc, idx) => harrellC(idx.map((i) => sc[i]), idx.map((i) => dur[i]), idx.map((i) => obs[i]));
    diff = bootstrapInterval(ownWaits.length, (idx) => c(appSc, idx) - c(ownSc, idx));
  }
  const kind = verdictKind(n_fares, n_stands, diff);
  const span = diff ? `90% interval for the difference in C: ${pyFixed(diff[0], 3)} to ${pyFixed(diff[1], 3)}` : '';
  const sentence = kind === 'too_few'
    ? `Too few to say yet: ${n_fares} fare-ended confirmed waits at ${n_stands} stands (a verdict needs ${MIN_FARES} at ${MIN_STANDS} or more stands).`
    : kind === 'no_pairs' ? 'Too few to say yet: not enough comparable pairs.'
      : kind === 'better' ? `Better than your own usual: Kerb's demand score ordered your waits better (${span}).`
        : kind === 'worse' ? `Worse than your own usual: your own history ordered your waits better (${span}).`
          : `Can't tell yet: Kerb and your own usual ordered your waits about as well (${span}, which includes 0).`;
  return { n_fares, n_stands, kind, lo: diff ? diff[0] : null, hi: diff ? diff[1] : null, sentence };
}

/** ADR 0014's pairs: waits at the pick judging for his arrival made where judging at now would have made another
 *  (twins count as the same), with his own usual there. diffs are wait - usual. score_waits.in_time_summary. */
export function effectPairs(waits) {
  const scored = scorable(waits), own = ownUsualScores(scored), pairs = [], diffs = [];
  scored.forEach((w, i) => {
    const u = own[i];
    if (u != null && w.shown.now_pick_differs && w.shown.pick_id === w.stand) {
      pairs.push([w.wait_min, -u]);
      diffs.push(w.wait_min - (-u));
    }
  });
  return { pairs, diffs };
}

/** ADR 0014's second kill criterion: the median of (wait - his usual there) with a bootstrap of the median, from 40
 *  pairs. "not_shorter" (the interval at or above 0) is the kind that switches arrival judging off (ADR 0022). */
export function effectVerdict(waits) {
  const { pairs, diffs } = effectPairs(waits), n = pairs.length;
  const ci = n >= EFFECT_MIN_N ? bootstrapInterval(n, (idx) => median(idx.map((i) => diffs[i]))) : null;
  const med = diffs.length ? median(diffs) : null;
  const kind = effectKind(n, ci);
  const span = ci ? `median ${pyFixed(med, 1)} min against your usual; 90%: ${pyFixed(ci[0], 1)} to ${pyFixed(ci[1], 1)}` : '';
  const sentence = kind === 'too_few'
    ? `Too few to say yet: ${n} waits at picks judging at now wouldn't have made, with your usual there (a verdict needs ${EFFECT_MIN_N}).`
    : kind === 'shorter' ? `Shorter than your usual: keep judging for the arrival (${span}).`
      : kind === 'not_shorter' ? `Not shorter than your usual: set params.rank.arrival to false (${span}).`
        : `Can't tell yet: keep collecting (${span}, which includes 0).`;
  return { n, median: med, lo: ci ? ci[0] : null, hi: ci ? ci[1] : null, kind, sentence };
}
