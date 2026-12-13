import { describe, expect, it, vi } from "vitest";
import { BoardEditor } from "../src/edit/BoardEditor";
import type { GitLabClient } from "../src/gitlab/client";
import { normalizeBoard, normalizeIssue } from "../src/gitlab/normalize";
import type { Board, Issue } from "../src/model";
import { rawIssue, rawList } from "./fixtures";

function setup(client: Partial<GitLabClient>) {
  const board = normalizeBoard(
    {
      id: "gid://gitlab/Board/9",
      lists: {
        nodes: [
          rawList(1, "backlog", [rawIssue(1), rawIssue(2)], { issuesCount: 2 }),
          rawList(2, "label", [], { issuesCount: 0, label: { id: "gid://gitlab/ProjectLabel/50", title: "Doing" } }),
          rawList(3, "label", [rawIssue(1)], { issuesCount: 1, label: { id: "gid://gitlab/ProjectLabel/51", title: "Other" } }),
        ],
      },
    },
    { kind: "project", fullPath: "acme/web" },
  ) as Board;
  const hooks = { changed: vi.fn(), failed: vi.fn(), reload: vi.fn() };
  const editor = new BoardEditor(() => client as GitLabClient, () => board, hooks);
  return { board, hooks, editor };
}
const fresh = (iid: number, extra = {}) => normalizeIssue(rawIssue(iid, extra)) as Issue;

describe("BoardEditor.move", () => {
  it("moves at once, sends the move and adopts GitLab's issue", async () => {
    const moveIssue = vi.fn(async () => fresh(2, { title: "From GitLab", labels: { nodes: [{ title: "Doing" }] } }));
    const { board, hooks, editor } = setup({ moveIssue });
    const done = editor.move("gid://gitlab/Issue/1002", "gid://gitlab/List/1", "gid://gitlab/List/2", null);
    expect(board.lists[1].issues.map((i) => i.iid)).toEqual(["2"]);
    expect(await done).toBe(true);
    expect(moveIssue).toHaveBeenCalledWith(expect.objectContaining({ from: "1", to: "2", position: 0, iid: "2" }));
    expect(board.lists[1].issues[0].title).toBe("From GitLab");
    expect(hooks.failed).not.toHaveBeenCalled();
  });

  it("rolls back and reports when GitLab refuses", async () => {
    const { board, hooks, editor } = setup({ moveIssue: vi.fn(async () => Promise.reject(new Error("nope"))) });
    expect(await editor.move("gid://gitlab/Issue/1002", "gid://gitlab/List/1", "gid://gitlab/List/2", null)).toBe(false);
    expect(board.lists[0].issues.map((i) => i.iid)).toEqual(["1", "2"]);
    expect(board.lists[1].issues).toEqual([]);
    expect(hooks.failed).toHaveBeenCalledWith(expect.stringContaining("nope"));
  });

  it("refuses status lists without calling GitLab", async () => {
    const moveIssue = vi.fn();
    const { board, hooks, editor } = setup({ moveIssue });
    board.lists[1].type = "status";
    expect(await editor.move("gid://gitlab/Issue/1002", "gid://gitlab/List/1", "gid://gitlab/List/2", null)).toBe(false);
    expect(moveIssue).not.toHaveBeenCalled();
    expect(hooks.failed).toHaveBeenCalled();
  });
});

describe("BoardEditor.update", () => {
  it("updates every copy, sends only what changed and reloads when lists may change", async () => {
    const updateIssue = vi.fn(async () => fresh(1, { title: "New" }));
    const setAssignees = vi.fn(async () => fresh(1, { title: "New", assignees: { nodes: [{ username: "ada" }] } }));
    const { board, hooks, editor } = setup({ updateIssue, setAssignees });
    const done = editor.update("gid://gitlab/Issue/1001", { title: " New ", assignees: ["ada"], confidential: false });
    expect(board.lists[2].issues[0].title).toBe("New");
    expect(await done).toBe(true);
    expect(updateIssue).toHaveBeenCalledWith("acme/web", "1", { title: "New" });
    expect(setAssignees).toHaveBeenCalledWith("acme/web", "1", ["ada"]);
    expect(board.lists[0].issues[0].assignees).toEqual(["ada"]);
    expect(hooks.reload).toHaveBeenCalled();
  });

  it("does nothing when nothing changed", async () => {
    const updateIssue = vi.fn();
    const { editor } = setup({ updateIssue });
    expect(await editor.update("gid://gitlab/Issue/1001", { title: "Issue 1", assignees: [] })).toBe(true);
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("closes with stateEvent and rolls back on failure", async () => {
    const updateIssue = vi.fn(async () => Promise.reject(new Error("403")));
    const { board, hooks, editor } = setup({ updateIssue });
    expect(await editor.update("gid://gitlab/Issue/1001", { state: "closed", labels: [], milestone: null })).toBe(false);
    expect(updateIssue).toHaveBeenCalledWith("acme/web", "1", { stateEvent: "CLOSE" });
    expect(board.lists[0].issues[0].state).toBe("opened");
    expect(hooks.failed).toHaveBeenCalledWith(expect.stringContaining("403"));
  });
});

describe("BoardEditor.create", () => {
  it("creates with the list's label and puts the card on top", async () => {
    const createIssue = vi.fn(async () => fresh(9));
    const { board, editor } = setup({ createIssue });
    const issue = await editor.create("gid://gitlab/List/2", "acme/web", " Write docs ");
    expect(issue?.iid).toBe("9");
    expect(createIssue).toHaveBeenCalledWith({ projectPath: "acme/web", title: "Write docs", labelIds: ["gid://gitlab/ProjectLabel/50"] });
    expect(board.lists[1].issues[0].iid).toBe("9");
    expect(board.lists[1].count).toBe(1);
  });

  it("writes one at a time, in order", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const createIssue = vi.fn(async (input: { title: string }) => {
      order.push(`start ${input.title}`);
      if (input.title === "a") await gate;
      order.push(`end ${input.title}`);
      return fresh(input.title === "a" ? 10 : 11);
    });
    const { editor } = setup({ createIssue });
    const a = editor.create("gid://gitlab/List/1", "acme/web", "a");
    const b = editor.create("gid://gitlab/List/1", "acme/web", "b");
    expect(editor.pending).toBe(2);
    await Promise.resolve();
    release();
    await Promise.all([a, b]);
    expect(order).toEqual(["start a", "end a", "start b", "end b"]);
    expect(editor.pending).toBe(0);
  });
});
