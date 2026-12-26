// Taxi-aware road distance on the bundled OSM drive graph (spec §7.2, ADR 0003).
import { distM, midpoint } from './geo.js';

const CELL = 0.0025; // degrees (~280 m N-S, ~165 m E-W at Dublin)
const SNAP_MAX_M = 300;
const DETOUR = 1.3;
const key = (lon, lat) => `${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`;

/** {nodes:[lonE5,latE5…], edges:[from,to,len,flags…]} from the packed graph.json (ADR 0041; the layout is in
 * tools/app/bundle_graph.py), which crosses the wire in about half the bytes: the first price waits for it. A plain one, as
 * published before, is taken as it is: the browser may still hold it. */
export function unpackGraph(doc) {
  if (doc.v !== 2) return doc;
  const nodes = [], edges = [];
  for (let i = 0, lon = 0, lat = 0; i < doc.lon.length; i++) nodes.push(lon += doc.lon[i], lat += doc.lat[i]);
  for (let i = 0, a = 0; i < doc.from.length; i++) {
    a += doc.from[i];
    const b = a + doc.to[i], flags = doc.kind[i] >> 1;
    edges.push(a, b, doc.len[i], flags);
    if (doc.kind[i] & 1) edges.push(b, a, doc.len[i], flags);
  }
  return { nodes, edges };
}

/** Build a compressed adjacency graph from graph.json, packed or plain (unpackGraph). */
export function loadGraph(doc) {
  const json = unpackGraph(doc), n = json.nodes.length / 2, m = json.edges.length / 4;
  const lon = new Float64Array(n), lat = new Float64Array(n);
  for (let i = 0; i < n; i++) { lon[i] = json.nodes[2 * i] / 1e5; lat[i] = json.nodes[2 * i + 1] / 1e5; }
  const start = new Int32Array(n + 1);
  for (let e = 0; e < m; e++) start[json.edges[4 * e] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const to = new Int32Array(m), len = new Float32Array(m), fill = start.slice(0, n);
  for (let e = 0; e < m; e++) {
    const f = json.edges[4 * e], slot = fill[f]++;
    to[slot] = json.edges[4 * e + 1];
    len[slot] = json.edges[4 * e + 2];
  }
  const grid = new Map();
  for (let i = 0; i < n; i++) {
    const k = key(lon[i], lat[i]);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(i);
  }
  return { n, lon, lat, start, to, len, grid };
}

/** Nearest graph node within ~2 cells: {node, distM}; node = -1 when none.
 *  With `dist`, only nodes reachable in that shortest-path tree count (skips car-park and service-road islands). */
export function snap(g, p, dist = null) {
  const cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL);
  let best = -1, bd = Infinity;
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (const i of g.grid.get(`${cx + dx},${cy + dy}`) || []) {
        if (dist && !Number.isFinite(dist[i])) continue;
        const d = distM(p, [g.lon[i], g.lat[i]]);
        if (d < bd) { bd = d; best = i; }
      }
    }
  }
  return { node: best, distM: bd };
}

/** The shortest-path tree for a trip or the ranks' km from `p`: grown from the nearest node within 300 m from which most
 * of the map is reached. A one-way dead end can be nearest (the Lansdowne Road ranks' heads reached 4 of 60,171
 * nodes: C13 final review), so the nearest few are tried in turn; with none, the nearest, as snap() gives it. */
export function growFrom(g, p, tries = 8, withPrev = false) {
  const cx = Math.floor(p[0] / CELL), cy = Math.floor(p[1] / CELL), near = [];
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (const i of g.grid.get(`${cx + dx},${cy + dy}`) || []) {
        const d = distM(p, [g.lon[i], g.lat[i]]);
        if (d <= SNAP_MAX_M) near.push({ node: i, distM: d });
      }
    }
  }
  near.sort((a, b) => a.distM - b.distM);
  for (const s of near.slice(0, tries)) {
    const prev = withPrev ? new Int32Array(g.n).fill(-1) : null, dist = dijkstra(g, s.node, prev);
    let reached = 0;
    for (let i = 0; i < g.n; i++) if (dist[i] !== Infinity) reached++;
    if (reached > g.n / 2) return { s, dist, prev };
  }
  const s = snap(g, p), prev = withPrev ? new Int32Array(g.n).fill(-1) : null;
  return { s, dist: dijkstra(g, s.node, prev), prev };
}

/** Single-source shortest paths in metres (binary heap). Infinity where unreachable. With `prev` (an Int32Array of
 * g.n), each reached node's predecessor on its shortest path is written there (K6: the tolls on a trip's route). */
export function dijkstra(g, src, prev = null) {
  const dist = new Float64Array(g.n).fill(Infinity);
  if (src < 0) return dist;
  const heapN = [], heapD = [];
  const push = (v, d) => {
    let i = heapN.length; heapN.push(v); heapD.push(d);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapD[p] <= d) break;
      heapN[i] = heapN[p]; heapD[i] = heapD[p]; i = p;
    }
    heapN[i] = v; heapD[i] = d;
  };
  const pop = () => {
    const v = heapN[0], d = heapD[0], lv = heapN.pop(), ld = heapD.pop();
    if (heapN.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heapN.length) break;
        if (c + 1 < heapN.length && heapD[c + 1] < heapD[c]) c++;
        if (heapD[c] >= ld) break;
        heapN[i] = heapN[c]; heapD[i] = heapD[c]; i = c;
      }
      heapN[i] = lv; heapD[i] = ld;
    }
    return [v, d];
  };
  dist[src] = 0;
  push(src, 0);
  while (heapN.length) {
    const [u, d] = pop();
    if (d > dist[u]) continue;
    for (let e = g.start[u]; e < g.start[u + 1]; e++) {
      const v = g.to[e], nd = d + g.len[e];
      if (nd < dist[v]) { dist[v] = nd; push(v, nd); if (prev) prev[v] = u; }
    }
  }
  return dist;
}

/** Road km from `from` to the middle of a stand's kerb line; straight line x 1.3 (approx) when off-graph. */
export function standKm(g, dist, stand, from, startSnap = snap(g, from)) {
  const target = stand.line ? midpoint(stand.line) : stand.head;
  const t = snap(g, target, dist);
  const ok = startSnap.node >= 0 && startSnap.distM <= SNAP_MAX_M && t.node >= 0 && t.distM <= SNAP_MAX_M
    && Number.isFinite(dist[t.node]);
  if (!ok) return { km: (distM(from, stand.head || target) * DETOUR) / 1000, approx: true };
  return { km: (dist[t.node] + startSnap.distM + t.distM) / 1000, approx: false };
}

/** Road km to each stand, by id, from one start's shortest-path tree ({ s, dist }, from growFrom): the route worker's
 * `distances` (K3: a start whose nearest node is a dead end grows from one that reaches the city, as trips do). */
export function standsKm(g, { s, dist }, from, stands) {
  const kmById = {};
  for (const st of stands) kmById[st.id] = standKm(g, dist, st, from, s);
  return kmById;
}

// Off the road map (Fable's ruling 2 as revised 2026-12-15, ADR 0033). Beyond the map's box the whole trip is a
// straight line at three factors fitted on the sat nav's km from the top of St Stephen's Green rank to 28 stations
// beyond the box and checked on 31 towns it never saw. They hold from there, not from the airport (the sat nav goes
// round the M50 and the estuaries), so they are used only within 2 km of that rank; elsewhere there is no estimate
// and he types the km. Inside the box with no road near, a short rest (1 km or less, on land) is added to the road
// at ADR 0003's 1.3, low 1.15, high 1.6; a longer one is taken as the whole line. (tests/js/trip.test.mjs)
const LINE = { low: 1.075, mid: 1.207, high: 1.419 };
export const OFF_MAP = { line: LINE, from: [-6.260171, 53.339793], radiusM: 2000 }; // stands.json S1#89, the head
const REST = { low: 1.15, mid: DETOUR, high: 1.6 };
const REST_MAX_KM = 1;

function line(from, to, off) {
  if (distM(from, OFF_MAP.from) > OFF_MAP.radiusM) {
    return { roadKm: null, restKm: null, km: null, lowKm: null, highKm: null, approx: true, off };
  }
  const k = distM(from, to) / 1000;
  return { roadKm: 0, restKm: k, km: k * LINE.mid, lowKm: k * LINE.low, highKm: k * LINE.high, approx: true, off };
}

function box(g) {
  if (!g.box) {
    let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
    for (let i = 0; i < g.n; i++) {
      w = Math.min(w, g.lon[i]); e = Math.max(e, g.lon[i]); s = Math.min(s, g.lat[i]); n = Math.max(n, g.lat[i]);
    }
    g.box = { w, s, e, n };
  }
  return g.box;
}

/** Where a trip to `to` leaves the road (K6, ADR 0036): of the reachable nodes within 300 m and within JOIN_SLACK_M of
 * the nearest, the one with the least road plus the straight line at ADR 0003's 1.3. A place among private roads then
 * joins the road that reaches it, not the nearest node by a detour (the 200-trip sweep's Barrington's: 17.4 km where a
 * sat nav drives 14.4), and the line never cuts a corner the road goes round. {node, distM}; node -1 when none. */
const JOIN_SLACK_M = 100;
export function joinAt(g, to, dist) {
  const cx = Math.floor(to[0] / CELL), cy = Math.floor(to[1] / CELL), near = [];
  for (let dx = -2; dx <= 2; dx++) {
    for (let dy = -2; dy <= 2; dy++) {
      for (const i of g.grid.get(`${cx + dx},${cy + dy}`) || []) {
        if (!Number.isFinite(dist[i])) continue;
        const d = distM(to, [g.lon[i], g.lat[i]]);
        if (d <= SNAP_MAX_M) near.push([i, d]);
      }
    }
  }
  if (!near.length) return snap(g, to, dist); // none within 300 m: the nearest reachable, as before
  const d0 = Math.min(...near.map(([, d]) => d));
  let best = -1, bd = Infinity, cost = Infinity;
  for (const [i, d] of near) if (d <= d0 + JOIN_SLACK_M && dist[i] + DETOUR * d < cost) { cost = dist[i] + DETOUR * d; best = i; bd = d; }
  return { node: best, distM: bd };
}

/** Road km for a fare from `from` to `to` (C13, ADR 0033), on the tree `dist` grown from `startSnap`. `node` is the
 *  road node the km are priced to (K6 review: the tolls are those on the way to it); none on a straight line.
 *  On the map: the shortest legal route between the snapped ends (approx false, off null, lowKm = km = highKm).
 *  Otherwise approx, and `off` says why: 'start' (he is off the map) or 'beyond' (the place is outside the map's box):
 *  the whole trip as a straight line; 'noroad' (inside the box, no reachable road within 300 m): road to the best
 *  node plus a short rest, or the whole line when the rest is over 1 km. The whole line is only drawn within 2 km of
 *  the Green rank: anywhere else km, lowKm and highKm are null (no estimate; he types the km). */
export function tripKm(g, dist, from, to, startSnap = snap(g, from)) {
  if (startSnap.node < 0 || startSnap.distM > SNAP_MAX_M) return line(from, to, 'start');
  const b = box(g);
  if (to[0] < b.w || to[0] > b.e || to[1] < b.s || to[1] > b.n) return line(from, to, 'beyond');
  const t = joinAt(g, to, dist);
  if (t.node >= 0 && t.distM <= SNAP_MAX_M) {
    const km = (dist[t.node] + startSnap.distM + t.distM) / 1000;
    return { roadKm: km, restKm: 0, km, lowKm: km, highKm: km, approx: false, off: null, node: t.node };
  }
  // K6 (ADR 0036): the best node among those within the short rest, so a place a road reaches within 1 km is priced
  // even when a node further off is nearer the start by road (the sweep's Carrickmines Golf Course, 332 m from a road)
  let best = -1, cost = Infinity;
  for (let i = 0; i < g.n; i++) {
    if (!Number.isFinite(dist[i])) continue;
    const d = distM([g.lon[i], g.lat[i]], to);
    if (d > REST_MAX_KM * 1000) continue;
    const c = dist[i] + REST.mid * d;
    if (c < cost) { cost = c; best = i; }
  }
  const rest = best < 0 ? Infinity : distM([g.lon[best], g.lat[best]], to) / 1000;
  if (rest > REST_MAX_KM) return line(from, to, 'noroad');
  const road = (dist[best] + startSnap.distM) / 1000;
  return { roadKm: road, restKm: rest, km: road + rest * REST.mid, lowKm: road + rest * REST.low, highKm: road + rest * REST.high,
    approx: true, off: 'noroad', node: best };
}

/** A place known only as a stretch of street (ADR 0033, the design's §5 "the low end is priced to the near end, the
 * high end to the far end"): the trip to its point, with lowKm and highKm stretched to the road km to each of its two
 * ends. The line he reads ("N km by road", "Rough") stays the point's. With no estimate to the point, none at all. */
export function alongKm(g, dist, from, to, ends, startSnap = snap(g, from)) {
  const t = tripKm(g, dist, from, to, startSnap);
  if (!ends || t.km == null) return t;
  const us = ends.map((e) => tripKm(g, dist, from, e, startSnap)).filter((u) => u.km != null);
  return { ...t, lowKm: Math.min(t.lowKm, ...us.map((u) => u.lowKm)), highKm: Math.max(t.highKm, ...us.map((u) => u.highKm)), along: true };
}
