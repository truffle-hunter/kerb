// ADR 0030: the next-fare advice at a drop-off. One line at most, the first kind that applies: Away, Long run, Last train
// or Stay and work here. Each names only a stand recommend() returns, at next.min_level or above, with one reason and how
// old its source is. Pure: it reads recommend() and longModel() and changes no pick, order, level or reason (ADR 0002).
import { recommend, kernel, twins, reasonText } from './demand.js';
import { longModel } from './longruns.js';
import { VENUE_NAMES } from './tonightwhy.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dMon = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]}`;
const half = (km) => Math.round(km * 2) / 2; // ADR 0029's km to 0.5
const LEVEL = { low: 0, medium: 1, high: 2 };
const LABEL = { away: 'Away', long_run: 'Long run', last_train: 'Last train', stay: 'Stay and work here' };
const nearest = (rs) => rs.reduce((a, b) => (!a || b.km < a.km ? b : a), null);
const strongest = (ts) => ts.reduce((a, b) => (!a || b.value > a.value ? b : a), null);

/** The kinds the fail-safe cap holds back: those with `cap` or more completed spells (ended by a hire) that were offered
 * that kind. C12's verdict replaces this (ADR 0030). */
export function cappedKinds(spells, cap) {
  const n = {};
  for (const s of spells || []) {
    const k = s.ended === 'hired' && s.shown && s.shown.advice && s.shown.advice.kind;
    if (k) n[k] = (n[k] || 0) + 1;
  }
  return new Set(Object.keys(n).filter((k) => n[k] >= cap));
}

/** The advice at a Free, or null: {kind, id, name, km, reason, source}. `opts` are the glance's recommend options;
 * `spells` are this device's spells, for the cap. Throws when a let-out has no event row (main.js catches it). */
export function nextFare(stands, now, ctx, kmById, opts = {}, spells = []) {
  const N = ctx.params.next, R = ctx.params.rank;
  if (!N) return null;
  const off = cappedKinds(spells, N.cap_spells);
  const ok = (r) => LEVEL[r.demand.level] >= LEVEL[N.min_level];
  const rec = (kind, r, reason, source) => ({ kind, id: r.stand.id, name: r.stand.name, km: half(r.km), reason, source });
  const gtfs = /(\d{4}-\d\d-\d\d)/.exec((ctx.meta && ctx.meta.sources && ctx.meta.sources.gtfs) || '');
  const timetable = `NTA timetable${gtfs ? ` of ${dMon(gtfs[1])}` : ''}`;

  const top = recommend(stands, now, ctx, kmById, { ...opts, n: R.n })[0];
  if (!top) return null;
  const all = recommend(stands, now, ctx, kmById, { ...opts, n: 400 });

  // 1. Away: the top pick rides a let-out that ranks it; the pick with the let-out weight at 0 is another place
  const ev = strongest(top.demand.detail.triggers.filter((t) => t.kind === 'event'));
  if (!off.has('away') && ev && !top.eventUnranked) {
    const D = ctx.params.demand;
    const noEvent = { ...ctx, params: { ...ctx.params, demand: { ...D, kind_weight: { ...D.kind_weight, event: 0 } } } };
    const away = recommend(stands, now, noEvent, kmById, { ...opts, n: R.n })[0];
    if (away && away.stand.id !== top.stand.id && !twins(away.stand, top.stand) && ok(away)) {
      const row = ((ctx.events && ctx.events.items) || [])
        .find((e) => Date.parse(e.end) === ev.t.getTime() && ev.label.startsWith(`${e.label} lets out`));
      if (!row) throw new Error(`nextFare: no event row for the let-out "${ev.label}"`);
      const reason = ev.label.replace(row.label, VENUE_NAMES[row.venue] ?? row.label);
      return rec('away', away, reason, `events read ${dMon(row.retrieved ?? ctx.events.updated)}`);
    }
  }

  // 2. Long run: an open Long runs entry (ADR 0017) with a stand near enough, in the card's order
  if (!off.has('long_run')) {
    for (const e of longModel({ ctx, now, permit: !!opts.permit, kmById }).now) {
      const r = nearest(all.filter((x) => e.stands.includes(x.stand.id) && x.km <= N.long_km && ok(x)));
      if (!r) continue;
      const train = e.kind === 'trains' || e.kind === 'dart';
      return rec('long_run', r, e.kind === 'trains' ? `Late InterCity arrivals ${e.when}` : e.name, train ? timetable : "Kerb's reasoning");
    }
  }

  // 3. Last train: a stand near enough whose last DART, train or tram is at full strength now (the kernel's flat window)
  // and carries next.train_share of the stand's demand or more, so the train named is a real part of why it is busy
  if (!off.has('last_train')) {
    const last = (r) => r.demand.detail.triggers.filter((t) => (t.kind === 'last_rail' || t.kind === 'last_luas')
      && kernel(((r.demand.detail.at || now) - t.t) / 60000, ctx.params.demand) === 1 && t.value >= N.train_share * r.demand.score);
    const r = nearest(all.filter((x) => x.km <= N.train_km && ok(x) && last(x).length));
    if (r) return rec('last_train', r, strongest(last(r)).label, timetable);
  }

  // 4. Stay: the pick is across town, and the best stand within stay_km is busy for a reason other than a let-out
  if (!off.has('stay') && top.km > N.stay_km) {
    const local = all.find((r) => r.km <= N.stay_km);
    if (local && ok(local) && !local.demand.detail.triggers.some((t) => t.kind === 'event' && t.label === local.demand.reason)) {
      return rec('stay', local, reasonText(local), "Kerb's reasoning");
    }
  }
  return null;
}

/** The line as he reads it: the kind, the stand, its road km, the reason, the source's age, and "Guess" (never #4). */
export const adviceLine = (a) => `${LABEL[a.kind]}: ${a.name}, ${a.km.toFixed(1)} km · ${a.reason} · ${a.source} · Guess`;
