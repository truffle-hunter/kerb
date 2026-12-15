// Runs routing and the place search off the main thread (spec §7.2; C13, ADR 0033). Messages:
// {type:'load', url} then {type:'distances', from, stands}: road km to the stands;
// {type:'places', url}: load the "Where to" index; {type:'search', seq, text, from, recents}: up to five places;
// {type:'trip', seq, from, to}: road km for a fare (route.js tripKm).
import { loadGraph, snap, dijkstra, growFrom, standKm, alongKm } from './engine/route.js';
import { loadPlaces, search } from './engine/places.js';

let graph = null, places = null, tree = null;
const grow = (from) => { // one shortest-path tree per start; a trip priced again from the same spot reuses it
  const key = `${from[0].toFixed(5)},${from[1].toFixed(5)}`;
  if (!tree || tree.key !== key) tree = { key, ...growFrom(graph, from) };
  return tree;
};
const plain = ({ names, areaWords, unsaid, ...row }) => row; // what the page needs of a row // the index's words stay here

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'load') {
    graph = loadGraph(await (await fetch(msg.url)).json());
    self.postMessage({ type: 'loaded' });
  } else if (msg.type === 'distances' && graph) {
    const s = snap(graph, msg.from); // the ranks' km keep the nearest node, dead end or not: see docs/backlog.md (C13 review)
    const dist = dijkstra(graph, s.node);
    const kmById = {};
    for (const st of msg.stands) kmById[st.id] = standKm(graph, dist, st, msg.from, s);
    self.postMessage({ type: 'distances', from: msg.from, kmById });
  } else if (msg.type === 'places') {
    try {
      const res = await fetch(msg.url);
      if (!res.ok) throw new Error(`places ${res.status}`);
      places = loadPlaces(await res.json());
    } catch (e) {
      self.postMessage({ type: 'placesFailed', why: String(e) }); // the sheet then says to type the km
      return;
    }
    self.postMessage({ type: 'placesReady', hubs: places.rows.filter((r) => r.kind === 0).map(plain) });
  } else if (msg.type === 'search' && places) {
    const r = search(places, msg.text, msg.from, { recents: msg.recents || [] });
    self.postMessage({ type: 'found', seq: msg.seq, text: msg.text, result: { ...r, rows: r.rows.map(plain) } });
  } else if (msg.type === 'trip' && graph) {
    const t = grow(msg.from);
    self.postMessage({ type: 'trip', seq: msg.seq, result: alongKm(graph, t.dist, msg.from, msg.to, msg.ends || null, t.s) });
  }
};
