import type { Board, Issue } from "../model";
import { listOf } from "../sync/noteModel";
import { boardIssues } from "../sync/NoteSync";
import { fieldTag } from "../sync/graphFields";

/** For values without a colour of their own (people, milestones, lists without a label). */
const PALETTE = ["#1f75cb", "#108548", "#7b58cf", "#c17d10", "#d84280", "#0b8a8a", "#dd2b0e", "#737278"];

const STATE_COLORS: Record<string, string> = { open: "#108548", closed: "#1f75cb" };

export interface ColorValue {
  value: string;
  color: string;
}

/** Something the graph can be coloured by: list, label, assignee, milestone or state. */
export interface ColorTarget {
  /** The tag kind, as in gl/<name>/<value>. */
  name: string;
  values: ColorValue[];
  /** The value an issue has (the first one, for labels and assignees). */
  valueOf: (issue: Issue) => string | undefined;
}

/** The colour an issue gets under a target. */
export function colorOf(target: ColorTarget, issue: Issue): string | undefined {
  const v = target.valueOf(issue)?.toLowerCase();
  return v === undefined ? undefined : target.values.find((x) => x.value.toLowerCase() === v)?.color;
}

const cycle = (values: string[]): ColorValue[] => values.map((value, i) => ({ value, color: PALETTE[i % PALETTE.length] }));

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

/** What a board's notes can be coloured by, with GitLab's own label and list colours where they exist. */
export function colorTargets(board: Board): ColorTarget[] {
  const issues = boardIssues(board);
  const out: ColorTarget[] = [];

  // Lists in board order, so Open, To do, Doing, Done, Closed read as a sequence.
  const usedLists = new Set(issues.map((i) => listOf(board, i)?.title).filter((t): t is string => !!t));
  const lists = board.lists.filter((l) => usedLists.has(l.title));
  if (lists.length) {
    out.push({
      name: "list",
      values: lists.map((l, i) => ({
        value: l.title,
        color: l.color ?? (l.type === "closed" ? STATE_COLORS.closed : l.type === "backlog" ? "#89888d" : PALETTE[i % PALETTE.length]),
      })),
      valueOf: (issue) => listOf(board, issue)?.title,
    });
  }

  const labelColors = new Map<string, string | undefined>();
  for (const i of issues) for (const l of i.labels) if (!labelColors.has(l.title)) labelColors.set(l.title, l.color);
  const labels = sorted(labelColors.keys());
  if (labels.length) {
    out.push({
      name: "label",
      values: labels.map((t, i) => ({ value: t, color: labelColors.get(t) ?? PALETTE[i % PALETTE.length] })),
      valueOf: (issue) => issue.labels[0]?.title,
    });
  }

  const assignees = sorted(issues.flatMap((i) => i.assignees));
  if (assignees.length) out.push({ name: "assignee", values: cycle(assignees), valueOf: (i) => i.assignees[0] });
  const milestones = sorted(issues.map((i) => i.milestone).filter((m): m is string => !!m));
  if (milestones.length) out.push({ name: "milestone", values: cycle(milestones), valueOf: (i) => i.milestone });
  const states = sorted(issues.map((i) => (i.state === "closed" ? "closed" : "open")));
  if (states.length) {
    out.push({
      name: "state",
      values: states.map((s) => ({ value: s, color: STATE_COLORS[s] })),
      valueOf: (i) => (i.state === "closed" ? "closed" : "open"),
    });
  }
  return out;
}

/** One colour group in Obsidian's graph settings (.obsidian/graph.json). */
export interface GraphColorGroup {
  query: string;
  color: { a: number; rgb: number };
}

/** "#428bca" or "#fff" → 0x428bca. */
export function hexToRgb(hex: string): number {
  let h = hex.replace("#", "").trim();
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.replace(/./g, (c) => c + c);
  return /^[0-9a-f]{6}$/i.test(h) ? parseInt(h, 16) : 0x89888d;
}

/** Colour groups for a target: one tag query per value. */
export function colorGroups(prefix: string, target: ColorTarget): GraphColorGroup[] {
  const out: GraphColorGroup[] = [];
  for (const v of target.values) {
    const tag = fieldTag(prefix, target.name, v.value);
    if (tag) out.push({ query: `tag:#${tag}`, color: { a: 1, rgb: hexToRgb(v.color) } });
  }
  return out;
}

/**
 * Put our groups first (the graph uses the first group that matches) and drop the ones we added
 * before, keeping every group the user made themselves.
 */
export function mergeColorGroups(existing: unknown, ours: GraphColorGroup[], prefix: string): GraphColorGroup[] {
  const mine = (g: GraphColorGroup) => typeof g?.query === "string" && g.query.startsWith(`tag:#${prefix}/`);
  const kept = Array.isArray(existing) ? (existing as GraphColorGroup[]).filter((g) => !mine(g)) : [];
  return [...ours, ...kept];
}
