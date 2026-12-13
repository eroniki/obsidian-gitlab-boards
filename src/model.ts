/** Where a board lives: a project or a group, by its full path such as "acme/web" or "acme/team". */
export interface BoardParent {
  kind: "project" | "group";
  fullPath: string;
}

export interface Label {
  /** Global id, e.g. gid://gitlab/ProjectLabel/5; missing on labels from older responses. */
  id?: string;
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
  /** The project the issue lives in, e.g. acme/web (on a group board, issues come from many projects). */
  projectPath: string;
  title: string;
  url: string;
  state: "opened" | "closed";
  confidential: boolean;
  labels: Label[];
  /** Usernames. */
  assignees: string[];
  milestone?: string;
  milestoneId?: string;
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
  /** What puts an issue in this list; set for label, assignee, milestone and iteration lists. */
  label?: { id: string; title: string };
  assignee?: { id: string; username: string };
  milestone?: { id: string; title: string };
  iteration?: { id: string; title: string };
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

/** A project's labels and milestones, for the edit dialog. */
export interface ProjectChoices {
  labels: Label[];
  milestones: { id: string; title: string }[];
}
