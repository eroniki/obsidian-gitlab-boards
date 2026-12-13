import type { Board, BoardList, BoardParent, BoardSummary, Issue, IssueRef, Label, ListType, Relations } from "../model";
import type { RawBoard, RawBoardSummary, RawIssue, RawIssueConnection, RawList } from "./raw";

const LIST_TYPES: ListType[] = ["backlog", "closed", "label", "assignee", "milestone", "iteration", "status"];

function listType(raw: string | null | undefined): ListType {
  return LIST_TYPES.find((t) => t === raw) ?? "unknown";
}

const present = <T>(v: T | null | undefined): v is T => v !== null && v !== undefined;

/**
 * The project of an issue: the part of its full reference before "#" (acme/web#12), or, failing
 * that, the path of its web URL before "/-/" (https://host/acme/web/-/issues/12).
 */
export function projectPathOf(reference: string | null | undefined, webUrl: string | null | undefined): string {
  const hash = reference?.lastIndexOf("#") ?? -1;
  if (reference && hash > 0) return reference.slice(0, hash);
  const m = /^https?:\/\/[^/]+\/(.+?)\/-\//.exec(webUrl ?? "");
  return m ? m[1] : "";
}

const ref = (v: { id?: string | null; title?: string | null } | null | undefined) =>
  v?.id ? { id: v.id, title: v.title ?? "" } : undefined;

export function normalizeIssue(raw: RawIssue): Issue | undefined {
  if (!raw.id || !raw.iid) return undefined;
  const labels: Label[] = (raw.labels?.nodes ?? [])
    .filter(present)
    .filter((l) => !!l.title)
    .map((l) => ({ ...(l.id ? { id: l.id } : {}), title: l.title ?? "", color: l.color ?? undefined, textColor: l.textColor ?? undefined }));
  return {
    id: raw.id,
    iid: raw.iid,
    reference: raw.reference ?? `#${raw.iid}`,
    projectPath: projectPathOf(raw.reference, raw.webUrl),
    title: raw.title ?? "",
    url: raw.webUrl ?? "",
    state: raw.state === "closed" ? "closed" : "opened",
    confidential: raw.confidential === true,
    labels,
    assignees: (raw.assignees?.nodes ?? []).map((a) => a?.username).filter((u): u is string => !!u),
    milestone: raw.milestone?.title ?? undefined,
    milestoneId: raw.milestone?.id ?? undefined,
    dueDate: raw.dueDate ?? undefined,
    weight: typeof raw.weight === "number" ? raw.weight : undefined,
    updatedAt: raw.updatedAt ?? undefined,
    closedAt: raw.closedAt ?? undefined,
    type: raw.type ? raw.type.toLowerCase() : undefined,
  };
}

/** Issues from a page, skipping broken nodes and any id already in `seen` (pages can overlap when cards move). */
export function normalizeIssues(conn: RawIssueConnection | null | undefined, seen = new Set<string>()): Issue[] {
  const out: Issue[] = [];
  for (const raw of conn?.nodes ?? []) {
    const issue = raw ? normalizeIssue(raw) : undefined;
    if (issue && !seen.has(issue.id)) {
      seen.add(issue.id);
      out.push(issue);
    }
  }
  return out;
}

export function nextCursor(conn: RawIssueConnection | null | undefined): string | undefined {
  return conn?.pageInfo?.hasNextPage && conn.pageInfo.endCursor ? conn.pageInfo.endCursor : undefined;
}

export function normalizeList(raw: RawList): BoardList | undefined {
  if (!raw.id) return undefined;
  const type = listType(raw.listType);
  return {
    id: raw.id,
    title: raw.title ?? raw.label?.title ?? (type === "backlog" ? "Open" : type === "closed" ? "Closed" : ""),
    type,
    position: typeof raw.position === "number" ? raw.position : undefined,
    collapsed: raw.collapsed === true,
    color: raw.label?.color ?? raw.status?.color ?? undefined,
    count: typeof raw.issuesCount === "number" ? raw.issuesCount : undefined,
    maxIssueCount: raw.maxIssueCount ? raw.maxIssueCount : undefined,
    ...(raw.label?.id && raw.label.title ? { label: { id: raw.label.id, title: raw.label.title } } : {}),
    ...(raw.assignee?.id && raw.assignee.username ? { assignee: { id: raw.assignee.id, username: raw.assignee.username } } : {}),
    ...(ref(raw.milestone) ? { milestone: ref(raw.milestone) } : {}),
    ...(ref(raw.iteration) ? { iteration: ref(raw.iteration) } : {}),
    issues: normalizeIssues(raw.issues),
    endCursor: nextCursor(raw.issues),
  };
}

/** GitLab's order: Open first, then the other lists by position, Closed last. */
export function sortLists(lists: BoardList[]): BoardList[] {
  const rank = (l: BoardList) => (l.type === "backlog" ? 0 : l.type === "closed" ? 2 : 1);
  return lists
    .map((l, i) => ({ l, i }))
    .sort((a, b) => rank(a.l) - rank(b.l) || (a.l.position ?? Infinity) - (b.l.position ?? Infinity) || a.i - b.i)
    .map(({ l }) => l);
}

export function normalizeBoard(raw: RawBoard, parent: BoardParent): Board | undefined {
  if (!raw.id) return undefined;
  const lists = (raw.lists?.nodes ?? []).filter(present).map(normalizeList).filter(present);
  return { id: raw.id, name: raw.name ?? "Board", url: raw.webUrl ?? "", parent, lists: sortLists(lists) };
}

export function normalizeBoardSummaries(nodes: (RawBoardSummary | null)[] | null | undefined): BoardSummary[] {
  return (nodes ?? [])
    .filter(present)
    .filter((b) => !!b.id)
    .map((b) => ({ id: b.id ?? "", name: b.name ?? "Board", url: b.webUrl ?? "" }));
}

interface RawRef {
  reference?: string | null;
  title?: string | null;
  webUrl?: string | null;
  state?: string | null;
  workItemType?: { name?: string | null } | null;
}

export interface RawWorkItem {
  iid?: string | null;
  widgets?: ({
    parent?: RawRef | null;
    children?: { nodes?: (RawRef | null)[] | null } | null;
    linkedItems?: { nodes?: ({ linkType?: string | null; workItem?: RawRef | null } | null)[] | null } | null;
  } | null)[] | null;
}

function normalizeRef(raw: RawRef | null | undefined): IssueRef | undefined {
  if (!raw?.reference) return undefined;
  return {
    reference: raw.reference,
    title: raw.title ?? raw.reference,
    ...(raw.webUrl ? { url: raw.webUrl } : {}),
    state: raw.state?.toLowerCase() === "closed" ? "closed" : "opened",
    ...(raw.workItemType?.name ? { type: raw.workItemType.name } : {}),
  };
}

/** Relations from a work item's hierarchy and linked-items widgets. */
export function normalizeRelations(raw: RawWorkItem): Relations {
  const out: Relations = { children: [], blockedBy: [], blocking: [], related: [] };
  for (const w of raw.widgets ?? []) {
    if (!w) continue;
    const parent = normalizeRef(w.parent);
    if (parent) out.parent = parent;
    for (const c of w.children?.nodes ?? []) {
      const ref = normalizeRef(c);
      if (ref) out.children.push(ref);
    }
    for (const l of w.linkedItems?.nodes ?? []) {
      const ref = normalizeRef(l?.workItem);
      if (!ref) continue;
      const type = l?.linkType?.toLowerCase();
      if (type === "is_blocked_by" || type === "blocked_by") out.blockedBy.push(ref);
      else if (type === "blocks") out.blocking.push(ref);
      else out.related.push(ref);
    }
  }
  return out;
}
