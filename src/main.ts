import { Notice, Plugin, requestUrl, SuggestModal, TFile, type App, type Editor } from "obsidian";
import { LinkIndex } from "./links/LinkIndex";
import { HOVER_SOURCE } from "./links/linksUi";
import { LinksView, VIEW_TYPE_LINKS } from "./links/LinksView";
import { issueKey, linkMentions, shortLabel } from "./links/refs";
import { listOf } from "./sync/noteModel";
import type { Issue } from "./model";
import { applyGraphColors } from "./graph/applyColors";
import { GraphView, VIEW_TYPE_GRAPH } from "./graph/GraphView";
import { colorGroups, colorTargets, type ColorTarget } from "./graph/graphColors";
import { normalizePrefix } from "./sync/graphFields";
import { SyncManager } from "./sync/SyncManager";
import { GitLabClient, type Transport } from "./gitlab/client";
import { gidNumber, normalizeHost, type BoardAddress } from "./gitlab/host";
import type { BoardSummary } from "./model";
import { DEFAULT_SETTINGS, GitLabBoardsSettingTab, newViewId, type GitLabBoardsSettings } from "./settings";
import { BoardView, VIEW_TYPE_GITLAB } from "./ui/BoardView";
import { refreshBoardCanvas, showBoardCanvas, trackCanvasRenames } from "./canvas/canvasFile";
import type { CanvasBoard } from "./canvas/boardCanvas";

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
  links!: LinkIndex;
  private indexedHost?: string;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.sync = new SyncManager(this);
    this.register(() => this.sync.unload());
    this.links = new LinkIndex(this.app, () => this.host());
    this.register(() => this.links.unload());
    this.registerEvent(
      this.app.metadataCache.on("changed", (file, data) => {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        this.sync.noteChanged(file);
        this.links.update(file, data);
      }),
    );
    this.registerEvent(this.app.metadataCache.on("resolved", () => this.links.linksResolved()));
    this.registerEvent(this.app.vault.on("delete", (file) => this.links.delete(file.path)));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.links.rename(oldPath, file.path)));
    this.app.workspace.onLayoutReady(() => void this.links.build());
    this.registerView(VIEW_TYPE_LINKS, (leaf) => new LinksView(leaf, this));
    this.registerView(VIEW_TYPE_GRAPH, (leaf) => new GraphView(leaf, this));
    this.addCommand({ id: "open-graph", name: "Open board dependency graph", callback: () => this.pickView((id) => void this.openGraph(id)) });
    this.registerHoverLinkSource(HOVER_SOURCE, { display: "GitLab Boards", defaultMod: true });
    this.addCommand({ id: "open-links-pane", name: "Show GitLab links for the current note", callback: () => void this.openLinksPane() });
    this.addCommand({
      id: "link-mentions",
      name: "Link GitLab mentions in this note to issue notes",
      editorCallback: (editor, ctx) => this.linkMentionsIn(editor, ctx.file),
    });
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
    this.addCommand({
      id: "open-as-canvas",
      name: "Open current board as canvas",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(BoardView);
        if (!view) return false;
        if (!checking) view.openCanvas();
        return true;
      },
    });
    trackCanvasRenames(this, () => this.settings, () => this.saveData(this.settings));
  }

  /** Writes a board's canvas and opens it. */
  showCanvas(viewId: string, board: CanvasBoard): Promise<void> {
    return showBoardCanvas(this.app, this.settings, () => this.saveData(this.settings), viewId, board);
  }

  /** Updates a board's canvas, when it has one. */
  refreshCanvas(viewId: string, board: CanvasBoard): Promise<void> {
    return refreshBoardCanvas(this.app, this.settings, () => this.saveData(this.settings), viewId, board);
  }

  /** The GitLab address in use, e.g. https://gitlab.com. */
  host(): string {
    return normalizeHost(this.settings.host) ?? "";
  }

  client(): GitLabClient {
    return new GitLabClient({ host: this.host(), token: this.settings.token }, obsidianTransport);
  }

  /** An issue on a loaded board, by key (group/project#12) or global id. */
  findIssue(key: string | undefined, id: string | undefined): { issue: Issue; viewId: string; boardName: string; list?: string } | undefined {
    for (const { id: viewId, board } of this.sync.loadedBoards()) {
      for (const list of board.lists) {
        const issue = list.issues.find((i) => (id && i.id === id) || (key && issueKey(i.projectPath, i.iid) === key));
        if (issue) return { issue, viewId, boardName: board.name, list: listOf(board, issue)?.title };
      }
    }
    return undefined;
  }

  /** Open the edit dialog for an issue on an open board tab. False if no open board has it. */
  editIssue(viewId: string, issueId: string): boolean {
    return this.boardViews().some((v) => v.savedViewId === viewId && v.openIssueById(issueId));
  }

  /** The saved board whose address a note records. */
  viewForBoardUrl(url: string | undefined): string | undefined {
    if (!url) return undefined;
    return this.sync.loadedBoards().find((b) => b.board.url === url)?.id;
  }

  async openLinksPane(): Promise<void> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_LINKS)[0];
    if (!leaf) {
      const right = this.app.workspace.getRightLeaf(false);
      if (!right) return;
      leaf = right;
      await leaf.setViewState({ type: VIEW_TYPE_LINKS, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
  }

  /** Turn bare GitLab mentions in the open note into links to the issues' notes. */
  private linkMentionsIn(editor: Editor, file: TFile | null): void {
    if (!file) return;
    const result = linkMentions(editor.getValue(), this.host(), (key) => {
      const note = this.links.itemNote(undefined, key);
      if (!note || note.path === file.path) return undefined;
      return `[[${this.app.metadataCache.fileToLinktext(note, file.path)}|${shortLabel(key)}]]`;
    });
    if (!result.count) {
      new Notice("No GitLab mentions here that have an issue note.");
      return;
    }
    editor.setValue(result.text);
    new Notice(`Linked ${result.count} mention${result.count === 1 ? "" : "s"} to issue notes.`);
  }

  boardViews(): BoardView[] {
    return this.app.workspace
      .getLeavesOfType(VIEW_TYPE_GITLAB)
      .map((l) => l.view)
      .filter((v): v is BoardView => v instanceof BoardView);
  }

  pickView(then: (id: string) => void = (id) => void this.openView(id)): void {
    const views = this.settings.views;
    if (!views.length) {
      new Notice("Add a board in Settings → GitLab Boards first.");
      return;
    }
    if (views.length === 1) then(views[0].id);
    else new Picker(this.app, views, "Pick a GitLab board", (v) => v.name, (v) => v.fullPath, (v) => then(v.id)).open();
  }

  async openGraph(id: string): Promise<void> {
    const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_GRAPH).find((l) => l.view.getState().id === id);
    const leaf = existing ?? this.app.workspace.getLeaf("tab");
    if (!existing) await leaf.setViewState({ type: VIEW_TYPE_GRAPH, active: true, state: { id } });
    await this.app.workspace.revealLeaf(leaf);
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
    this.settings.canvases = { ...(this.settings.canvases ?? {}) };
    this.indexedHost = this.host();
  }

  async saveSettings(): Promise<void> {
    const hostBefore = this.indexedHost;
    await this.saveData(this.settings);
    // Mentions are read against the GitLab address: a new address means reading the vault again.
    this.indexedHost = this.host();
    if (hostBefore !== undefined && hostBefore !== this.indexedHost && this.links?.isReady) void this.links.build();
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
