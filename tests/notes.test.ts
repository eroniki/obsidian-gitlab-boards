import { describe, expect, it, vi } from "vitest";
import { BoardEditor } from "../src/edit/BoardEditor";
import type { GitLabClient } from "../src/gitlab/client";
import { normalizeBoard, normalizeIssue } from "../src/gitlab/normalize";
import type { Board, Issue, ProjectChoices } from "../src/model";
import { issueTags, mergeTags, normalizePrefix, tagSlug, wikilink } from "../src/sync/graphFields";
import { frontmatterFor, KEY, listOf, localChanges, mayHaveEdits, noteFileName, snapshotOf, type Frontmatter } from "../src/sync/noteModel";
import { NoteSync, type NoteRecord, type NoteStore, type SnapshotStore } from "../src/sync/NoteSync";
import { rawIssue, rawList } from "./fixtures";

const doing = { id: "gid://gitlab/ProjectLabel/50", title: "Doing", color: "#428bca" };
const bug = { id: "gid://gitlab/ProjectLabel/51", title: "bug", color: "#cc0000" };
const choices: ProjectChoices = { labels: [bug, doing], milestones: [{ id: "gid://gitlab/Milestone/8", title: "1.0" }] };

function makeBoard(): Board {
  return normalizeBoard(
    {
      id: "gid://gitlab/Board/9",
      webUrl: "https://gitlab.example.com/acme/web/-/boards/9",
      lists: {
        nodes: [
          rawList(1, "backlog", [rawIssue(1, { labels: { nodes: [bug] }, dueDate: "2026-12-31" }), rawIssue(2)], { issuesCount: 2 }),
          rawList(2, "label", [rawIssue(3, { labels: { nodes: [doing, bug] }, assignees: { nodes: [{ username: "ada" }] } })], {
            issuesCount: 1,
            label: doing,
          }),
          rawList(5, "closed", [rawIssue(4, { state: "closed" })]),
        ],
      },
    },
    { kind: "project", fullPath: "acme/web" },
  ) as Board;
}
const issueOf = (b: Board, iid: string) => b.lists.flatMap((l) => l.issues).find((i) => i.iid === iid) as Issue;

describe("tags", () => {
  it("slugs values and keeps the user's own tags", () => {
    expect(tagSlug("workflow::In Review")).toBe("workflow-in-review");
    expect(normalizePrefix("#GL/")).toBe("gl");
    const b = makeBoard();
    expect(issueTags(issueOf(b, "3"), "Doing", "gl")).toEqual([
      "gl/list/doing",
      "gl/label/doing",
      "gl/label/bug",
      "gl/assignee/ada",
      "gl/state/open",
      "gl/project/web",
    ]);
    expect(mergeTags(["mine", "#gl/old"], ["gl/new"], "gl")).toEqual(["mine", "gl/new"]);
    expect(wikilink("Issues/Fix.md")).toBe("[[Issues/Fix|Fix]]");
  });
});

describe("frontmatterFor", () => {
  it("writes every key, with the list the card sits in", () => {
    const b = makeBoard();
    const fm = frontmatterFor(b, issueOf(b, "3"), { tagPrefix: "gl" });
    expect(fm).toMatchObject({
      title: "Issue 3",
      reference: "acme/web#3",
      project: "acme/web",
      iid: 3,
      state: "open",
      list: "Doing",
      labels: ["Doing", "bug"],
      assignees: ["ada"],
      milestone: null,
      glb_id: "gid://gitlab/Issue/1003",
      glb_board: "https://gitlab.example.com/acme/web/-/boards/9",
      archived: false,
    });
    expect(frontmatterFor(b, issueOf(b, "1"))[KEY.list]).toBe("Open");
    expect(frontmatterFor(b, issueOf(b, "4"))).toMatchObject({ list: "Closed", state: "closed" });
    expect(listOf(b, issueOf(b, "2"))?.type).toBe("backlog");
  });
});

describe("localChanges", () => {
  const diff = (edit: Frontmatter, withChoices = true) => {
    const b = makeBoard();
    const issue = issueOf(b, "1");
    const fm = frontmatterFor(b, issue);
    return localChanges(b, issue, { ...fm, ...edit }, snapshotOf(fm), withChoices ? choices : undefined);
  };

  it("reads simple edits", () => {
    expect(diff({ title: "New", state: "closed", due_date: null, weight: 3, confidential: true, assignees: ["@ada", "bob"] }).changes).toEqual({
      title: "New",
      state: "closed",
      dueDate: null,
      weight: 3,
      confidential: true,
      assignees: ["ada", "bob"],
    });
    expect(diff({}).changes).toEqual({});
  });

  it("matches labels and milestones by title, asking for choices first", () => {
    expect(diff({ labels: ["BUG", "doing"] }, false).needsChoices).toBe(true);
    const d = diff({ labels: ["BUG", "doing"], milestone: "1.0" });
    expect(d.changes.labels?.map((l) => l.id)).toEqual([bug.id, doing.id]);
    expect(d.changes.milestone).toEqual({ id: "gid://gitlab/Milestone/8", title: "1.0" });
    expect(diff({ labels: ["nope"] }).errors[0]).toMatch(/no label "nope"/);
    expect(diff({ milestone: "9.9" }).errors[0]).toMatch(/milestone "9.9"/);
  });

  it("turns a list change into a move and refuses unknown lists", () => {
    expect(diff({ list: "doing" }).moveTo?.title).toBe("Doing");
    expect(diff({ list: "Nowhere" }).errors[0]).toMatch(/no list "Nowhere"/);
    expect(diff({ state: "maybe", weight: -1, due_date: "soon" }).errors).toHaveLength(3);
  });

  it("knows when a note may hold edits", () => {
    const b = makeBoard();
    const fm = frontmatterFor(b, issueOf(b, "1"));
    const snap = snapshotOf(fm);
    expect(mayHaveEdits({ ...fm, tags: ["x"] }, snap)).toBe(false);
    expect(mayHaveEdits({ ...fm, list: "Doing" }, snap)).toBe(true);
    expect(mayHaveEdits(fm, undefined)).toBe(false);
  });
});

describe("noteFileName", () => {
  it("cleans titles and avoids clashes", () => {
    const issue = normalizeIssue(rawIssue(7, { title: ".Fix: a/b #1" })) as Issue;
    expect(noteFileName(issue, new Set())).toBe("Fix a b 1.md");
    expect(noteFileName(issue, new Set(["fix a b 1"]))).toBe("Fix a b 1 (web 7).md");
  });
});

function fakeStore(initial: NoteRecord[] = []) {
  const notes = new Map(initial.map((n) => [n.path, n]));
  const store: NoteStore = {
    list: async (folder) => [...notes.values()].filter((n) => n.path.startsWith(folder + "/")),
    create: async (folder, fileName, frontmatter) => {
      const n = { path: `${folder}/${fileName}`, basename: fileName.replace(/\.md$/, ""), frontmatter: { ...frontmatter } };
      notes.set(n.path, n);
      return n;
    },
    update: async (path, fm) => {
      const n = notes.get(path);
      if (n) n.frontmatter = { ...n.frontmatter, ...fm };
    },
  };
  return { store, notes };
}

function fakeSnapshots(): SnapshotStore & { data: Record<string, Frontmatter> } {
  const data: Record<string, Frontmatter> = {};
  return { data, get: (u, id) => data[`${u} ${id}`], set: (u, id, fm) => void (data[`${u} ${id}`] = fm), save: async () => {} };
}

function target(board: Board, client: Partial<GitLabClient> = {}) {
  const editor = new BoardEditor(() => client as GitLabClient, () => board, { changed: () => {}, failed: vi.fn(), reload: () => {} });
  return { board, editor, choices: async () => choices };
}

describe("NoteSync", () => {
  it("creates notes for open issues, updates changed ones and archives ones that left", async () => {
    const { store, notes } = fakeStore([
      { path: "GL/Gone.md", basename: "Gone", frontmatter: { glb_id: "gid://gitlab/Issue/999", glb_board: "https://gitlab.example.com/acme/web/-/boards/9" } },
      { path: "GL/Mine.md", basename: "Mine", frontmatter: { title: "not ours" } },
    ]);
    const sync = new NoteSync(store, fakeSnapshots(), () => ({ tagPrefix: "gl" }));
    const report = await sync.syncAll(target(makeBoard()), "GL");
    expect(report).toMatchObject({ created: 3, updated: 1, errors: [] });
    expect([...notes.keys()].sort()).toEqual(["GL/Gone.md", "GL/Issue 1.md", "GL/Issue 2.md", "GL/Issue 3.md", "GL/Mine.md"]);
    expect(notes.get("GL/Gone.md")?.frontmatter.archived).toBe(true);
    expect(notes.get("GL/Issue 3.md")?.frontmatter.tags).toContain("gl/list/doing");
    const again = await sync.syncAll(target(makeBoard()), "GL");
    expect(again).toMatchObject({ created: 0, updated: 0 });
  });

  it("sends a note's list change as a move and its fields as an update", async () => {
    const { store, notes } = fakeStore();
    const snapshots = fakeSnapshots();
    const sync = new NoteSync(store, snapshots);
    const board = makeBoard();
    const moveIssue = vi.fn(async () => normalizeIssue(rawIssue(1, { labels: { nodes: [bug, doing] }, dueDate: "2026-12-31" })) as Issue);
    const updateIssue = vi.fn(async () => normalizeIssue(rawIssue(1, { title: "Renamed", labels: { nodes: [bug, doing] } })) as Issue);
    const t = target(board, { moveIssue, updateIssue });
    await sync.syncAll(t, "GL");
    const note = notes.get("GL/Issue 1.md") as NoteRecord;
    note.frontmatter = { ...note.frontmatter, list: "Doing", title: "Renamed" };
    const r = await sync.push(t, note);
    expect(r).toEqual({ pushed: 2, errors: [] });
    expect(moveIssue).toHaveBeenCalledWith(expect.objectContaining({ from: "1", to: "2" }));
    expect(updateIssue).toHaveBeenCalledWith("acme/web", "1", { title: "Renamed" });
    expect(note.frontmatter).toMatchObject({ list: "Doing", title: "Renamed" });
  });

  it("reports values it can't use and puts GitLab's back", async () => {
    const { store, notes } = fakeStore();
    const sync = new NoteSync(store, fakeSnapshots());
    const t = target(makeBoard());
    await sync.syncAll(t, "GL");
    const note = notes.get("GL/Issue 2.md") as NoteRecord;
    note.frontmatter = { ...note.frontmatter, labels: ["missing"] };
    const r = await sync.push(t, note);
    expect(r.errors[0]).toMatch(/Issue 2: no label "missing"/);
    expect(note.frontmatter.labels).toEqual([]);
  });
});
