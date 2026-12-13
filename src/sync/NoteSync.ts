import type { BoardEditor } from "../edit/BoardEditor";
import { issueKey } from "../links/refs";
import type { Board, Issue, ProjectChoices } from "../model";
import { wikilink } from "./graphFields";
import {
  frontmatterFor,
  KEY,
  listOf,
  localChanges,
  noteBody,
  noteFileName,
  refText,
  sameFrontmatter,
  snapshotOf,
  type Frontmatter,
  type RefWriter,
} from "./noteModel";

export interface NoteRecord {
  path: string;
  /** File name without folder or extension, for clash checks. */
  basename: string;
  frontmatter: Frontmatter;
}

/** The vault operations sync needs; Obsidian implements them, tests fake them. */
export interface NoteStore {
  list(folder: string): Promise<NoteRecord[]>;
  create(folder: string, fileName: string, frontmatter: Frontmatter, body: string): Promise<NoteRecord>;
  /** Set these keys, keeping every other key and the body as they are. */
  update(path: string, frontmatter: Frontmatter): Promise<void>;
}

/** Last frontmatter written for each issue, so user edits can be told apart from GitLab changes. */
export interface SnapshotStore {
  get(boardUrl: string, issueId: string): Frontmatter | undefined;
  set(boardUrl: string, issueId: string, fm: Frontmatter): void;
  save(): Promise<void>;
}

export interface SyncTarget {
  board: Board;
  editor: BoardEditor;
  /** A project's labels and milestones, for notes that change them. */
  choices(projectPath: string): Promise<ProjectChoices>;
}

export interface SyncReport {
  created: number;
  updated: number;
  pushed: number;
  errors: string[];
}

export interface NoteSyncOptions {
  /** Prefix for tags; empty leaves the tags property alone. */
  tagPrefix?: string;
}

/** Every distinct issue on a board, in list order. */
export function boardIssues(board: Board): Issue[] {
  const seen = new Set<string>();
  const out: Issue[] = [];
  for (const l of board.lists) {
    for (const i of l.issues) {
      if (!seen.has(i.id)) {
        seen.add(i.id);
        out.push(i);
      }
    }
  }
  return out;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Keeps one note per board issue in a folder, in both directions. */
export class NoteSync {
  constructor(
    private readonly store: NoteStore,
    private readonly snapshots: SnapshotStore,
    private readonly options: () => NoteSyncOptions = () => ({}),
  ) {}

  /**
   * Full sync: send note edits to GitLab first (so they aren't overwritten), then write GitLab's
   * current values into every note, creating notes for new issues. `board` must be fully loaded.
   */
  async syncAll(target: SyncTarget, folder: string): Promise<SyncReport> {
    const report: SyncReport = { created: 0, updated: 0, pushed: 0, errors: [] };
    const url = target.board.url;
    const notes = await this.store.list(folder);
    const byId = new Map<string, NoteRecord>();
    for (const n of notes) {
      const id = n.frontmatter[KEY.id];
      const board = n.frontmatter[KEY.board];
      if (typeof id !== "string" || (board !== undefined && board !== url)) continue;
      if (!byId.has(id)) byId.set(id, n);
    }

    for (const note of byId.values()) {
      const r = await this.push(target, note, false);
      report.pushed += r.pushed;
      report.errors.push(...r.errors);
    }
    await target.editor.settled();

    // Decide every issue's note first, so notes can link to each other (parent, blocked by, …).
    const taken = new Set(notes.map((n) => n.basename.toLowerCase()));
    const live = new Set<string>();
    const planned: { issue: Issue; note?: NoteRecord; fileName?: string }[] = [];
    const pathByKey = new Map<string, string>();
    for (const issue of boardIssues(target.board)) {
      live.add(issue.id);
      const note = byId.get(issue.id);
      // Closed issues get a note only once they have one; a board's Closed list can be long.
      if (!note && issue.state === "closed") continue;
      let path = note?.path;
      let fileName: string | undefined;
      if (!path) {
        fileName = noteFileName(issue, taken);
        taken.add(fileName.replace(/\.md$/, "").toLowerCase());
        path = `${folder}/${fileName}`;
      }
      planned.push({ issue, note, fileName });
      const key = issueKey(issue.projectPath, issue.iid);
      if (key) pathByKey.set(key, path);
    }
    const writeRef: RefWriter = (ref) => {
      const path = pathByKey.get(ref.reference.toLowerCase());
      return path ? wikilink(path) : refText(ref);
    };

    const { tagPrefix } = this.options();
    for (const { issue, note, fileName } of planned) {
      const fm = frontmatterFor(target.board, issue, { tagPrefix, existingTags: note?.frontmatter.tags, writeRef });
      try {
        if (note) {
          if (!sameFrontmatter(note.frontmatter, fm)) {
            await this.store.update(note.path, fm);
            report.updated++;
          }
        } else if (fileName) {
          await this.store.create(folder, fileName, fm, noteBody(issue));
          report.created++;
        }
      } catch (e) {
        report.errors.push(`${note?.basename ?? issue.title}: ${message(e)}`);
        continue;
      }
      this.snapshots.set(url, issue.id, snapshotOf(fm));
    }

    // Issues no longer on the board: keep the note (it may hold the user's writing) but mark it.
    for (const [id, note] of byId) {
      if (!live.has(id) && note.frontmatter[KEY.archived] !== true) {
        try {
          await this.store.update(note.path, { [KEY.archived]: true });
          report.updated++;
        } catch (e) {
          report.errors.push(`${note.basename}: ${message(e)}`);
        }
      }
    }
    await this.snapshots.save();
    return report;
  }

  /** Send one note's edits to GitLab, then rewrite its frontmatter from the issue (normalizing what was typed). */
  async push(target: SyncTarget, note: NoteRecord, save = true): Promise<{ pushed: number; errors: string[] }> {
    const url = target.board.url;
    const id = note.frontmatter[KEY.id];
    const issue = typeof id === "string" ? boardIssues(target.board).find((i) => i.id === id) : undefined;
    if (!issue) return { pushed: 0, errors: [] };
    const snapshot = this.snapshots.get(url, issue.id);
    if (!snapshot) return { pushed: 0, errors: [] }; // never synced: nothing to compare against

    let diff = localChanges(target.board, issue, note.frontmatter, snapshot);
    const errors: string[] = [];
    if (diff.needsChoices) {
      try {
        diff = localChanges(target.board, issue, note.frontmatter, snapshot, await target.choices(issue.projectPath));
      } catch (e) {
        errors.push(`couldn't load labels and milestones: ${message(e)}`);
      }
    }
    errors.push(...diff.errors);
    const hasChanges = Object.keys(diff.changes).length > 0 || !!diff.moveTo;
    if (!hasChanges && !errors.length) return { pushed: 0, errors: [] };

    let pushed = 0;
    if (diff.moveTo) {
      const from = listOf(target.board, issue);
      if (from && (await target.editor.move(issue.id, from.id, diff.moveTo.id, null))) pushed++;
    }
    if (Object.keys(diff.changes).length && (await target.editor.update(issue.id, diff.changes))) pushed++;
    await target.editor.settled();

    // Whatever happened, make the note show the issue's real state again, and remember it as the baseline.
    const current = boardIssues(target.board).find((i) => i.id === issue.id) ?? issue;
    const fm = frontmatterFor(target.board, current, { tagPrefix: this.options().tagPrefix, existingTags: note.frontmatter.tags });
    this.snapshots.set(url, issue.id, snapshotOf(fm));
    await this.store.update(note.path, fm);
    if (save) await this.snapshots.save();
    return { pushed, errors: errors.map((e) => `${note.basename}: ${e}`) };
  }
}
