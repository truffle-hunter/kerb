// "Where to": the on-phone place search behind the Fare field (C13, ADR 0033; design §5). Pure: no DOM, no storage.
// The index is app/data/places.json (tools/fare/bundle_places.py). Offline, instant, private, no key.
import { distM } from './geo.js';

const ABBR = {
  rd: 'road', ave: 'avenue', av: 'avenue', pk: 'park', tce: 'terrace', terr: 'terrace', sq: 'square', cres: 'crescent',
  ct: 'court', dr: 'drive', gdns: 'gardens', gdn: 'garden', grn: 'green', pl: 'place', upr: 'upper', up: 'upper',
  lwr: 'lower', lr: 'lower', nth: 'north', sth: 'south', hosp: 'hospital', stn: 'station', mt: 'mount', cl: 'close',
  sc: 'shopping', ctr: 'centre', center: 'centre', univ: 'university', uni: 'university', apts: 'apartments',
};
const DROP = new Set(['the', 'of', 'and', 'co', 'county', 'ireland']);
const NUMBER = /^\d{1,4}[a-z]?$/;
const DISTRICT = /^d\d{1,2}w?$/; // "Dublin 4", "D04" and "d4", as words() reads them
// a station's kind as people type it: "connolly train station" (C13 final review); an area's: "howth village", "naas
// town centre" (K7 round 1, Fable's ruling)
const KIND_SAID = { Station: ['train', 'rail', 'railway'], Area: ['town', 'village', 'centre', 'city', 'suburb'] };
const EIRCODE = /^([ac-fhknprtv-y]\d{2}|d6w) ?([0-9ac-fhknprtv-y]{4})$/;
export const KIND = { hub: 0, area: 1, station: 2, place: 3, street: 4 };
const SAME_STREET_M = 1000;
// A street's (or a station's) last type word, the Upper/Lower/North/South after it and a leading Saint need not be typed:
// "Grafton" is Grafton Street, "Baggot" is Baggot Street Upper or Lower, "Stephens Green" St. Stephen's Green. Such a
// name counts as typed whole (ADR 0033). Only the last: the "Park" of Beau Park Square is part of its name.
const TYPE = new Set(['street', 'road', 'avenue', 'lane', 'terrace', 'square', 'place', 'quay', 'row', 'parade', 'way',
  'drive', 'crescent', 'court', 'close', 'grove', 'gardens', 'park', 'hill', 'walk', 'green', 'mews', 'station']);
const AFTER = new Set(['upper', 'lower', 'north', 'south', 'east', 'west']);
function unsaidAt(w) {
  const skip = new Set();
  let end = w.length - 1;
  while (end > 0 && AFTER.has(w[end])) skip.add(end--);
  if (end > 0 && TYPE.has(w[end])) skip.add(end);
  if (w.length > 1 && w[0] === 'saint') skip.add(0);
  return skip;
}

/** Words, as the index and the query both see them: lower case, no accents, "the" dropped, abbreviations spelt out
 * ("st" is saint before a name and street after one), "Dublin 4", "D4" and "D04" one word ("d4"). */
export function words(text) {
  let t = String(text || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  t = t.replace(/&/g, ' and ').replace(/['’`]s\b/g, '').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const raw = t ? t.split(' ') : [];
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    let w = raw[i];
    if (w === 'dublin' && /^\d{1,2}w?$/.test(raw[i + 1] || '')) { out.push(`d${raw[i + 1].replace(/^0+/, '')}`); i++; continue; }
    if (/^d0?\d{1,2}w?$/.test(w)) { out.push(`d${w.slice(1).replace(/^0+/, '')}`); continue; }
    if (w === 'o' && i + 1 < raw.length) w = `o${raw[++i]}`; // "o connell" is O'Connell
    else if (w === 'st') { // Saint before a name ("st james"), Street after one ("baggot st lower", "capel st d1")
      const prev = out[out.length - 1];
      w = i + 1 < raw.length && (!prev || NUMBER.test(prev) || AFTER.has(prev) || DISTRICT.test(prev)) ? 'saint' : 'street';
    } else if (ABBR[w]) w = ABBR[w];
    if (!DROP.has(w)) out.push(w);
  }
  return out;
}

/** The index: each entry with its words, its aliases' words and its area's words. */
export function loadPlaces(json) {
  const rows = json.e.map((r) => ({
    kind: r[0], name: r[1], label: r[2], area: r[3], lon: r[4] / 1e5, lat: r[5] / 1e5, weight: r[6], spanM: r[8] || 0,
    ends: r[9] ? [[r[9][0] / 1e5, r[9][1] / 1e5], [r[9][2] / 1e5, r[9][3] / 1e5]] : null, // a long stretch's two far ends
    names: [words(r[1]), ...String(r[7] || '').split(' · ').filter(Boolean).map(words)].filter((w) => w.length),
    areaWords: words(r[3]),
    kindWords: [...words(r[2]), ...(KIND_SAID[r[2]] || [])], // "marker hotel": the kind may be typed, never alone
  }));
  for (const row of rows) row.unsaid = row.kind === KIND.street || row.kind === KIND.station ? row.names.map(unsaidAt) : null;
  return { rows, eir: json.eir || {}, version: json.version };
}

function edits(a, b, max) { // edits apart, a swapped pair counting as one ("heustno"), giving up past max
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let older = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (older && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], older[j - 2] + 1);
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    older = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** How well one typed word matches one indexed word: 3 exact, 2 the start of it (the word he is still typing),
 * 1 one slip away (two for long words), 0 no match. */
function wordMatch(q, w, last) {
  if (q === w || q === `${w}s` || w === `${q}s`) return 3; // "stephens" is Stephen's: nobody types the apostrophe
  if (last && w.startsWith(q)) return 2;
  if (q.length >= 4 && w.startsWith(q)) return 1.5; // an earlier word cut short: "blanch sc", "harc st" (ADR 0033 round 2)
  if (q.length >= 4 && q[0] === w[0] && edits(q, w, q.length >= 9 ? 2 : 1) <= (q.length >= 9 ? 2 : 1)) return 1;
  return 0;
}

/** Every typed word must match a word of the name (or an alias), or of its area; at least one must be the name's.
 * Returns {score, whole} or null: whole means the typed words cover the whole name. */
function matchEntry(qs, row) {
  let best = null;
  for (let n = 0; n < row.names.length; n++) {
    const nameWords = row.names[n], unsaid = row.unsaid ? row.unsaid[n] : null; // "Grafton Place" the offices: all said
    let score = 0, inName = 0;
    const used = new Set();
    let ok = true;
    for (let i = 0; i < qs.length; i++) {
      const last = i === qs.length - 1;
      let m = 0, at = -1;
      for (let j = 0; j < nameWords.length; j++) {
        if (used.has(j)) continue;
        const s = wordMatch(qs[i], nameWords[j], last);
        if (s > m) { m = s; at = j; }
      }
      if (m) { used.add(at); inName++; score += m; continue; }
      const a = Math.max(0, ...row.areaWords.map((w) => wordMatch(qs[i], w, last)));
      // a number no name has is the house number ("12 Pembroke Road"); "dublin" or a district the area does not name
      // is how an address ends, not a word of the place ("pembroke rd dublin 4")
      if (!a && (NUMBER.test(qs[i]) || DISTRICT.test(qs[i]) || qs[i] === 'dublin')) continue;
      if (!a) {
        if (row.kindWords.some((w) => wordMatch(qs[i], w, last) >= 2)) { score += 1; continue; } // its kind: a little
        ok = false;
        break;
      }
      score += a - 0.5; // the area helps, a little less than the name
    }
    if (!ok || !inName) continue;
    const whole = nameWords.every((w, j) => used.has(j) || (unsaid && unsaid.has(j)));
    const s = score / qs.length + (whole ? 1 : 0);
    if (!best || s > best.score) best = { score: s, whole };
  }
  return best;
}

/** What he typed, read: km (a number alone), an Eircode, or words, with a house number kept apart. */
export function readQuery(text) {
  const t = String(text || '').trim();
  if (/^\d{1,3}([.,]\d{1,2})?$/.test(t)) return { mode: 'km', km: t.replace(',', '.') };
  const e = t.toLowerCase().replace(/\s+/g, ' ').match(EIRCODE);
  return e ? { mode: 'eircode', code: (e[1] + e[2]).toUpperCase(), ...wordsOf(t) } : { mode: 'words', ...wordsOf(t) };
}

/** The words of what he typed, with a house number at either end kept apart. An Eircode's text is read as words too:
 * "d24 park" looks like one and is a search (C13 final review). */
function wordsOf(t) {
  const all = words(t);
  let qs = all, number = null;
  const n = all.findIndex((w) => NUMBER.test(w));
  if (n >= 0 && all.length > 1 && (n === 0 || n === all.length - 1)) { number = all[n]; qs = all.filter((_, i) => i !== n); }
  return { words: qs, all, number, letters: t.replace(/\s/g, '').length };
}

/** Up to `limit` rows for what he typed, best first: how well it matched, then his recents, then kind (hub, area,
 * station, place, street), then importance, then distance from `from` (design §5). Results start at the second letter. */
export function search(index, text, from, { limit = 5, recents = [], words: asWords = false } = {}) {
  const q = readQuery(text);
  if (q.mode === 'km') return { ...q, rows: [] };
  if (q.mode === 'eircode' && !asWords) {
    const p = index.eir[q.code];
    if (p) return { ...q, rows: [{ kind: KIND.place, name: `${q.code.slice(0, 3)} ${q.code.slice(3)}`, label: 'Eircode', area: '',
      lon: p[0] / 1e5, lat: p[1] / 1e5, spanM: 0, km: from ? distM(from, [p[0] / 1e5, p[1] / 1e5]) / 1000 : null }] };
    const asWords = search(index, text, from, { limit, recents, words: true });
    return asWords.rows.length ? { ...asWords, mode: 'eircode' }
      : { ...q, rows: [], note: "Kerb doesn't have that Eircode. Type the street or the place." };
  }
  if (q.letters < 2 || !q.words.length) return { ...q, rows: [] };
  const mine = new Map(recents.map((r, i) => [`${r.name}|${r.lon.toFixed(4)}|${r.lat.toFixed(4)}`, i]));
  const found = [];
  for (const row of index.rows) {
    const m = matchEntry(q.all, row);
    if (!m) continue;
    const km = from ? distM(from, [row.lon, row.lat]) / 1000 : 0;
    const rec = mine.get(`${row.name}|${row.lon.toFixed(4)}|${row.lat.toFixed(4)}`);
    found.push({ row, m, km, rec: rec == null ? Infinity : rec });
  }
  // one name ranks by its most important stretch, and the stretches of one name by distance: road class says which of
  // "Pembroke Road" and "Pembroke Lane" is likelier, not which of six Main Streets he means
  const nameWeight = new Map();
  for (const f of found) nameWeight.set(f.row.name, Math.max(nameWeight.get(f.row.name) ?? -Infinity, f.row.weight));
  found.sort((a, b) => (b.m.score - a.m.score) || (a.rec - b.rec) || (a.row.kind - b.row.kind)
    || (nameWeight.get(b.row.name) - nameWeight.get(a.row.name)) || a.row.name.localeCompare(b.row.name) || (a.km - b.km));
  const rows = [], seen = new Map();
  for (const f of found) {
    // one name in one area is one row: a street broken by a roundabout is one street; estates that reuse a name
    // ("The Mews", a mile apart) show again, with their own km
    const k = `${f.row.kind}|${f.row.name}|${f.row.area}`, shown = seen.get(k) || []; // a stop never hides its street
    if (shown.some((r) => f.row.kind !== KIND.street || distM([r.lon, r.lat], [f.row.lon, f.row.lat]) <= SAME_STREET_M)) continue;
    seen.set(k, [...shown, f.row]);
    rows.push({ ...f.row, km: from ? f.km : null });
    if (rows.length >= limit) break;
  }
  return { ...q, rows };
}
