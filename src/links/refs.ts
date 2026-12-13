/**
 * Finding references to GitLab issues in note text.
 *
 * Two forms count as a mention of an issue:
 *   - a URL on the configured GitLab, like https://gitlab.com/group/project/-/issues/12
 *     (or …/-/work_items/12, which gitlab.com now links to)
 *   - shorthand like group/project#12 or group/subgroup/project#12
 * Both become the same key, "group/project#12" (lowercase), which is also how issues are keyed.
 * Code blocks, inline code and wikilinks are ignored ("[[a/b#12]]" is a heading link, not an issue).
 */

export interface Ref {
  /** "group/project#12", lowercase. */
  key: string;
  kind: "url" | "short";
  /** Position of the matched text in the original string. */
  start: number;
  end: number;
  text: string;
}

export function issueKey(projectPath: string | undefined, iid: string | number | undefined): string | undefined {
  return projectPath && iid ? `${projectPath}#${iid}`.toLowerCase() : undefined;
}

/** "group/web#12" → "web#12": short enough for a link label or a card. */
export function shortLabel(key: string): string {
  const hash = key.lastIndexOf("#");
  const path = key.slice(0, hash);
  return `${path.split("/").pop() ?? path}${key.slice(hash)}`;
}

/** The web address of an issue from its key, on a GitLab at `host`. */
export function issueUrlFor(host: string, key: string): string {
  const hash = key.lastIndexOf("#");
  return `${host}/${key.slice(0, hash)}/-/issues/${key.slice(hash + 1)}`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches issue URLs on one GitLab (with or without its https://). */
function urlRe(host: string): RegExp {
  const bare = host.replace(/^https?:\/\//, "");
  return new RegExp(
    `(?:https?://)?${escape(bare)}/((?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]+)/-/(?:issues|work_items)/(\\d+)(?:[/?#][^\\s)\\]>"']*)?`,
    "gi",
  );
}

// Paths have at least two parts; the leading group keeps a match from starting in the middle of a
// word, a URL or a longer path. (No lookbehind: iOS before 16.4 can't parse one.)
// The first part has no dot, so a domain (github.com/a/b#1) isn't read as a group.
const SHORT_RE = /(^|[^\w./@#-])([A-Za-z0-9_][A-Za-z0-9_-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)+)#(\d+)(?![\w-])/g;

/** Replace the parts of the text that can't hold a mention with spaces, keeping positions. */
export function mask(text: string, opts: { links?: boolean; frontmatter?: boolean } = {}): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  let out = text;
  if (opts.frontmatter) out = out.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, blank);
  out = maskFences(out)
    .replace(/(`+)[^`\n]*?\1/g, blank) // inline code
    .replace(/!?\[\[[^\]\n]*\]\]/g, blank); // wikilinks and embeds
  if (opts.links) {
    out = out
      .replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, blank) // markdown links: rewriting inside would break them
      .replace(/<https?:\/\/[^>\s]*>/g, blank); // autolinks
  }
  return out;
}

/** Blank fenced code blocks line by line (an unclosed fence runs to the end, as in Obsidian). */
function maskFences(text: string): string {
  const lines = text.split("\n");
  let fence: RegExp | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      if (fence.test(line)) fence = undefined;
    } else {
      const open = /^[ \t]*(`{3,}|~{3,})/.exec(line);
      // A backtick fence's info string can't hold backticks: "```code```" on one line is inline code.
      if (!open || (open[1][0] === "`" && line.slice(open.index + open[0].length).includes("`"))) continue;
      fence = new RegExp(`^[ \\t]*${open[1][0] === "`" ? "`" : "~"}{${open[1].length},}[ \\t]*$`);
    }
    lines[i] = line.replace(/[^\r]/g, " ");
  }
  return lines.join("\n");
}

function scan(masked: string, original: string, host: string): Ref[] {
  const refs: Ref[] = [];
  for (const m of masked.matchAll(urlRe(host))) {
    const start = m.index ?? 0;
    // A sentence's full stop or comma after a URL isn't part of it.
    const end = start + m[0].replace(/[.,;:!?]+$/, "").length;
    refs.push({ key: `${m[1]}#${m[2]}`.toLowerCase(), kind: "url", start, end, text: original.slice(start, end) });
  }
  // URLs are matched first; blank them so their path isn't read as shorthand too.
  let rest = masked;
  for (const r of refs) rest = rest.slice(0, r.start) + " ".repeat(r.end - r.start) + rest.slice(r.end);
  // Any other web address is blanked as well: github.com/a/b#1 is not a GitLab mention.
  rest = rest.replace(/https?:\/\/\S+/g, (u) => " ".repeat(u.length));
  for (const m of rest.matchAll(SHORT_RE)) {
    const start = (m.index ?? 0) + m[1].length;
    const end = (m.index ?? 0) + m[0].length;
    refs.push({ key: `${m[2]}#${m[3]}`.toLowerCase(), kind: "short", start, end, text: original.slice(start, end) });
  }
  return refs.sort((a, b) => a.start - b.start);
}

/** Every mention in a note, frontmatter properties included (`related: group/web#3` counts). */
export function findRefs(text: string, host: string): Ref[] {
  return scan(mask(text), text, host);
}

/** The distinct issue keys a note mentions. */
export function mentionedKeys(text: string, host: string): Set<string> {
  // Cheap check first: most notes mention nothing.
  if (!text.includes("#") && !text.includes("/-/")) return new Set();
  return new Set(findRefs(text, host).map((r) => r.key));
}

/** Mentions that can be turned into links: not in frontmatter, code, markdown links or wikilinks. */
export function bareRefs(text: string, host: string): Ref[] {
  return scan(mask(text, { links: true, frontmatter: true }), text, host);
}

/**
 * Turn bare mentions into wikilinks, for issues that have a note. Mentions inside frontmatter,
 * code, markdown links and existing wikilinks are left alone.
 * `linkFor(key, ref)` returns the full replacement (e.g. "[[Fix login|web#12]]") or undefined to skip.
 */
export function linkMentions(
  text: string,
  host: string,
  linkFor: (key: string, ref: Ref) => string | undefined,
): { text: string; count: number } {
  const refs = bareRefs(text, host);
  let out = "";
  let last = 0;
  let count = 0;
  for (const r of refs) {
    const link = linkFor(r.key, r);
    if (!link) continue;
    out += text.slice(last, r.start) + link;
    last = r.end;
    count++;
  }
  return { text: out + text.slice(last), count };
}

/** The line around a position, trimmed, for showing a mention in context. */
export function lineAt(text: string, pos: number, max = 160): string {
  const start = text.lastIndexOf("\n", pos - 1) + 1;
  let end = text.indexOf("\n", pos);
  if (end < 0) end = text.length;
  let line = text.slice(start, end).trim().replace(/^([-*+]|\d+\.)\s+(\[.\]\s+)?/, "");
  if (line.length > max) line = line.slice(0, max - 1) + "…";
  return line;
}
