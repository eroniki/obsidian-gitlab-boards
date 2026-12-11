export const DEFAULT_HOST = "https://gitlab.com";

/**
 * Turn what the user typed into the base address of a GitLab instance: "gitlab.com",
 * "https://gitlab.example.com/" and "https://example.com/gitlab" (an instance under a path) all work.
 * Empty means gitlab.com. Returns undefined for anything that isn't an https address, since the
 * token travels with every request.
 */
export function normalizeHost(input: string): string | undefined {
  let s = input.trim();
  if (!s) return DEFAULT_HOST;
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname.includes(".")) return undefined;
  // Keep an instance's path prefix, but drop the parts that belong to a page inside it.
  let path = url.pathname.replace(/\/+$/, "");
  const dash = path.indexOf("/-/");
  if (dash >= 0) path = path.slice(0, dash);
  if (path.endsWith("/api/v4") || path.endsWith("/api/graphql")) path = path.replace(/\/api\/(v4|graphql)$/, "");
  return `https://${url.host.toLowerCase()}${path}`;
}

/** What "Add a board" understood from an address or a path. */
export interface BoardAddress {
  fullPath: string;
  /** Known from a URL; a bare path could be either, and the client finds out which. */
  kind?: "project" | "group";
  boardId?: number;
}

/**
 * Read a board, project or group address:
 *   https://gitlab.com/acme/web/-/boards/12        project board 12
 *   https://gitlab.com/groups/acme/team/-/boards/3  group board 3
 *   https://gitlab.com/acme/web  or  acme/web       a project or group, board to be picked
 * An address on another host than `host` is refused: the token must not go there.
 */
export function parseBoardAddress(input: string, host: string): BoardAddress | { error: string } {
  let s = input.trim();
  if (!s) return { error: "Paste a board's address, or a project or group path." };
  if (/^[a-z]+:\/\//i.test(s) || s.startsWith(new URL(host).host)) {
    let url: URL;
    try {
      url = new URL(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
    } catch {
      return { error: "That isn't a valid address." };
    }
    const base = new URL(host);
    const basePath = base.pathname.replace(/\/+$/, "");
    if (url.host.toLowerCase() !== base.host.toLowerCase() || !(url.pathname === basePath || url.pathname.startsWith(`${basePath}/`))) {
      return { error: `That address isn't on ${host}. Change the GitLab address in settings first.` };
    }
    s = url.pathname.slice(basePath.length);
  }
  s = s.replace(/^\/+|\/+$/g, "");
  let kind: "project" | "group" | undefined;
  if (s.startsWith("groups/")) {
    kind = "group";
    s = s.slice("groups/".length);
  }
  let boardId: number | undefined;
  const dash = s.indexOf("/-/");
  if (dash >= 0) {
    const rest = s.slice(dash + 3);
    const m = /^boards(?:\/(\d+))?/.exec(rest);
    if (!m) return { error: "That address isn't a board. Paste one that ends in /-/boards/<number>." };
    if (m[1]) boardId = Number(m[1]);
    kind ??= "project";
    s = s.slice(0, dash);
  } else if (s.endsWith("/-")) s = s.slice(0, -2);
  if (!/^[\w.-]+(\/[\w.-]+)*$/.test(s)) return { error: "That doesn't look like a GitLab project or group path." };
  return { fullPath: s, ...(kind ? { kind } : {}), ...(boardId !== undefined ? { boardId } : {}) };
}

/** Global ids, as the GraphQL API wants them. */
export const boardGid = (id: number | string): string => (typeof id === "number" || /^\d+$/.test(id) ? `gid://gitlab/Board/${id}` : id);

/** The number at the end of a global id. */
export function gidNumber(gid: string): number | undefined {
  const m = /\/(\d+)$/.exec(gid);
  return m ? Number(m[1]) : undefined;
}
