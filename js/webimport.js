// Import a recipe from a webpage link.
//
// Browsers won't let this app read other sites directly (CORS), so the page is
// fetched through free public CORS proxies. Most recipe sites publish their
// recipe as schema.org/Recipe JSON-LD for search engines, which is read here
// for free. Pages without it are handed to Claude (see ai.js).
import { parseIngredientLine } from "./parse.js";

const TIMEOUT_MS = 15000;

// Tried in order. Direct first: a few sites allow cross-origin reads.
const ROUTES = [
  (u) => u,
  (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  (u) => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(u)}`,
];

export function normalizeUrl(input) {
  let s = String(input || "").trim();
  // Shared text often has words around the link.
  const m = s.match(/https?:\/\/\S+/i);
  if (m) s = m[0];
  else if (/^[\w-]+(\.[\w-]+)+(\/|$)/.test(s)) s = `https://${s}`;
  let url;
  try { url = new URL(s); } catch { return ""; }
  if (!/^https?:$/.test(url.protocol)) return "";
  return url.href;
}

async function fetchWithTimeout(url, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal, credentials: "omit", referrerPolicy: "no-referrer" });
  } finally {
    clearTimeout(t);
  }
}

/** Fetch a page's HTML through the first route that works. Returns "" if none do. */
export async function fetchPage(url, { onStatus } = {}) {
  for (const [i, route] of ROUTES.entries()) {
    if (i) onStatus?.(`Fetching the page (try ${i + 1})…`);
    try {
      const res = await fetchWithTimeout(route(url));
      if (!res.ok) continue;
      const text = await res.text();
      if (/<html|<body|<script|<meta/i.test(text) && text.length > 500) return text;
    } catch { /* blocked or timed out: try the next route */ }
  }
  return "";
}

/** Download an image (through the same routes) as a Blob, or null. */
export async function fetchImage(url) {
  if (!url) return null;
  for (const route of ROUTES) {
    try {
      const res = await fetchWithTimeout(route(url));
      if (!res.ok) continue;
      const blob = await res.blob();
      if (blob.size > 1000 && (/^image\//.test(blob.type) || !blob.type || blob.type === "application/octet-stream")) return blob;
    } catch { /* next */ }
  }
  return null;
}

// ------------------------------------------------------------------ JSON-LD
const isType = (node, type) => {
  const t = node?.["@type"];
  return Array.isArray(t) ? t.some((x) => String(x).toLowerCase() === type) : String(t || "").toLowerCase() === type;
};

function findRecipeNode(data) {
  const stack = [data];
  while (stack.length) {
    const n = stack.shift();
    if (!n || typeof n !== "object") continue;
    if (Array.isArray(n)) { stack.push(...n); continue; }
    if (isType(n, "recipe")) return n;
    for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) if (n[k]) stack.push(n[k]);
  }
  return null;
}

export function parseHtml(html) {
  return new DOMParser().parseFromString(html, "text/html");
}

export function findRecipeJsonLd(doc) {
  for (const s of doc.querySelectorAll('script[type="application/ld+json" i]')) {
    let data;
    const raw = s.textContent.trim();
    try { data = JSON.parse(raw); } catch {
      // Some sites leave raw newlines inside strings.
      try { data = JSON.parse(raw.replace(/[\n\r\t]+/g, " ")); } catch { continue; }
    }
    const node = findRecipeNode(data);
    if (node) return node;
  }
  return null;
}

// Strip tags and decode entities (&amp; &#8217; …) from JSON-LD strings.
const scratch = typeof document !== "undefined" ? document.createElement("textarea") : null;
export function cleanText(s) {
  if (s == null) return "";
  let t = String(s).replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ");
  if (scratch) { scratch.innerHTML = t; t = scratch.value; }
  return t.replace(/[ \t ]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

/** ISO 8601 duration (PT1H15M) -> "1 hr 15 min". Other text is returned as is. */
export function formatDuration(v) {
  const s = Array.isArray(v) ? v[0] : v;
  if (!s) return "";
  const m = String(s).match(/^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:\d+(?:\.\d+)?S)?)?$/i);
  if (!m) return cleanText(s);
  let mins = Number(m[1] || 0) * 1440 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  mins = Math.round(mins);
  if (!mins) return "";
  const h = Math.floor(mins / 60), mm = mins % 60;
  return [h ? `${h} hr` : "", mm ? `${mm} min` : ""].filter(Boolean).join(" ");
}

function imageUrlFrom(v) {
  if (!v) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    // Prefer the largest ImageObject if sizes are given, else the first.
    const objs = v.filter((x) => x && typeof x === "object" && x.url);
    if (objs.length && objs.some((o) => o.width)) {
      return imageUrlFrom(objs.sort((a, b) => Number(b.width || 0) - Number(a.width || 0))[0]);
    }
    return imageUrlFrom(v[0]);
  }
  return v.url || v.contentUrl || v["@id"] || "";
}

function listOf(v) {
  if (!v) return [];
  const arr = Array.isArray(v) ? v : String(v).split(",");
  return [...new Set(arr.map((x) => cleanText(typeof x === "object" ? x.name : x).toLowerCase()).filter(Boolean))];
}

function stepsFrom(v, group = "", out = []) {
  if (!v) return out;
  if (typeof v === "string") {
    // A single string: one step per line or numbered sentence.
    const text = cleanText(v);
    const parts = text.split(/\n+|(?:^|\s)(?=\d{1,2}[.)]\s)/).map((x) => x.replace(/^\d{1,2}[.)]\s*/, "").trim()).filter(Boolean);
    for (const p of parts) out.push({ group, text: p });
    return out;
  }
  if (Array.isArray(v)) { for (const x of v) stepsFrom(x, group, out); return out; }
  if (isType(v, "howtosection")) {
    return stepsFrom(v.itemListElement || v.steps, cleanText(v.name) || group, out);
  }
  if (v.itemListElement) return stepsFrom(v.itemListElement, group, out);
  const text = cleanText(v.text || v.name || v.description);
  if (text) out.push({ group, text });
  return out;
}

function servingsFrom(v) {
  const vals = Array.isArray(v) ? v : [v];
  let servings = null, yieldText = "";
  for (const x of vals) {
    if (x == null) continue;
    if (typeof x === "number") { servings ??= x; continue; }
    const s = cleanText(x);
    const num = s.match(/^\s*(\d+)(?:\s*(?:-|to)\s*\d+)?\s*(?:servings?|portions?|people|persons?)?\s*$/i)
      || s.match(/(?:serves|servings?)\s*:?\s*(\d+)/i);
    if (num) servings ??= Number(num[1]);
    else if (!yieldText) yieldText = s;
  }
  return { servings, yieldText };
}

/** Turn a schema.org Recipe node into this app's recipe fields. */
export function recipeFromJsonLd(node) {
  const { servings, yieldText } = servingsFrom(node.recipeYield);
  const ingredients = (Array.isArray(node.recipeIngredient) ? node.recipeIngredient : node.recipeIngredient ? [node.recipeIngredient] : node.ingredients || [])
    .map((line) => cleanText(line))
    .filter(Boolean)
    .map((line) => parseIngredientLine(line));
  return {
    title: cleanText(node.name || node.headline),
    description: cleanText(node.description),
    servings,
    yield: yieldText,
    prepTime: formatDuration(node.prepTime),
    cookTime: formatDuration(node.cookTime),
    totalTime: formatDuration(node.totalTime),
    ingredients,
    instructions: stepsFrom(node.recipeInstructions),
    cuisine: listOf(node.recipeCuisine).slice(0, 2),
    dishType: listOf(node.recipeCategory).slice(0, 3),
    imageUrl: imageUrlFrom(node.image),
  };
}

// --------------------------------------------------------------- page text
const BLOCK = new Set(["P", "DIV", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "TR", "SECTION", "ARTICLE", "HEADER", "BR", "DT", "DD", "BLOCKQUOTE", "FIGCAPTION", "TABLE"]);
const SKIP = "script,style,noscript,svg,iframe,nav,footer,form,button,select,template,aside,[aria-hidden=true],.comments,#comments,.ad,.ads";

/** Readable text of a page, one block per line, for Claude or the free parser. */
export function pageText(doc, maxChars = 60000) {
  const root = doc.body?.cloneNode(true);
  if (!root) return "";
  root.querySelectorAll(SKIP).forEach((n) => n.remove());
  const out = [];
  const walk = (n) => {
    if (n.nodeType === 3) { out.push(n.nodeValue); return; }
    if (n.nodeType !== 1) return;
    const block = BLOCK.has(n.tagName);
    if (block) out.push("\n");
    if (n.tagName === "LI") {
      // Numbered lists keep their numbers so steps stay apart.
      const ol = n.parentElement?.tagName === "OL";
      out.push(ol ? `${[...n.parentElement.children].indexOf(n) + 1}. ` : "• ");
    }
    for (const c of n.childNodes) walk(c);
    if (block) out.push("\n");
  };
  walk(root);
  const text = out.join("").replace(/[ \t ]+/g, " ").replace(/ *\n[\n ]*/g, "\n").trim();
  const title = cleanText(doc.querySelector('meta[property="og:title"]')?.content || doc.title);
  return `${title}\n${text}`.slice(0, maxChars);
}

export function pageImage(doc) {
  return doc.querySelector('meta[property="og:image"], meta[name="og:image"], meta[name="twitter:image"]')?.content || "";
}

/** Absolute URL for a possibly relative image link on the page. */
export function absoluteUrl(src, base) {
  try { return src ? new URL(src, base).href : ""; } catch { return ""; }
}
