import { ItemView, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type GitLabBoardsPlugin from "../main";
import type { Board, BoardList, Issue } from "../model";
import { clampRefreshMinutes, type SavedView } from "../settings";
import { countText, labelTextColor, overLimit, quickFilter } from "../views/board";

export const VIEW_TYPE_GITLAB = "gitlab-boards-view";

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

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitLabBoardsPlugin) {
    super(leaf);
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
      this.refreshTimer = window.setInterval(() => void this.reload(), minutes * 60_000);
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
      const board = await this.plugin.client().board({ kind: saved.kind, fullPath: saved.fullPath }, saved.boardId);
      // A newer load started meanwhile: drop this answer so a late reply can't overwrite it.
      if (seq !== this.loadSeq) return;
      this.board = board;
      this.loadingMore.clear();
      this.error = undefined;
      await this.plugin.rememberName(saved.id, board.name);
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

    const cards = col.createDiv({ cls: "glb-cards", attr: { "data-list": list.id } });
    for (const issue of issues) this.renderCard(cards, issue);
    if (!issues.length && !list.endCursor) cards.createDiv({ cls: "glb-empty glb-small", text: this.quick.trim() ? "No matches." : "No issues." });
    if (list.endCursor) {
      const busy = this.loadingMore.has(list.id);
      const more = cards.createEl("button", { cls: "glb-more", text: busy ? "Loading…" : "Load more" });
      more.disabled = busy;
      more.onclick = () => void this.loadMore(list);
    }
  }

  private renderCard(parent: HTMLElement, issue: Issue): void {
    const card = parent.createDiv({ cls: "glb-card" });
    card.toggleClass("is-closed", issue.state === "closed");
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
    foot.createSpan({ cls: "glb-ref", text: issue.reference });
    if (issue.milestone) this.meta(foot, "milestone", issue.milestone);
    if (issue.dueDate) this.meta(foot, "calendar", issue.dueDate);
    if (issue.weight !== undefined) this.meta(foot, "weight", String(issue.weight));
    if (issue.assignees.length) foot.createSpan({ cls: "glb-assignees", text: issue.assignees.map((a) => `@${a}`).join(" ") });
  }

  private meta(parent: HTMLElement, icon: string, text: string): void {
    const el = parent.createSpan({ cls: "glb-meta" });
    setIcon(el.createSpan({ cls: "glb-icon" }), icon);
    el.createSpan({ text });
  }
}
