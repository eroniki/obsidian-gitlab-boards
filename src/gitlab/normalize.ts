import type { Board, BoardList, BoardParent, BoardSummary, Issue, Label, ListType } from "../model";
import type { RawBoard, RawBoardSummary, RawIssue, RawIssueConnection, RawList } from "./raw";

const LIST_TYPES: ListType[] = ["backlog", "closed", "label", "assignee", "milestone", "iteration", "status"];

function listType(raw: string | null | undefined): ListType {
  return LIST_TYPES.find((t) => t === raw) ?? "unknown";
}

const present = <T>(v: T | null | undefined): v is T => v !== null && v !== undefined;

export function normalizeIssue(raw: RawIssue): Issue | undefined {
  if (!raw.id || !raw.iid) return undefined;
  const labels: Label[] = (raw.labels?.nodes ?? [])
    .filter(present)
    .filter((l) => !!l.title)
    .map((l) => ({ title: l.title ?? "", color: l.color ?? undefined, textColor: l.textColor ?? undefined }));
  return {
    id: raw.id,
    iid: raw.iid,
    reference: raw.reference ?? `#${raw.iid}`,
    title: raw.title ?? "",
    url: raw.webUrl ?? "",
    state: raw.state === "closed" ? "closed" : "opened",
    confidential: raw.confidential === true,
    labels,
    assignees: (raw.assignees?.nodes ?? []).map((a) => a?.username).filter((u): u is string => !!u),
    milestone: raw.milestone?.title ?? undefined,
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
