// Only server-projected relations enter the layout. Distance on screen carries no score.
export type MemoryNode = {
  key: string; text: string; kind: "episode" | "entity"; expired?: boolean;
  evidence?: string; broadcast?: boolean;
};
export type MemoryEdge = {
  from: string; to: string; kind: "entity" | "similarity" | "revision"; score?: number;
};
export type Network = { nodes: MemoryNode[]; edges: MemoryEdge[] };
export const episodeKey = (id: string) => "episode/" + id;
export const entityKey = (id: string) => "entity/" + id;

export type MemoryWave = { wave: string; run?: string };
type Trace = { event_id: string; run_id: string; wave_id: string | null; arena_key: string | null;
  kind: string; details: Record<string, unknown> };
export type Evidence = { evidence: string; broadcast: boolean };

// An SSE wave link may lack a run identity. A partial or ambiguous lookup is not evidence.
// Intersecting with the graph here also keeps pointers from creating phantom nodes.
export function memoryEvidence(events: Trace[], wave: MemoryWave, arena: string, visible: Set<string>, partial = false) {
  const matches = events.filter(event => event.wave_id === wave.wave && event.arena_key === arena &&
    (!wave.run || event.run_id === wave.run));
  const proof = new Map<string, Evidence>();
  if (!wave.wave || (!wave.run && partial) || new Set(matches.map(event => event.run_id)).size !== 1) return proof;
  const planning = matches.filter(e => e.kind === "PlanningMemory");
  for (const [field, label] of [["recalled", "已召回"], ["pointers", "仅指针"], ["compiled", "已编入规划"]]) {
    for (const event of planning) {
      const ids = event.details[field];
      if (!Array.isArray(ids)) continue;
      const broadcast = field === "compiled" && matches.some(b => b.kind === "ConsciousWaveBroadcast" &&
        b.run_id === event.run_id && b.event_id !== event.event_id);
      for (const id of ids) if (typeof id === "string" && visible.has(id) && !proof.get(id)?.broadcast) {
        proof.set(id, { evidence: broadcast ? "已编入规划 · 波次已广播" : label, broadcast });
      }
    }
  }
  return proof;
}

export function visibleNetwork(network: Network, root: string, showSimilar: boolean): Network {
  const keys = new Set(network.nodes.map(n => n.key));
  const edges = network.edges.filter(edge => (showSimilar || edge.kind !== "similarity") &&
    keys.has(edge.from) && keys.has(edge.to) && (!root || edge.from === root || edge.to === root));
  if (!root) return { nodes: network.nodes, edges };
  const adjacent = new Set([root, ...edges.flatMap(edge => [edge.from, edge.to])]);
  return { nodes: network.nodes.filter(n => adjacent.has(n.key)), edges };
}

// One graph page can include 24 × 64 distinct people. Bound the SVG and pairwise layout
// work independently of the records available in the list and in the node inspector.
export function atlasWindow(network: Network, selected: string, limit = 96): Network {
  if (network.nodes.length <= limit) return network;
  const adjacent = new Set(visibleNetwork(network, selected, true).nodes.map(n => n.key));
  const priority = (node: MemoryNode) => node.key === selected ? 0 : node.broadcast ? 1 :
    adjacent.has(node.key) ? 2 : node.kind === "episode" ? 3 : 4;
  const nodes = [...network.nodes].sort((a, b) => priority(a) - priority(b)).slice(0, limit);
  return visibleNetwork({ nodes, edges: network.edges }, "", true);
}

type Point = { x: number; y: number };
function unit(value: number) { return Math.max(-1, Math.min(value, 1)); }

// A bounded, deterministic force layout. Relax once per result, never during pan or hover.
export function layoutNetwork(network: Network, width: number, height: number) {
  const { nodes, edges } = network;
  const center = { x: width / 2, y: height / 2 };
  const anchors = nodes.filter(node => node.kind === "entity");
  const position = new Map<string, Point>();
  const group = new Map<string, string>();
  const size = Math.min(width, height);
  const compact = width < 480;
  const gap = Math.max(44, Math.min(128, Math.sqrt(width * height / Math.max(1, nodes.length)) * .5));
  const padding = Math.min(compact ? 44 : 66, width / 4, height / 4);
  const inset = (value: number, limit: number) => Math.max(padding, Math.min(limit - padding, value));
  const locate = (x: number, y: number) => ({ x: inset(x, width), y: inset(y, height) });
  for (const edge of edges) if (edge.kind === "entity" && !group.has(edge.from)) group.set(edge.from, edge.to);
  anchors.forEach((node, index) => {
    const angle = index * 2 * Math.PI / anchors.length + (compact ? -1.2 : -.32);
    position.set(node.key, anchors.length === 1 ? center :
      locate(center.x + width * .23 * Math.cos(angle), center.y + height * .25 * Math.sin(angle)));
  });
  const buckets = new Map<string, string[]>();
  for (const node of nodes) if (!position.has(node.key)) {
    const key = group.get(node.key) ?? "";
    const members = buckets.get(key) ?? [];
    members.push(node.key);
    buckets.set(key, members);
  }
  for (const [key, members] of buckets) {
    const base = position.get(key) ?? center;
    const offset = (base.y <= center.y ? 1 : -1) * (compact ? .36 : 1.28);
    members.forEach((id, index) => {
      const angle = index * 2 * Math.PI / members.length + offset;
      const r = members.length === 1 && !key && !anchors.length ? 0 : size * .3;
      position.set(id, locate(base.x + r * Math.cos(angle), base.y + r * Math.sin(angle)));
    });
  }
  const points = [...position.values()];
  const ideal = Math.max(66, Math.min(size * .37, gap * 1.5));
  const springs = edges.flatMap(e => {
    const a = position.get(e.from), b = position.get(e.to);
    return a && b ? [{ a, b, weight: e.kind === "similarity" ? .018 : .056 }] : [];
  });
  for (let pass = 0; pass < 70; pass++) {
    const cooling = 1 - pass / 85;
    for (const { a, b, weight } of springs) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const distance = Math.max(.1, Math.hypot(dx, dy));
      const strain = (distance - ideal) / distance * weight * cooling;
      a.x += dx * strain;
      a.y += dy * strain;
      b.x -= dx * strain;
      b.y -= dy * strain;
    }
    for (const [i, a] of points.entries()) {
      for (let j = i + 1; j < points.length; j++) {
        const b = points[j];
        const dx = a.x - b.x || .01 * (i + 1), dy = a.y - b.y || -.01 * (j + 1);
        const distance = Math.hypot(dx / 1.27, dy);
        if (distance > gap * 1.6) continue;
        const repulse = Math.min(8, Math.max(0, gap - distance) * .14 + 100 / (distance + 5)) * cooling;
        const x = unit(dx / distance) * repulse, y = unit(dy / distance) * repulse;
        a.x += x; a.y += y; b.x -= x; b.y -= y;
      }
      a.x = inset(a.x, width);
      a.y = inset(a.y, height);
    }
  }
  return position;
}
