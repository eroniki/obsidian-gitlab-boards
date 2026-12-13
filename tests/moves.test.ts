import { describe, expect, it } from "vitest";
import { applyListChange, canCreateIn, canDropOn, moveLocally, moveVariables } from "../src/edit/moves";
import { normalizeBoard } from "../src/gitlab/normalize";
import type { Board } from "../src/model";
import { rawIssue, rawList } from "./fixtures";

function board(): Board {
  const b = normalizeBoard(
    {
      id: "gid://gitlab/Board/9",
      lists: {
        nodes: [
          rawList(1, "backlog", [rawIssue(1), rawIssue(2)], { issuesCount: 2 }),
          rawList(2, "label", [rawIssue(3, { labels: { nodes: [{ id: "gid://gitlab/ProjectLabel/50", title: "Doing" }] } })], {
            issuesCount: 1,
            label: { id: "gid://gitlab/ProjectLabel/50", title: "Doing", color: "#428bca" },
          }),
          rawList(3, "assignee", [], { issuesCount: 0, assignee: { id: "gid://gitlab/User/7", username: "ada" } }),
          rawList(4, "milestone", [], { issuesCount: 0, milestone: { id: "gid://gitlab/Milestone/8", title: "1.0" } }),
          rawList(5, "closed", []),
          rawList(6, "status", []),
        ],
      },
    },
    { kind: "project", fullPath: "acme/web" },
  );
  if (!b) throw new Error("fixture");
  return b;
}
const L = (b: Board, n: number) => b.lists.find((l) => l.id === `gid://gitlab/List/${n}`)!;
const ids = (b: Board, n: number) => L(b, n).issues.map((i) => i.iid);

describe("moveLocally", () => {
  it("moves a card into a label list after a given card, adding the label and counts", () => {
    const b = board();
    const undo = moveLocally(b, "gid://gitlab/Issue/1001", L(b, 1), L(b, 2), "gid://gitlab/Issue/1003");
    expect(ids(b, 1)).toEqual(["2"]);
    expect(ids(b, 2)).toEqual(["3", "1"]);
    expect(L(b, 1).count).toBe(1);
    expect(L(b, 2).count).toBe(2);
    expect(L(b, 2).issues[1].labels.map((l) => l.title)).toEqual(["Doing"]);
    undo?.();
    expect(ids(b, 1)).toEqual(["1", "2"]);
    expect(ids(b, 2)).toEqual(["3"]);
    expect(L(b, 1).issues[0].labels).toEqual([]);
    expect(L(b, 2).count).toBe(1);
  });

  it("puts a card at the top with null and reorders within a list", () => {
    const b = board();
    moveLocally(b, "gid://gitlab/Issue/1002", L(b, 1), L(b, 1), null);
    expect(ids(b, 1)).toEqual(["2", "1"]);
    expect(L(b, 1).count).toBe(2);
  });

  it("closes on Closed and drops the old list's label", () => {
    const b = board();
    moveLocally(b, "gid://gitlab/Issue/1003", L(b, 2), L(b, 5), null);
    const issue = L(b, 5).issues[0];
    expect(issue.state).toBe("closed");
    expect(issue.labels).toEqual([]);
  });

  it("returns undefined for a card that isn't in the list", () => {
    expect(moveLocally(board(), "nope", L(board(), 1), L(board(), 2), null)).toBeUndefined();
  });
});

describe("applyListChange", () => {
  it("sets and clears assignees and milestones like GitLab", () => {
    const b = board();
    const issue = L(b, 1).issues[0];
    applyListChange(issue, L(b, 1), L(b, 3));
    expect(issue.assignees).toEqual(["ada"]);
    applyListChange(issue, L(b, 3), L(b, 4));
    expect(issue.assignees).toEqual([]);
    expect(issue.milestone).toBe("1.0");
    applyListChange(issue, L(b, 4), L(b, 5));
    expect(issue.milestone).toBeUndefined();
    applyListChange(issue, L(b, 5), L(b, 1));
    expect(issue.state).toBe("opened");
  });
});

describe("moveVariables", () => {
  it("sends numeric ids, the card above as before and below as after", () => {
    const b = board();
    moveLocally(b, "gid://gitlab/Issue/1002", L(b, 1), L(b, 2), null);
    const issue = L(b, 2).issues[0];
    expect(moveVariables(b, issue, L(b, 1), L(b, 2))).toEqual({
      board: "gid://gitlab/Board/9",
      project: "acme/web",
      iid: "2",
      from: "1",
      to: "2",
      after: "1003",
    });
  });

  it("uses positionInList 0 for an empty list and nothing for a lone reorder", () => {
    const b = board();
    moveLocally(b, "gid://gitlab/Issue/1001", L(b, 1), L(b, 3), null);
    expect(moveVariables(b, L(b, 3).issues[0], L(b, 1), L(b, 3))).toMatchObject({ from: "1", to: "3", position: 0 });
    const v = moveVariables(b, L(b, 3).issues[0], L(b, 3), L(b, 3));
    expect(v.from ?? v.before ?? v.after ?? v.position).toBeUndefined();
  });
});

describe("list rules", () => {
  it("allows drops everywhere but status lists, and new issues everywhere but Closed", () => {
    const b = board();
    expect(canDropOn(L(b, 5))).toBe(true);
    expect(canDropOn(L(b, 6))).toBe(false);
    expect(canCreateIn(L(b, 5))).toBe(false);
    expect(canCreateIn(L(b, 2))).toBe(true);
  });
});
