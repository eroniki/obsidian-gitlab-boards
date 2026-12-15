// Shared by GitHub Projects, GitLab Boards and Jira Boards; keep the three copies identical.
import { describe, expect, it } from "vitest";
import {
  buildCanvas,
  canvasColor,
  canvasPath,
  cardHeight,
  cardText,
  escapeMd,
  mergeCanvas,
  parseCanvas,
  serializeCanvas,
  type CanvasBoard,
  type CanvasCard,
} from "../src/canvas/boardCanvas";

const card = (p: Partial<CanvasCard> = {}): CanvasCard => ({
  id: "I1",
  key: "web #1",
  title: "Fix login",
  url: "https://example.com/1",
  state: "open",
  labels: [],
  assignees: [],
  fields: [],
  ...p,
});

const board = (cards: CanvasCard[][] = [[card()], []]): CanvasBoard => ({
  title: "Team board",
  url: "https://example.com/board",
  source: "GitHub",
  lanes: [
    {
      id: "all",
      columns: cards.map((c, i) => ({ id: `C${i}`, title: ["Todo", "Done"][i] ?? `Col ${i}`, cards: c })),
    },
  ],
});

describe("board canvas", () => {
  it("writes a card as reference, bold title, labels, fields, assignees and note link", () => {
    const text = cardText(
      card({
        kind: "Issue",
        labels: [{ name: "bug" }, { name: "ui `x`" }],
        fields: [
          { name: "Priority", value: "P1" },
          { name: "Empty", value: " " },
        ],
        assignees: ["ann", "bob"],
        note: "Boards/web 1.md",
      }),
    );
    expect(text).toBe(
      [
        "[web \\#1](https://example.com/1) · Issue",
        "**Fix login**",
        "`bug` `ui 'x'`",
        "Priority: P1",
        "Assignees: ann, bob",
        "[[Boards/web 1|Note]]",
      ].join("\n"),
    );
  });

  it("marks done and draft cards and escapes Markdown in titles", () => {
    expect(cardText(card({ state: "done", url: undefined })).split("\n")[0]).toBe("web \\#1 · ✓ Done");
    expect(cardText(card({ state: "draft" })).split("\n")[0]).toContain("· Draft");
    expect(escapeMd("[[x]] *y* #tag <b>")).toBe("\\[\\[x\\]\\] \\*y\\* \\#tag \\<b\\>");
    expect(cardText(card({ url: "https://e.com/a b(1)" })).split("\n")[0]).toBe("[web \\#1](https://e.com/a%20b%281%29)");
  });

  it("maps colors to what JSON Canvas accepts", () => {
    expect(canvasColor("GREEN")).toBe("4");
    expect(canvasColor("#ABC")).toBe("#aabbcc");
    expect(canvasColor("428bca")).toBe("#428bca");
    expect(canvasColor("3")).toBe("3");
    expect(canvasColor("GRAY")).toBeUndefined();
    expect(canvasColor("teal-ish")).toBeUndefined();
  });

  it("lays columns out left to right as groups with cards inside them", () => {
    const doc = buildCanvas(board([[card(), card({ id: "I2", state: "done" })], []]));
    const groups = doc.nodes.filter((n) => n.type === "group");
    expect(groups.map((g) => g.label)).toEqual(["Todo (2)", "Done (0)"]);
    expect(groups[1].x).toBeGreaterThan(groups[0].x + groups[0].width);
    const cards = doc.nodes.filter((n) => n.id.startsWith("obc-card-"));
    expect(cards).toHaveLength(2);
    for (const c of cards) {
      expect(c.x).toBeGreaterThanOrEqual(groups[0].x);
      expect(c.x + c.width).toBeLessThanOrEqual(groups[0].x + groups[0].width);
      expect(c.y + c.height).toBeLessThanOrEqual(groups[0].y + groups[0].height);
    }
    expect(cards[1].y).toBeGreaterThan(cards[0].y + cards[0].height);
    expect(cards[1].color).toBe("4");
    // Groups come first so cards draw on top.
    expect(doc.nodes.findIndex((n) => n.type !== "group")).toBe(groups.length);
    expect(doc.nodes[groups.length].text).toBe("# Team board\n[Open in GitHub](https://example.com/board)");
  });

  it("gives the same board the same ids, and repeated ids a suffix", () => {
    const a = buildCanvas(board());
    expect(buildCanvas(board())).toEqual(a);
    const twice = buildCanvas(board([[card(), card()]]));
    const ids = twice.nodes.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("stacks swimlanes, with a title node each and a note for more cards", () => {
    const b: CanvasBoard = {
      title: "B",
      source: "GitLab",
      lanes: [
        { id: "L1", title: "Ann", columns: [{ id: "C", title: "Open", cards: [card()], count: "1 of 9", more: "8 more on GitLab" }] },
        { id: "L2", title: "Bob", columns: [{ id: "C", title: "Open", cards: [] }] },
      ],
    };
    const doc = buildCanvas(b);
    const lanes = doc.nodes.filter((n) => n.id.startsWith("obc-lane-"));
    expect(lanes.map((l) => l.text)).toEqual(["## Ann (1)", "## Bob (0)"]);
    const groups = doc.nodes.filter((n) => n.type === "group");
    expect(groups[0].label).toBe("Open (1 of 9)");
    expect(groups[1].y).toBeGreaterThan(groups[0].y + groups[0].height);
    expect(doc.nodes.some((n) => n.text === "*8 more on GitLab*")).toBe(true);
  });

  it("keeps the user's own nodes and arrows, and the place they moved the board to", () => {
    const first = buildCanvas(board());
    const cardId = first.nodes.find((n) => n.id.startsWith("obc-card-"))!.id;
    const moved = {
      nodes: [
        ...first.nodes.map((n) => ({ ...n, x: n.x + 500, y: n.y - 100 })),
        { id: "abc123", type: "text" as const, x: 0, y: 0, width: 100, height: 50, text: "my note" },
      ],
      edges: [
        { id: "e1", fromNode: "abc123", toNode: cardId },
        { id: "e2", fromNode: "abc123", toNode: "obc-card-gone" },
      ],
    };
    const next = mergeCanvas(parseCanvas(serializeCanvas(moved)), buildCanvas(board([[], [card()]])));
    expect(next.nodes.find((n) => n.id === "abc123")?.text).toBe("my note");
    expect(next.nodes.find((n) => n.id === "obc-board")).toMatchObject({ x: 500, y: -100 });
    // The card moved to Done; the arrow follows it because its id stays the same.
    expect(next.edges.map((e) => e.id)).toEqual(["e1"]);
    expect(next.nodes.filter((n) => n.id.startsWith("obc-card-"))).toHaveLength(1);
  });

  it("refuses to overwrite a file that isn't a canvas", () => {
    expect(() => parseCanvas("{oops")).toThrow(/left as it is/);
    expect(() => parseCanvas('{"nodes": 3}')).toThrow(/isn't a canvas/);
    expect(parseCanvas("")).toEqual({ nodes: [], edges: [] });
  });

  it("sizes cards to their text and names canvas files safely", () => {
    expect(cardHeight("a")).toBe(90);
    expect(cardHeight("x".repeat(400))).toBeGreaterThan(cardHeight("x".repeat(40)));
    expect(canvasPath("Boards/", 'Team: "Q4" #1 / board')).toBe("Boards/Team- -Q4- -1 - board.canvas");
    expect(canvasPath("", "")).toBe("Board.canvas");
  });
});
