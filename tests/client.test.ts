import { describe, expect, it } from "vitest";
import { GitLabClient, GitLabError, retryDelayMs, type HttpRequest, type HttpResponse, type Transport } from "../src/gitlab/client";
import { HOST, rawIssue, rawList } from "./fixtures";

const conn = { host: HOST, token: "glpat-test" };
const ok = (data: unknown): HttpResponse => ({ status: 200, json: { data } });

function fake(answer: (body: { query: string; variables: Record<string, unknown> }, req: HttpRequest) => HttpResponse) {
  const calls: { req: HttpRequest; body: { query: string; variables: Record<string, unknown> } }[] = [];
  const transport: Transport = async (req) => {
    const body = JSON.parse(req.body) as { query: string; variables: Record<string, unknown> };
    calls.push({ req, body });
    return answer(body, req);
  };
  return { transport, calls };
}

describe("GitLabClient.graphql", () => {
  it("posts to the instance's GraphQL endpoint with a bearer token", async () => {
    const f = fake(() => ok({ currentUser: { username: "ada" } }));
    expect(await new GitLabClient(conn, f.transport).currentUser()).toBe("ada");
    expect(f.calls[0].req.url).toBe(`${HOST}/api/graphql`);
    expect(f.calls[0].req.method).toBe("POST");
    expect(f.calls[0].req.headers.Authorization).toBe("Bearer glpat-test");
  });

  it("sends no Authorization header without a token", async () => {
    const f = fake(() => ok({ currentUser: null }));
    expect(await new GitLabClient({ host: HOST, token: "" }, f.transport).currentUser()).toBeUndefined();
    expect(f.calls[0].req.headers.Authorization).toBeUndefined();
  });

  it("refuses to call without a host", async () => {
    const f = fake(() => ok({}));
    await expect(new GitLabClient({ host: "", token: "t" }, f.transport).currentUser()).rejects.toThrow(/address/);
    expect(f.calls).toHaveLength(0);
  });

  it("turns HTTP and GraphQL errors into readable messages", async () => {
    const run = (res: HttpResponse) => new GitLabClient(conn, fake(() => res).transport).currentUser();
    await expect(run({ status: 401, json: { message: "401 Unauthorized" } })).rejects.toThrow(/access token/);
    await expect(run({ status: 403, json: { error: "insufficient_scope" } })).rejects.toThrow("insufficient_scope");
    await expect(run({ status: 404, json: null })).rejects.toThrow(/GitLab address/);
    await expect(run({ status: 200, json: { data: null, errors: [{ message: "Field 'x' doesn't exist" }] } })).rejects.toThrow("Field 'x' doesn't exist");
    await expect(run({ status: 200, json: { data: { currentUser: null }, errors: [{ message: "Request timed out." }] } })).rejects.toThrow(/timed out/);
    await expect(run({ status: 500, json: null })).rejects.toBeInstanceOf(GitLabError);
    await expect(run({ status: 520, json: null })).rejects.toThrow(/server error \(520\)/);
  });

  it("waits and retries a 429", async () => {
    let n = 0;
    const f = fake(() => (++n === 1 ? { status: 429, json: null, headers: { "Retry-After": "2" } } : ok({ currentUser: { username: "ada" } })));
    const waits: number[] = [];
    expect(await new GitLabClient(conn, f.transport, async (ms) => void waits.push(ms)).currentUser()).toBe("ada");
    expect(waits).toEqual([2000]);
  });

  it("gives up after two retries", async () => {
    const f = fake(() => ({ status: 429, json: null }));
    await expect(new GitLabClient(conn, f.transport, async () => {}).currentUser()).rejects.toThrow(/rate limiting/);
    expect(f.calls).toHaveLength(3);
  });

  it("caps the retry wait", () => {
    expect(retryDelayMs({ "retry-after": "999" }, 0)).toBe(10_000);
    expect(retryDelayMs(undefined, 1)).toBe(2000);
  });
});

describe("boards", () => {
  it("tells a project from a group", async () => {
    const f = fake(() => ok({ project: null, group: { boards: { nodes: [{ id: "gid://gitlab/Board/3", name: "Team", webUrl: "u" }] } } }));
    const found = await new GitLabClient(conn, f.transport).boards("acme/team");
    expect(found.parent).toEqual({ kind: "group", fullPath: "acme/team" });
    expect(found.boards).toEqual([{ id: "gid://gitlab/Board/3", name: "Team", url: "u" }]);
    expect(f.calls[0].body.variables).toEqual({ path: "acme/team" });
  });

  it("says when the path isn't there", async () => {
    const f = fake(() => ok({ project: null, group: null }));
    await expect(new GitLabClient(conn, f.transport).boards("acme/nope")).rejects.toThrow(/acme\/nope/);
  });

  it("honours a known kind", async () => {
    const f = fake(() => ok({ project: { boards: { nodes: [] } }, group: { boards: { nodes: [] } } }));
    expect((await new GitLabClient(conn, f.transport).boards("acme", "group")).parent.kind).toBe("group");
  });
});

describe("board and loadMore", () => {
  const parent = { kind: "project" as const, fullPath: "acme/web" };
  const boardData = {
    parent: {
      board: {
        id: "gid://gitlab/Board/9",
        name: "Dev",
        webUrl: `${HOST}/acme/web/-/boards/9`,
        lists: {
          nodes: [
            rawList(1, "backlog", [rawIssue(1), rawIssue(2)], {
              issuesCount: 3,
              issues: { pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [rawIssue(1), rawIssue(2)] },
            }),
          ],
        },
      },
    },
  };

  it("loads a board by number from the right parent", async () => {
    const f = fake(() => ok(boardData));
    const board = await new GitLabClient(conn, f.transport).board(parent, 9);
    expect(board.name).toBe("Dev");
    expect(board.lists[0].issues.map((i) => i.iid)).toEqual(["1", "2"]);
    expect(f.calls[0].body.query).toMatch(/parent: project\(fullPath: \$path\)/);
    expect(f.calls[0].body.variables).toEqual({ path: "acme/web", board: "gid://gitlab/Board/9", first: 20 });
  });

  it("explains a missing parent or board", async () => {
    await expect(new GitLabClient(conn, fake(() => ok({ parent: null })).transport).board(parent, 9)).rejects.toThrow(/project "acme\/web"/);
    await expect(new GitLabClient(conn, fake(() => ok({ parent: { board: null } })).transport).board(parent, 9)).rejects.toThrow(/Board 9/);
  });

  it("appends the next page without duplicates and moves the cursor", async () => {
    let call = 0;
    const f = fake(() =>
      ++call === 1
        ? ok(boardData)
        : ok({
            parent: {
              board: {
                lists: {
                  nodes: [{ id: "gid://gitlab/List/1", issues: { pageInfo: { hasNextPage: false, endCursor: "c2" }, nodes: [rawIssue(2), rawIssue(3)] } }],
                },
              },
            },
          }),
    );
    const client = new GitLabClient(conn, f.transport);
    const board = await client.board(parent, 9);
    await client.loadMore(board, board.lists[0]);
    expect(board.lists[0].issues.map((i) => i.iid)).toEqual(["1", "2", "3"]);
    expect(board.lists[0].endCursor).toBeUndefined();
    expect(f.calls[1].body.variables).toMatchObject({ list: "gid://gitlab/List/1", after: "c1", board: "gid://gitlab/Board/9" });
  });

  it("says when a list disappeared", async () => {
    let call = 0;
    const f = fake(() => (++call === 1 ? ok(boardData) : ok({ parent: { board: { lists: { nodes: [] } } } })));
    const client = new GitLabClient(conn, f.transport);
    const board = await client.board(parent, 9);
    await expect(client.loadMore(board, board.lists[0])).rejects.toThrow(/no longer on this board/);
  });
});

describe("mutations", () => {
  it("returns the issue and turns payload errors into GitLabError", async () => {
    let answer: unknown = { updateIssue: { errors: [], issue: rawIssue(5, { title: "Saved" }) } };
    const f = fake(() => ok(answer));
    const client = new GitLabClient(conn, f.transport);
    expect((await client.updateIssue("acme/web", "5", { title: "Saved" })).title).toBe("Saved");
    expect(f.calls[0].body.variables).toEqual({ input: { projectPath: "acme/web", iid: "5", title: "Saved" } });
    answer = { updateIssue: { errors: ["Title is too long"], issue: rawIssue(5) } };
    await expect(client.updateIssue("acme/web", "5", { title: "x" })).rejects.toThrow("Title is too long");
    answer = { updateIssue: { errors: [], issue: null } };
    await expect(client.updateIssue("acme/web", "5", { title: "x" })).rejects.toThrow(/didn't return/);
  });

  it("loads labels and milestones sorted, and a group's projects", async () => {
    const f = fake((body) =>
      body.query.includes("Choices")
        ? ok({
            project: {
              labels: { nodes: [{ id: "l2", title: "b" }, { id: "l1", title: "a", color: "#fff" }, { title: "no id" }] },
              milestones: { nodes: [{ id: "m1", title: "1.0" }, null] },
            },
          })
        : ok({ group: { projects: { nodes: [{ fullPath: "acme/z" }, { fullPath: "acme/a", name: "A" }] } } }),
    );
    const client = new GitLabClient(conn, f.transport);
    const choices = await client.projectChoices("acme/web");
    expect(choices.labels.map((l) => l.title)).toEqual(["a", "b"]);
    expect(choices.milestones).toEqual([{ id: "m1", title: "1.0" }]);
    expect((await client.groupProjects("acme")).map((p) => p.fullPath)).toEqual(["acme/a", "acme/z"]);
  });
});
