import { describe, expect, it } from "vitest";
import { normalizeBoard, normalizeRelations } from "../src/gitlab/normalize";
import { blockedNodes, buildGraph, type EdgeKind } from "../src/graph/graphModel";
import type { Board, Issue, IssueRef } from "../src/model";
import { relationFrontmatter, refText } from "../src/sync/noteModel";
import { rawIssue, rawList } from "./fixtures";

const ref = (n: number, state: "opened" | "closed" = "opened", path = "acme/web"): IssueRef => ({
  reference: `${path}#${n}`,
  title: `Issue ${n}`,
  state,
});

function board(): Board {
  const b = normalizeBoard(
    {
      id: "gid://gitlab/Board/9",
      webUrl: "https://gitlab.example.com/acme/web/-/boards/9",
      lists: { nodes: [rawList(1, "backlog", [rawIssue(1), rawIssue(2), rawIssue(3), rawIssue(4)]), rawList(5, "closed", [rawIssue(5, { state: "closed" })])] },
    },
    { kind: "project", fullPath: "acme/web" },
  ) as Board;
  const find = (iid: string) => b.lists.flatMap((l) => l.issues).find((i) => i.iid === iid) as Issue;
  find("1").relations = { parent: { reference: "acme#7", title: "Epic", state: "opened", type: "Epic" }, children: [], blockedBy: [ref(2)], blocking: [], related: [ref(3)] };
  find("2").relations = { children: [], blockedBy: [], blocking: [ref(1)], related: [] };
  find("3").relations = { children: [], blockedBy: [ref(5, "closed")], blocking: [], related: [ref(1)] };
  find("4").relations = { children: [], blockedBy: [], blocking: [], related: [] };
  find("5").relations = { children: [], blockedBy: [], blocking: [ref(3)], related: [] };
  return b;
}

const all = (b: Board) => b.lists.flatMap((l) => l.issues);
const opts = (kinds: EdgeKind[] = ["parent", "blocks", "related"], outside = false, connectedOnly = false) => ({ kinds: new Set(kinds), outside, connectedOnly });

describe("buildGraph", () => {
  it("draws each relation once, blocker to blocked, related without duplicates", () => {
    const g = buildGraph(board(), all(board()), opts());
    expect(g.edges).toEqual(
      expect.arrayContaining([
        { from: "acme/web#2", to: "acme/web#1", kind: "blocks" },
        { from: "acme/web#5", to: "acme/web#3", kind: "blocks" },
        { from: "acme/web#1", to: "acme/web#3", kind: "related" },
      ]),
    );
    expect(g.edges).toHaveLength(3);
    expect(g.nodes).toHaveLength(5);
  });

  it("adds items from outside the board only when asked", () => {
    const b = board();
    expect(buildGraph(b, all(b), opts()).nodes.some((n) => n.id === "acme#7")).toBe(false);
    const g = buildGraph(b, all(b), opts(undefined, true));
    expect(g.nodes.find((n) => n.id === "acme#7")).toMatchObject({ title: "Epic", type: "Epic" });
    expect(g.edges).toContainEqual({ from: "acme#7", to: "acme/web#1", kind: "parent" });
  });

  it("leaves out filtered issues, unchecked kinds and lone issues", () => {
    const b = board();
    const shown = all(b).filter((i) => i.iid !== "5");
    const g = buildGraph(b, shown, opts(["blocks"], true, true));
    expect(g.edges).toEqual([{ from: "acme/web#2", to: "acme/web#1", kind: "blocks" }]);
    expect(g.nodes.map((n) => n.id).sort()).toEqual(["acme/web#1", "acme/web#2"]);
  });
});

describe("blockedNodes", () => {
  it("marks open issues with an open blocker", () => {
    const b = board();
    expect([...blockedNodes(buildGraph(b, all(b), opts()))]).toEqual(["acme/web#1"]);
  });
});

describe("normalizeRelations", () => {
  it("reads hierarchy and linked items", () => {
    const r = normalizeRelations({
      iid: "1",
      widgets: [
        {},
        { parent: { reference: "acme#7", title: "Epic", state: "OPEN", workItemType: { name: "Epic" } }, children: { nodes: [{ reference: "acme/web#9", title: "Child", state: "CLOSED" }] } },
        {
          linkedItems: {
            nodes: [
              { linkType: "is_blocked_by", workItem: { reference: "acme/web#2", title: "A" } },
              { linkType: "blocks", workItem: { reference: "acme/web#3", title: "B" } },
              { linkType: "relates_to", workItem: { reference: "acme/api#4", title: "C", webUrl: "https://x/4" } },
              { linkType: "blocks", workItem: null },
            ],
          },
        },
        null,
      ],
    });
    expect(r.parent).toEqual({ reference: "acme#7", title: "Epic", state: "opened", type: "Epic" });
    expect(r.children).toEqual([{ reference: "acme/web#9", title: "Child", state: "closed" }]);
    expect(r.blockedBy.map((x) => x.reference)).toEqual(["acme/web#2"]);
    expect(r.blocking.map((x) => x.reference)).toEqual(["acme/web#3"]);
    expect(r.related).toEqual([{ reference: "acme/api#4", title: "C", url: "https://x/4", state: "opened" }]);
  });
});

describe("relationFrontmatter", () => {
  it("writes references, or nothing when GitLab didn't report relations", () => {
    const issues = all(board());
    expect(relationFrontmatter(issues[0], refText)).toEqual({ parent: "acme#7", children: [], blocked_by: ["acme/web#2"], blocking: [], related: ["acme/web#3"] });
    expect(relationFrontmatter({ ...issues[0], relations: undefined }, refText)).toBeUndefined();
  });
});
