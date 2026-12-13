import type { RawIssue, RawList } from "../src/gitlab/raw";

export const HOST = "https://gitlab.example.com";

export function rawIssue(iid: number, extra: Partial<RawIssue> = {}): RawIssue {
  return {
    id: `gid://gitlab/Issue/${1000 + iid}`,
    iid: String(iid),
    title: `Issue ${iid}`,
    webUrl: `${HOST}/acme/web/-/issues/${iid}`,
    state: "opened",
    reference: `acme/web#${iid}`,
    confidential: false,
    labels: { nodes: [] },
    assignees: { nodes: [] },
    milestone: null,
    ...extra,
  };
}

export function rawList(id: number, type: string, issues: RawIssue[], extra: Partial<RawList> = {}): RawList {
  return {
    id: `gid://gitlab/List/${id}`,
    title: type === "backlog" ? "Open" : type === "closed" ? "Closed" : (extra.label?.title ?? `List ${id}`),
    listType: type,
    position: type === "backlog" || type === "closed" ? null : id,
    collapsed: false,
    issuesCount: type === "closed" ? null : issues.length,
    issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: issues },
    ...extra,
  };
}
