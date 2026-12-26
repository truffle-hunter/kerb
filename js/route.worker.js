// Runs routing and the place search off the main thread (spec §7.2; C13, ADR 0033). Messages:
// {type:'load', url, bytes?} then {type:'distances', from, stands}: road km to the stands (bytes: the graph.json the page
// fetched itself, K6 task 5); every fetching message may carry stage: true (a first visit, see stage());
// {type:'places', url}: load the "Where to" index; {type:'search', seq, text, from, recents}: up to five places;
// {type:'trip', seq, from, to}: road km for a fare (route.js tripKm);
// {type:'roads', url}: K6 (ADR 0036): Greater Dublin's roads joined to the core; trips then go on the joined graph
// and name the tolls on their route (fareroute.js). The ranks' km stay on the core.
import { loadGraph, growFrom, standsKm, alongKm } from './engine/route.js';
import { joinRoads, growTrip, roadsTrip } from './engine/fareroute.js';
import { loadPlaces, search } from './engine/places.js';

let graph = null, places = null, tree = null, roads = null, tripTree = null, roadsLoading = false;
let graphHash = Promise.resolve(null); // K6 review: write_sw's hash of the graph.json bytes loaded, for the pack
// K6 task 5 (ADR 0036): on a first visit the files fetched here are kept for the service worker's install, which checks
// them against their published hashes and adopts them, so they cross the wire once in every engine (WebKit's worker
// does not read the page's HTTP cache); its activation deletes this cache
let staged = Promise.resolve();
const stage = (on, url, res) => {
  if (on && self.caches) staged = staged.then(() => caches.open('kerb-staging')).then((c) => c.put(url, res)).catch(() => {});
};
const hashOf = async (bytes) => { // first 16 hex of SHA-256, as tools/app/write_sw.py; null where there is no crypto.subtle
  if (!self.crypto || !self.crypto.subtle) return null;
  return Array.from(new Uint8Array(await self.crypto.subtle.digest('SHA-256', bytes)).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
};
const grow = (from) => { // one shortest-path tree per start; a trip priced again from the same spot reuses it
  const key = `${from[0].toFixed(5)},${from[1].toFixed(5)}`;
  if (!tree || tree.key !== key) tree = { key, ...growFrom(graph, from) };
  return tree;
};
const plain = ({ names, areaWords, unsaid, ...row }) => row; // what the page needs of a row // the index's words stay here

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type === 'load') {
    const bytes = msg.bytes || await (await fetch(msg.url)).arrayBuffer();
    graph = loadGraph(JSON.parse(new TextDecoder().decode(bytes)));
    self.postMessage({ type: 'loaded' });
    graphHash = hashOf(bytes); // after 'loaded': the ranks' km never wait for it
    stage(msg.stage, msg.url, new Response(bytes, { headers: { 'content-type': 'application/json' } }));
  } else if (msg.type === 'distances' && graph) {
    // K3: the same tree a trip from here uses, grown from a node that reaches the city, not a dead end
    self.postMessage({ type: 'distances', from: msg.from, kmById: standsKm(graph, grow(msg.from), msg.from, msg.stands) });
  } else if (msg.type === 'places') {
    try {
      const res = await fetch(msg.url);
      if (!res.ok) throw new Error(`places ${res.status}`);
      stage(msg.stage, msg.url, res.clone());
      places = loadPlaces(await res.json());
    } catch (e) {
      self.postMessage({ type: 'placesFailed', why: String(e) }); // the sheet then says to type the km
      return;
    }
    self.postMessage({ type: 'placesReady', hubs: places.rows.filter((r) => r.kind === 0).map(plain) });
  } else if (msg.type === 'search' && places) {
    const r = search(places, msg.text, msg.from, { recents: msg.recents || [] });
    self.postMessage({ type: 'found', seq: msg.seq, text: msg.text, result: { ...r, rows: r.rows.map(plain) } });
  } else if (msg.type === 'roads' && graph && !roads && !roadsLoading) {
    roadsLoading = true;
    try {
      const r = await fetch(msg.url);
      if (!r.ok) throw new Error(`roads.json ${r.status}`);
      stage(msg.stage, msg.url, r.clone());
      const doc = await r.json(), hash = await graphHash;
      roads = joinRoads(graph, doc, hash);
      await staged; // the page asks for the offline copy on this answer: the copies kept here are in by then
      // trips stay on the core map; a pack for another graph is not asked for again (again: false), a lost one is
      if (!roads) self.postMessage({ type: 'roadsFailed', again: false, why: hash == null ? 'no hash of graph.json here' : 'roads.json was built for another graph.json' });
      else self.postMessage({ type: 'roadsReady' });
    } catch (e) {
      await staged;
      self.postMessage({ type: 'roadsFailed', again: true, why: String(e) });
    } finally {
      roadsLoading = false;
    }
  } else if (msg.type === 'trip' && graph) {
    if (roads) {
      const key = `${msg.from[0].toFixed(5)},${msg.from[1].toFixed(5)}`;
      if (!tripTree || tripTree.key !== key) tripTree = { key, ...growTrip(roads, msg.from) };
      self.postMessage({ type: 'trip', seq: msg.seq, result: roadsTrip(roads, tripTree, msg.from, msg.to, msg.ends || null) });
      return;
    }
    const t = grow(msg.from);
    self.postMessage({ type: 'trip', seq: msg.seq, result: alongKm(graph, t.dist, msg.from, msg.to, msg.ends || null, t.s) });
  }
};
