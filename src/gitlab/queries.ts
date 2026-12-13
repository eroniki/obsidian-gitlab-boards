/** GraphQL documents. Checked against gitlab.com's schema; every field used exists since GitLab 15. */

const ISSUE_FIELDS = `
  id iid title webUrl state reference(full: true) confidential dueDate updatedAt closedAt weight type
  labels(first: 20) { nodes { title color textColor } }
  assignees(first: 10) { nodes { username } }
  milestone { title }`;

const ISSUE_PAGE = (first: string, after = "") => `
  issues(first: ${first}${after}) {
    pageInfo { hasNextPage endCursor }
    nodes { ${ISSUE_FIELDS} }
  }`;

const LIST_FIELDS = `
  id title listType position collapsed maxIssueCount issuesCount
  label { title color textColor }`;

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
