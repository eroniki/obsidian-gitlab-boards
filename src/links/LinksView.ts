import { ItemView, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import type GitLabBoardsPlugin from "../main";
import type { Issue } from "../model";
import type { LinkedNote } from "./LinkIndex";
import { hoverPreview, openNote } from "./linksUi";
import type { ItemNoteInfo } from "./MentionIndex";
import { findRefs, issueUrlFor, lineAt, shortLabel } from "./refs";

export const VIEW_TYPE_LINKS = "gitlab-boards-links";

/**
 * Sidebar pane that follows the open note, like Obsidian's Backlinks pane but for GitLab issues:
 * on an issue note, every note that mentions the issue (URLs and group/project#12 included, which
 * Obsidian's own backlinks miss); on any note, the issues it mentions with their live list.
 */
export class LinksView extends ItemView {
  private file: TFile | null = null;
  private renderId = 0;
  hoverPopover = null;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitLabBoardsPlugin) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_LINKS;
  }

  getDisplayText(): string {
    return "GitLab links";
  }

  getIcon(): string {
    return "gitlab";
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("glb-links-pane");
    this.registerEvent(this.app.workspace.on("file-open", (file) => this.show(file)));
    this.register(this.plugin.links.onChange(() => this.refresh()));
    this.show(this.app.workspace.getActiveFile());
  }

  /** Redraw for the same note (links or board data changed). */
  refresh(): void {
    void this.render();
  }

  private show(file: TFile | null): void {
    // Opening something that isn't a note (a board, a PDF) keeps the last note's links on screen.
    if (file && file.extension !== "md") return;
    this.file = file;
    void this.render();
  }

  private async render(): Promise<void> {
    const id = ++this.renderId;
    const root = this.contentEl;
    const file = this.file;
    const links = this.plugin.links;

    const el = createDiv();
    if (!file) {
      el.createDiv({ cls: "glb-empty", text: "Open a note to see its GitLab links." });
    } else if (!links.isReady) {
      el.createDiv({ cls: "glb-empty", text: "Indexing notes…" });
    } else {
      const info = links.itemNoteInfo(file.path);
      if (info) await this.renderIssueNote(el, file, info);
      await this.renderIssuesIn(el, file, !!info);
    }
    if (id !== this.renderId) return; // a newer render started while this one read files
    root.empty();
    root.appendChild(el);
  }

  /** On an issue's note: the issue, then every note that mentions or links to it. */
  private async renderIssueNote(el: HTMLElement, file: TFile, info: ItemNoteInfo): Promise<void> {
    const head = el.createDiv({ cls: "glb-links-item" });
    this.issueRow(head, info.key, info.id, info, false);

    const notes = this.plugin.links.linkedNotesFor(info.id, info.key);
    const section = el.createDiv({ cls: "glb-links-section" });
    section.createDiv({ cls: "glb-links-heading", text: `Mentioned in (${notes.length})` });
    if (!notes.length) {
      section.createDiv({
        cls: "glb-muted glb-links-hint",
        text: info.key
          ? `No other note mentions ${info.key} yet. A GitLab link, ${info.key} or [[${file.basename}]] in any note will show up here.`
          : `No other note links to this issue yet. [[${file.basename}]] in any note will show up here.`,
      });
      return;
    }
    const contexts = await Promise.all(notes.map((n) => this.context(n, info.key, file)));
    notes.forEach((n, i) => this.noteRow(section, n, contexts[i]));
  }

  /**
   * Issues this note mentions (by URL, group/project#12 or a link to their note). Shorthand that
   * matches no known issue is left out: owner/repo#12 is just as likely a GitHub reference.
   */
  private async renderIssuesIn(el: HTMLElement, file: TFile, isIssueNote: boolean): Promise<void> {
    const links = this.plugin.links;
    let urlKeys = new Set<string>();
    try {
      const text = await this.app.vault.cachedRead(file);
      urlKeys = new Set(findRefs(text, this.plugin.host()).filter((r) => r.kind === "url").map((r) => r.key));
    } catch {
      // unreadable: treat every mention as shorthand
    }
    const refs = links
      .itemsIn(file.path)
      .filter((r) => r.id || (r.key && (urlKeys.has(r.key) || this.plugin.findIssue(r.key, undefined))));
    if (!refs.length && isIssueNote) return;
    const section = el.createDiv({ cls: "glb-links-section" });
    section.createDiv({ cls: "glb-links-heading", text: `Issues in this note (${refs.length})` });
    if (!refs.length) {
      section.createDiv({
        cls: "glb-muted glb-links-hint",
        text: "Paste a GitLab issue link, write group/project#12, or link an issue's note, and the issue shows up here.",
      });
      return;
    }
    for (const ref of refs) {
      const info = links.itemNoteInfo(links.itemNote(ref.id, ref.key)?.path ?? "");
      this.issueRow(section, ref.key, ref.id, info, true);
    }
  }

  private issueRow(parent: HTMLElement, key: string | undefined, id: string | undefined, info: ItemNoteInfo | undefined, clickable: boolean): void {
    const found = this.plugin.findIssue(key, id);
    const issue: Issue | undefined = found?.issue;
    const state = issue?.state === "closed" || info?.state === "closed" ? "closed" : "open";
    const row = parent.createDiv({ cls: "glb-links-row" });
    setIcon(row.createSpan({ cls: `glb-state is-${state}` }), state === "closed" ? "check-circle" : "circle-dot");

    const main = row.createDiv({ cls: "glb-links-main" });
    const title = issue?.title ?? info?.title ?? (key ? shortLabel(key) : "Issue");
    const note = this.plugin.links.itemNote(id, key);
    const web = issue?.url || (key ? issueUrlFor(this.plugin.host(), key) : undefined);
    const titleEl = main.createEl("a", { cls: "glb-links-title", text: title, href: note?.path ?? web ?? "#" });
    titleEl.onclick = (e) => {
      e.preventDefault();
      if (clickable && note) openNote(this.app, note, e);
      else if (found && this.plugin.editIssue(found.viewId, found.issue.id)) return;
      else if (web) window.open(web);
    };
    if (clickable && note) titleEl.onmouseover = (e) => hoverPreview(this.app, e, titleEl, note, this);

    const meta = main.createDiv({ cls: "glb-links-meta glb-muted" });
    const bits: string[] = [];
    if (key) bits.push(shortLabel(key));
    const list = found?.list ?? info?.status;
    if (list) bits.push(list);
    if (found) bits.push(found.boardName);
    else if (!info && key) bits.push("not on an open board");
    meta.setText(bits.join(" · "));

    const actions = row.createDiv({ cls: "glb-links-actions" });
    if (web) {
      const b = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Open in GitLab" } });
      setIcon(b, "external-link");
      b.onclick = () => window.open(web);
    }
    const viewId = found?.viewId ?? this.plugin.viewForBoardUrl(info?.projectUrl);
    if (viewId) {
      const b = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Show on board" } });
      setIcon(b, "square-kanban");
      b.onclick = () => void this.plugin.openView(viewId);
    }
  }

  private noteRow(parent: HTMLElement, n: LinkedNote, context: string | undefined): void {
    const row = parent.createDiv({ cls: "glb-links-note" });
    const head = row.createDiv({ cls: "glb-links-note-head" });
    setIcon(head.createSpan({ cls: "glb-note-icon" }), n.via === "link" ? "link" : "file-text");
    const a = head.createEl("a", { cls: "internal-link", text: n.file.basename, href: n.file.path });
    a.onclick = (e) => {
      e.preventDefault();
      openNote(this.app, n.file, e);
    };
    a.onmouseover = (e) => hoverPreview(this.app, e, a, n.file, this);
    if (context) row.createDiv({ cls: "glb-links-context", text: context });
  }

  /** The line of a note where it mentions the issue, like Obsidian's backlinks show. */
  private async context(n: LinkedNote, key: string | undefined, issueNote: TFile): Promise<string | undefined> {
    try {
      const text = await this.app.vault.cachedRead(n.file);
      if (n.via === "mention" && key) {
        const ref = findRefs(text, this.plugin.host()).find((r) => r.key === key);
        return ref ? lineAt(text, ref.start) : undefined;
      }
      const link = this.app.metadataCache
        .getFileCache(n.file)
        ?.links?.find((l) => this.app.metadataCache.getFirstLinkpathDest(l.link.split("#")[0], n.file.path)?.path === issueNote.path);
      return link ? lineAt(text, link.position.start.offset) : undefined;
    } catch {
      return undefined;
    }
  }
}
