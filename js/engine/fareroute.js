// K6 (ADR 0036, docs/roadmap-k.md): a "Where to" trip on Greater Dublin's roads. graph.json's core is joined to the
// roads pack (roads.json, tools/fare/bundle_roads.py): the pack's nodes follow the core's, its edges join the core at
// shared nodes. A trip's km are the shortest legal route's on the joined graph (route.js tripKm), and the tolls are
// those on that route. The ranks' km stay on the core graph alone.
import { loadGraph, growFrom, alongKm } from './route.js';

const KEY = 2 ** 20; // an edge's key in the toll map: from * KEY + to (node ids stay under 2^20)

/** The joined graph from the loaded core graph (route.js loadGraph) and the pack's JSON, or null when the pack was
 * built for another core graph: its core.n and core.m must be the core's node and edge counts, and given the core's
 * hash (tools/app/write_sw.py's of graph.json; the worker's), core.hash must be it: a graph of the same size served
 * beside a pack of another bundle is refused (Fable's K6 review). A hash of null (none could be taken) refuses too. */
export function joinRoads(core, roads, hash = undefined) {
  const m = core.start[core.n];
  if (!roads || !roads.core || roads.core.n !== core.n || roads.core.m !== m) return null;
  if (hash !== undefined && roads.core.hash !== hash) return null;
  const nodes = new Array(2 * core.n), edges = new Array(4 * m);
  for (let i = 0; i < core.n; i++) { nodes[2 * i] = Math.round(core.lon[i] * 1e5); nodes[2 * i + 1] = Math.round(core.lat[i] * 1e5); }
  let k = 0;
  for (let u = 0; u < core.n; u++) {
    for (let e = core.start[u]; e < core.start[u + 1]; e++) { edges[k++] = u; edges[k++] = core.to[e]; edges[k++] = core.len[e]; edges[k++] = 0; }
  }
  const g = loadGraph({ nodes: nodes.concat(roads.nodes), edges: edges.concat(roads.edges) });
  g.core = core.n;
  g.tollAt = new Map();
  for (const [id, list] of Object.entries(roads.tolls || {})) {
    for (let i = 0; i < list.length; i += 2) g.tollAt.set(list[i] * KEY + list[i + 1], id);
  }
  return g;
}

/** The shortest-path tree for a trip from `p` on the joined graph, with each node's predecessor (route.js growFrom). */
export const growTrip = (g, p) => growFrom(g, p, 8, true);

/** The tolls on the shortest route from the tree's start to node `end`, each once in the order passed:
 * [{ id, north }], north when it leaves the toll further north than it came in (the Port Tunnel's two ways). */
export function routeTolls(g, tree, end) {
  const seen = new Map(), order = [];
  for (let v = end; v >= 0 && tree.prev[v] >= 0; v = tree.prev[v]) {
    const u = tree.prev[v], id = g.tollAt.get(u * KEY + v);
    if (!id) continue;
    if (!seen.has(id)) { seen.set(id, { out: g.lat[v], in: g.lat[u] }); order.push(id); } else seen.get(id).in = g.lat[u];
  }
  return order.reverse().map((id) => ({ id, north: seen.get(id).out > seen.get(id).in }));
}

/** A trip on the joined graph from the tree (growTrip): alongKm's answer, and the tolls on the route to the node its
 * km are priced to, the place's point's (none on a straight line, for which nothing is known of the way). */
export function roadsTrip(g, tree, from, to, ends = null) {
  const { node, ...r } = alongKm(g, tree.dist, from, to, ends, tree.s);
  if (r.km == null || !(r.roadKm > 0) || !(node >= 0)) return { ...r, tolls: [] };
  return { ...r, tolls: routeTolls(g, tree, node) };
}
