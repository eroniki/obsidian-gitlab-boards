import type { GitLabClient, IssueUpdate, NewIssue } from "../gitlab/client";
import type { Board, BoardList, Issue, Label } from "../model";
import { canCreateIn, canDropOn, cloneIssue, moveLocally, moveVariables, syncCopies } from "./moves";

export interface EditorHooks {
  /** Local state changed (optimistically, by GitLab's answer, or by a rollback): re-render. */
  changed(): void;
  /** A write failed and was rolled back. */
  failed(message: string): void;
  /** GitLab may have moved cards between lists: load the board again once writes settle. */
  reload(): void;
  /** A write reached GitLab (notes may need to follow). */
  written?(): void;
}

/** What the edit dialog changes. Undefined leaves a field alone. */
export interface IssueChanges {
  title?: string;
  /** The full new set of labels (with ids). */
  labels?: Label[];
  milestone?: { id: string; title: string } | null;
  dueDate?: string | null;
  weight?: number | null;
  confidential?: boolean;
  state?: "opened" | "closed";
  assignees?: string[];
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Applies edits to the board on screen at once, then sends them to GitLab one at a time, in order.
 * If GitLab refuses one, the local change is rolled back and hooks.failed is called.
 */
export class BoardEditor {
  private pendingCount = 0;
  private startedCount = 0;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly client: () => GitLabClient,
    private readonly board: () => Board | undefined,
    private readonly hooks: EditorHooks,
  ) {}

  get pending(): number {
    return this.pendingCount;
  }

  /** Goes up each time a write starts. A load that sees it change may predate that write. */
  get revision(): number {
    return this.startedCount;
  }

  /** Resolves once no write is queued or on its way. */
  settled(): Promise<void> {
    return this.pendingCount === 0 ? Promise.resolve() : this.tail.then(() => this.settled());
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    this.pendingCount++;
    this.startedCount++;
    const result = this.tail.then(work);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result.finally(() => this.pendingCount--);
  }

  private list(id: string): BoardList | undefined {
    return this.board()?.lists.find((l) => l.id === id);
  }

  /** Puts GitLab's copy of an issue on every card that shows it. */
  private adopt(fresh: Issue): void {
    const board = this.board();
    if (!board) return;
    const card = board.lists.flatMap((l) => l.issues).find((i) => i.id === fresh.id);
    if (!card) return;
    Object.assign(card, fresh);
    syncCopies(board, card);
  }

  /**
   * Drop a card into `toListId` after the card `aboveId` (null = top). Within one list this only
   * reorders. Resolves to false when nothing moved or GitLab refused.
   */
  move(issueId: string, fromListId: string, toListId: string, aboveId: string | null): Promise<boolean> {
    const board = this.board();
    const from = this.list(fromListId);
    const to = this.list(toListId);
    if (!board || !from || !to) return Promise.resolve(false);
    if (!canDropOn(to)) {
      this.hooks.failed(`Cards can't be moved into "${to.title}" from Obsidian.`);
      return Promise.resolve(false);
    }
    const undo = moveLocally(board, issueId, from, to, aboveId);
    if (!undo) return Promise.resolve(false);
    const issue = to.issues.find((i) => i.id === issueId);
    if (!issue) return Promise.resolve(false);
    const vars = moveVariables(board, issue, from, to);
    this.hooks.changed();
    // A reorder in a list with no other loaded card has nothing to tell GitLab.
    if (!vars.from && !vars.before && !vars.after) return Promise.resolve(true);
    return this.enqueue(async () => {
      try {
        this.adopt(await this.client().moveIssue(vars));
        this.hooks.changed();
        this.hooks.written?.();
        return true;
      } catch (e) {
        undo();
        this.hooks.changed();
        this.hooks.failed(`Couldn't move ${issue.reference}: ${message(e)}`);
        return false;
      }
    });
  }

  /** Applies the edit dialog's changes. Resolves to false if GitLab refused any of them. */
  update(issueId: string, changes: IssueChanges): Promise<boolean> {
    const board = this.board();
    const issue = board?.lists.flatMap((l) => l.issues).find((i) => i.id === issueId);
    if (!board || !issue) return Promise.resolve(false);
    const before = cloneIssue(issue);
    const update: IssueUpdate = {};
    if (changes.title !== undefined && changes.title.trim() && changes.title.trim() !== issue.title) {
      update.title = changes.title.trim();
      issue.title = update.title;
    }
    if (changes.labels && !sameSet(changes.labels.map((l) => l.title), issue.labels.map((l) => l.title))) {
      update.labelIds = changes.labels.map((l) => l.id).filter((id): id is string => !!id);
      issue.labels = changes.labels.map((l) => ({ ...l }));
    }
    if (changes.milestone !== undefined && (changes.milestone?.id ?? undefined) !== issue.milestoneId) {
      update.milestoneId = changes.milestone?.id ?? null;
      issue.milestone = changes.milestone?.title;
      issue.milestoneId = changes.milestone?.id;
    }
    if (changes.dueDate !== undefined && (changes.dueDate || undefined) !== issue.dueDate) {
      update.dueDate = changes.dueDate || null;
      issue.dueDate = changes.dueDate || undefined;
    }
    if (changes.weight !== undefined && (changes.weight ?? undefined) !== issue.weight) {
      update.weight = changes.weight;
      issue.weight = changes.weight ?? undefined;
    }
    if (changes.confidential !== undefined && changes.confidential !== issue.confidential) {
      update.confidential = changes.confidential;
      issue.confidential = changes.confidential;
    }
    if (changes.state && changes.state !== issue.state) {
      update.stateEvent = changes.state === "closed" ? "CLOSE" : "REOPEN";
      issue.state = changes.state;
    }
    const assignees = changes.assignees && !sameSet(changes.assignees, issue.assignees) ? changes.assignees : undefined;
    if (assignees) issue.assignees = [...assignees];
    if (!Object.keys(update).length && !assignees) return Promise.resolve(true);
    syncCopies(board, issue);
    this.hooks.changed();
    // These decide which lists a card is in; GitLab is the judge of where it ends up.
    const regroups = !!(update.labelIds || update.stateEvent || update.milestoneId !== undefined || assignees);
    return this.enqueue(async () => {
      try {
        if (Object.keys(update).length) this.adopt(await this.client().updateIssue(issue.projectPath, issue.iid, update));
        if (assignees) this.adopt(await this.client().setAssignees(issue.projectPath, issue.iid, assignees));
        this.hooks.changed();
        this.hooks.written?.();
        if (regroups) this.hooks.reload();
        return true;
      } catch (e) {
        Object.assign(issue, before);
        syncCopies(board, issue);
        this.hooks.changed();
        this.hooks.failed(`Couldn't update ${issue.reference}: ${message(e)}`);
        // Part of the change may have gone through (title saved, assignees refused).
        this.hooks.reload();
        return false;
      }
    });
  }

  /** Creates an issue in a list: its label, assignee, milestone or iteration is set to match. */
  create(listId: string, projectPath: string, title: string): Promise<Issue | undefined> {
    const list = this.list(listId);
    const clean = title.trim();
    if (!list || !clean || !projectPath) return Promise.resolve(undefined);
    if (!canCreateIn(list)) {
      this.hooks.failed(`New issues can't be added to "${list.title}".`);
      return Promise.resolve(undefined);
    }
    const input: NewIssue = { projectPath, title: clean };
    if (list.type === "label" && list.label) input.labelIds = [list.label.id];
    if (list.type === "assignee" && list.assignee) input.assigneeIds = [list.assignee.id];
    if (list.type === "milestone" && list.milestone) input.milestoneId = list.milestone.id;
    if (list.type === "iteration" && list.iteration) input.iterationId = list.iteration.id;
    return this.enqueue(async () => {
      try {
        const issue = await this.client().createIssue(input);
        const live = this.list(listId);
        if (live && !live.issues.some((i) => i.id === issue.id)) {
          live.issues.unshift(issue);
          if (live.count !== undefined) live.count += 1;
        }
        this.hooks.changed();
        this.hooks.written?.();
        return issue;
      } catch (e) {
        this.hooks.failed(`Couldn't create the issue: ${message(e)}`);
        return undefined;
      }
    });
  }
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}
