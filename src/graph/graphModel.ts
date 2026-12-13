import { issueKey, shortLabel } from "../links/refs";
import type { Board, Issue, IssueRef } from "../model";
import { boardIssues } from "../sync/NoteSync";

export type EdgeKind = "parent" | "blocks" | "related";

export interface GraphNode {
  /** "group/project#12" lowercase (a group-level item such as an epic: "group#3"). */
  id: string;
  title: string;
  /** "web#12". */
  label: string;
  /** The board's issue; missing for items that aren't on the board. */
  issue?: Issue;
  ref?: IssueRef;
  state: "opened" | "closed";
  url?: string;
  type?: string;
}

/** Edges point the way work flows: parent → child, blocker → blocked. Related links have no direction. */
export interface GraphEdge {
  from: string;
  to: string;
  kind: EdgeKind;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphOptions {
  kinds: Set<EdgeKind>;
  /** Show items that aren't on the board (an epic, another project's blocker). */
  outside: boolean;
  /** Hide issues with no edges. */
  connectedOnly: boolean;
}

export const refId = (reference: string): string => reference.toLowerCase();
const issueId = (i: Issue): string => issueKey(i.projectPath, i.iid) ?? i.id;

/** Build the dependency graph for the given (already filtered) issues of a board. */
export function buildGraph(board: Board, issues: Issue[], opts: GraphOptions): Graph {
  const nodes = new Map<string, GraphNode>();
  const onBoard = new Set(boardIssues(board).map(issueId));
  for (const issue of issues) {
    const id = issueId(issue);
    nodes.set(id, { id, title: issue.title, label: shortLabel(id), issue, state: issue.state, url: issue.url || undefined, type: issue.type });
  }

  const edges = new Map<string, GraphEdge>();
  const touch = (ref: IssueRef): string | undefined => {
    const id = refId(ref.reference);
    if (nodes.has(id)) return id;
    // On the board but filtered out: leave it out. Not on the board: show it only if asked.
    if (onBoard.has(id) || !opts.outside) return undefined;
    nodes.set(id, { id, title: ref.title, label: shortLabel(id), ref, state: ref.state, url: ref.url, type: ref.type });
    return id;
  };
  const add = (from: string | undefined, to: string | undefined, kind: EdgeKind) => {
    if (!from || !to || from === to || !opts.kinds.has(kind)) return;
    // Related links are symmetric: keep one edge per pair.
    const [a, b] = kind === "related" && from > to ? [to, from] : [from, to];
    edges.set(`${kind}:${a}>${b}`, { from: a, to: b, kind });
  };

  for (const issue of issues) {
    const r = issue.relations;
    if (!r) continue;
    const self = issueId(issue);
    if (r.parent) add(touch(r.parent), self, "parent");
    for (const c of r.children) add(self, touch(c), "parent");
    for (const b of r.blockedBy) add(touch(b), self, "blocks");
    for (const b of r.blocking) add(self, touch(b), "blocks");
    for (const x of r.related) add(self, touch(x), "related");
  }

  let nodeList = [...nodes.values()];
  const edgeList = [...edges.values()];
  if (opts.connectedOnly) {
    const linked = new Set(edgeList.flatMap((e) => [e.from, e.to]));
    nodeList = nodeList.filter((n) => linked.has(n.id));
  }
  return { nodes: nodeList, edges: edgeList };
}

/** Open issues that wait on at least one open blocker. */
export function blockedNodes(graph: Graph): Set<string> {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Set<string>();
  for (const e of graph.edges) {
    if (e.kind !== "blocks") continue;
    const from = byId.get(e.from);
    const to = byId.get(e.to);
    if (from && to && from.state === "opened" && to.state === "opened") out.add(to.id);
  }
  return out;
}
