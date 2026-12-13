import { Notice, Plugin, requestUrl, SuggestModal, TFile, type App } from "obsidian";
import { applyGraphColors } from "./graph/applyColors";
import { colorGroups, colorTargets, type ColorTarget } from "./graph/graphColors";
import { normalizePrefix } from "./sync/graphFields";
import { SyncManager } from "./sync/SyncManager";
import { GitLabClient, type Transport } from "./gitlab/client";
import { gidNumber, normalizeHost, type BoardAddress } from "./gitlab/host";
import type { BoardSummary } from "./model";
import { DEFAULT_SETTINGS, GitLabBoardsSettingTab, newViewId, type GitLabBoardsSettings } from "./settings";
import { BoardView, VIEW_TYPE_GITLAB } from "./ui/BoardView";

/** requestUrl goes through Obsidian's network layer, which avoids CORS and works on mobile. */
const obsidianTransport: Transport = async ({ url, method, headers, body }) => {
  const res = await requestUrl({ url, method, headers, body, throw: false });
  let json: unknown = null;
  try {
    json = res.json;
  } catch {
    json = { message: res.text };
  }
  return { status: res.status, json, headers: res.headers };
};

export default class GitLabBoardsPlugin extends Plugin {
  settings: GitLabBoardsSettings = DEFAULT_SETTINGS;
  sync!: SyncManager;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.sync = new SyncManager(this);
    this.register(() => this.sync.unload());
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile && file.extension === "md") this.sync.noteChanged(file);
      }),
    );
    this.addCommand({ id: "sync-notes", name: "Sync board notes", callback: () => this.sync.syncAllBoards() });
    this.addCommand({ id: "color-graph", name: "Color the graph view by list, label, assignee, milestone or state", callback: () => this.pickGraphColors() });
    this.registerView(VIEW_TYPE_GITLAB, (leaf) => new BoardView(leaf, this));
    this.addSettingTab(new GitLabBoardsSettingTab(this.app, this));
    this.addRibbonIcon("square-kanban", "Open GitLab board", () => this.pickView());
    this.addCommand({ id: "open-board", name: "Open board", callback: () => this.pickView() });
    this.addCommand({
      id: "refresh-boards",
      name: "Refresh open boards",
      callback: () => this.boardViews().forEach((v) => void v.reload()),
    });
  }

  client(): GitLabClient {
    return new GitLabClient({ host: normalizeHost(this.settings.host) ?? "", token: this.settings.token }, obsidianTransport);
  }

  boardViews(): BoardView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_GITLAB)
      .map((l) => l.view)
      .filter((v): v is BoardView => v instanceof BoardView);
  }

  pickView(): void {
    const views = this.settings.views;
    if (!views.length) {
      new Notice("Add a board in Settings → GitLab Boards first.");
      return;
    }
    if (views.length === 1) void this.openView(views[0].id);
    else new Picker(this.app, views, "Pick a GitLab board", (v) => v.name, (v) => v.fullPath, (v) => void this.openView(v.id)).open();
  }

  async openView(id: string): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_GITLAB).find((l) => l.view.getState().id === id);
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: VIEW_TYPE_GITLAB, active: true, state: { id } });
    await this.app.workspace.revealLeaf(leaf);
  }

  /**
   * Saves a board from what "Add a board" parsed. A project or group path without a board number
   * lists its boards: one is added straight away, several open a picker. Returns true once saved.
   */
  async addBoard(address: BoardAddress): Promise<boolean> {
    let { kind, boardId } = address;
    const { fullPath } = address;
    let name = boardId ? `Board ${boardId}` : "";
    if (!kind || !boardId) {
      let found: { parent: { kind: "project" | "group" }; boards: BoardSummary[] };
      try {
        found = await this.client().boards(fullPath, kind);
      } catch (e) {
        new Notice(e instanceof Error ? e.message : String(e), 8000);
        return false;
      }
      kind = found.parent.kind;
      const boards = boardId ? found.boards.filter((b) => gidNumber(b.id) === boardId) : found.boards;
      if (!boards.length) {
        new Notice(boardId ? `Board ${boardId} isn't in ${fullPath}.` : `${fullPath} has no boards yet.`);
        return false;
      }
      const chosen =
        boards.length === 1
          ? boards[0]
          : await new Promise<BoardSummary | undefined>((resolve) =>
              new Picker(this.app, boards, `Pick a board in ${fullPath}`, (b) => b.name, (b) => `Board ${gidNumber(b.id) ?? ""}`, resolve, () =>
                resolve(undefined),
              ).open(),
            );
      if (!chosen) return false;
      boardId = gidNumber(chosen.id);
      name = chosen.name;
    }
    if (!boardId) return false;
    const views = this.settings.views;
    if (views.some((v) => v.kind === kind && v.fullPath === fullPath && v.boardId === boardId)) {
      new Notice("That board is already in the list.");
      return false;
    }
    views.push({ id: newViewId(views), name, kind, fullPath, boardId });
    await this.saveSettings();
    return true;
  }

  /** Asks which board and what to colour by, then writes Obsidian's graph colour groups. */
  pickGraphColors(): void {
    const prefix = normalizePrefix(this.settings.tagPrefix);
    if (!prefix) {
      new Notice("Graph colors use the issue notes' tags. Set a tag prefix in Settings → GitLab Boards first.");
      return;
    }
    const synced = this.settings.views.filter((v) => v.notesFolder?.trim());
    if (!synced.length) {
      new Notice("Turn on note sync for a board first (Settings → GitLab Boards → Notes folder).");
      return;
    }
    const choose = async (viewId: string) => {
      let board = this.sync.loadedBoards().find((b) => b.id === viewId)?.board;
      if (!board) {
        await this.sync.syncBoard(viewId, true);
        board = this.sync.loadedBoards().find((b) => b.id === viewId)?.board;
      }
      if (!board) return;
      const targets = colorTargets(board);
      if (!targets.length) {
        new Notice("This board has no issues to color by yet.");
        return;
      }
      new Picker(this.app, targets, "Color the graph by…", (t: ColorTarget) => t.name, (t) => t.values.map((v) => v.value).slice(0, 6).join(", "), (t) => {
        void applyGraphColors(this.app, colorGroups(prefix, t), prefix).then((live) =>
          new Notice(`Graph colored by ${t.name}.${live ? "" : " Reopen the graph view to see it."}`),
        );
      }).open();
    };
    if (synced.length === 1) void choose(synced[0].id);
    else new Picker(this.app, synced, "Pick a board", (v) => v.name, (v) => v.notesFolder ?? "", (v) => void choose(v.id)).open();
  }

  /** A board added by number gets its real name after the first load. */
  async rememberName(id: string, name: string): Promise<void> {
    const saved = this.settings.views.find((v) => v.id === id);
    if (saved && saved.name !== name && /^Board \d+$/.test(saved.name)) {
      saved.name = name;
      await this.saveData(this.settings);
    }
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<GitLabBoardsSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...saved };
    this.settings.views = [...(this.settings.views ?? [])];
    this.settings.syncState = { ...(this.settings.syncState ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    this.boardViews().forEach((v) => v.scheduleRefresh());
  }
}

/** A searchable pick list. onCancel runs when it closes without a pick. */
class Picker<T> extends SuggestModal<T> {
  private picked = false;

  constructor(
    app: App,
    private readonly items: T[],
    placeholder: string,
    private readonly title: (t: T) => string,
    private readonly detail: (t: T) => string,
    private readonly onPick: (t: T) => void,
    private readonly onCancel?: () => void,
  ) {
    super(app);
    this.setPlaceholder(placeholder);
  }

  getSuggestions(query: string): T[] {
    const q = query.toLowerCase();
    return this.items.filter((t) => `${this.title(t)}\n${this.detail(t)}`.toLowerCase().includes(q));
  }

  renderSuggestion(t: T, el: HTMLElement): void {
    el.createDiv({ text: this.title(t) });
    el.createEl("small", { cls: "glb-muted", text: this.detail(t) });
  }

  onChooseSuggestion(t: T): void {
    this.picked = true;
    this.onPick(t);
  }

  onClose(): void {
    super.onClose();
    // onChooseSuggestion runs after close; wait a tick so a pick isn't reported as a cancel.
    window.setTimeout(() => {
      if (!this.picked) this.onCancel?.();
    }, 0);
  }
}
