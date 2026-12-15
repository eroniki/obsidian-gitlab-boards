import { ItemView, Menu, Notice, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { BoardEditor } from "../edit/BoardEditor";
import { canCreateIn, canDropOn } from "../edit/moves";
import type GitLabBoardsPlugin from "../main";
import type { Board, BoardList, Issue } from "../model";
import { linksBadge, openNote } from "../links/linksUi";
import { IssueModal, NewIssueModal } from "./modals";
import { clampRefreshMinutes, type SavedView } from "../settings";
import { countText, labelTextColor, overLimit, quickFilter } from "../views/board";
import { gitlabCanvas } from "../canvas/fromGitLab";
import type { CanvasBoard } from "../canvas/boardCanvas";

export const VIEW_TYPE_GITLAB = "gitlab-boards-view";

/** Marks a drag as one of our cards, so a file or text dragged over a list is not taken for one. */
const DRAG_TYPE = "application/x-gitlab-boards-card";

interface State {
  id?: string;
}

export class BoardView extends ItemView {
  private viewId = "";
  private board?: Board;
  private error?: string;
  private loading = false;
  private quick = "";
  private refreshTimer?: number;
  private loadSeq = 0;
  /** Lists the user opened or folded here, by list id; the rest follow the board's own setting. */
  private folded = new Map<string, boolean>();
  /** Lists fetching another page right now. */
  private loadingMore = new Set<string>();
  /** The parts a reload updates in place, so the filter box keeps focus and the board keeps its scroll. */
  private parts?: { title: HTMLElement; subtitle: HTMLElement; refresh: HTMLElement; body: HTMLElement };
  /** The card being dragged and the list it came from. */
  private drag?: { issueId: string; listId: string };
  /** A render was asked for during a drag; it runs when the drag ends. */
  private renderQueued = false;
  private reloadQueued = false;
  readonly editor: BoardEditor;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitLabBoardsPlugin) {
    super(leaf);
    this.editor = new BoardEditor(
      () => this.plugin.client(),
      () => this.board,
      {
        changed: () => this.update(),
        failed: (msg) => new Notice(msg, 8000),
        reload: () => this.queueReload(),
        written: () => this.plugin.sync.schedule(this.viewId),
      },
    );
  }

  /** Reload once the queued writes are done, so a load can't show the board from before them. */
  private queueReload(): void {
    if (this.reloadQueued) return;
    this.reloadQueued = true;
    void this.editor.settled().then(() => {
      this.reloadQueued = false;
      void this.reload();
    });
  }

  get savedViewId(): string {
    return this.viewId;
  }

  /** The board on screen, once loaded. */
  get currentBoard(): Board | undefined {
    return this.board;
  }

  /** Draw again after something outside the view (note sync) changed the board. */
  redraw(): void {
    this.update();
  }

  private saved(): SavedView | undefined {
    return this.plugin.settings.views.find((v) => v.id === this.viewId);
  }

  getViewType(): string {
    return VIEW_TYPE_GITLAB;
  }

  getDisplayText(): string {
    return this.saved()?.name ?? "GitLab board";
  }

  getIcon(): string {
    return "square-kanban";
  }

  getState(): Record<string, unknown> {
    return { id: this.viewId };
  }

  async setState(state: State, result: ViewStateResult): Promise<void> {
    const changed = state.id !== this.viewId;
    this.viewId = state.id ?? "";
    await super.setState(state, result);
    if (changed) {
      this.board = undefined;
      this.error = undefined;
      this.folded.clear();
      await this.reload();
    } else this.render();
  }

  async onOpen(): Promise<void> {
    this.render();
    this.scheduleRefresh();
    this.register(this.plugin.links.onChange(() => this.update()));
  }

  /** Open the edit dialog for an issue on this board. False if the board doesn't have it. */
  openIssueById(id: string): boolean {
    const issue = this.board?.lists.flatMap((l) => l.issues).find((i) => i.id === id);
    if (issue) this.openIssue(issue);
    return !!issue;
  }

  async onClose(): Promise<void> {
    if (this.refreshTimer) window.clearInterval(this.refreshTimer);
  }

  scheduleRefresh(): void {
    if (this.refreshTimer) window.clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
    const minutes = clampRefreshMinutes(this.plugin.settings.refreshMinutes);
    if (minutes > 0) {
      // Cleared in onClose and whenever the setting changes.
      // An automatic refresh waits for a quiet moment: no drag and no edit on its way.
      this.refreshTimer = window.setInterval(() => {
        if (!this.drag && this.editor.pending === 0) void this.reload();
      }, minutes * 60_000);
    }
  }

  async reload(): Promise<void> {
    const saved = this.saved();
    const seq = ++this.loadSeq;
    if (!saved) {
      this.error = "This board was removed in settings.";
      this.update();
      return;
    }
    this.loading = true;
    this.update();
    try {
      await this.editor.settled();
      const revision = this.editor.revision;
      const board = await this.plugin.client().board({ kind: saved.kind, fullPath: saved.fullPath }, saved.boardId);
      // A newer load started meanwhile: drop this answer so a late reply can't overwrite it.
      if (seq !== this.loadSeq) return;
      // An edit started while loading: this answer may predate it, so load again after it.
      if (revision !== this.editor.revision) {
        this.queueReload();
        return;
      }
      this.board = board;
      this.loadingMore.clear();
      this.error = undefined;
      await this.plugin.rememberName(saved.id, board.name);
      this.plugin.sync.schedule(saved.id);
      const canvas = this.canvasBoard();
      if (canvas) await this.plugin.refreshCanvas(saved.id, canvas);
    } catch (e) {
      if (seq !== this.loadSeq) return;
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      if (seq === this.loadSeq) {
        this.loading = false;
        this.update();
      }
    }
  }

  private async loadMore(list: BoardList): Promise<void> {
    const board = this.board;
    if (!board || this.loadingMore.has(list.id)) return;
    const seq = this.loadSeq;
    this.loadingMore.add(list.id);
    this.update();
    try {
      await this.plugin.client().loadMore(board, list);
    } catch (e) {
      if (seq === this.loadSeq) this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.loadingMore.delete(list.id);
      // A reload replaced the board meanwhile: the page went into the old one, which nobody shows.
      if (seq === this.loadSeq) this.update();
    }
  }

  /** The board as the shared board canvas (the quick filter aside). */
  private canvasBoard(): CanvasBoard | undefined {
    if (!this.board) return undefined;
    return gitlabCanvas(this.board, (issue) => this.plugin.links.itemNote(issue.id, undefined)?.path);
  }

  /** Writes this board to a .canvas file in the vault and opens it in Obsidian's Canvas. */
  openCanvas(): void {
    const board = this.canvasBoard();
    if (!board) {
      new Notice("Load the board first.");
      return;
    }
    void this.plugin.showCanvas(this.viewId, board);
  }

  /** Builds the whole view. Reloads use update(), which leaves the filter box alone. */
  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("glb-root");

    const header = root.createDiv({ cls: "glb-header" });
    const titleRow = header.createDiv({ cls: "glb-title-row" });
    const titleBox = titleRow.createDiv({ cls: "glb-title-box" });
    const title = titleBox.createEl("h3", { cls: "glb-title" });
    const subtitle = titleBox.createDiv({ cls: "glb-muted glb-subtitle" });
    const graph = titleRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Dependency graph" } });
    setIcon(graph, "git-fork");
    graph.onclick = () => void this.plugin.openGraph(this.viewId);
    const canvas = titleRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Open as canvas" } });
    setIcon(canvas, "layout-grid");
    canvas.onclick = () => this.openCanvas();
    const refresh = titleRow.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Refresh" } });
    setIcon(refresh, "refresh-cw");
    refresh.onclick = () => void this.reload();

    const controls = header.createDiv({ cls: "glb-filter-row" });
    const filter = controls.createEl("input", {
      cls: "glb-quick-filter",
      type: "search",
      placeholder: "Filter by title, #number, label, @assignee, milestone…",
    });
    filter.value = this.quick;
    filter.oninput = () => {
      this.quick = filter.value;
      this.renderBody(body);
    };
    const body = root.createDiv({ cls: "glb-body" });
    this.parts = { title, subtitle, refresh, body };
    this.update();
  }

  /** Refreshes the title, spinner and body in place. */
  private update(): void {
    // Rebuilding mid-drag would remove the card being dragged; dragend renders instead.
    if (this.drag) {
      this.renderQueued = true;
      return;
    }
    const parts = this.parts;
    if (!parts || !parts.body.isConnected) {
      this.render();
      return;
    }
    const { title, subtitle, refresh, body } = parts;
    const board = this.board;
    const saved = this.saved();
    title.empty();
    if (board?.url) title.createEl("a", { text: board.name, href: board.url });
    else title.setText(board?.name ?? saved?.name ?? "GitLab board");
    subtitle.setText(saved ? saved.fullPath : "");
    refresh.toggleClass("glb-spinning", this.loading);
    this.renderBody(body);
  }

  private renderBody(body: HTMLElement): void {
    const { scrollTop, scrollLeft } = body;
    const listScroll = new Map<string, number>();
    body.querySelectorAll<HTMLElement>(".glb-cards[data-list]").forEach((el) => listScroll.set(el.dataset.list ?? "", el.scrollTop));
    this.fillBody(body);
    body.scrollTop = scrollTop;
    body.scrollLeft = scrollLeft;
    body.querySelectorAll<HTMLElement>(".glb-cards[data-list]").forEach((el) => (el.scrollTop = listScroll.get(el.dataset.list ?? "") ?? 0));
  }

  private fillBody(body: HTMLElement): void {
    body.empty();
    if (this.error) body.createDiv({ cls: "glb-error", text: this.error });
    const board = this.board;
    if (!board) {
      if (!this.error) body.createDiv({ cls: "glb-empty", text: this.loading ? "Loading…" : "Nothing loaded yet." });
      return;
    }
    if (!board.lists.length) {
      body.createDiv({ cls: "glb-empty", text: "This board has no lists." });
      return;
    }
    const boardEl = body.createDiv({ cls: "glb-board" });
    for (const list of board.lists) this.renderList(boardEl, list);
  }

  private renderList(boardEl: HTMLElement, list: BoardList): void {
    const folded = this.folded.get(list.id) ?? list.collapsed;
    const col = boardEl.createDiv({ cls: "glb-column" });
    col.toggleClass("is-folded", folded);
    if (list.color) col.setCssProps({ "--glb-list-color": list.color });

    const head = col.createDiv({ cls: "glb-column-header", attr: { "aria-label": folded ? "Expand list" : "Collapse list" } });
    const chevron = head.createSpan({ cls: "glb-chevron" });
    setIcon(chevron, folded ? "chevron-right" : "chevron-down");
    head.onclick = () => {
      this.folded.set(list.id, !folded);
      this.update();
    };
    if (list.color) head.createSpan({ cls: "glb-swatch" });
    head.createSpan({ cls: "glb-column-title", text: list.title });
    const issues = quickFilter(list.issues, this.quick);
    const count = head.createSpan({ cls: "glb-count", text: countText(list, issues.length, !!this.quick.trim()) });
    if (overLimit(list)) {
      count.addClass("is-over");
      count.setAttr("aria-label", `Over the limit of ${list.maxIssueCount}`);
    }
    if (folded) return;
    if (canCreateIn(list)) {
      const add = head.createEl("button", { cls: "clickable-icon glb-add", attr: { "aria-label": "New issue" } });
      setIcon(add, "plus");
      add.onclick = (e) => {
        e.stopPropagation();
        this.newIssue(list);
      };
    }

    const cards = col.createDiv({ cls: "glb-cards", attr: { "data-list": list.id } });
    if (canDropOn(list)) this.dropTarget(col, cards, list);
    for (const issue of issues) this.renderCard(cards, issue, list);
    if (!issues.length && !list.endCursor) cards.createDiv({ cls: "glb-empty glb-small", text: this.quick.trim() ? "No matches." : "No issues." });
    if (list.endCursor) {
      const busy = this.loadingMore.has(list.id);
      const more = cards.createEl("button", { cls: "glb-more", text: busy ? "Loading…" : "Load more" });
      more.disabled = busy;
      more.onclick = () => void this.loadMore(list);
    }
  }

  private dropTarget(col: HTMLElement, cards: HTMLElement, list: BoardList): void {
    col.ondragover = (e) => {
      if (!this.drag || !e.dataTransfer?.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      col.addClass("glb-drop-target");
    };
    col.ondragleave = (e) => {
      if (!col.contains(e.relatedTarget as Node | null)) col.removeClass("glb-drop-target");
    };
    col.ondrop = (e) => {
      e.preventDefault();
      col.removeClass("glb-drop-target");
      const drag = this.drag;
      this.endDrag();
      if (!drag || !e.dataTransfer?.types.includes(DRAG_TYPE)) return;
      const above = dropAnchor(cards, e.clientY, drag.issueId);
      void this.editor.move(drag.issueId, drag.listId, list.id, above);
    };
  }

  private endDrag(): void {
    this.drag = undefined;
    if (this.renderQueued) {
      this.renderQueued = false;
      this.update();
    }
  }

  private openIssue(issue: Issue): void {
    new IssueModal(this.app, issue, this.editor, () => this.plugin.client(), this.plugin.links).open();
  }

  private newIssue(list: BoardList): void {
    const saved = this.saved();
    if (!saved) return;
    const project = saved.kind === "project" ? saved.fullPath : undefined;
    const group = saved.kind === "group" ? saved.fullPath : undefined;
    new NewIssueModal(this.app, list, project, group, this.editor, () => this.plugin.client()).open();
  }

  private issueMenu(e: MouseEvent, issue: Issue, list: BoardList): void {
    e.preventDefault();
    e.stopPropagation();
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Edit…").setIcon("pencil").onClick(() => this.openIssue(issue)));
    if (issue.url) menu.addItem((i) => i.setTitle("Open in GitLab").setIcon("external-link").onClick(() => window.open(issue.url)));
    const note = this.plugin.links.itemNote(issue.id, undefined);
    if (note) menu.addItem((i) => i.setTitle("Open issue note").setIcon("sticky-note").onClick((ev) => openNote(this.app, note, ev)));
    menu.addItem((i) => i.setTitle("Copy reference").setIcon("copy").onClick(() => void navigator.clipboard.writeText(issue.reference)));
    const targets = (this.board?.lists ?? []).filter((l) => l.id !== list.id && canDropOn(l));
    if (targets.length) {
      menu.addSeparator();
      for (const t of targets) {
        menu.addItem((i) => i.setTitle(`Move to ${t.title}`).onClick(() => void this.editor.move(issue.id, list.id, t.id, null)));
      }
    }
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle(issue.state === "closed" ? "Reopen" : "Close")
        .setIcon(issue.state === "closed" ? "rotate-ccw" : "check-circle")
        .onClick(() => void this.editor.update(issue.id, { state: issue.state === "closed" ? "opened" : "closed" })),
    );
    menu.showAtMouseEvent(e);
  }

  private renderCard(parent: HTMLElement, issue: Issue, list: BoardList): void {
    const card = parent.createDiv({ cls: "glb-card", attr: { "data-issue-id": issue.id, draggable: "true" } });
    card.toggleClass("is-closed", issue.state === "closed");
    card.ondragstart = (e) => {
      this.drag = { issueId: issue.id, listId: list.id };
      e.dataTransfer?.setData("text/plain", issue.url || issue.reference);
      e.dataTransfer?.setData(DRAG_TYPE, issue.id);
      card.addClass("is-dragging");
    };
    card.ondragend = () => {
      card.removeClass("is-dragging");
      this.endDrag();
    };
    card.oncontextmenu = (e) => this.issueMenu(e, issue, list);
    card.onclick = (e) => {
      if ((e.target as HTMLElement).closest("a, button")) return;
      this.openIssue(issue);
    };
    const more = card.createEl("button", { cls: "clickable-icon glb-card-more", attr: { "aria-label": "Issue actions" } });
    setIcon(more, "more-horizontal");
    more.onclick = (e) => this.issueMenu(e, issue, list);
    const titleRow = card.createDiv({ cls: "glb-card-title" });
    if (issue.confidential) {
      const lock = titleRow.createSpan({ cls: "glb-icon", attr: { "aria-label": "Confidential" } });
      setIcon(lock, "eye-off");
    }
    titleRow.createEl("a", { text: issue.title, href: issue.url });

    if (issue.labels.length) {
      const labels = card.createDiv({ cls: "glb-labels" });
      for (const l of issue.labels) {
        const chip = labels.createSpan({ cls: "glb-label", text: l.title });
        const fg = labelTextColor(l.color, l.textColor);
        if (l.color) chip.setCssProps({ "--glb-label-bg": l.color, ...(fg ? { "--glb-label-fg": fg } : {}) });
      }
    }

    const foot = card.createDiv({ cls: "glb-card-foot" });
    // On a project board GitLab shows #12; issues from other projects (group boards) keep the full path.
    const own = this.board?.parent.kind === "project" && issue.projectPath === this.board.parent.fullPath;
    foot.createSpan({ cls: "glb-ref", text: own ? `#${issue.iid}` : issue.reference });
    if (issue.milestone) this.meta(foot, "milestone", issue.milestone);
    if (issue.dueDate) this.meta(foot, "calendar", issue.dueDate);
    if (issue.weight !== undefined) this.meta(foot, "weight", String(issue.weight));
    if (issue.assignees.length) foot.createSpan({ cls: "glb-assignees", text: issue.assignees.map((a) => `@${a}`).join(" ") });
    const links = this.plugin.links;
    if (links.isReady) linksBadge(foot, this.app, links.linkedNotes(issue), links.itemNote(issue.id, undefined));
  }

  private meta(parent: HTMLElement, icon: string, text: string): void {
    const el = parent.createSpan({ cls: "glb-meta" });
    setIcon(el.createSpan({ cls: "glb-icon" }), icon);
    el.createSpan({ text });
  }
}

/** Id of the card the dropped one should follow, given the drop height (null = top of the list). */
function dropAnchor(list: HTMLElement, clientY: number, draggedId: string): string | null {
  let anchor: string | null = null;
  for (const el of Array.from(list.querySelectorAll<HTMLElement>(".glb-card"))) {
    const id = el.dataset.issueId;
    if (!id || id === draggedId) continue;
    const box = el.getBoundingClientRect();
    if (clientY < box.top + box.height / 2) break;
    anchor = id;
  }
  return anchor;
}
