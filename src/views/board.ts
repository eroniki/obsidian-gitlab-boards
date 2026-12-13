import type { BoardList, Issue } from "../model";

/** Splits filter text into lower-case words; quoted phrases count as one word. */
export function filterWords(text: string): string[] {
  return [...text.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => (m[1] ?? m[2]).toLowerCase());
}

/**
 * The quick filter: every word must appear in the issue's reference, title, labels, assignees
 * (with or without @), milestone or type (case-insensitive).
 */
export function quickFilter(issues: Issue[], text: string): Issue[] {
  const words = filterWords(text);
  if (!words.length) return issues;
  return issues.filter((i) => {
    const hay = [
      i.reference,
      `#${i.iid}`,
      i.title,
      ...i.labels.map((l) => l.title),
      ...i.assignees.map((a) => `@${a}`),
      i.milestone,
      i.type,
    ]
      .filter(Boolean)
      .join("\n")
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** "12", "12 of 40" (more on the server), or "12+" when GitLab doesn't say how many (the Closed list). */
export function countText(list: BoardList, shown: number, filtered: boolean): string {
  if (filtered) return list.endCursor ? `${shown}, of ${list.issues.length} loaded` : `${shown} of ${list.issues.length}`;
  if (list.count !== undefined) return list.count > list.issues.length ? `${list.issues.length} of ${list.count}` : String(list.count);
  return list.endCursor ? `${list.issues.length}+` : String(list.issues.length);
}

/** True when a list holds more cards than its WIP limit allows. */
export function overLimit(list: BoardList): boolean {
  const total = list.count ?? list.issues.length;
  return !!list.maxIssueCount && total > list.maxIssueCount;
}

/**
 * Readable text on a label: GitLab sends textColor; when it doesn't, pick black or white by the
 * background's luminance.
 */
export function labelTextColor(background: string | undefined, given?: string): string | undefined {
  if (given) return given;
  const m = /^#?([0-9a-f]{6})$/i.exec(background ?? "");
  if (!m) return undefined;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#1F1E24" : "#FFFFFF";
}
