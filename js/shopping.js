// Shopping list stored in data/shopping-list.json.
//
// Each ingredient added is kept as its own entry (so you can see which recipe
// asked for it); entries with the same ingredient and a compatible unit are
// shown as one combined row. Checking a row stores its key in `done`.
import * as gh from "./github.js";
import { SHOPPING_PATH, SCHEMA_VERSION } from "./model.js";
import { combineKey, combineAmounts, pluralItem } from "./units.js";

const LOCAL = "recipe-tracker-shopping";
let list = null;
let saveTimer = 0;
let saving = Promise.resolve();
const listeners = new Set();

function empty() {
  return { schemaVersion: SCHEMA_VERSION, updatedAt: "", entries: [], done: [] };
}

function storeLocal() {
  try { localStorage.setItem(LOCAL, JSON.stringify(list)); } catch {}
}

export function onSaveState(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = (state, err) => listeners.forEach((fn) => fn(state, err));

/** The list as last seen on this device (instant), or null. */
export function localList() {
  if (list) return list;
  try { list = JSON.parse(localStorage.getItem(LOCAL)) || null; } catch { list = null; }
  return list;
}

/** Load from the repo. Keeps local changes that haven't been saved yet. */
export async function loadList() {
  if (saveTimer) return localList() || empty();
  const remote = await gh.readJson(SHOPPING_PATH, empty());
  remote.entries ||= [];
  remote.done ||= [];
  list = remote;
  storeLocal();
  return list;
}

function scheduleSave() {
  list.updatedAt = new Date().toISOString();
  storeLocal();
  clearTimeout(saveTimer);
  emit("pending");
  // Wait for a pause so ticking off several items makes one commit.
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    const snapshot = JSON.stringify(list, null, 2) + "\n";
    saving = saving.then(() => gh.commit(async () => ({
      message: "Update shopping list",
      files: [{ path: SHOPPING_PATH, text: snapshot }],
    }))).then(() => emit("saved"), (e) => emit("error", e));
  }, 1500);
}

let seq = 0;
const newId = () => `${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** Add ingredients (structured, from a recipe or parsed text). */
export function addEntries(ingredients, recipe = null) {
  const l = localList() || (list = empty());
  for (const i of ingredients) {
    l.entries.push({
      id: newId(),
      item: (i.item || i.text || "").toLowerCase().trim(),
      quantity: i.quantity ?? null,
      quantityMax: i.quantityMax ?? null,
      unit: i.unit || "",
      text: i.text || "",
      recipeId: recipe?.id || null,
      recipeTitle: recipe?.title || "",
      addedAt: new Date().toISOString(),
    });
    // A newly added ingredient shouldn't appear already crossed off.
    const key = combineKey(l.entries[l.entries.length - 1]);
    l.done = l.done.filter((k) => k !== key);
  }
  scheduleSave();
}

/** Rows for display: combined, unchecked first, then alphabetical. */
export function rows() {
  const l = localList() || empty();
  const groups = new Map();
  for (const e of l.entries) {
    const k = combineKey(e);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(e);
  }
  const done = new Set(l.done);
  return [...groups].map(([key, entries]) => {
    const amt = combineAmounts(entries);
    return {
      key,
      item: pluralItem(entries[0].item || entries[0].text, amt.quantity, amt.unit),
      amount: amt.label,
      partial: amt.partial && Boolean(amt.label),
      recipes: [...new Set(entries.map((e) => e.recipeTitle).filter(Boolean))],
      count: entries.length,
      done: done.has(key),
    };
  }).sort((a, b) => a.done - b.done || a.item.localeCompare(b.item));
}

export function toggle(key) {
  const l = localList();
  l.done = l.done.includes(key) ? l.done.filter((k) => k !== key) : [...l.done, key];
  scheduleSave();
}

export function removeRow(key) {
  const l = localList();
  l.entries = l.entries.filter((e) => combineKey(e) !== key);
  l.done = l.done.filter((k) => k !== key);
  scheduleSave();
}

export function clearChecked() {
  const l = localList();
  const done = new Set(l.done);
  l.entries = l.entries.filter((e) => !done.has(combineKey(e)));
  l.done = [];
  scheduleSave();
}

export function clearAll() {
  const l = localList();
  l.entries = [];
  l.done = [];
  scheduleSave();
}

/** Save now (used when leaving the app). */
export function flush() {
  if (!saveTimer) return saving;
  clearTimeout(saveTimer);
  saveTimer = 0;
  const snapshot = JSON.stringify(list, null, 2) + "\n";
  saving = saving.then(() => gh.commit(async () => ({ message: "Update shopping list", files: [{ path: SHOPPING_PATH, text: snapshot }] })))
    .then(() => emit("saved"), (e) => emit("error", e));
  return saving;
}
