import { gidNumber } from "../gitlab/host";
import type { Board, BoardList, Issue } from "../model";

/** Lists a card can be dropped on. GitLab can't move cards into a status list or an unknown list from here. */
export function canDropOn(list: BoardList): boolean {
  return list.type !== "unknown" && list.type !== "status";
}

/** Lists that can take a new issue: everything but Closed, status and unknown lists. */
export function canCreateIn(list: BoardList): boolean {
  return canDropOn(list) && list.type !== "closed";
}

/** A deep copy of an issue, for undo. */
export function cloneIssue(issue: Issue): Issue {
  return { ...issue, labels: issue.labels.map((l) => ({ ...l })), assignees: [...issue.assignees] };
}

/**
 * What moving a card from one list to another does to the issue, mirroring GitLab: leaving a label
 * list removes its label, entering one adds it; Closed closes and leaving it reopens; assignee and
 * milestone lists add or remove the assignee or milestone.
 */
export function applyListChange(issue: Issue, from: BoardList, to: BoardList): void {
  if (from.id === to.id) return;
  if (from.type === "label" && from.label) issue.labels = issue.labels.filter((l) => l.title !== from.label?.title);
  if (to.type === "label" && to.label && !issue.labels.some((l) => l.title === to.label?.title)) {
    issue.labels = [...issue.labels, { id: to.label.id, title: to.label.title, ...(to.color ? { color: to.color } : {}) }];
  }
  if (to.type === "closed") issue.state = "closed";
  else if (from.type === "closed") issue.state = "opened";
  if (from.type === "assignee" && from.assignee) issue.assignees = issue.assignees.filter((a) => a !== from.assignee?.username);
  if (to.type === "assignee" && to.assignee && !issue.assignees.includes(to.assignee.username)) {
    issue.assignees = [...issue.assignees, to.assignee.username];
  }
  if (from.type === "milestone" && to.type !== "milestone") {
    issue.milestone = undefined;
    issue.milestoneId = undefined;
  }
  if (to.type === "milestone" && to.milestone) {
    issue.milestone = to.milestone.title;
    issue.milestoneId = to.milestone.id;
  }
}

/** Copies an issue's fields onto every card of the same issue on the board (an issue can sit in several label lists). */
export function syncCopies(board: Board, source: Issue): void {
  for (const list of board.lists) {
    for (const issue of list.issues) {
      if (issue.id === source.id && issue !== source) Object.assign(issue, cloneIssue(source));
    }
  }
}

/**
 * Moves the card locally: out of `from`, into `to` after the card `aboveId` (null = top), and
 * changes the issue as GitLab will. Returns an undo, or undefined when the card isn't in `from`.
 */
export function moveLocally(board: Board, issueId: string, from: BoardList, to: BoardList, aboveId: string | null): (() => void) | undefined {
  const index = from.issues.findIndex((i) => i.id === issueId);
  if (index < 0) return undefined;
  const issue = from.issues[index];
  const before = { from: [...from.issues], to: [...to.issues], fromCount: from.count, toCount: to.count, issue: cloneIssue(issue) };
  const copies = board.lists.flatMap((l) => l.issues.filter((i) => i.id === issueId && i !== issue).map((i) => ({ i, was: cloneIssue(i) })));

  from.issues.splice(index, 1);
  // A card already in the target list (an issue in two label lists) moves rather than doubles.
  const dup = to.issues.findIndex((i) => i.id === issueId);
  if (dup >= 0 && from !== to) to.issues.splice(dup, 1);
  const at = aboveId === null ? 0 : to.issues.findIndex((i) => i.id === aboveId) + 1;
  to.issues.splice(at > 0 || aboveId === null ? at : to.issues.length, 0, issue);
  if (from !== to) {
    if (from.count !== undefined) from.count = Math.max(0, from.count - 1);
    if (to.count !== undefined && dup < 0) to.count += 1;
    applyListChange(issue, from, to);
    syncCopies(board, issue);
  }
  return () => {
    from.issues.splice(0, from.issues.length, ...before.from);
    to.issues.splice(0, to.issues.length, ...before.to);
    from.count = before.fromCount;
    to.count = before.toCount;
    Object.assign(issue, before.issue);
    for (const c of copies) Object.assign(c.i, c.was);
  };
}

export interface MoveVariables {
  board: string;
  project: string;
  iid: string;
  from?: string;
  to?: string;
  before?: string;
  after?: string;
  position?: number;
}

/**
 * The issueMoveList arguments for a card now sitting in `to` (after moveLocally). GitLab wants plain
 * numeric ids for lists and issues, and calls the card above "before" and the one below "after".
 * With no neighbour loaded, positionInList puts it at the top.
 */
export function moveVariables(board: Board, issue: Issue, from: BoardList, to: BoardList): MoveVariables {
  const vars: MoveVariables = { board: board.id, project: issue.projectPath, iid: issue.iid };
  if (from.id !== to.id) {
    vars.from = String(gidNumber(from.id) ?? from.id);
    vars.to = String(gidNumber(to.id) ?? to.id);
  }
  const at = to.issues.findIndex((i) => i.id === issue.id);
  const above = at > 0 ? to.issues[at - 1] : undefined;
  const below = at >= 0 ? to.issues[at + 1] : undefined;
  if (above) vars.before = String(gidNumber(above.id) ?? above.id);
  if (below) vars.after = String(gidNumber(below.id) ?? below.id);
  if (!above && !below && vars.from) vars.position = 0;
  return vars;
}
