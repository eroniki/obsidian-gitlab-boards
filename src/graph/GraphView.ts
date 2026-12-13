import { ItemView, Keymap, Notice, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type GitLabBoardsPlugin from "../main";
import type { Board } from "../model";
import { openNote } from "../links/linksUi";
import { boardIssues } from "../sync/NoteSync";
import { quickFilter } from "../views/board";
import { blockedNodes, buildGraph, type EdgeKind, type Graph, type GraphNode } from "./graphModel";
import { DEFAULT_LAYOUT, layoutGraph } from "./graphLayout";
import { colorOf, colorTargets, type ColorTarget } from "./graphColors";

export const VIEW_TYPE_GRAPH = "gitlab-boards-graph";

const SVG_NS = "http://www.w3.org/2000/svg";
const O = DEFAULT_LAYOUT;

interface State {
  id?: string;
  colorBy?: string;
  kinds?: EdgeKind[];
  outside?: boolean;
  connectedOnly?: boolean;
}

const KIND_LABELS: Record<EdgeKind, string> = {
  parent: "Parent and children",
  blocks: "Blocked by",
  related: "Related",
};

/**
 * The board's work as a left-to-right graph: parents (epics, issues) before their children,
 * blockers before what they block, related items joined by a dashed line. Nodes are colored by
 * list, label, assignee, milestone or state; open issues waiting on an open blocker are outlined.
 */
export class GraphView extends ItemView {
  private viewId = "";
  private board?: Board;
  private error?: string;
  private loading = false;
  private colorBy = "list";
  private kinds = new Set<EdgeKind>(["parent", "blocks", "related"]);
  private outside = true;
  private connectedOnly = true;
  private filter = "";
  private view = { x: 20, y: 20, k: 1 };
  private canvas?: SVGSVGElement;
  private world?: SVGGElement;
  private size = { width: 0, height: 0 };

  constructor(leaf: WorkspaceLeaf, private readonly plugin: GitLabBoardsPlugin) {
    super(leaf);
  }

  get savedViewId(): string {
    return this.viewId;
  }

  getViewType(): string {
    return VIEW_TYPE_GRAPH;
  }

  getDisplayText(): string {
    return this.board ? `${this.board.name}: graph` : "GitLab board graph";
  }

  getIcon(): string {
    return "git-fork";
  }

  getState(): Record<string, unknown> {
    return { id: this.viewId, colorBy: this.colorBy, kinds: [...this.kinds], outside: this.outside, connectedOnly: this.connectedOnly };
  }

  async setState(state: State, result: ViewStateResult): Promise<void> {
    const changed = state.id !== this.viewId;
    this.viewId = state.id ?? "";
    if (state.colorBy !== undefined) this.colorBy = state.colorBy;
    if (Array.isArray(state.kinds)) this.kinds = new Set(state.kinds);
    if (typeof state.outside === "boolean") this.outside = state.outside;
    if (typeof state.connectedOnly === "boolean") this.connectedOnly = state.connectedOnly;
    await super.setState(state, result);
    if (changed) {
      this.board = undefined;
      await this.loadBoard(false);
    } else this.render();
  }

  async onOpen(): Promise<void> {
    this.render();
  }

  /** Load the board with every card and its relations (the open tab's, or note sync's copy). */
  async loadBoard(fresh: boolean): Promise<void> {
    if (!this.plugin.settings.views.some((v) => v.id === this.viewId)) {
      this.error = "This board was removed in settings.";
      this.render();
      return;
    }
    this.loading = true;
    this.render();
    try {
      this.board = await this.plugin.sync.fullBoard(this.viewId, fresh);
      this.error = undefined;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("glb-graph-root");

    const header = root.createDiv({ cls: "glb-graph-header" });
    const title = header.createEl("h3", { cls: "glb-title" });
    if (this.board) title.createEl("a", { text: this.board.name, href: this.board.url });
    else title.setText("GitLab board graph");

    const refresh = header.createEl("button", { cls: "clickable-icon glb-refresh", attr: { "aria-label": "Refresh" } });
    setIcon(refresh, "refresh-cw");
    if (this.loading) refresh.addClass("glb-spinning");
    refresh.onclick = () => void this.loadBoard(true);

    const fit = header.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Fit to view" } });
    setIcon(fit, "maximize");
    fit.onclick = () => this.fit();

    if (this.error) root.createDiv({ cls: "glb-error", text: this.error });
    if (!this.board) {
      if (this.loading) root.createDiv({ cls: "glb-empty", text: "Loading the board and its links…" });
      return;
    }

    const targets = colorTargets(this.board);
    const controls = root.createDiv({ cls: "glb-graph-controls" });
    const colorLabel = controls.createEl("label", { cls: "glb-graph-control" });
    colorLabel.createSpan({ text: "Color by " });
    const select = colorLabel.createEl("select", { cls: "dropdown" });
    select.createEl("option", { text: "Nothing", value: "" });
    for (const t of targets) select.createEl("option", { text: titleCase(t.name), value: t.name });
    if (!targets.some((t) => t.name === this.colorBy)) this.colorBy = targets[0]?.name ?? "";
    select.value = this.colorBy;
    select.onchange = () => {
      this.colorBy = select.value;
      this.app.workspace.requestSaveLayout();
      this.renderGraph(false);
    };

    for (const kind of Object.keys(KIND_LABELS) as EdgeKind[]) {
      this.toggle(controls, KIND_LABELS[kind], this.kinds.has(kind), (on) => {
        if (on) this.kinds.add(kind);
        else this.kinds.delete(kind);
      }, `glb-edge-key glb-edge-${kind}`);
    }
    this.toggle(controls, "Items not on the board", this.outside, (on) => (this.outside = on));
    this.toggle(controls, "Only linked issues", this.connectedOnly, (on) => (this.connectedOnly = on));

    const input = controls.createEl("input", {
      type: "search",
      cls: "glb-quick-filter",
      attr: { placeholder: "Filter by title, #number, label, @assignee, milestone…" },
    });
    input.value = this.filter;
    input.oninput = () => {
      this.filter = input.value;
      this.renderGraph(false);
    };

    root.createDiv({ cls: "glb-graph-notes" });
    const canvasEl = root.createDiv({ cls: "glb-graph-canvas" });
    this.canvas = canvasEl.createSvg("svg", { cls: "glb-graph-svg" });
    this.attachPanZoom(this.canvas);
    root.createDiv({ cls: "glb-graph-legend" });
    this.renderGraph(true);
  }

  private toggle(parent: HTMLElement, text: string, on: boolean, set: (on: boolean) => void, keyCls?: string): void {
    const label = parent.createEl("label", { cls: "glb-graph-control" });
    const box = label.createEl("input", { type: "checkbox" });
    box.checked = on;
    if (keyCls) label.createSpan({ cls: keyCls });
    label.createSpan({ text });
    box.onchange = () => {
      set(box.checked);
      this.app.workspace.requestSaveLayout();
      this.renderGraph(false);
    };
  }

  private currentGraph(board: Board): Graph {
    const issues = quickFilter(boardIssues(board), this.filter);
    return buildGraph(board, issues, { kinds: this.kinds, outside: this.outside, connectedOnly: this.connectedOnly });
  }

  private renderGraph(refit: boolean): void {
    const svg = this.canvas;
    const board = this.board;
    if (!svg || !board) return;
    const notes = this.contentEl.querySelector<HTMLElement>(".glb-graph-notes");
    const graph = this.currentGraph(board);
    const all = boardIssues(board);
    const hasRelations = all.some((i) => i.relations);

    notes?.empty();
    if (!hasRelations && all.length) {
      notes?.createDiv({
        cls: "glb-warning",
        text: "GitLab didn't report parents or linked items for this board (GitLab before 16 doesn't have the work items API).",
      });
    } else if (!graph.nodes.length) {
      notes?.createDiv({
        cls: "glb-empty",
        text: this.connectedOnly
          ? "No parents, children or linked items among these issues. Untick “Only linked issues” to see them all."
          : "No issues match.",
      });
    }

    while (svg.firstChild) svg.removeChild(svg.firstChild);
    this.defineMarkers(svg);
    const world = svgEl("g", { class: "glb-graph-world" });
    svg.appendChild(world);
    this.world = world;

    const layout = layoutGraph(
      graph.nodes.map((n) => n.id),
      graph.edges,
    );
    this.size = { width: layout.width, height: layout.height };
    const target = colorTargets(board).find((t) => t.name === this.colorBy);
    const blocked = blockedNodes(graph);

    const edgeLayer = svgEl("g", { class: "glb-graph-edges" });
    const nodeLayer = svgEl("g", { class: "glb-graph-nodes" });
    world.append(edgeLayer, nodeLayer);

    const neighbours = new Map<string, Set<string>>();
    const edgeEls: { el: SVGPathElement; from: string; to: string }[] = [];
    for (const e of graph.edges) {
      const a = layout.pos.get(e.from);
      const b = layout.pos.get(e.to);
      if (!a || !b) continue;
      const attrs: Record<string, string> = { class: `glb-graph-edge glb-edge-${e.kind}`, d: edgePath(a, b) };
      if (e.kind !== "related") attrs["marker-end"] = `url(#glb-arrow-${e.kind})`;
      const path = svgEl("path", attrs);
      edgeLayer.appendChild(path);
      edgeEls.push({ el: path, from: e.from, to: e.to });
      (neighbours.get(e.from) ?? neighbours.set(e.from, new Set()).get(e.from)!).add(e.to);
      (neighbours.get(e.to) ?? neighbours.set(e.to, new Set()).get(e.to)!).add(e.from);
    }

    const nodeEls = new Map<string, SVGGElement>();
    for (const n of graph.nodes) {
      const p = layout.pos.get(n.id);
      if (!p) continue;
      const g = this.renderNode(n, p, target, blocked.has(n.id));
      nodeLayer.appendChild(g);
      nodeEls.set(n.id, g);
      g.addEventListener("mouseenter", () => {
        svg.classList.add("is-focusing");
        const near = neighbours.get(n.id) ?? new Set();
        g.classList.add("is-near");
        for (const id of near) nodeEls.get(id)?.classList.add("is-near");
        for (const ed of edgeEls) if (ed.from === n.id || ed.to === n.id) ed.el.classList.add("is-near");
      });
      g.addEventListener("mouseleave", () => {
        svg.classList.remove("is-focusing");
        svg.querySelectorAll(".is-near").forEach((el) => el.classList.remove("is-near"));
      });
    }

    this.renderLegend(target, graph);
    if (refit) window.requestAnimationFrame(() => this.fit());
    else this.applyTransform();
  }

  private renderNode(n: GraphNode, p: { x: number; y: number }, target: ColorTarget | undefined, isBlocked: boolean): SVGGElement {
    const cls = ["glb-graph-node"];
    if (n.state === "closed") cls.push("is-done");
    if (!n.issue) cls.push("is-outside");
    if (isBlocked) cls.push("is-blocked");
    const g = svgEl("g", { class: cls.join(" "), transform: `translate(${p.x},${p.y})` });
    g.appendChild(svgEl("rect", { class: "glb-graph-box", width: O.nodeWidth, height: O.nodeHeight, rx: 6 }));
    const color = n.issue && target ? colorOf(target, n.issue) : undefined;
    const bar = svgEl("rect", { class: "glb-graph-bar", width: 6, height: O.nodeHeight, rx: 3 });
    if (color) bar.setCssProps({ fill: color });
    g.appendChild(bar);

    const title = svgEl("text", { class: "glb-graph-title", x: 14, y: 21 });
    title.textContent = truncate(n.title, 30);
    g.appendChild(title);
    const meta = [n.label, n.state === "closed" ? "closed" : "open"];
    if (n.type && n.type.toLowerCase() !== "issue") meta.push(n.type.toLowerCase());
    if (isBlocked) meta.push("blocked");
    if (!n.issue) meta.push("not on board");
    const sub = svgEl("text", { class: "glb-graph-meta", x: 14, y: 40 });
    sub.textContent = meta.filter(Boolean).join(" · ");
    g.appendChild(sub);

    const tip = svgEl("title", {});
    const value = n.issue && target ? target.valueOf(n.issue) : undefined;
    tip.textContent = [n.title, n.label, value ? `${titleCase(target!.name)}: ${value}` : ""].filter(Boolean).join("\n");
    g.appendChild(tip);

    g.addEventListener("click", (e) => this.openNode(n, e));
    return g;
  }

  /** Click: the issue's note, else its board dialog, else GitLab. Ctrl/Cmd-click always opens GitLab. */
  private openNode(n: GraphNode, e: MouseEvent): void {
    if (this.dragged) return;
    if (!Keymap.isModEvent(e)) {
      const note = this.plugin.links.itemNote(n.issue?.id, n.id);
      if (note) return openNote(this.app, note, e);
      if (n.issue && this.plugin.editIssue(this.viewId, n.issue.id)) return;
    }
    if (n.url) window.open(n.url);
    else new Notice("This item has no note or GitLab page.");
  }

  private renderLegend(target: ColorTarget | undefined, graph: Graph): void {
    const legend = this.contentEl.querySelector<HTMLElement>(".glb-graph-legend");
    if (!legend) return;
    legend.empty();
    if (!target) return;
    const used = new Set(graph.nodes.map((n) => (n.issue ? target.valueOf(n.issue)?.toLowerCase() : undefined)));
    for (const v of target.values) {
      if (!used.has(v.value.toLowerCase())) continue;
      const chip = legend.createSpan({ cls: "glb-graph-legend-item" });
      chip.createSpan({ cls: "glb-graph-swatch" }).setCssProps({ background: v.color });
      chip.createSpan({ text: v.value });
    }
  }

  private defineMarkers(svg: SVGSVGElement): void {
    const defs = svgEl("defs", {});
    for (const kind of Object.keys(KIND_LABELS)) {
      const m = svgEl("marker", {
        id: `glb-arrow-${kind}`,
        viewBox: "0 0 10 10",
        refX: 9,
        refY: 5,
        markerWidth: 7,
        markerHeight: 7,
        orient: "auto-start-reverse",
      });
      m.appendChild(svgEl("path", { d: "M 0 0 L 10 5 L 0 10 z", class: `glb-arrow glb-edge-${kind}` }));
      defs.appendChild(m);
    }
    svg.appendChild(defs);
  }

  /* ---------- pan and zoom ---------- */

  private dragged = false;

  private attachPanZoom(svg: SVGSVGElement): void {
    let start: { x: number; y: number; vx: number; vy: number } | undefined;
    svg.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      start = { x: e.clientX, y: e.clientY, vx: this.view.x, vy: this.view.y };
      this.dragged = false;
    });
    svg.addEventListener("pointermove", (e) => {
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!this.dragged && Math.hypot(dx, dy) < 4) return;
      if (!this.dragged) svg.setPointerCapture(e.pointerId);
      this.dragged = true;
      svg.classList.add("is-panning");
      this.view.x = start.vx + dx;
      this.view.y = start.vy + dy;
      this.applyTransform();
    });
    const end = () => {
      start = undefined;
      svg.classList.remove("is-panning");
      // Let the click that ends a drag see `dragged`, then reset.
      window.setTimeout(() => (this.dragged = false), 0);
    };
    svg.addEventListener("pointerup", end);
    svg.addEventListener("pointercancel", end);
    svg.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = svg.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const k = clamp(this.view.k * Math.exp(-e.deltaY * 0.0015), 0.15, 3);
        this.view.x = mx - ((mx - this.view.x) * k) / this.view.k;
        this.view.y = my - ((my - this.view.y) * k) / this.view.k;
        this.view.k = k;
        this.applyTransform();
      },
      { passive: false },
    );
  }

  private fit(): void {
    const svg = this.canvas;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const pad = 24;
    if (!rect.width || !this.size.width) {
      this.view = { x: pad, y: pad, k: 1 };
    } else {
      const k = clamp(Math.min((rect.width - pad * 2) / this.size.width, (rect.height - pad * 2) / this.size.height), 0.15, 1);
      this.view = {
        k,
        x: (rect.width - this.size.width * k) / 2,
        y: Math.max(pad, (rect.height - this.size.height * k) / 2),
      };
    }
    this.applyTransform();
  }

  private applyTransform(): void {
    this.world?.setAttribute("transform", `translate(${this.view.x},${this.view.y}) scale(${this.view.k})`);
  }
}

function edgePath(a: { x: number; y: number }, b: { x: number; y: number }): string {
  const x1 = a.x + O.nodeWidth;
  const y1 = a.y + O.nodeHeight / 2;
  const x2 = b.x;
  const y2 = b.y + O.nodeHeight / 2;
  if (x2 > x1) {
    const dx = Math.max(30, (x2 - x1) / 2);
    return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
  }
  // A link that points back (a dependency cycle): loop around below the boxes.
  const drop = Math.max(y1, y2) + O.nodeHeight;
  return `M ${x1} ${y1} C ${x1 + 60} ${drop}, ${x2 - 60} ${drop}, ${x2} ${y2}`;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const el = activeDocument.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}
