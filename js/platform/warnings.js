// Met Éireann's current warnings (ADR 0038): one public file, open to any site, asked for with nothing about him.
import { parseWarnings } from '../engine/warnings.js';

export const WARNINGS_URL = 'https://www.met.ie/Open_Data/json/warning_ALL.json'; // the one file that carries advisories too

/** {list, fetched}, or null on any failure (the caller keeps the last good one). Never throws. */
export async function fetchWarnings(fetchFn, now, P) {
  try {
    const r = await fetchFn(WARNINGS_URL);
    return r.ok ? { list: parseWarnings(await r.json(), now, P), fetched: now } : null;
  } catch (e) {
    return null;
  }
}
