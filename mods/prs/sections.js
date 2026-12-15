import { layout, run, shared, setShared } from "herdr";

export const PANEL = "quota-panel";
export const SECTIONS = [["quota", "QTA"], ["vitals", "VIT"], ["nextup", "NXT"], ["prs", "PRS"], ["fleet", "FLT"], ["pipelines", "CI"], ["jira", "JIRA"]];

// Quota never hides its layout node: its header holds the controls that bring sections back.
// This shared flag folds it to that header instead.
export const FOLD_KEY = "quota.folded.v1";

export function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export function sectionOpen(column, id) {
  const node = find(column, id);
  return !!node && !node.hidden && !(id === "quota" && shared(FOLD_KEY));
}

export function hideSection(id) {
  if (id === "quota") setShared(FOLD_KEY, true);
  else run("layout.hide", { id });
}

export function showSection(id) {
  if (id === "quota") setShared(FOLD_KEY, false);
  run("layout.show", { id });
}

// Older versions hid the quota node itself, which left no way back. Show it, folded.
export function rescueQuota() {
  if (!find(find(layout(), PANEL), "quota")?.hidden) return;
  setShared(FOLD_KEY, true);
  run("layout.show", { id: "quota" });
}

// Read the current layout at click time, so a stale render cannot flip the wrong way.
export function toggleSection(id) {
  const column = find(layout(), PANEL);
  if (!find(column, id)) return;
  if (column.hidden) run("layout.show", { id: PANEL });
  if (column.hidden || !sectionOpen(column, id)) showSection(id);
  else hideSection(id);
}
