import { describe, expect, it } from "vitest";
import { normalizeIssue } from "../src/gitlab/normalize";
import type { Board, BoardList, Issue } from "../src/model";
import { gitlabCanvas, issueCard } from "../src/canvas/fromGitLab";
import { buildCanvas } from "../src/canvas/boardCanvas";
import { rawIssue } from "./fixtures";

const issue = (iid: number, extra: Parameters<typeof rawIssue>[1] = {}) => normalizeIssue(rawIssue(iid, extra)) as Issue;
const list = (extra: Partial<BoardList>): BoardList => ({ id: "l", title: "L", type: "label", collapsed: false, issues: [], ...extra });

describe("GitLab on the board canvas", () => {
  const a = issue(1, { title: "Fix login", labels: { nodes: [{ title: "bug", color: "#ff0000" }] }, assignees: { nodes: [{ username: "ada" }] } });
  const b = issue(2, { state: "closed", milestone: { title: "1.0" } });
  const board: Board = {
    id: "B",
    name: "Dev",
    url: "https://gitlab.example.com/b",
    parent: { kind: "project", fullPath: a.projectPath },
    lists: [
      list({ id: "L1", title: "Open", type: "backlog", issues: [a], count: 5, endCursor: "x" }),
      list({ id: "L2", title: "Closed", type: "closed", color: "#428bca", issues: [b] }),
    ],
  };

  it("maps an issue to a card with its labels, people and facts", () => {
    const card = issueCard(a, board, "GitLab/1.md");
    expect(card).toMatchObject({ key: "#1", title: "Fix login", state: "open", assignees: ["@ada"], note: "GitLab/1.md" });
    expect(card.labels).toEqual([{ name: "bug", color: "#ff0000" }]);
    const closed = issueCard(b, board);
    expect(closed.state).toBe("done");
    expect(closed.fields.find((f) => f.name === "Milestone")?.value).toBe("1.0");
    const group = { ...board, parent: { kind: "group" as const, fullPath: "acme" } };
    expect(issueCard(a, group).key).toBe(a.reference);
  });

  it("draws one column per list, with server counts and a note when more are on GitLab", () => {
    const c = gitlabCanvas(board);
    expect(c.lanes[0].columns.map((col) => [col.title, col.count, col.cards.length, !!col.more])).toEqual([
      ["Open", "1 of 5", 1, true],
      ["Closed", undefined, 1, false],
    ]);
    const groups = buildCanvas(c).nodes.filter((n) => n.type === "group");
    expect(groups.map((g) => [g.label, g.color])).toEqual([
      ["Open (1 of 5)", undefined],
      ["Closed (1)", "#428bca"],
    ]);
  });
});
