import { Notice, normalizePath, TFile } from "obsidian";
import { BoardEditor } from "../edit/BoardEditor";
import type GitLabBoardsPlugin from "../main";
import type { Board, ProjectChoices } from "../model";
import type { SavedView } from "../settings";
import { normalizePrefix } from "./graphFields";
import { NoteSync, type SnapshotStore, type SyncReport, type SyncTarget } from "./NoteSync";
import { KEY, mayHaveEdits, same, type Frontmatter } from "./noteModel";
import { readNote, VaultNoteStore } from "./vaultStore";

const PUSH_DELAY_MS = 1500;
const SYNC_DELAY_MS = 2000;
const CACHE_MS = 5 * 60_000;

/** Snapshots per board address, then per issue id. */
export type SyncState = Record<string, Record<string, Frontmatter>>;

/** Glue between the sync engine and Obsidian: timers, the open boards, notices and settings. */
export class SyncManager {
  private readonly engine: NoteSync;
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly timers = new Map<string, number>();
  /** Fully loaded boards for views whose tab isn't open, by saved view id. */
  private readonly cache = new Map<string, { target: SyncTarget; at: number }>();

  constructor(private readonly plugin: GitLabBoardsPlugin) {
    // Plugin data is only rewritten when a snapshot really changed, so a sync that finds nothing
    // new leaves data.json alone (it is often under git or a sync service).
    let dirty = false;
    const snapshots: SnapshotStore = {
      get: (url, id) => plugin.settings.syncState[url]?.[id],
      set: (url, id, fm) => {
        const state = (plugin.settings.syncState[url] ??= {});
        if (state[id] && same(state[id], fm)) return;
        state[id] = fm;
        dirty = true;
      },
      save: async () => {
        if (!dirty) return;
        dirty = false;
        await plugin.saveData(plugin.settings);
      },
    };
    this.engine = new NoteSync(new VaultNoteStore(plugin.app), snapshots, () => ({ tagPrefix: normalizePrefix(plugin.settings.tagPrefix) }));
  }

  private view(id: string): SavedView | undefined {
    return this.plugin.settings.views.find((v) => v.id === id);
  }

  folderFor(id: string): string | undefined {
    const folder = this.view(id)?.notesFolder?.trim();
    return folder ? normalizePath(folder) : undefined;
  }

  /** Full sync of one board's notes, now. */
  syncBoard(id: string, quiet = false): Promise<SyncReport | undefined> {
    const folder = this.folderFor(id);
    if (!folder) return Promise.resolve(undefined);
    return this.exclusive(id, async () => {
      try {
        const { target, truncated } = await this.target(id, true);
        const report = await this.engine.syncAll(target, folder);
        this.afterWrite(id);
        if (truncated) report.errors.push("Some lists hold more than 500 issues; only the first 500 of each have notes.");
        if (report.errors.length) new Notice(`GitLab Boards: some notes weren't synced:\n${report.errors.join("\n")}`, 10000);
        else if (!quiet) {
          new Notice(`GitLab Boards: notes synced (${report.created} new, ${report.updated} updated, ${report.pushed} sent to GitLab).`);
        }
        return report;
      } catch (e) {
        new Notice(`GitLab Boards: note sync failed: ${e instanceof Error ? e.message : String(e)}`, 10000);
        return undefined;
      }
    });
  }

  /** Sync a little later, coalescing bursts (board loads and edits call this). */
  schedule(id: string): void {
    if (!this.folderFor(id)) return;
    this.debounce(`sync:${id}`, SYNC_DELAY_MS, () => void this.syncBoard(id, true));
  }

  /** A note changed: if it belongs to a synced board, send its edits to GitLab. */
  noteChanged(file: TFile): void {
    const id = this.boardForPath(file.path);
    if (!id) return;
    this.debounce(`push:${file.path}`, PUSH_DELAY_MS, () =>
      void this.exclusive(id, async () => {
        const current = this.plugin.app.vault.getAbstractFileByPath(file.path);
        if (!(current instanceof TFile)) return;
        const note = await readNote(this.plugin.app, current);
        const issueId = note.frontmatter[KEY.id];
        if (typeof issueId !== "string") return;
        const boardUrl = note.frontmatter[KEY.board];
        const snapshots = typeof boardUrl === "string" ? this.plugin.settings.syncState[boardUrl] : undefined;
        // Most changes are writing in the note's body: don't load the board for those.
        if (!mayHaveEdits(note.frontmatter, snapshots?.[issueId])) return;
        try {
          const { target } = await this.target(id, false);
          if (boardUrl !== undefined && boardUrl !== target.board.url) return;
          const result = await this.engine.push(target, note);
          if (result.errors.length) new Notice(`GitLab Boards: ${result.errors.join("\n")}`, 10000);
          if (result.pushed) this.afterWrite(id);
        } catch (e) {
          new Notice(`GitLab Boards: couldn't send note changes: ${e instanceof Error ? e.message : String(e)}`, 10000);
        }
      }),
    );
  }

  syncAllBoards(): void {
    const ids = this.plugin.settings.views.filter((v) => v.notesFolder?.trim()).map((v) => v.id);
    if (!ids.length) {
      new Notice("Set a notes folder for a board in Settings → GitLab Boards first.");
      return;
    }
    for (const id of ids) void this.syncBoard(id);
  }

  /** Boards loaded for sync or open in a tab, for commands that look at issues. */
  loadedBoards(): { id: string; board: Board }[] {
    const out = new Map<string, Board>();
    for (const v of this.plugin.boardViews()) if (v.currentBoard) out.set(v.savedViewId, v.currentBoard);
    for (const [id, c] of this.cache) if (!out.has(id)) out.set(id, c.target.board);
    return [...out].map(([id, board]) => ({ id, board }));
  }

  /**
   * A board with every card and its relations, for the dependency graph: the open tab's board or
   * the one note sync keeps (loading it if needed, or again when `fresh`).
   */
  async fullBoard(id: string, fresh: boolean): Promise<Board> {
    return this.exclusive(id, async () => (await this.target(id, fresh)).target.board);
  }

  unload(): void {
    for (const t of this.timers.values()) window.clearTimeout(t);
    this.timers.clear();
  }

  private boardForPath(path: string): string | undefined {
    for (const v of this.plugin.settings.views) {
      const folder = this.folderFor(v.id);
      if (folder && path.startsWith(folder + "/")) return v.id;
    }
    return undefined;
  }

  /**
   * The board to sync against, fully loaded. An open tab's board is used (and filled in), so the
   * board and the notes stay in step; otherwise a cached copy with its own editor.
   */
  private async target(id: string, fresh: boolean): Promise<{ target: SyncTarget; truncated: boolean }> {
    const client = this.plugin.client();
    const choiceCache = new Map<string, Promise<ProjectChoices>>();
    const choices = (path: string) => {
      if (!choiceCache.has(path)) choiceCache.set(path, client.projectChoices(path));
      return choiceCache.get(path) as Promise<ProjectChoices>;
    };
    const view = this.plugin.boardViews().find((v) => v.savedViewId === id && v.currentBoard);
    if (view?.currentBoard) {
      await view.editor.settled();
      const truncated = await client.loadAll(view.currentBoard);
      await client.loadRelations(view.currentBoard);
      view.redraw();
      return { target: { board: view.currentBoard, editor: view.editor, choices }, truncated };
    }

    const cached = this.cache.get(id);
    if (cached && !fresh && Date.now() - cached.at < CACHE_MS) return { target: cached.target, truncated: false };
    if (cached) await cached.target.editor.settled();

    const saved = this.view(id);
    if (!saved) throw new Error("This board was removed in settings.");
    const board = await client.board({ kind: saved.kind, fullPath: saved.fullPath }, saved.boardId, 100);
    const truncated = await client.loadAll(board);
    await client.loadRelations(board);
    const entry: { target: SyncTarget; at: number } = {
      target: {
        board,
        choices,
        editor: new BoardEditor(
          () => this.plugin.client(),
          () => entry.target.board,
          {
            changed: () => undefined,
            failed: (msg) => new Notice(`GitLab didn't accept a note change: ${msg}`, 8000),
            reload: () => undefined,
          },
        ),
      },
      at: Date.now(),
    };
    this.cache.set(id, entry);
    await this.plugin.rememberName(id, board.name);
    return { target: entry.target, truncated };
  }

  private afterWrite(id: string): void {
    for (const v of this.plugin.boardViews()) if (v.savedViewId === id) v.redraw();
  }

  /** One sync or push per board at a time. */
  private exclusive<T>(id: string, work: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(id) ?? Promise.resolve();
    const next = prev.then(work, work);
    this.queues.set(
      id,
      next.catch(() => undefined),
    );
    return next;
  }

  private debounce(key: string, ms: number, fn: () => void): void {
    const old = this.timers.get(key);
    if (old) window.clearTimeout(old);
    this.timers.set(
      key,
      window.setTimeout(() => {
        this.timers.delete(key);
        fn();
      }, ms),
    );
  }
}
