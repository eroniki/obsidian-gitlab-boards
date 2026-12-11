/** Where a board lives: a project or a group, by its full path such as "acme/web" or "acme/team". */
export interface BoardParent {
  kind: "project" | "group";
  fullPath: string;
}

export interface Label {
  title: string;
  /** Background colour, as GitLab gives it ("#428bca"). */
  color?: string;
  textColor?: string;
}

export interface Issue {
  /** Global id, e.g. gid://gitlab/Issue/1. */
  id: string;
  iid: string;
  /** Full reference, e.g. acme/web#12. */
  reference: string;
  title: string;
  url: string;
  state: "opened" | "closed";
  confidential: boolean;
  labels: Label[];
  /** Usernames. */
  assignees: string[];
  milestone?: string;
  dueDate?: string;
  weight?: number;
  /** ISO timestamp of the last update. */
  updatedAt?: string;
  closedAt?: string;
  /** "issue", "incident", "task"… lower case. */
  type?: string;
}

/** GitLab's list kinds. "backlog" is the Open list. */
export type ListType = "backlog" | "closed" | "label" | "assignee" | "milestone" | "iteration" | "status" | "unknown";

export interface BoardList {
  /** Global id, e.g. gid://gitlab/List/7. */
  id: string;
  title: string;
  type: ListType;
  position?: number;
  collapsed: boolean;
  /** Colour of the list's label or status, when it has one. */
  color?: string;
  /** Issues in the list on the server; GitLab leaves it out for the Closed list. */
  count?: number;
  /** WIP limit, 0 or undefined when none. */
  maxIssueCount?: number;
  issues: Issue[];
  /** Cursor for the next page, when there is one. */
  endCursor?: string;
}

export interface Board {
  /** Global id, e.g. gid://gitlab/Board/3. */
  id: string;
  name: string;
  url: string;
  parent: BoardParent;
  lists: BoardList[];
}

export interface BoardSummary {
  id: string;
  name: string;
  url: string;
}
