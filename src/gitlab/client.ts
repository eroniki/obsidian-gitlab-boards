import type { Board, BoardList, BoardParent, BoardSummary } from "../model";
import { boardGid } from "./host";
import { nextCursor, normalizeBoard, normalizeBoardSummaries, normalizeIssues } from "./normalize";
import { BOARDS, boardQuery, CURRENT_USER, listPageQuery } from "./queries";
import type { RawBoard, RawBoardSummary, RawGraphQLError, RawIssueConnection } from "./raw";

export interface HttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export interface HttpResponse {
  status: number;
  json: unknown;
  /** Response headers. Only retry-after is read, in any letter case. */
  headers?: Record<string, string>;
}

/** Minimal transport so the client can run inside Obsidian (requestUrl) or in tests. */
export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

export interface Connection {
  /** From normalizeHost(), e.g. https://gitlab.com */
  host: string;
  /** Personal, project or group access token with read_api. Empty reads public boards only. */
  token: string;
}

export class GitLabError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "GitLabError";
  }
}

/** Cards per list on the first load, and per "Load more". GitLab's own board loads 20 at a time. */
export const PAGE_SIZE = 20;

const RATE_LIMIT_RETRIES = 2;
const MAX_RETRY_WAIT_MS = 10_000;

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** How long to wait before retry number `attempt` (0-based): Retry-After when given, else 1 s, 2 s… */
export function retryDelayMs(headers: Record<string, string> | undefined, attempt: number): number {
  const header = Object.entries(headers ?? {}).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
  const seconds = header !== undefined ? Number(header) : NaN;
  const ms = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 1000 * 2 ** attempt;
  return Math.min(ms, MAX_RETRY_WAIT_MS);
}

function errorText(body: unknown): string | undefined {
  const b = body as { message?: unknown; error?: unknown; error_description?: unknown; errors?: RawGraphQLError[] } | null;
  const gql = (Array.isArray(b?.errors) ? b.errors : []).map((e) => e?.message).filter((m): m is string => typeof m === "string");
  if (gql.length) return gql.join("; ");
  for (const v of [b?.error_description, b?.message, b?.error]) if (typeof v === "string" && v) return v;
  return undefined;
}

const parentName = (p: BoardParent) => `${p.kind} "${p.fullPath}"`;

export class GitLabClient {
  constructor(
    private readonly conn: Connection,
    private readonly transport: Transport,
    private readonly sleep: (ms: number) => Promise<void> = wait,
  ) {}

  /** Runs a GraphQL query and returns its data, or throws a readable GitLabError. */
  async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const { host, token } = this.conn;
    if (!host) throw new GitLabError("Set your GitLab address in the plugin settings.");
    const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req: HttpRequest = { url: `${host}/api/graphql`, method: "POST", headers, body: JSON.stringify({ query, variables }) };
    let res = await this.transport(req);
    for (let attempt = 0; res.status === 429 && attempt < RATE_LIMIT_RETRIES; attempt++) {
      await this.sleep(retryDelayMs(res.headers, attempt));
      res = await this.transport(req);
    }
    if (res.status === 401) throw new GitLabError("GitLab rejected the access token (401). Check it in settings, and that it hasn't expired.", 401);
    if (res.status === 403) throw new GitLabError(errorText(res.json) ?? "GitLab refused the request (403). The token needs the read_api scope.", 403);
    if (res.status === 404) throw new GitLabError(`No GitLab API at ${host} (404). Check the GitLab address in settings.`, 404);
    if (res.status === 429) throw new GitLabError("GitLab is rate limiting requests (429). Try again in a minute.", 429);
    if (res.status >= 500) {
      throw new GitLabError(`GitLab had a server error (${res.status}). Try again; a very large board can time out.`, res.status);
    }
    if (res.status >= 400) throw new GitLabError(errorText(res.json) ?? `GitLab returned HTTP ${res.status}`, res.status);
    const body = res.json as { data?: T | null; errors?: RawGraphQLError[] } | null;
    // GraphQL reports errors with a 200. Partial data still counts as a failure: a half board would mislead.
    if (body?.errors?.length || !body?.data) throw new GitLabError(errorText(body) ?? "GitLab sent an empty answer.");
    return body.data;
  }

  /** The signed-in username, or undefined without a token. */
  async currentUser(): Promise<string | undefined> {
    const data = await this.graphql<{ currentUser?: { username?: string | null } | null }>(CURRENT_USER);
    return data.currentUser?.username ?? undefined;
  }

  /** A path's boards, and whether the path is a project or a group. */
  async boards(fullPath: string, kind?: "project" | "group"): Promise<{ parent: BoardParent; boards: BoardSummary[] }> {
    type Owner = { boards?: { nodes?: (RawBoardSummary | null)[] | null } | null } | null;
    const data = await this.graphql<{ project?: Owner; group?: Owner }>(BOARDS, { path: fullPath });
    const found = (k: "project" | "group") => (!kind || kind === k) && data[k];
    const k = found("project") ? "project" : found("group") ? "group" : undefined;
    if (!k) throw new GitLabError(`No ${kind ?? "project or group"} "${fullPath}" here, or your token can't see it.`);
    return { parent: { kind: k, fullPath }, boards: normalizeBoardSummaries(data[k]?.boards?.nodes) };
  }

  /** A board with all its lists and the first page of each. */
  async board(parent: BoardParent, boardId: number | string, first = PAGE_SIZE): Promise<Board> {
    const data = await this.graphql<{ parent?: { board?: RawBoard | null } | null }>(boardQuery(parent.kind), {
      path: parent.fullPath,
      board: boardGid(boardId),
      first,
    });
    if (!data.parent) throw new GitLabError(`No ${parentName(parent)} here, or your token can't see it.`);
    const board = data.parent.board ? normalizeBoard(data.parent.board, parent) : undefined;
    if (!board) throw new GitLabError(`Board ${boardId} isn't in ${parentName(parent)}, or your token can't see it.`);
    return board;
  }

  /** Appends the next page of `list` in place, skipping cards it already shows. */
  async loadMore(board: Board, list: BoardList, first = PAGE_SIZE): Promise<void> {
    if (!list.endCursor) return;
    type Data = { parent?: { board?: { lists?: { nodes?: ({ id?: string; issues?: RawIssueConnection | null } | null)[] | null } | null } | null } | null };
    const data = await this.graphql<Data>(listPageQuery(board.parent.kind), {
      path: board.parent.fullPath,
      board: board.id,
      list: list.id,
      first,
      after: list.endCursor,
    });
    const node = data.parent?.board?.lists?.nodes?.find((n) => n?.id === list.id);
    if (!node) throw new GitLabError(`The list "${list.title}" is no longer on this board. Refresh to see the board as it is now.`);
    const seen = new Set(list.issues.map((i) => i.id));
    list.issues.push(...normalizeIssues(node.issues, seen));
    list.endCursor = nextCursor(node.issues);
  }
}
