import { normalizePath, parseYaml, stringifyYaml, TFile, TFolder, type App } from "obsidian";
import type { NoteRecord, NoteStore } from "./NoteSync";
import type { Frontmatter } from "./noteModel";

/** Reads frontmatter straight from the file, not the metadata cache, which can lag right after a write. */
export async function readNote(app: App, file: TFile): Promise<NoteRecord> {
  const text = await app.vault.read(file);
  return { path: file.path, basename: file.basename, frontmatter: parseFrontmatter(text) };
}

export function parseFrontmatter(text: string): Frontmatter {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return {};
  try {
    const parsed: unknown = parseYaml(m[1]);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Frontmatter) : {};
  } catch {
    return {};
  }
}

export class VaultNoteStore implements NoteStore {
  constructor(private readonly app: App) {}

  async list(folder: string): Promise<NoteRecord[]> {
    const prefix = normalizePath(folder) + "/";
    const files = this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(prefix));
    return Promise.all(files.map((f) => readNote(this.app, f)));
  }

  async create(folder: string, fileName: string, frontmatter: Frontmatter, body: string): Promise<NoteRecord> {
    const dir = normalizePath(folder);
    await this.ensureFolder(dir);
    const path = normalizePath(`${dir}/${fileName}`);
    const file = await this.app.vault.create(path, `---\n${stringifyYaml(frontmatter)}---\n${body}`);
    return { path: file.path, basename: file.basename, frontmatter };
  }

  async update(path: string, frontmatter: Frontmatter): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    await this.app.fileManager.processFrontMatter(file, (fm: Frontmatter) => Object.assign(fm, frontmatter));
  }

  private async ensureFolder(dir: string): Promise<void> {
    let current = "";
    for (const part of dir.split("/")) {
      current = current ? `${current}/${part}` : part;
      const existing = this.app.vault.getAbstractFileByPath(current);
      if (existing instanceof TFolder) continue;
      if (existing) throw new Error(`${current} is a file, not a folder`);
      await this.app.vault.createFolder(current);
    }
  }
}
