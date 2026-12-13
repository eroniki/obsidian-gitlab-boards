import type { IssueChanges } from "../edit/BoardEditor";
import { canDropOn } from "../edit/moves";
import type { Board, BoardList, Issue, IssueRef, ProjectChoices } from "../model";
import { issueTags, mergeTags, TAGS_KEY } from "./graphFields";

/**
 * How a board issue looks as a note's frontmatter.
 *
 * Keys are plain and lowercase so Dataview and Bases can use them directly (`list`, `labels`,
 * `due_date`, …). Keys starting with `glb_` are bookkeeping. The editable keys (EDITABLE) are
 * sent back to GitLab when changed in the note; the rest are rewritten from GitLab on every sync.
 */

export const KEY = {
  title: "title",
  reference: "reference",
  project: "project",
  iid: "iid",
  state: "state",
  list: "list",
  labels: "labels",
  assignees: "assignees",
  milestone: "milestone",
  dueDate: "due_date",
  weight: "weight",
  confidential: "confidential",
  url: "gitlab_url",
  archived: "archived",
  id: "glb_id",
  board: "glb_board",
} as const;

/** Relation keys: links to related issues' notes, or their references when they have none. */
export const REL_KEY = {
  parent: "parent",
  children: "children",
  blockedBy: "blocked_by",
  blocking: "blocking",
  related: "related",
} as const;

/** How a reference is written in a note: a link to its note when there is one, else "group/project#12". */
export type RefWriter = (ref: IssueRef) => string;

export const refText: RefWriter = (ref) => ref.reference;

/** Relation properties for an issue. Undefined when GitLab didn't report relations. */
export function relationFrontmatter(issue: Issue, write: RefWriter): Frontmatter | undefined {
  const r = issue.relations;
  if (!r) return undefined;
  const list = (refs: IssueRef[]) => [...new Set(refs.map(write))];
  return {
    [REL_KEY.parent]: r.parent ? write(r.parent) : null,
    [REL_KEY.children]: list(r.children),
    [REL_KEY.blockedBy]: list(r.blockedBy),
    [REL_KEY.blocking]: list(r.blocking),
    [REL_KEY.related]: list(r.related),
  };
}

/** Keys a note may change. */
export const EDITABLE = [
  KEY.title,
  KEY.state,
  KEY.list,
  KEY.labels,
  KEY.assignees,
  KEY.milestone,
  KEY.dueDate,
  KEY.weight,
  KEY.confidential,
] as const;

export type Frontmatter = Record<string, unknown>;

/**
 * The list a note names for an issue: the first label, assignee, milestone or iteration list it
 * is in (board order), else Open or Closed. GitLab can show an issue in several label lists;
 * the note keeps one.
 */
export function listOf(board: Board, issue: Issue): BoardList | undefined {
  const holding = board.lists.filter((l) => l.issues.some((i) => i.id === issue.id));
  return holding.find((l) => l.type !== "backlog" && l.type !== "closed") ?? holding[0];
}

export interface FrontmatterOptions {
  /** Tag prefix ("gl" → gl/label/bug). Empty: the tags property is left alone. */
  tagPrefix?: string;
  /** The note's current tags, to keep the user's own next to ours. */
  existingTags?: unknown;
  /** How to write relation references. Missing: relation properties are left alone. */
  writeRef?: RefWriter;
}

/** The managed frontmatter for an issue (every key present, null when empty, so it can be filled in). */
export function frontmatterFor(board: Board, issue: Issue, opts: FrontmatterOptions = {}): Frontmatter {
  const list = listOf(board, issue)?.title ?? (issue.state === "closed" ? "Closed" : "Open");
  const fm: Frontmatter = {
    [KEY.title]: issue.title,
    [KEY.reference]: issue.reference,
    [KEY.project]: issue.projectPath,
    [KEY.iid]: Number(issue.iid),
    [KEY.state]: issue.state === "closed" ? "closed" : "open",
    [KEY.list]: list,
    [KEY.labels]: issue.labels.map((l) => l.title),
    [KEY.assignees]: [...issue.assignees],
    [KEY.milestone]: issue.milestone ?? null,
    [KEY.dueDate]: issue.dueDate ?? null,
    [KEY.weight]: issue.weight ?? null,
    [KEY.confidential]: issue.confidential,
    [KEY.url]: issue.url || null,
  };
  if (opts.writeRef) Object.assign(fm, relationFrontmatter(issue, opts.writeRef) ?? {});
  if (opts.tagPrefix) fm[TAGS_KEY] = mergeTags(opts.existingTags, issueTags(issue, list, opts.tagPrefix), opts.tagPrefix);
  fm[KEY.archived] = false;
  fm[KEY.id] = issue.id;
  fm[KEY.board] = board.url;
  return fm;
}

/** What sync remembers about a note: only the keys that are sent back to GitLab. */
export function snapshotOf(fm: Frontmatter): Frontmatter {
  const out: Frontmatter = {};
  for (const k of EDITABLE) out[k] = fm[k] ?? null;
  return out;
}

export interface LocalDiff {
  changes: IssueChanges;
  /** The list to move the card to, when the note's `list` changed. */
  moveTo?: BoardList;
  errors: string[];
  /** Labels or milestone changed: their ids come from the project's choices. */
  needsChoices: boolean;
}

const text = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v).trim() || undefined;
  return undefined;
};

const strings = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map(text).filter((s): s is string => !!s);
  const s = text(v);
  return s ? s.split(",").map((x) => x.trim()).filter(Boolean) : [];
};

/**
 * What the user changed in a note since it was last synced. Only keys that differ from the
 * snapshot count, so values GitLab changed meanwhile are not pushed back. Pass the project's
 * labels and milestones when needsChoices came back true.
 */
export function localChanges(board: Board, issue: Issue, fm: Frontmatter, snapshot: Frontmatter, choices?: ProjectChoices): LocalDiff {
  const changes: IssueChanges = {};
  const errors: string[] = [];
  let needsChoices = false;
  const changed = (k: string) => k in fm && !same(fm[k], snapshot[k]);

  if (changed(KEY.title)) {
    const t = text(fm[KEY.title]);
    if (t) changes.title = t;
    else errors.push("title can't be empty");
  }
  if (changed(KEY.state)) {
    const s = text(fm[KEY.state])?.toLowerCase();
    if (s === "open" || s === "opened") changes.state = "opened";
    else if (s === "closed") changes.state = "closed";
    else errors.push(`state must be open or closed, not "${s ?? ""}"`);
  }
  if (changed(KEY.dueDate)) {
    const d = text(fm[KEY.dueDate]);
    if (!d) changes.dueDate = null;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(d)) changes.dueDate = d;
    else errors.push(`due_date "${d}" is not a date like 2026-12-31`);
  }
  if (changed(KEY.weight)) {
    const w = text(fm[KEY.weight]);
    const n = w === undefined ? null : Number(w);
    if (n === null || (Number.isInteger(n) && n >= 0)) changes.weight = n;
    else errors.push(`weight "${w}" is not a whole number`);
  }
  if (changed(KEY.confidential)) {
    const c = text(fm[KEY.confidential])?.toLowerCase();
    if (c === "true" || c === "false") changes.confidential = c === "true";
    else errors.push("confidential must be true or false");
  }
  if (changed(KEY.assignees)) changes.assignees = strings(fm[KEY.assignees]).map((a) => a.replace(/^@/, ""));

  if (changed(KEY.labels) || changed(KEY.milestone)) {
    if (!choices) needsChoices = true;
    else {
      if (changed(KEY.labels)) {
        const wanted = strings(fm[KEY.labels]);
        const missing = wanted.filter((t) => !choices.labels.some((l) => l.title.toLowerCase() === t.toLowerCase()));
        if (missing.length) errors.push(`no label ${missing.map((m) => `"${m}"`).join(", ")} in ${issue.projectPath}`);
        else changes.labels = wanted.map((t) => ({ ...choices.labels.find((l) => l.title.toLowerCase() === t.toLowerCase())! }));
      }
      if (changed(KEY.milestone)) {
        const m = text(fm[KEY.milestone]);
        const found = m ? choices.milestones.find((x) => x.title.toLowerCase() === m.toLowerCase()) : undefined;
        if (!m) changes.milestone = null;
        else if (found) changes.milestone = found;
        else errors.push(`no open milestone "${m}" in ${issue.projectPath}`);
      }
    }
  }

  let moveTo: BoardList | undefined;
  if (changed(KEY.list)) {
    const name = text(fm[KEY.list])?.toLowerCase();
    const target = board.lists.find((l) => l.title.toLowerCase() === name);
    if (!target) errors.push(`no list "${text(fm[KEY.list]) ?? ""}" on this board (lists: ${board.lists.map((l) => l.title).join(", ")})`);
    else if (!canDropOn(target)) errors.push(`issues can't be moved into "${target.title}" from Obsidian`);
    else if (target.id !== listOf(board, issue)?.id) moveTo = target;
  }
  return { changes, moveTo, errors, needsChoices };
}

/** Whether a note may hold edits to send, judged from the snapshot alone (no board needed). */
export function mayHaveEdits(fm: Frontmatter, snapshot: Frontmatter | undefined): boolean {
  if (!snapshot) return false;
  return EDITABLE.some((k) => k in fm && !same(fm[k], snapshot[k]));
}

/** Whether the note's managed keys already match. Used to skip needless writes. */
export function sameFrontmatter(current: Frontmatter, wanted: Frontmatter): boolean {
  return Object.keys(wanted).every((k) => same(current[k], wanted[k]));
}

export function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === undefined || v === "" ? null : v instanceof Date ? v.toISOString().slice(0, 10) : v);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

const UNSAFE = /[\\/:*?"<>|#^[\]]/g;

/** A readable, unique file name for a new note: "Fix login.md", or "Fix login (web#12).md" on a clash. */
export function noteFileName(issue: Issue, taken: Set<string>): string {
  // No leading dots: Obsidian hides dotfiles, so the note would be made again on every sync.
  const base =
    issue.title
      .replace(UNSAFE, " ")
      .replace(/\s+/g, " ")
      .replace(/^[.\s]+/, "")
      .slice(0, 100)
      .trim() || "Untitled";
  const project = issue.projectPath.split("/").pop() ?? "";
  const candidates = [base, `${base} (${project} ${issue.iid})`, `${base} (${issue.id.split("/").pop() ?? issue.iid})`];
  for (const c of candidates) {
    if (!taken.has(c.toLowerCase())) return `${c}.md`;
  }
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}.md`;
}

export function noteBody(issue: Issue): string {
  return issue.url ? `\n[Open in GitLab](${issue.url})\n\n` : "\n";
}
