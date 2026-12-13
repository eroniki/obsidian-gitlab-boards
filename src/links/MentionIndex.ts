/**
 * Which notes mention which items, and which notes are item notes. Vault-independent so it can
 * be tested; LinkIndex feeds it from Obsidian.
 */

export interface ItemNoteInfo {
  /** Issue global id (glb_id). */
  id: string;
  /** "group/project#12", lowercase. */
  key?: string;
  projectUrl?: string;
  title?: string;
  state?: string;
  /** The note's list property. */
  status?: string;
}

export class MentionIndex {
  private readonly keysByPath = new Map<string, Set<string>>();
  private readonly pathsByKey = new Map<string, Set<string>>();
  private readonly itemNotes = new Map<string, ItemNoteInfo>();
  private readonly notesById = new Map<string, string>();
  private readonly notesByKey = new Map<string, string>();

  /** Record what one note mentions and whether it is an item note. Returns true if anything changed. */
  set(path: string, keys: Set<string>, itemNote?: ItemNoteInfo): boolean {
    const changed = !sameSet(this.keysByPath.get(path), keys) || !sameInfo(this.itemNotes.get(path), itemNote);
    if (!changed) return false;
    this.remove(path);
    if (keys.size) {
      this.keysByPath.set(path, new Set(keys));
      for (const k of keys) {
        let paths = this.pathsByKey.get(k);
        if (!paths) this.pathsByKey.set(k, (paths = new Set()));
        paths.add(path);
      }
    }
    if (itemNote) {
      this.itemNotes.set(path, itemNote);
      this.notesById.set(itemNote.id, path);
      if (itemNote.key) this.notesByKey.set(itemNote.key, path);
    }
    return true;
  }

  remove(path: string): boolean {
    let changed = false;
    const keys = this.keysByPath.get(path);
    if (keys) {
      changed = true;
      for (const k of keys) {
        const paths = this.pathsByKey.get(k);
        paths?.delete(path);
        if (paths && !paths.size) this.pathsByKey.delete(k);
      }
      this.keysByPath.delete(path);
    }
    const info = this.itemNotes.get(path);
    if (info) {
      changed = true;
      this.itemNotes.delete(path);
      if (this.notesById.get(info.id) === path) this.notesById.delete(info.id);
      if (info.key && this.notesByKey.get(info.key) === path) this.notesByKey.delete(info.key);
    }
    return changed;
  }

  rename(oldPath: string, newPath: string): void {
    const keys = this.keysByPath.get(oldPath);
    const info = this.itemNotes.get(oldPath);
    this.remove(oldPath);
    this.set(newPath, keys ?? new Set(), info);
  }

  clear(): void {
    this.keysByPath.clear();
    this.pathsByKey.clear();
    this.itemNotes.clear();
    this.notesById.clear();
    this.notesByKey.clear();
  }

  /** Notes that mention the key in their text (URL or shorthand). */
  mentioning(key: string | undefined): string[] {
    return key ? [...(this.pathsByKey.get(key) ?? [])] : [];
  }

  /** Keys mentioned in a note's text. */
  keysIn(path: string): string[] {
    return [...(this.keysByPath.get(path) ?? [])];
  }

  /** The synced note for an item, by item id or key. */
  noteFor(id: string | undefined, key: string | undefined): string | undefined {
    return (id && this.notesById.get(id)) || (key && this.notesByKey.get(key)) || undefined;
  }

  itemNote(path: string): ItemNoteInfo | undefined {
    return this.itemNotes.get(path);
  }
}

/**
 * The notes linked to an item: text mentions plus notes whose wikilinks point at the item's note,
 * without the item's own note. `backlinks` gives the notes linking to a path.
 */
export function linkedNotes(
  index: MentionIndex,
  item: { id?: string; key?: string },
  backlinks: (path: string) => Iterable<string>,
): { path: string; via: "mention" | "link" }[] {
  const own = index.noteFor(item.id, item.key);
  const out = new Map<string, "mention" | "link">();
  for (const p of index.mentioning(item.key)) out.set(p, "mention");
  if (own) for (const p of backlinks(own)) if (!out.has(p)) out.set(p, "link");
  if (own) out.delete(own);
  return [...out].map(([path, via]) => ({ path, via }));
}

function sameSet(a: Set<string> | undefined, b: Set<string>): boolean {
  if (!a) return b.size === 0;
  return a.size === b.size && [...a].every((x) => b.has(x));
}

function sameInfo(a: ItemNoteInfo | undefined, b: ItemNoteInfo | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
