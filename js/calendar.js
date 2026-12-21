// Weekly meal plan stored in data/calendar.json:
//   { schemaVersion, updatedAt, weeks: { "2026-W50": [{ recipeId }] } }
// Weeks are ISO weeks (Monday to Sunday).
import * as gh from "./github.js";
import { CALENDAR_PATH, SCHEMA_VERSION } from "./model.js";

const LOCAL = "recipe-tracker-calendar";
let plan = null;
let saveTimer = 0;
let saving = Promise.resolve();

const empty = () => ({ schemaVersion: SCHEMA_VERSION, updatedAt: "", weeks: {} });

// ---------------------------------------------------------------- weeks
/** Monday 00:00 (local) of the week containing `d`. */
export function weekStart(d = new Date()) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = (x.getDay() + 6) % 7; // Monday = 0
  x.setDate(x.getDate() - day);
  return x;
}

/** ISO week number and week-year for a date. */
export function isoWeek(d) {
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = x.getUTCDay() || 7;
  x.setUTCDate(x.getUTCDate() + 4 - day); // Thursday decides the year
  const yearStart = new Date(Date.UTC(x.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((x - yearStart) / 86400000 + 1) / 7);
  return { year: x.getUTCFullYear(), week };
}

export function weekKey(monday) {
  const { year, week } = isoWeek(monday);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

export function addWeeks(monday, n) {
  const x = new Date(monday);
  x.setDate(x.getDate() + n * 7);
  return x;
}

/**
 * "Dec 8 – 14, 2026", "Dec 29 – Jan 4, 2027" or "Dec 28, 2026 – Jan 3, 2027".
 * With `skipYear`, the year is left out when the whole week is in that year.
 */
export function weekRange(monday, { skipYear } = {}) {
  const sun = new Date(monday);
  sun.setDate(sun.getDate() + 6);
  const m = (d) => d.toLocaleDateString(undefined, { month: "short" });
  if (monday.getFullYear() !== sun.getFullYear())
    return `${m(monday)} ${monday.getDate()}, ${monday.getFullYear()} – ${m(sun)} ${sun.getDate()}, ${sun.getFullYear()}`;
  const y = sun.getFullYear() === skipYear ? "" : `, ${sun.getFullYear()}`;
  return monday.getMonth() === sun.getMonth()
    ? `${m(monday)} ${monday.getDate()} – ${sun.getDate()}${y}`
    : `${m(monday)} ${monday.getDate()} – ${m(sun)} ${sun.getDate()}${y}`;
}

/** Monday (local) of an ISO week key like "2026-W51". */
export function mondayOf(key) {
  const [, y, w] = /^(\d{4})-W(\d{2})$/.exec(key) || [];
  if (!y) return null;
  return addWeeks(weekStart(new Date(Number(y), 0, 4)), Number(w) - 1);
}

/** "Dec 14 – 20" for a week key, with the year when it isn't this year. */
export function weekLabel(key) {
  const d = mondayOf(key);
  return d ? weekRange(d, { skipYear: new Date().getFullYear() }) : key;
}

/**
 * How often a recipe was cooked, from the plan, counting weeks up to and
 * including `throughKey`. Returns { count, weeks } with weeks oldest first.
 */
export function cookHistory(recipeId, throughKey) {
  const all = localPlan()?.weeks || {};
  const weeks = [];
  let count = 0;
  for (const key of Object.keys(all).sort()) {
    if (key > throughKey) continue;
    const n = (all[key] || []).filter((e) => e.recipeId === recipeId).length;
    if (n) { count += n; weeks.push(key); }
  }
  return { count, weeks };
}

// ---------------------------------------------------------------- data
function storeLocal() {
  try { localStorage.setItem(LOCAL, JSON.stringify(plan)); } catch {}
}

export function localPlan() {
  if (plan) return plan;
  try { plan = JSON.parse(localStorage.getItem(LOCAL)) || null; } catch { plan = null; }
  return plan;
}

export async function loadPlan() {
  if (saveTimer) return localPlan() || empty();
  const remote = await gh.readJson(CALENDAR_PATH, empty());
  remote.weeks ||= {};
  plan = remote;
  storeLocal();
  return plan;
}

function commitNow() {
  const snapshot = JSON.stringify(plan, null, 2) + "\n";
  saving = saving.then(() => gh.commit(async () => ({
    message: "Update weekly plan",
    files: [{ path: CALENDAR_PATH, text: snapshot }],
  })));
  return saving;
}

function scheduleSave(onError) {
  plan.updatedAt = new Date().toISOString();
  storeLocal();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    commitNow().catch((e) => onError?.(e));
  }, 1200);
}

export function recipesFor(key) {
  return (localPlan()?.weeks?.[key] || []).slice();
}

export function addToWeek(key, recipeId, onError) {
  const p = localPlan() || (plan = empty());
  p.weeks[key] ||= [];
  p.weeks[key].push({ recipeId });
  scheduleSave(onError);
}

export function removeFromWeek(key, index, onError) {
  const p = localPlan();
  if (!p?.weeks?.[key]) return;
  p.weeks[key].splice(index, 1);
  if (!p.weeks[key].length) delete p.weeks[key];
  scheduleSave(onError);
}

export function move(key, index, dir, onError) {
  const list = localPlan()?.weeks?.[key];
  const j = index + dir;
  if (!list || j < 0 || j >= list.length) return;
  [list[index], list[j]] = [list[j], list[index]];
  scheduleSave(onError);
}

export function flush() {
  if (!saveTimer) return saving;
  clearTimeout(saveTimer);
  saveTimer = 0;
  return commitNow().catch(() => {});
}
