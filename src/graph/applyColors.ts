import { normalizePath, type App } from "obsidian";
import { mergeColorGroups, type GraphColorGroup } from "./graphColors";

/**
 * The graph core plugin and graph views aren't part of Obsidian's public API. These are the few
 * members used here; every access is checked at run time, so a change in Obsidian only means the
 * colors show after the graph is reopened.
 */
interface GraphOptions {
  colorGroups?: unknown;
}
interface GraphEngine {
  getOptions(): GraphOptions;
  setOptions(options: GraphOptions): void;
}
interface InternalPlugins {
  getPluginById?(id: string): { instance?: { options?: unknown } } | null | undefined;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isEngine(v: unknown): v is GraphEngine {
  return isObject(v) && typeof v.getOptions === "function" && typeof v.setOptions === "function";
}

/**
 * Write color groups into Obsidian's graph settings. The graph core plugin keeps its options in
 * memory and open graph views keep their own copy, so all three are updated where they exist.
 * Returns false when an open graph couldn't be updated in place (reopening it shows the colors).
 */
export async function applyGraphColors(app: App, ours: GraphColorGroup[], prefix: string): Promise<boolean> {
  const path = normalizePath(`${app.vault.configDir}/graph.json`);
  let options: Record<string, unknown> = {};
  try {
    if (await app.vault.adapter.exists(path)) {
      const parsed: unknown = JSON.parse(await app.vault.adapter.read(path));
      if (isObject(parsed)) options = parsed;
    }
  } catch {
    options = {};
  }
  const internal = (app as unknown as { internalPlugins?: InternalPlugins }).internalPlugins;
  const liveOptions = internal?.getPluginById?.("graph")?.instance?.options;
  const live = isObject(liveOptions) ? liveOptions : undefined;
  const current = live && Array.isArray(live.colorGroups) ? live.colorGroups : options.colorGroups;
  const groups = mergeColorGroups(current, ours, prefix);

  options.colorGroups = groups;
  await app.vault.adapter.write(path, JSON.stringify(options, null, 2));
  if (live) live.colorGroups = groups;

  let updated = true;
  for (const leaf of [...app.workspace.getLeavesOfType("graph"), ...app.workspace.getLeavesOfType("localgraph")]) {
    const engine = (leaf.view as unknown as { dataEngine?: unknown }).dataEngine;
    if (isEngine(engine)) {
      try {
        engine.setOptions({ ...engine.getOptions(), colorGroups: groups });
        continue;
      } catch {
        // fall through
      }
    }
    updated = false;
  }
  return updated;
}
