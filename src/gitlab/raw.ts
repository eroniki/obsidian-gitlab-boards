/** The parts of GitLab GraphQL responses the plugin reads. Everything is optional: trust nothing. */

export interface RawLabel {
  id?: string | null;
  title?: string | null;
  color?: string | null;
  textColor?: string | null;
}

export interface RawIssue {
  id?: string | null;
  iid?: string | null;
  title?: string | null;
  webUrl?: string | null;
  state?: string | null;
  reference?: string | null;
  confidential?: boolean | null;
  dueDate?: string | null;
  updatedAt?: string | null;
  closedAt?: string | null;
  weight?: number | null;
  type?: string | null;
  labels?: { nodes?: (RawLabel | null)[] | null } | null;
  assignees?: { nodes?: ({ username?: string | null } | null)[] | null } | null;
  milestone?: { id?: string | null; title?: string | null } | null;
}

export interface RawPageInfo {
  hasNextPage?: boolean | null;
  endCursor?: string | null;
}

export interface RawIssueConnection {
  pageInfo?: RawPageInfo | null;
  nodes?: (RawIssue | null)[] | null;
}

export interface RawList {
  id?: string | null;
  title?: string | null;
  listType?: string | null;
  position?: number | null;
  collapsed?: boolean | null;
  maxIssueCount?: number | null;
  issuesCount?: number | null;
  label?: RawLabel | null;
  assignee?: { id?: string | null; username?: string | null } | null;
  milestone?: { id?: string | null; title?: string | null } | null;
  iteration?: { id?: string | null; title?: string | null } | null;
  status?: { name?: string | null; color?: string | null } | null;
  issues?: RawIssueConnection | null;
}

export interface RawBoard {
  id?: string | null;
  name?: string | null;
  webUrl?: string | null;
  lists?: { nodes?: (RawList | null)[] | null } | null;
}

export interface RawBoardSummary {
  id?: string | null;
  name?: string | null;
  webUrl?: string | null;
}

export interface RawGraphQLError {
  message?: string;
}

/** The payload every issue mutation returns. */
export interface RawIssuePayload {
  errors?: string[] | null;
  issue?: RawIssue | null;
}
