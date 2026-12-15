/**
 * Shared board canvas: one card model and one JSON Canvas layout for GitHub Projects, GitLab
 * Boards and Jira Boards. Each plugin only maps its own data into a CanvasBoard; everything here
 * is the same in all three plugins, so a board looks the same in Obsidian's Canvas whatever the
 * backend. Keep the three copies of this file (and tests/boardCanvas.test.ts) identical.
 *
 * Format: JSON Canvas 1.0 (https://jsoncanvas.org), the format of Obsidian's .canvas files.
 */

export const BOARD_CANVAS_VERSION = 1;

/** Prefix of every node and edge id the plugin owns; anything else on the canvas is the user's. */
export const OWNED_PREFIX = "obc-";

export interface CanvasLabel {
  name: string;
  /** "#rrggbb" or a GitHub color name such as GREEN; optional. */
  color?: string;
}

/** open: not finished; done: closed, merged or in a done status; draft: a draft or hidden item. */
export type CardState = "open" | "done" | "draft";

export interface CanvasCard {
  /** Stable backend id (node id, global id or issue id). */
  id: string;
  /** Short reference shown first: "web #12", "acme/web#12", "EYE-4772". */
  key: string;
  title: string;
  url?: string;
  state: CardState;
  /** "Issue", "Pull request", "Bug"… */
  kind?: string;
  labels: CanvasLabel[];
  assignees: string[];
  /** Extra facts, in order: Priority, Milestone, Estimate… Empty values are left out. */
  fields: { name: string; value: string }[];
  /** Vault path of the item's note, when the plugin keeps one. */
  note?: string;
}

export interface CanvasColumn {
  id: string;
  title: string;
  /** "#rrggbb", a GitHub color name, or a canvas preset "1"–"6". */
  color?: string;
  /** Count shown in the header, when it differs from the cards drawn ("12 of 40"). */
  count?: string;
  cards: CanvasCard[];
  /** A line under the cards, e.g. that more issues are on the server. */
  more?: string;
}

export interface CanvasLane {
  id: string;
  /** Swimlane title; leave out for a board without swimlanes. */
  title?: string;
  columns: CanvasColumn[];
}

export interface CanvasBoard {
  title: string;
  url?: string;
  /** Where the board lives, for the link text: "GitHub", "GitLab", "Jira". */
  source: string;
  /** A line under the title (sprint, saved filter, a warning). */
  subtitle?: string;
  lanes: CanvasLane[];
}

export interface JsonCanvasNode {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  label?: string;
  file?: string;
  url?: string;
  [key: string]: unknown;
}

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  [key: string]: unknown;
}

export interface JsonCanvas {
  nodes: JsonCanvasNode[];
  edges: JsonCanvasEdge[];
  [key: string]: unknown;
}

export const LAYOUT = {
  cardWidth: 300,
  columnPadding: 20,
  columnGap: 40,
  cardGap: 16,
  laneGap: 80,
  titleHeight: 120,
  laneTitleHeight: 60,
  lineHeight: 26,
  charsPerLine: 34,
  minCardHeight: 90,
  minColumnHeight: 160,
} as const;

/** Canvas preset colors: 1 red, 2 orange, 3 yellow, 4 green, 5 cyan, 6 purple. */
const NAMED: Record<string, string> = {
  RED: "1",
  ORANGE: "2",
  YELLOW: "3",
  GREEN: "4",
  BLUE: "5",
  CYAN: "5",
  PURPLE: "6",
  PINK: "1",
};

/** A color JSON Canvas accepts ("#rrggbb" or "1"–"6"), or undefined for none. */
export function canvasColor(color: string | undefined): string | undefined {
  if (!color) return undefined;
  const c = color.trim();
  if (/^[1-6]$/.test(c)) return c;
  const named = NAMED[c.toUpperCase()];
  if (named) return named;
  const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(c)?.[1];
  if (!hex) return undefined;
  const full = hex.length === 3 ? [...hex].map((h) => h + h).join("") : hex;
  return `#${full.toLowerCase()}`;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Escapes text so Markdown, wikilinks, tags and HTML in a ticket title show as typed. */
export function escapeMd(s: string): string {
  return oneLine(s).replace(/([\\`*_[\]#<>|~=$^])/g, "\\$1");
}

const linkTarget = (url: string) => url.replace(/[ ()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The Markdown a card shows: reference and kind, bold title, labels, fields, assignees, note. */
export function cardText(card: CanvasCard): string {
  const key = escapeMd(card.key);
  const ref = card.url ? `[${key}](${linkTarget(card.url)})` : key;
  const head = [ref, card.kind ? escapeMd(card.kind) : "", card.state === "done" ? "✓ Done" : card.state === "draft" ? "Draft" : ""]
    .filter(Boolean)
    .join(" · ");
  const lines = [head, `**${escapeMd(card.title) || "(no title)"}**`];
  if (card.labels.length) lines.push(card.labels.map((l) => "`" + oneLine(l.name).replace(/`/g, "'") + "`").join(" "));
  for (const f of card.fields) {
    if (oneLine(f.value)) lines.push(`${escapeMd(f.name)}: ${escapeMd(f.value)}`);
  }
  if (card.assignees.length) lines.push(`Assignee${card.assignees.length > 1 ? "s" : ""}: ${card.assignees.map(escapeMd).join(", ")}`);
  if (card.note) lines.push(`[[${card.note.replace(/\.md$/, "").replace(/[[\]|]/g, "")}|Note]]`);
  return lines.join("\n");
}

/** Estimated height for a card's text in Obsidian's default font, so text fits without scrolling. */
export function cardHeight(text: string): number {
  const rows = text
    .split("\n")
    .reduce((n, line) => n + Math.max(1, Math.ceil(line.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").length / LAYOUT.charsPerLine)), 0);
  return Math.max(LAYOUT.minCardHeight, 32 + rows * LAYOUT.lineHeight);
}

/** Short stable hash (FNV-1a, 32 bit) for node ids. */
export function hashId(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Lays the board out left to right: one canvas group per column, one text node per card. */
export function buildCanvas(board: CanvasBoard): JsonCanvas {
  const L = LAYOUT;
  const columnWidth = L.cardWidth + 2 * L.columnPadding;
  const groups: JsonCanvasNode[] = [];
  const texts: JsonCanvasNode[] = [];
  const used = new Set<string>();
  const uniqueId = (base: string) => {
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  };

  const widest = Math.max(1, ...board.lanes.map((l) => l.columns.length));
  const titleLines = [`# ${escapeMd(board.title)}`];
  if (board.url) titleLines.push(`[Open in ${escapeMd(board.source)}](${linkTarget(board.url)})`);
  if (board.subtitle) titleLines.push(escapeMd(board.subtitle));
  texts.push({
    id: uniqueId(`${OWNED_PREFIX}board`),
    type: "text",
    x: 0,
    y: 0,
    width: Math.max(columnWidth, widest * columnWidth + (widest - 1) * L.columnGap),
    height: L.titleHeight,
    text: titleLines.join("\n"),
  });

  let y = L.titleHeight + L.laneGap / 2;
  for (const lane of board.lanes) {
    if (lane.title !== undefined) {
      const count = lane.columns.reduce((n, c) => n + c.cards.length, 0);
      texts.push({
        id: uniqueId(`${OWNED_PREFIX}lane-${hashId(lane.id)}`),
        type: "text",
        x: 0,
        y,
        width: columnWidth,
        height: L.laneTitleHeight,
        text: `## ${escapeMd(lane.title) || "(none)"} (${count})`,
      });
      y += L.laneTitleHeight + L.cardGap;
    }
    let laneHeight: number = L.minColumnHeight;
    lane.columns.forEach((col, i) => {
      const x = i * (columnWidth + L.columnGap);
      let cy = y + L.columnPadding;
      for (const card of col.cards) {
        const text = cardText(card);
        const height = cardHeight(text);
        const node: JsonCanvasNode = {
          id: uniqueId(`${OWNED_PREFIX}card-${hashId(card.id)}`),
          type: "text",
          x: x + L.columnPadding,
          y: cy,
          width: L.cardWidth,
          height,
          text,
        };
        if (card.state === "done") node.color = "4";
        texts.push(node);
        cy += height + L.cardGap;
      }
      if (col.more) {
        texts.push({
          id: uniqueId(`${OWNED_PREFIX}more-${hashId(lane.id + "\n" + col.id)}`),
          type: "text",
          x: x + L.columnPadding,
          y: cy,
          width: L.cardWidth,
          height: 60,
          text: `*${escapeMd(col.more)}*`,
        });
        cy += 60 + L.cardGap;
      }
      const height = Math.max(L.minColumnHeight, cy - y - L.cardGap + L.columnPadding);
      laneHeight = Math.max(laneHeight, height);
      const group: JsonCanvasNode = {
        id: uniqueId(`${OWNED_PREFIX}col-${hashId(lane.id + "\n" + col.id)}`),
        type: "group",
        x,
        y,
        width: columnWidth,
        height,
        label: `${oneLine(col.title) || "(none)"} (${col.count ?? col.cards.length})`,
      };
      const color = canvasColor(col.color);
      if (color) group.color = color;
      groups.push(group);
    });
    y += laneHeight + L.laneGap;
  }
  // Groups first, so Obsidian draws the cards on top of their columns.
  return { nodes: [...groups, ...texts], edges: [] };
}

/** Parses a .canvas file; throws on anything that isn't a JSON Canvas, so it is never overwritten. */
export function parseCanvas(text: string): JsonCanvas {
  if (!text.trim()) return { nodes: [], edges: [] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("The canvas file isn't valid JSON, so it was left as it is.");
  }
  const doc = data as Partial<JsonCanvas> | null;
  if (!doc || typeof doc !== "object" || (doc.nodes !== undefined && !Array.isArray(doc.nodes)) || (doc.edges !== undefined && !Array.isArray(doc.edges))) {
    throw new Error("The file isn't a canvas, so it was left as it is.");
  }
  return { ...doc, nodes: doc.nodes ?? [], edges: doc.edges ?? [] };
}

const owned = (id: unknown) => typeof id === "string" && id.startsWith(OWNED_PREFIX);

/**
 * The board as freshly laid out, plus everything the user added (notes, groups, arrows). The
 * board's nodes are replaced each time; if the user moved the board, it stays where they put it.
 * Arrows to a card that left the board are dropped with it.
 */
export function mergeCanvas(existing: JsonCanvas | undefined, generated: JsonCanvas): JsonCanvas {
  if (!existing) return generated;
  const anchor = generated.nodes.find((n) => n.id === `${OWNED_PREFIX}board`);
  const old = existing.nodes.find((n) => n.id === `${OWNED_PREFIX}board`);
  const dx = anchor && old && Number.isFinite(old.x) ? old.x - anchor.x : 0;
  const dy = anchor && old && Number.isFinite(old.y) ? old.y - anchor.y : 0;
  const board = generated.nodes.map((n) => (dx || dy ? { ...n, x: n.x + dx, y: n.y + dy } : n));
  const mine = existing.nodes.filter((n) => !owned(n.id));
  const ids = new Set([...board, ...mine].map((n) => n.id));
  const edges = existing.edges.filter((e) => !owned(e.id) && ids.has(e.fromNode) && ids.has(e.toNode));
  const groups = board.filter((n) => n.type === "group");
  const rest = board.filter((n) => n.type !== "group");
  return { ...existing, nodes: [...groups, ...rest, ...mine], edges: [...edges, ...generated.edges] };
}

/** Obsidian writes canvases with tabs. */
export function serializeCanvas(doc: JsonCanvas): string {
  return JSON.stringify(doc, null, "\t");
}

/** A file name for a board's canvas inside folder: characters Obsidian rejects become "-". */
export function canvasPath(folder: string, title: string): string {
  const name =
    oneLine(title)
      .replace(/[\\/:*?"<>|#^[\]]/g, "-")
      .replace(/^\.+/, "")
      .slice(0, 100)
      .trim() || "Board";
  const dir = folder.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").trim();
  return dir ? `${dir}/${name}.canvas` : `${name}.canvas`;
}
