import { describe, expect, it } from "vitest";
import { colorGroups, colorTargets, hexToRgb, mergeColorGroups } from "../src/graph/graphColors";
import { normalizeBoard } from "../src/gitlab/normalize";
import type { Board } from "../src/model";
import { rawIssue, rawList } from "./fixtures";

const board = normalizeBoard(
  {
    id: "b",
    lists: {
      nodes: [
        rawList(1, "backlog", [rawIssue(1, { labels: { nodes: [{ title: "bug", color: "#cc0000" }] } })]),
        rawList(2, "label", [rawIssue(2, { assignees: { nodes: [{ username: "ada" }] } })], { label: { id: "l", title: "Doing", color: "#428bca" } }),
      ],
    },
  },
  { kind: "project", fullPath: "acme/web" },
) as Board;

describe("graph colors", () => {
  it("offers lists and labels in GitLab's colours, plus people and state", () => {
    const targets = colorTargets(board);
    expect(targets.map((t) => t.name)).toEqual(["list", "label", "assignee", "state"]);
    expect(targets[0].values).toEqual([
      { value: "Open", color: "#89888d" },
      { value: "Doing", color: "#428bca" },
    ]);
    expect(targets[1].values).toEqual([{ value: "bug", color: "#cc0000" }]);
  });

  it("writes tag queries and keeps the user's own groups after ours", () => {
    const groups = colorGroups("gl", colorTargets(board)[0]);
    expect(groups[1]).toEqual({ query: "tag:#gl/list/doing", color: { a: 1, rgb: 0x428bca } });
    const merged = mergeColorGroups([{ query: "tag:#gl/list/old", color: { a: 1, rgb: 0 } }, { query: "path:x", color: { a: 1, rgb: 1 } }], groups, "gl");
    expect(merged.map((g) => g.query)).toEqual(["tag:#gl/list/open", "tag:#gl/list/doing", "path:x"]);
    expect(hexToRgb("#fff")).toBe(0xffffff);
    expect(hexToRgb("nope")).toBe(0x89888d);
  });
});
