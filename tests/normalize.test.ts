import { describe, expect, it } from "vitest";
import { normalizeBoard, normalizeIssue, normalizeIssues, sortLists } from "../src/gitlab/normalize";
import { rawIssue, rawList } from "./fixtures";

const parent = { kind: "project" as const, fullPath: "acme/web" };

describe("normalizeIssue", () => {
  it("keeps the fields a card shows", () => {
    const issue = normalizeIssue(
      rawIssue(4, {
        labels: { nodes: [{ title: "bug", color: "#cc0000", textColor: "#FFFFFF" }, null, { title: "" }] },
        assignees: { nodes: [{ username: "ada" }, null] },
        milestone: { title: "1.0" },
        weight: 0,
        type: "INCIDENT",
        confidential: true,
      }),
    );
    expect(issue).toMatchObject({
      iid: "4",
      reference: "acme/web#4",
      labels: [{ title: "bug", color: "#cc0000", textColor: "#FFFFFF" }],
      assignees: ["ada"],
      milestone: "1.0",
      weight: 0,
      type: "incident",
      confidential: true,
      state: "opened",
    });
  });

  it("drops nodes without ids and duplicates", () => {
    const seen = new Set<string>();
    const nodes = [rawIssue(1), null, { title: "broken" }, rawIssue(1), rawIssue(2)];
    expect(normalizeIssues({ nodes }, seen).map((i) => i.iid)).toEqual(["1", "2"]);
    expect(normalizeIssues({ nodes: [rawIssue(2), rawIssue(3)] }, seen).map((i) => i.iid)).toEqual(["3"]);
  });
});

describe("normalizeBoard", () => {
  it("orders lists as GitLab does: Open, then by position, then Closed", () => {
    const board = normalizeBoard(
      {
        id: "gid://gitlab/Board/1",
        name: "Dev",
        webUrl: "u",
        lists: {
          nodes: [
            rawList(1, "backlog", []),
            rawList(5, "label", []),
            rawList(2, "closed", []),
            rawList(3, "milestone", []),
            rawList(4, "assignee", [], { position: 0 }),
            null,
          ],
        },
      },
      parent,
    );
    expect(board?.lists.map((l) => l.id.split("/").pop())).toEqual(["1", "4", "3", "5", "2"]);
    expect(board?.lists[0].title).toBe("Open");
  });

  it("records counts, cursors, colours and limits", () => {
    const board = normalizeBoard(
      {
        id: "gid://gitlab/Board/1",
        lists: {
          nodes: [
            rawList(7, "label", [rawIssue(1)], {
              issuesCount: 30,
              maxIssueCount: 5,
              label: { title: "Doing", color: "#428bca" },
              issues: { pageInfo: { hasNextPage: true, endCursor: "abc" }, nodes: [rawIssue(1)] },
            }),
            rawList(8, "status", [], { listType: "something-new" }),
          ],
        },
      },
      parent,
    );
    const [doing, other] = board?.lists ?? [];
    expect(doing).toMatchObject({ count: 30, maxIssueCount: 5, color: "#428bca", endCursor: "abc" });
    expect(other.type).toBe("unknown");
    expect(normalizeBoard({}, parent)).toBeUndefined();
  });

  it("keeps a list's order stable when positions tie", () => {
    const lists = sortLists([
      { id: "a", title: "", type: "label", collapsed: false, issues: [] },
      { id: "b", title: "", type: "label", collapsed: false, issues: [] },
    ]);
    expect(lists.map((l) => l.id)).toEqual(["a", "b"]);
  });
});
