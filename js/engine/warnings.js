// Met Éireann's weather warnings for Dublin (ADR 0038). Its licence asks anyone who shows its forecast to show its current
// warnings too: up to date, expired ones gone, and issue, onset, expiry, area, description, severity, certainty, event and
// headline unchanged. Pure: main.js fetches and keeps them, the sheet and the glance draw them.
import { dublinParts, hhmm } from './time.js';

const HOUR = 3600000;
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LEVEL = { yellow: 1, orange: 2, red: 3 };
const ENTITY = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

const date = (x) => { const d = new Date(x ?? NaN); return Number.isNaN(d.getTime()) ? null : d; };
const day = (d) => { const p = dublinParts(d); return `${WD[p.weekday]} ${p.day} ${MONTHS[p.month - 1]} ${hhmm(d)}`; };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const byUrgency = (a, b) => (LEVEL[b.level.toLowerCase()] || 0) - (LEVEL[a.level.toLowerCase()] || 0) || (a.onset || 0) - (b.onset || 0);

/** Its description (HTML) as lines of plain text: one a paragraph, list item or break. Each entity is read once. */
function plain(html) {
  return String(html ?? '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').replace(/<\/?(p|li|ul|ol|div|br)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] !== '#' ? ENTITY[e.toLowerCase()] ?? m
      : String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1))))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

/** Dublin's rows of warning_ALL.json, most urgent first. Throws unless given a list, and on a row that does not say where
 * it is for, or is Dublin's with no headline or readable expiry: to skip it would say Dublin has no warning. */
export function parseWarnings(json, now, P) {
  if (!Array.isArray(json)) throw new Error('warnings: expected a list');
  if (json.some((r) => !r || !Array.isArray(r.regions))) throw new Error('warnings: a row without its list of regions');
  const rows = json.filter((r) => r.regions.includes(P.region));
  if (rows.some((r) => !r.headline || !date(r.expiry))) throw new Error(`warnings: a row for ${P.region} without a headline or a readable expiry`);
  return activeWarnings(rows
    .map((r) => ({ id: r.id, status: String(r.status || ''), level: String(r.level || ''), type: String(r.type || ''), severity: String(r.severity || ''),
      certainty: String(r.certainty || ''), headline: String(r.headline), onset: date(r.onset), expiry: date(r.expiry), issued: date(r.issued),
      lines: plain(r.description) })), now).sort(byUrgency);
}

/** Its status is Warning or Advisory; any other word is taken as a warning, so none is missed. */
const isAdvisory = (w) => w.status.toLowerCase() === 'advisory';

export const activeWarnings = (list, now) => list.filter((w) => w.expiry > now);

/** The one the glance names: a warning (never an advisory) at a level it shows, in force or starting within
 * glance_ahead_h; the most urgent first. */
export function glanceWarning(list, now, P) {
  return activeWarnings(list, now).find((w) => !isAdvisory(w) && P.glance_levels.includes(w.level.toLowerCase())
    && (!w.onset || w.onset - now <= P.glance_ahead_h * HOUR)) || null;
}

/** What the Tonight sheet shows of `store` ({list, fetched}, or null before the first good fetch): a line when there is
 * no warning or the check is old, and every current warning and advisory in full. */
export function warningsModel(store, now, P) {
  if (!store) return { line: 'Weather warnings not checked yet.', items: [] };
  const list = activeWarnings(store.list, now), f = store.fetched;
  const since = dublinParts(f).date === dublinParts(now).date ? hhmm(f) : day(f);
  const line = now - f > P.stale_h * HOUR ? `Weather warnings not checked since ${since}.`
    : list.some((w) => !isAdvisory(w)) ? null : `No Met Éireann warning for Dublin (checked ${since}).`;
  return { line, items: list.map((w) => ({ status: isAdvisory(w) ? 'Advisory' : 'Warning', head: `Met Éireann ${isAdvisory(w) ? 'advisory' : 'warning'}`, headline: w.headline,
    when: `${w.onset ? `${day(w.onset)} to ` : 'Until '}${day(w.expiry)}${w.issued ? ` · issued ${day(w.issued)}` : ''}`,
    facts: [cap(w.type), cap(w.level), w.severity, w.certainty].filter(Boolean).join(' · '), lines: w.lines })) };
}

/** The store as plain JSON for settings, and back; anything unreadable unpacks to null. */
export const packWarnings = (s) => ({ list: s.list.map((w) => ({ ...w })), fetched: s.fetched.toISOString() });
export function unpackWarnings(o) {
  if (!o || !Array.isArray(o.list) || !date(o.fetched)) return null;
  const list = o.list.map((w) => (w && w.headline && Array.isArray(w.lines) && date(w.expiry)
    ? { ...w, onset: date(w.onset), expiry: date(w.expiry), issued: date(w.issued) } : null));
  return list.some((w) => !w) ? null : { list, fetched: date(o.fetched) };
}
