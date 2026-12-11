import { describe, expect, it } from "vitest";
import { normalizeIssue } from "../src/gitlab/normalize";
import type { BoardList, Issue } from "../src/model";
import { countText, filterWords, labelTextColor, overLimit, quickFilter } from "../src/views/board";
import { rawIssue } from "./fixtures";

const issue = (iid: number, extra: Parameters<typeof rawIssue>[1] = {}) => normalizeIssue(rawIssue(iid, extra)) as Issue;
const list = (extra: Partial<BoardList>): BoardList => ({ id: "l", title: "L", type: "label", collapsed: false, issues: [], ...extra });

describe("quickFilter", () => {
  const issues = [
    issue(1, { title: "Fix login", labels: { nodes: [{ title: "bug" }] }, assignees: { nodes: [{ username: "ada" }] } }),
    issue(2, { title: "Add dark mode", milestone: { title: "1.0" } }),
  ];
  it("matches every word across title, labels, assignees, milestone and number", () => {
    expect(quickFilter(issues, "login bug").map((i) => i.iid)).toEqual(["1"]);
    expect(quickFilter(issues, "@ada").map((i) => i.iid)).toEqual(["1"]);
    expect(quickFilter(issues, "#2").map((i) => i.iid)).toEqual(["2"]);
    expect(quickFilter(issues, '"dark mode" 1.0').map((i) => i.iid)).toEqual(["2"]);
    expect(quickFilter(issues, "  ")).toHaveLength(2);
  });
  it("splits quoted phrases", () => {
    expect(filterWords('a "b c" D')).toEqual(["a", "b c", "d"]);
  });
});

describe("countText", () => {
  it("shows server totals, loaded counts and filtered counts", () => {
    const two = [issue(1), issue(2)];
    expect(countText(list({ issues: two, count: 2 }), 2, false)).toBe("2");
    expect(countText(list({ issues: two, count: 40, endCursor: "c" }), 2, false)).toBe("2 of 40");
    expect(countText(list({ type: "closed", issues: two, endCursor: "c" }), 2, false)).toBe("2+");
    expect(countText(list({ issues: two, count: 2 }), 1, true)).toBe("1 of 2");
    expect(countText(list({ issues: two, count: 9, endCursor: "c" }), 1, true)).toBe("1, of 2 loaded");
  });
});

describe("overLimit", () => {
  it("compares against the WIP limit", () => {
    expect(overLimit(list({ count: 6, maxIssueCount: 5 }))).toBe(true);
    expect(overLimit(list({ count: 5, maxIssueCount: 5 }))).toBe(false);
    expect(overLimit(list({ count: 50 }))).toBe(false);
  });
});

describe("labelTextColor", () => {
  it("prefers GitLab's colour, else picks by luminance", () => {
    expect(labelTextColor("#000000", "#123456")).toBe("#123456");
    expect(labelTextColor("#ffecdb")).toBe("#1F1E24");
    expect(labelTextColor("#330066")).toBe("#FFFFFF");
    expect(labelTextColor("red")).toBeUndefined();
  });
});
