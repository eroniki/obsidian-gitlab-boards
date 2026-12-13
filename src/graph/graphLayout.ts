import type { GraphEdge } from "./graphModel";

export interface LayoutOptions {
  nodeWidth: number;
  nodeHeight: number;
  /** Horizontal gap between columns (layers). */
  gapX: number;
  /** Vertical gap between nodes in a column. */
  gapY: number;
  /** Gap between separate clusters. */
  gapCluster: number;
}

export const DEFAULT_LAYOUT: LayoutOptions = { nodeWidth: 220, nodeHeight: 52, gapX: 70, gapY: 16, gapCluster: 40 };

export interface Layout {
  pos: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
}

/**
 * Left-to-right layered layout (a small Sugiyama): work flows from left to right, so blockers
 * and parents sit left of what they block or contain. Each connected cluster is laid out on its
 * own and clusters are stacked; loose items go in a grid at the bottom.
 */
export function layoutGraph(ids: string[], edges: GraphEdge[], o: LayoutOptions = DEFAULT_LAYOUT): Layout {
  const pos = new Map<string, { x: number; y: number }>();
  const known = new Set(ids);
  const es = edges.filter((e) => known.has(e.from) && known.has(e.to) && e.from !== e.to);

  const adj = new Map<string, Set<string>>();
  for (const id of ids) adj.set(id, new Set());
  for (const e of es) {
    adj.get(e.from)!.add(e.to);
    adj.get(e.to)!.add(e.from);
  }

  // Connected clusters, biggest first; single loose nodes are gathered separately.
  const seen = new Set<string>();
  const clusters: string[][] = [];
  const loose: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const comp: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const v = stack.pop()!;
      comp.push(v);
      for (const w of adj.get(v)!) {
        if (!seen.has(w)) {
          seen.add(w);
          stack.push(w);
        }
      }
    }
    if (comp.length === 1) loose.push(id);
    else clusters.push(comp);
  }
  const order = new Map(ids.map((id, i) => [id, i]));
  clusters.sort((a, b) => b.length - a.length || order.get(a[0])! - order.get(b[0])!);

  let top = 0;
  let width = 0;
  for (const comp of clusters) {
    const set = new Set(comp);
    const local = es.filter((e) => set.has(e.from));
    const { layers, height } = layoutCluster(
      comp.sort((a, b) => order.get(a)! - order.get(b)!),
      local,
    );
    for (const [li, layer] of layers.entries()) {
      const colHeight = layer.length * (o.nodeHeight + o.gapY) - o.gapY;
      const maxHeight = height * (o.nodeHeight + o.gapY) - o.gapY;
      const offset = (maxHeight - colHeight) / 2;
      for (const [k, id] of layer.entries()) {
        pos.set(id, { x: li * (o.nodeWidth + o.gapX), y: top + offset + k * (o.nodeHeight + o.gapY) });
      }
    }
    width = Math.max(width, layers.length * (o.nodeWidth + o.gapX) - o.gapX);
    top += height * (o.nodeHeight + o.gapY) - o.gapY + o.gapCluster;
  }

  if (loose.length) {
    const perRow = Math.max(1, Math.min(loose.length, Math.max(4, Math.floor((width + o.gapX) / (o.nodeWidth + o.gapX)))));
    loose.forEach((id, i) => {
      pos.set(id, { x: (i % perRow) * (o.nodeWidth + o.gapX), y: top + Math.floor(i / perRow) * (o.nodeHeight + o.gapY) });
    });
    width = Math.max(width, perRow * (o.nodeWidth + o.gapX) - o.gapX);
    top += Math.ceil(loose.length / perRow) * (o.nodeHeight + o.gapY) - o.gapY;
  } else if (clusters.length) {
    top -= o.gapCluster;
  }
  return { pos, width: Math.max(width, 0), height: Math.max(top, 0) };
}

/** Layers (columns) for one connected cluster, ordered to reduce crossings. */
export function layoutCluster(ids: string[], edges: GraphEdge[]): { layers: string[][]; height: number } {
  const out = new Map<string, string[]>();
  const into = new Map<string, string[]>();
  for (const id of ids) {
    out.set(id, []);
    into.set(id, []);
  }

  // Break cycles: ignore edges that point back to a node still on the DFS stack.
  const state = new Map<string, 1 | 2>();
  const forward: GraphEdge[] = [];
  const next = new Map<string, GraphEdge[]>();
  for (const e of edges) (next.get(e.from) ?? next.set(e.from, []).get(e.from)!).push(e);
  const visit = (root: string) => {
    const stack: { id: string; i: number }[] = [{ id: root, i: 0 }];
    state.set(root, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const list = next.get(top.id) ?? [];
      if (top.i >= list.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const e = list[top.i++];
      const s = state.get(e.to);
      if (s === 1) continue; // back edge
      forward.push(e);
      if (!s) {
        state.set(e.to, 1);
        stack.push({ id: e.to, i: 0 });
      }
    }
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  for (const e of forward) {
    out.get(e.from)!.push(e.to);
    into.get(e.to)!.push(e.from);
  }

  // Longest path from the sources gives each node its column.
  const layer = new Map<string, number>();
  const indeg = new Map(ids.map((id) => [id, into.get(id)!.length]));
  const queue = ids.filter((id) => indeg.get(id) === 0);
  for (const id of queue) layer.set(id, 0);
  for (let qi = 0; qi < queue.length; qi++) {
    const v = queue[qi];
    for (const w of out.get(v)!) {
      layer.set(w, Math.max(layer.get(w) ?? 0, layer.get(v)! + 1));
      indeg.set(w, indeg.get(w)! - 1);
      if (indeg.get(w) === 0) queue.push(w);
    }
  }
  // Pull sources right, next to what they feed, so short chains don't all start at column 0.
  for (let qi = queue.length - 1; qi >= 0; qi--) {
    const v = queue[qi];
    const succ = out.get(v)!;
    if (into.get(v)!.length === 0 && succ.length) layer.set(v, Math.min(...succ.map((w) => layer.get(w)!)) - 1);
  }

  const count = Math.max(0, ...layer.values()) + 1;
  const layers: string[][] = Array.from({ length: count }, () => []);
  for (const id of ids) layers[layer.get(id) ?? 0].push(id);

  // Barycenter sweeps: place each node near the average position of its neighbours.
  const posIn = new Map<string, number>();
  const index = () => layers.forEach((l) => l.forEach((id, i) => posIn.set(id, i)));
  index();
  const sortBy = (l: string[], nbrs: (id: string) => string[]) => {
    const key = new Map(
      l.map((id, i) => {
        const n = nbrs(id);
        return [id, n.length ? n.reduce((s, x) => s + posIn.get(x)!, 0) / n.length : i];
      }),
    );
    l.sort((a, b) => key.get(a)! - key.get(b)!);
    l.forEach((id, i) => posIn.set(id, i));
  };
  for (let sweep = 0; sweep < 4; sweep++) {
    for (let i = 1; i < layers.length; i++) sortBy(layers[i], (id) => into.get(id)!);
    for (let i = layers.length - 2; i >= 0; i--) sortBy(layers[i], (id) => out.get(id)!);
  }
  return { layers, height: Math.max(...layers.map((l) => l.length)) };
}
