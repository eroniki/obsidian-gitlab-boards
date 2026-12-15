import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type GitLabBoardsPlugin from "./main";
import { DEFAULT_HOST, normalizeHost, parseBoardAddress } from "./gitlab/host";
import { clampRefreshMinutes } from "./refresh";
import { normalizePrefix } from "./sync/graphFields";
import type { SyncState } from "./sync/SyncManager";
import { DEFAULT_CANVAS_FOLDER, type CanvasSettings } from "./canvas/canvasFile";

export { clampRefreshMinutes, MAX_REFRESH_MINUTES } from "./refresh";

export interface SavedView {
  /** Stable id, so open tabs survive renames and reordering. */
  id: string;
  name: string;
  kind: "project" | "group";
  fullPath: string;
  boardId: number;
  /** Folder for one note per issue; unset turns note sync off for this board. */
  notesFolder?: string;
}

export interface GitLabBoardsSettings extends CanvasSettings {
  /** https://gitlab.com or a self-managed instance's address. */
  host: string;
  token: string;
  views: SavedView[];
  /** Minutes between automatic refreshes of open views; 0 disables. */
  refreshMinutes: number;
  /** Prefix of the tags notes get ("gl" → #gl/label/bug); empty turns tags off. */
  tagPrefix: string;
  /** What each note looked like after its last sync. */
  syncState: SyncState;
}

export const DEFAULT_SETTINGS: GitLabBoardsSettings = {
  host: DEFAULT_HOST,
  token: "",
  views: [],
  refreshMinutes: 0,
  tagPrefix: "gl",
  syncState: {},
  canvasFolder: DEFAULT_CANVAS_FOLDER,
  canvases: {},
};

export function newViewId(existing: SavedView[]): string {
  for (;;) {
    const id = Math.random().toString(36).slice(2, 10);
    if (!existing.some((v) => v.id === id)) return id;
  }
}

export class GitLabBoardsSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: GitLabBoardsPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    const settings = this.plugin.settings;

    new Setting(containerEl)
      .setName("GitLab address")
      .setDesc("https://gitlab.com, or your self-managed GitLab's address. Only https addresses work.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_HOST)
          .setValue(settings.host)
          .onChange(async (value) => {
            settings.host = normalizeHost(value) ?? value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Access token")
      .setDesc(
        "A personal, group or project access token (User settings → Access tokens): api to edit, read_api to only look. " +
          "Leave it empty to see public boards only. It's stored in plain text in this vault's plugin data.",
      )
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(settings.token).onChange(async (value) => {
          settings.token = value.trim();
          await this.plugin.saveSettings();
        });
      })
      .addButton((b) =>
        b.setButtonText("Test").onClick(async () => {
          if (!normalizeHost(settings.host)) {
            new Notice("That doesn't look like an https GitLab address.");
            return;
          }
          try {
            const user = await this.plugin.client().currentUser();
            new Notice(user ? `Connected to GitLab as @${user}.` : "Reached GitLab without signing in: only public boards will show.");
          } catch (e) {
            new Notice(`Couldn't connect: ${e instanceof Error ? e.message : String(e)}`, 8000);
          }
        }),
      );

    new Setting(containerEl)
      .setName("Auto refresh")
      .setDesc("Minutes between automatic refreshes of open boards, at most 1440 (one day). 0 turns it off.")
      .addText((text) =>
        text.setValue(String(settings.refreshMinutes)).onChange(async (value) => {
          settings.refreshMinutes = clampRefreshMinutes(Number(value));
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Tag prefix")
      .setDesc("Issue notes get tags like #gl/list/doing and #gl/label/bug under this prefix. Empty turns the tags off.")
      .addText((text) =>
        text
          .setPlaceholder("gl")
          .setValue(settings.tagPrefix)
          .onChange(async (value) => {
            settings.tagPrefix = normalizePrefix(value);
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Canvas folder")
      .setDesc("Where \u201cOpen as canvas\u201d puts board canvases. Each canvas updates when its board refreshes; your own notes and arrows on it are kept.")
      .addText((text) =>
        text
          .setPlaceholder(DEFAULT_CANVAS_FOLDER)
          .setValue(settings.canvasFolder)
          .onChange(async (value) => {
            settings.canvasFolder = value.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl).setName("Boards").setHeading();

    for (const [index, view] of settings.views.entries()) {
      new Setting(containerEl)
        .setName(view.name)
        .setDesc(`${view.kind === "group" ? "Group" : "Project"} ${view.fullPath}, board ${view.boardId}. Notes folder:`)
        .addText((text) =>
          text
            .setPlaceholder("No note sync")
            .setValue(view.notesFolder ?? "")
            .onChange(async (value) => {
              view.notesFolder = value.trim() || undefined;
              await this.plugin.saveSettings();
            }),
        )
        .addButton((b) =>
          b.setButtonText("Sync notes").onClick(() => {
            if (!view.notesFolder) new Notice("Type a notes folder first.");
            else void this.plugin.sync.syncBoard(view.id);
          }),
        )
        .addButton((b) => b.setButtonText("Open").onClick(() => void this.plugin.openView(view.id)))
        .addExtraButton((b) =>
          b
            .setIcon("trash")
            .setTooltip("Remove")
            .onClick(async () => {
              settings.views.splice(index, 1);
              await this.plugin.saveSettings();
              this.display();
            }),
        );
    }

    let draft = "";
    new Setting(containerEl)
      .setName("Add a board")
      .setDesc("Paste a board's address, or a project or group path such as my-group/my-project to pick one of its boards.")
      .addText((text) => text.setPlaceholder("https://gitlab.com/my-group/my-project/-/boards/1").onChange((v) => (draft = v)))
      .addButton((b) =>
        b
          .setButtonText("Add")
          .setCta()
          .onClick(async () => {
            const host = normalizeHost(settings.host);
            if (!host) {
              new Notice("Set an https GitLab address first.");
              return;
            }
            const address = parseBoardAddress(draft, host);
            if ("error" in address) {
              new Notice(address.error);
              return;
            }
            b.setDisabled(true);
            try {
              if (await this.plugin.addBoard(address)) this.display();
            } finally {
              b.setDisabled(false);
            }
          }),
      );
  }
}
