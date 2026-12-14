// Colour themes, chosen in Settings and kept on this device only.
// index.html applies the saved choice before the page draws (no flash);
// this module lists the themes and changes them.
const KEY = "recipe-theme"; // { theme, mode }

export const THEMES = [
  { id: "paprika", name: "Paprika", colors: ["#c2542d", "#f6e3d9", "#fbf7f2"] },
  { id: "basil", name: "Basil", colors: ["#3d7a4a", "#dfeee2", "#f5f8f2"] },
  { id: "blueberry", name: "Blueberry", colors: ["#2f5fb3", "#e0e9f8", "#f4f7fb"] },
  { id: "plum", name: "Plum", colors: ["#8a3d7c", "#f2e1ee", "#faf5f8"] },
  { id: "saffron", name: "Saffron", colors: ["#b07400", "#f8ecd2", "#fcf9f1"] },
  { id: "slate", name: "Slate", colors: ["#3f4a56", "#e5e8ec", "#f6f7f8"] },
];

export const MODES = [
  { id: "auto", name: "Match iPhone" },
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" },
];

export function loadTheme() {
  let t = {};
  try { t = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
  return { theme: THEMES.some((x) => x.id === t.theme) ? t.theme : "paprika", mode: MODES.some((x) => x.id === t.mode) ? t.mode : "auto" };
}

export function applyTheme({ theme, mode } = loadTheme()) {
  const root = document.documentElement;
  if (theme && theme !== "paprika") root.dataset.theme = theme; else delete root.dataset.theme;
  if (mode && mode !== "auto") root.dataset.mode = mode; else delete root.dataset.mode;
  // Status bar / browser chrome colour follows the theme's accent.
  const accent = getComputedStyle(root).getPropertyValue("--accent").trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", accent || "#c2542d");
}

export function saveTheme(t) {
  const next = { ...loadTheme(), ...t };
  localStorage.setItem(KEY, JSON.stringify(next));
  applyTheme(next);
  return next;
}
