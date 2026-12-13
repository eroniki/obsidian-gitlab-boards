import type { Issue } from "../model";

/**
 * Tags that give Obsidian's graph something to cluster by: one per list, label, assignee,
 * milestone, state and project of an issue, under a prefix the plugin owns ("gl/label/bug").
 */

export const TAGS_KEY = "tags";

/** Lowercase, dash-separated, and only characters Obsidian allows in a tag. */
export function tagSlug(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Clean a user-entered prefix such as "#gl/" to "gl". Empty means tags are off. */
export function normalizePrefix(prefix: string | undefined): string {
  return (prefix ?? "")
    .split("/")
    .map(tagSlug)
    .filter(Boolean)
    .join("/");
}

/** The tag for one value, e.g. ("gl", "label", "workflow::doing") → "gl/label/workflow-doing". */
export function fieldTag(prefix: string, kind: string, value: string): string | undefined {
  const k = tagSlug(kind);
  const v = tagSlug(value);
  return prefix && k && v ? `${prefix}/${k}/${v}` : undefined;
}

/** Every generated tag for an issue, in a stable order. `list` is the board list it sits in. */
export function issueTags(issue: Issue, list: string | undefined, prefix: string): string[] {
  if (!prefix) return [];
  const out: (string | undefined)[] = [];
  if (list) out.push(fieldTag(prefix, "list", list));
  for (const l of issue.labels) out.push(fieldTag(prefix, "label", l.title));
  for (const a of issue.assignees) out.push(fieldTag(prefix, "assignee", a));
  if (issue.milestone) out.push(fieldTag(prefix, "milestone", issue.milestone));
  out.push(fieldTag(prefix, "state", issue.state === "closed" ? "closed" : "open"));
  const project = issue.projectPath.split("/").pop();
  if (project) out.push(fieldTag(prefix, "project", project));
  if (issue.type && issue.type !== "issue") out.push(fieldTag(prefix, "type", issue.type));
  return [...new Set(out.filter((t): t is string => !!t))];
}

/** Read a note's tags property, which may be a list or a comma/space separated string. */
export function readTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((t) => t !== null && t !== undefined).map(String);
  if (typeof value === "string") return value.split(/[,\s]+/).filter(Boolean);
  return [];
}

/** The user's own tags, then ours. Tags under the prefix belong to the plugin and are replaced. */
export function mergeTags(existing: unknown, generated: string[], prefix: string): string[] {
  const ours = (t: string) => {
    const bare = t.replace(/^#/, "").toLowerCase();
    return bare === prefix || bare.startsWith(prefix + "/");
  };
  const own = readTags(existing).filter((t) => !prefix || !ours(t));
  return [...own, ...generated.filter((t) => !own.includes(t))];
}

/** A wikilink to a note by its path, shown with its file name: [[Folder/Name|Name]]. */
export function wikilink(path: string): string {
  const target = path.replace(/\.md$/, "");
  const name = target.split("/").pop() ?? target;
  return target === name ? `[[${target}]]` : `[[${target}|${name}]]`;
}
