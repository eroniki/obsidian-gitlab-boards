/** GraphQL documents. Checked against gitlab.com's schema; every field used exists since GitLab 15. */

const ISSUE_FIELDS = `
  id iid title webUrl state reference(full: true) confidential dueDate updatedAt closedAt weight type
  labels(first: 20) { nodes { id title color textColor } }
  assignees(first: 10) { nodes { username } }
  milestone { id title }`;

const ISSUE_PAGE = (first: string, after = "") => `
  issues(first: ${first}${after}) {
    pageInfo { hasNextPage endCursor }
    nodes { ${ISSUE_FIELDS} }
  }`;

const LIST_FIELDS = `
  id title listType position collapsed maxIssueCount issuesCount
  label { id title color textColor }
  assignee { id username }
  milestone { id title }
  iteration { id title }`;

/** The signed-in user; also tests the token. */
export const CURRENT_USER = `query { currentUser { username name } }`;

/** A path's boards, whether it names a project or a group (the other comes back null). */
export const BOARDS = `
query Boards($path: ID!) {
  project(fullPath: $path) { boards(first: 100) { nodes { id name webUrl } } }
  group(fullPath: $path) { boards(first: 100) { nodes { id name webUrl } } }
}`;

/** A board with every list and the first page of each list's issues. */
export const boardQuery = (kind: "project" | "group") => `
query Board($path: ID!, $board: BoardID!, $first: Int!) {
  parent: ${kind}(fullPath: $path) {
    board(id: $board) {
      id name webUrl
      lists { nodes { ${LIST_FIELDS} ${ISSUE_PAGE("$first")} } }
    }
  }
}`;

/** The next page of one list. */
export const listPageQuery = (kind: "project" | "group") => `
query ListPage($path: ID!, $board: BoardID!, $list: ListID!, $first: Int!, $after: String) {
  parent: ${kind}(fullPath: $path) {
    board(id: $board) {
      lists(id: $list) { nodes { id ${ISSUE_PAGE("$first", ", after: $after")} } }
    }
  }
}`;

const ISSUE_PAYLOAD = `errors issue { ${ISSUE_FIELDS} }`;

/** Moves a card between lists and/or within one. GitLab applies the list change (labels, close…) itself. */
export const MOVE_ISSUE = `
mutation Move($board: BoardID!, $project: ID!, $iid: String!, $from: ID, $to: ID, $before: ID, $after: ID, $position: Int) {
  issueMoveList(input: { boardId: $board, projectPath: $project, iid: $iid, fromListId: $from, toListId: $to,
                         moveBeforeId: $before, moveAfterId: $after, positionInList: $position }) { ${ISSUE_PAYLOAD} }
}`;

/** Title, labels, milestone, due date, confidentiality, state and weight in one call. */
export const UPDATE_ISSUE = `
mutation Update($input: UpdateIssueInput!) { updateIssue(input: $input) { ${ISSUE_PAYLOAD} } }`;

export const SET_ASSIGNEES = `
mutation Assign($project: ID!, $iid: String!, $usernames: [String!]!) {
  issueSetAssignees(input: { projectPath: $project, iid: $iid, assigneeUsernames: $usernames, operationMode: REPLACE }) { ${ISSUE_PAYLOAD} }
}`;

export const CREATE_ISSUE = `
mutation Create($input: CreateIssueInput!) { createIssue(input: $input) { ${ISSUE_PAYLOAD} } }`;

/** What the edit dialog offers: the project's labels (its groups' too) and open milestones. */
export const PROJECT_CHOICES = `
query Choices($path: ID!) {
  project(fullPath: $path) {
    labels(first: 100, includeAncestorGroups: true) { nodes { id title color textColor } }
    milestones(first: 100, state: active, includeAncestors: true) { nodes { id title } }
  }
}`;

/** Projects in a group (and its subgroups) where issues can be created, for a group board's "New issue". */
export const GROUP_PROJECTS = `
query GroupProjects($path: ID!) {
  group(fullPath: $path) { projects(first: 100, includeSubgroups: true, withIssuesEnabled: true) { nodes { fullPath name } } }
}`;

const REF = "reference(full: true) title webUrl state workItemType { name }";

/**
 * Parent, children and linked items of some of a project's issues, from the work items API
 * (GitLab 16 and newer). Asked separately from the board, so an older GitLab still shows boards.
 */
export const RELATIONS = `
query Relations($path: ID!, $iids: [String!]) {
  project(fullPath: $path) {
    workItems(iids: $iids, first: 100) {
      nodes {
        iid
        widgets {
          ... on WorkItemWidgetHierarchy { parent { ${REF} } children(first: 50) { nodes { ${REF} } } }
          ... on WorkItemWidgetLinkedItems { linkedItems(first: 50) { nodes { linkType workItem { ${REF} } } } }
        }
      }
    }
  }
}`;
