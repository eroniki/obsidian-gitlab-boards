import { normalizePath, Notice, TFile, TFolder, type App, type Plugin } from "obsidian";
import { buildCanvas, canvasPath, mergeCanvas, parseCanvas, serializeCanvas, type CanvasBoard } from "./boardCanvas";

/**
 * Writes a board to a .canvas file: creates it (and its folder) the first time, then refreshes the
 * board's nodes in place, keeping whatever the user added. Unchanged boards aren't rewritten.
 * Shared by the three board plugins; keep the copies identical.
 */
export async function writeBoardCanvas(app: App, path: string, board: CanvasBoard): Promise<TFile> {
  const target = normalizePath(path);
  const generated = buildCanvas(board);
  const found = app.vault.getAbstractFileByPath(target);
  if (found instanceof TFile) {
    const before = await app.vault.read(found);
    const next = serializeCanvas(mergeCanvas(parseCanvas(before), generated));
    if (next !== before) {
      await app.vault.process(found, (current) =>
        current === before ? next : serializeCanvas(mergeCanvas(parseCanvas(current), generated)),
      );
    }
    return found;
  }
  if (found) throw new Error(`${target} is a folder.`);
  const slash = target.lastIndexOf("/");
  if (slash > 0) await ensureFolder(app, target.slice(0, slash));
  return app.vault.create(target, serializeCanvas(generated));
}

async function ensureFolder(app: App, folder: string): Promise<void> {
  let path = "";
  for (const part of folder.split("/")) {
    path = path ? `${path}/${part}` : part;
    const found = app.vault.getAbstractFileByPath(path);
    if (found instanceof TFolder) continue;
    if (found) throw new Error(`${path} is a file, not a folder.`);
    await app.vault.createFolder(path);
  }
}

/** Shows the canvas: the tab that already has it open, or a new tab. */
export async function openCanvas(app: App, file: TFile): Promise<void> {
  const open = app.workspace.getLeavesOfType("canvas").find((leaf) => (leaf.view as { file?: TFile }).file?.path === file.path);
  if (open) {
    await app.workspace.revealLeaf(open);
    return;
  }
  await app.workspace.getLeaf("tab").openFile(file);
}

/** What each plugin keeps in its settings for its canvases. */
export interface CanvasSettings {
  /** Folder new canvases go in. */
  canvasFolder: string;
  /** Board key (saved view, project view) → vault path of its canvas. */
  canvases: Record<string, string>;
}

export const DEFAULT_CANVAS_FOLDER = "Board canvases";

/** A path for a new canvas that no other board and no existing file uses. */
function freshPath(app: App, settings: CanvasSettings, board: CanvasBoard): string {
  const taken = new Set(Object.values(settings.canvases));
  const base = `${board.title} (${board.source})`;
  for (let n = 1; ; n++) {
    const path = normalizePath(canvasPath(settings.canvasFolder || DEFAULT_CANVAS_FOLDER, n === 1 ? base : `${base} ${n}`));
    if (!taken.has(path) && !app.vault.getAbstractFileByPath(path)) return path;
  }
}

/** Writes the board's canvas, remembers it so later refreshes keep it current, and opens it. */
export async function showBoardCanvas(
  app: App,
  settings: CanvasSettings,
  save: () => Promise<void>,
  key: string,
  board: CanvasBoard,
): Promise<void> {
  const known = settings.canvases[key];
  const path = known && app.vault.getAbstractFileByPath(known) instanceof TFile ? known : freshPath(app, settings, board);
  try {
    const file = await writeBoardCanvas(app, path, board);
    if (settings.canvases[key] !== file.path) {
      settings.canvases[key] = file.path;
      await save();
    }
    await openCanvas(app, file);
  } catch (e) {
    new Notice(`Couldn't write the canvas: ${e instanceof Error ? e.message : String(e)}`, 8000);
  }
}

/**
 * Brings a board's canvas up to date after the board reloads. Only boards opened as a canvas
 * before have one; a canvas the user deleted is forgotten, not recreated.
 */
export async function refreshBoardCanvas(
  app: App,
  settings: CanvasSettings,
  save: () => Promise<void>,
  key: string,
  board: CanvasBoard,
): Promise<void> {
  const path = settings.canvases[key];
  if (!path) return;
  if (!(app.vault.getAbstractFileByPath(path) instanceof TFile)) {
    delete settings.canvases[key];
    await save();
    return;
  }
  try {
    await writeBoardCanvas(app, path, board);
  } catch (e) {
    console.warn(`Board canvas ${path} wasn't updated:`, e);
  }
}

/** Follows canvases the user renames or moves, so refreshes keep finding them. */
export function trackCanvasRenames(plugin: Plugin, settings: () => CanvasSettings, save: () => Promise<void>): void {
  plugin.registerEvent(
    plugin.app.vault.on("rename", (file, oldPath) => {
      const canvases = settings().canvases;
      let changed = false;
      for (const [key, path] of Object.entries(canvases)) {
        if (path === oldPath) {
          canvases[key] = file.path;
          changed = true;
        }
      }
      if (changed) void save();
    }),
  );
}
