import { Modal, Notice, Setting, type App } from "obsidian";
import type { BoardEditor, IssueChanges } from "../edit/BoardEditor";
import type { GitLabClient } from "../gitlab/client";
import type { LinkIndex } from "../links/LinkIndex";
import { renderNoteList } from "../links/linksUi";
import type { BoardList, Issue, Label, ProjectChoices } from "../model";
import { parseUsernames, parseWeight } from "../edit/input";
import { labelTextColor } from "../views/board";

function labelChip(parent: HTMLElement, label: Label, cls = "glb-label"): HTMLElement {
  const chip = parent.createSpan({ cls, text: label.title });
  const fg = labelTextColor(label.color, label.textColor);
  if (label.color) chip.setCssProps({ "--glb-label-bg": label.color, ...(fg ? { "--glb-label-fg": fg } : {}) });
  return chip;
}

/** The edit dialog: title, labels, assignees, milestone, due date, weight, confidential, open/closed. */
export class IssueModal extends Modal {
  private choices?: ProjectChoices;

  constructor(
    app: App,
    private readonly issue: Issue,
    private readonly editor: BoardEditor,
    private readonly client: () => GitLabClient,
    private readonly links?: LinkIndex,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(this.issue.reference);
    this.contentEl.addClass("glb-modal");
    this.contentEl.createDiv({ cls: "glb-empty", text: "Loading labels and milestones…" });
    this.client()
      .projectChoices(this.issue.projectPath)
      .then((c) => (this.choices = c))
      .catch((e: unknown) => new Notice(`Couldn't load labels and milestones: ${e instanceof Error ? e.message : String(e)}`, 8000))
      .finally(() => this.renderForm());
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private renderForm(): void {
    const { contentEl } = this;
    contentEl.empty();
    const issue = this.issue;
    const changes: IssueChanges = {};

    new Setting(contentEl).setName("Title").addTextArea((t) => {
      t.setValue(issue.title).onChange((v) => (changes.title = v));
      t.inputEl.rows = 2;
      t.inputEl.addClass("glb-wide");
    });

    // Labels: chips for the current set, a dropdown to add one. Needs the project's labels for ids.
    let labels = issue.labels.map((l) => ({ ...l }));
    const labelSetting = new Setting(contentEl).setName("Labels");
    const chips = labelSetting.descEl.createDiv({ cls: "glb-labels" });
    const drawChips = () => {
      chips.empty();
      for (const l of labels) {
        const chip = labelChip(chips, l, "glb-label glb-removable");
        chip.setAttr("aria-label", `Remove ${l.title}`);
        chip.onclick = () => {
          labels = labels.filter((x) => x.title !== l.title);
          changes.labels = labels;
          drawChips();
        };
      }
      if (!labels.length) chips.createSpan({ cls: "glb-muted", text: "None" });
    };
    drawChips();
    if (this.choices) {
      const available = this.choices.labels;
      labelSetting.addDropdown((d) => {
        d.addOption("", "Add a label…");
        for (const l of available) d.addOption(l.id ?? "", l.title);
        d.onChange((id) => {
          const l = available.find((x) => x.id === id);
          if (l && !labels.some((x) => x.title === l.title)) {
            labels = [...labels, { ...l }];
            changes.labels = labels;
            drawChips();
          }
          d.setValue("");
        });
      });
    }

    new Setting(contentEl)
      .setName("Assignees")
      .setDesc("Usernames, separated by commas or spaces.")
      .addText((t) => t.setValue(issue.assignees.map((a) => `@${a}`).join(", ")).onChange((v) => (changes.assignees = parseUsernames(v))));

    if (this.choices) {
      const milestones = this.choices.milestones;
      new Setting(contentEl).setName("Milestone").addDropdown((d) => {
        d.addOption("", "None");
        for (const m of milestones) d.addOption(m.id, m.title);
        // A closed milestone isn't offered, but keep showing the current one.
        if (issue.milestoneId && !milestones.some((m) => m.id === issue.milestoneId)) d.addOption(issue.milestoneId, issue.milestone ?? "Current");
        d.setValue(issue.milestoneId ?? "");
        d.onChange((id) => {
          const m = milestones.find((x) => x.id === id);
          changes.milestone = m ? { id: m.id, title: m.title } : id ? { id, title: issue.milestone ?? "" } : null;
        });
      });
    }

    new Setting(contentEl).setName("Due date").addText((t) => {
      t.inputEl.type = "date";
      t.setValue(issue.dueDate ?? "").onChange((v) => (changes.dueDate = v || null));
    });

    let weightOk = true;
    new Setting(contentEl)
      .setName("Weight")
      .setDesc("GitLab Premium and Ultimate.")
      .addText((t) => {
        t.inputEl.type = "number";
        t.inputEl.min = "0";
        t.setValue(issue.weight !== undefined ? String(issue.weight) : "").onChange((v) => {
          const w = parseWeight(v);
          weightOk = w !== undefined;
          if (weightOk) changes.weight = w;
        });
      });

    new Setting(contentEl).setName("Confidential").addToggle((t) => t.setValue(issue.confidential).onChange((v) => (changes.confidential = v)));

    if (this.links?.isReady) {
      const notes = this.links.linkedNotes(issue);
      const own = this.links.itemNote(issue.id, undefined);
      if (notes.length || own) {
        const section = contentEl.createDiv({ cls: "glb-modal-links" });
        section.createDiv({ cls: "setting-item-name", text: `Linked notes (${notes.length})` });
        const all = own ? [{ file: own, via: "link" as const }, ...notes] : notes;
        renderNoteList(section, this.app, all, this, () => this.close());
      }
    }

    const buttons = new Setting(contentEl);
    buttons.addButton((b) => b.setButtonText("Open in GitLab").onClick(() => window.open(issue.url)));
    buttons.addButton((b) =>
      b.setButtonText(issue.state === "closed" ? "Reopen" : "Close issue").onClick(() => {
        changes.state = issue.state === "closed" ? "opened" : "closed";
        void this.save(changes);
      }),
    );
    buttons.addButton((b) =>
      b
        .setButtonText("Save")
        .setCta()
        .onClick(() => {
          if (!weightOk) {
            new Notice("Weight must be a whole number of 0 or more.");
            return;
          }
          void this.save(changes);
        }),
    );
  }

  private async save(changes: IssueChanges): Promise<void> {
    this.close();
    await this.editor.update(this.issue.id, changes);
  }
}

/** "New issue" in a list. On a group board it asks which project the issue goes in. */
export class NewIssueModal extends Modal {
  constructor(
    app: App,
    private readonly list: BoardList,
    private readonly projectPath: string | undefined,
    private readonly groupPath: string | undefined,
    private readonly editor: BoardEditor,
    private readonly client: () => GitLabClient,
  ) {
    super(app);
  }

  onOpen(): void {
    this.titleEl.setText(`New issue in ${this.list.title}`);
    const { contentEl } = this;
    let title = "";
    let project = this.projectPath ?? "";
    const submit = async () => {
      if (!title.trim()) {
        new Notice("Type a title first.");
        return;
      }
      if (!project) {
        new Notice("Pick a project first.");
        return;
      }
      this.close();
      const issue = await this.editor.create(this.list.id, project, title);
      if (issue) new Notice(`Created ${issue.reference}.`);
    };
    new Setting(contentEl).setName("Title").addText((t) => {
      t.onChange((v) => (title = v));
      t.inputEl.addClass("glb-wide");
      t.inputEl.onkeydown = (e) => {
        if (e.key === "Enter") void submit();
      };
      window.setTimeout(() => t.inputEl.focus(), 0);
    });
    if (!this.projectPath && this.groupPath) {
      const setting = new Setting(contentEl).setName("Project");
      setting.addDropdown((d) => {
        d.addOption("", "Loading…");
        this.client()
          .groupProjects(this.groupPath ?? "")
          .then((projects) => {
            d.selectEl.empty();
            d.addOption("", projects.length ? "Pick a project…" : "No projects with issues");
            for (const p of projects) d.addOption(p.fullPath, p.fullPath);
          })
          .catch((e: unknown) => new Notice(`Couldn't list the group's projects: ${e instanceof Error ? e.message : String(e)}`, 8000));
        d.onChange((v) => (project = v));
      });
    }
    new Setting(contentEl).addButton((b) => b.setButtonText("Create").setCta().onClick(() => void submit()));
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
