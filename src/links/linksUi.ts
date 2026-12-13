import { Keymap, Menu, setIcon, type App, type TFile } from "obsidian";
import type { LinkedNote } from "./LinkIndex";

/** Hover previews from our views use this source id (Settings → Page preview lists it). */
export const HOVER_SOURCE = "gitlab-boards";

/** Open a note: in this tab, or a new one with Ctrl/Cmd held, like Obsidian's own links. */
export function openNote(app: App, file: TFile, e?: MouseEvent | KeyboardEvent): void {
  void app.workspace.getLeaf(e ? Keymap.isModEvent(e) : false).openFile(file);
}

/** Obsidian's page preview on hover (needs the Page preview core plugin). */
export function hoverPreview(app: App, e: MouseEvent, targetEl: HTMLElement, file: TFile, hoverParent: unknown): void {
  app.workspace.trigger("hover-link", {
    event: e,
    source: HOVER_SOURCE,
    hoverParent,
    targetEl,
    linktext: file.path,
    sourcePath: "",
  });
}

/** Clickable list of notes, with previews on hover. Returns the list element. */
export function renderNoteList(
  parent: HTMLElement,
  app: App,
  notes: LinkedNote[],
  hoverParent: unknown,
  onOpen?: () => void,
): HTMLElement {
  const list = parent.createDiv({ cls: "glb-note-list" });
  for (const n of notes) {
    const row = list.createDiv({ cls: "glb-note-row" });
    setIcon(row.createSpan({ cls: "glb-note-icon" }), n.via === "link" ? "link" : "file-text");
    const a = row.createEl("a", { cls: "internal-link", text: n.file.basename, href: n.file.path });
    if (n.file.parent && n.file.parent.path !== "/") row.createSpan({ cls: "glb-muted glb-note-folder", text: n.file.parent.path });
    a.onclick = (e) => {
      e.preventDefault();
      openNote(app, n.file, e);
      onOpen?.();
    };
    a.onmouseover = (e) => hoverPreview(app, e, a, n.file, hoverParent);
  }
  return list;
}

/** The card badge's menu: the item's own note first, then the notes that link to it. */
export function showNotesMenu(app: App, e: MouseEvent, notes: LinkedNote[], itemNote: TFile | undefined): void {
  e.preventDefault();
  e.stopPropagation();
  const menu = new Menu();
  if (itemNote) {
    menu.addItem((i) => i.setTitle(`Open issue note`).setIcon("sticky-note").onClick((ev) => openNote(app, itemNote, ev)));
    if (notes.length) menu.addSeparator();
  }
  for (const n of notes.slice(0, 30)) {
    menu.addItem((i) =>
      i
        .setTitle(n.file.basename)
        .setIcon(n.via === "link" ? "link" : "file-text")
        .onClick((ev) => openNote(app, n.file, ev)),
    );
  }
  if (notes.length > 30) menu.addItem((i) => i.setTitle(`…and ${notes.length - 30} more (see the GitLab links pane)`).setDisabled(true));
  menu.showAtMouseEvent(e);
}

/** Small "🔗 3" button for a card or table row; nothing when the item has no note and no links. */
export function linksBadge(parent: HTMLElement, app: App, notes: LinkedNote[], itemNote: TFile | undefined): HTMLElement | undefined {
  if (!notes.length && !itemNote) return undefined;
  const label = notes.length
    ? `${notes.length} linked note${notes.length === 1 ? "" : "s"}${itemNote ? " and the issue's note" : ""}`
    : "Item note";
  const badge = parent.createEl("button", { cls: "clickable-icon glb-links-badge", attr: { "aria-label": label } });
  setIcon(badge.createSpan(), notes.length ? "link" : "sticky-note");
  if (notes.length) badge.createSpan({ cls: "glb-links-count", text: String(notes.length) });
  badge.onclick = (e) => {
    // With only the issue's note, open it straight away.
    if (!notes.length && itemNote) {
      e.stopPropagation();
      openNote(app, itemNote, e);
    } else showNotesMenu(app, e, notes, itemNote);
  };
  return badge;
}
