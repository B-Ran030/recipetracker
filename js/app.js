import { loadSettings, saveSettings, isConfigured, hasAi, DEFAULT_MODEL, MODELS } from "./settings.js";
import * as gh from "./github.js";
import {
  INDEX_PATH, BOOKS_PATH, UNITS, recipeDir, recipePath, emptyRecipe, emptyIngredient,
  emptyIndex, toIndexEntry, newRecipeId, ingredientLabel, formatQuantity, parseQuantity,
} from "./model.js";
import { resizePhoto, makeThumbnail } from "./images.js";
import { extractRecipe, extractRecipeFromText, extractRecipeFromUrl } from "./ai.js";
import * as web from "./webimport.js";
import { scanIsbn } from "./barcode.js";
import { printRecipe, preloadPdf, isIOS } from "./print.js";
import { lookupBook, isValidIsbn, toIsbn13 } from "./books.js";
import { parseRecipeText, parseIngredientLine } from "./parse.js";
import * as shop from "./shopping.js";
import * as cal from "./calendar.js";
import { APP_VERSION, APP_DATE } from "./version.js";
import { THEMES, MODES, loadTheme, saveTheme, applyTheme } from "./theme.js";
import { html, raw, render, toast, setHeader, setActiveTab, busy } from "./ui.js";

const view = document.getElementById("view");
document.getElementById("back-btn").onclick = () => history.length > 1 ? history.back() : (location.hash = "#/");

// ---------------------------------------------------------------- data cache
const INDEX_CACHE = "recipe-tracker-index";
let indexCache = null;
const recipeCache = new Map();
let booksCache = null;

function cachedIndex() {
  if (indexCache) return indexCache;
  try { indexCache = JSON.parse(localStorage.getItem(INDEX_CACHE)) || null; } catch { indexCache = null; }
  return indexCache;
}
function storeIndex(idx) {
  indexCache = idx;
  try { localStorage.setItem(INDEX_CACHE, JSON.stringify(idx)); } catch {}
}
async function fetchIndex() {
  let idx = await gh.readJson(INDEX_PATH, emptyIndex());
  if (idx.ratingScale !== 10) idx = await migrateRatings().catch(() => idx);
  storeIndex(idx);
  return idx;
}

// Ratings were out of 5 before Version 10. Double them once, in one commit,
// and mark the index so it never happens twice.
async function migrateRatings() {
  let out = null;
  await gh.commit(async () => {
    const idx = await gh.readJson(INDEX_PATH, emptyIndex());
    const files = [];
    if (idx.ratingScale !== 10) {
      for (const e of idx.recipes) {
        if (!e.rating) continue;
        e.rating = Math.min(10, e.rating * 2);
        const r = await gh.readJson(recipePath(e.id)).catch(() => null);
        if (r) {
          r.rating = e.rating;
          files.push({ path: recipePath(e.id), text: JSON.stringify(r, null, 2) + "\n" });
          recipeCache.set(e.id, r);
        }
      }
    }
    idx.ratingScale = 10;
    out = idx;
    files.push({ path: INDEX_PATH, text: JSON.stringify(idx, null, 2) + "\n" });
    return { message: "Switch ratings to 10 stars", files };
  });
  return out;
}
async function getRecipe(id, { fresh = false } = {}) {
  if (!fresh && recipeCache.has(id)) return recipeCache.get(id);
  const r = await gh.readJson(recipePath(id));
  if (r) recipeCache.set(id, r);
  return r;
}
async function getBooks() {
  if (!booksCache) booksCache = await gh.readJson(BOOKS_PATH, {}).catch(() => ({}));
  return booksCache;
}

// ---------------------------------------------------------------- router
const routes = [
  [/^#?\/?$/, viewList],
  [/^#\/new$/, viewNew],
  [/^#\/recipe\/([^/]+)$/, viewRecipe],
  [/^#\/edit\/([^/]+)$/, viewEdit],
  [/^#\/settings$/, viewSettings],
  [/^#\/list$/, viewShopping],
  [/^#\/week$/, viewWeek],
];

async function route() {
  const hash = location.hash || "#/";
  window.scrollTo(0, 0);
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try { await fn(...m.slice(1).map(decodeURIComponent)); }
      catch (e) { console.error(e); render(view, html`<div class="empty"><p>Something went wrong.</p><p class="muted">${e.message || e}</p></div>`); }
      return;
    }
  }
  location.hash = "#/";
}
window.addEventListener("hashchange", route);
// Hide book covers that fail to load instead of showing a broken image.
document.addEventListener("error", (e) => {
  if (e.target instanceof HTMLImageElement && e.target.hasAttribute("data-cover")) e.target.style.visibility = "hidden";
}, true);

// ---------------------------------------------------------------- list
async function viewList() {
  setHeader("Recipes");
  setActiveTab("recipes");
  if (!isConfigured()) {
    render(view, html`
      <div class="empty">
        <img src="icons/icon-192.png" alt="" class="empty-icon">
        <h2>Welcome</h2>
        <p>Connect your GitHub repository and Claude API key to start saving recipes.</p>
        <a class="btn" href="#/settings">Open settings</a>
      </div>`);
    return;
  }

  let query = sessionStorage.getItem("recipe-search") || "";
  let bookFilter = sessionStorage.getItem("recipe-book") || "";
  let layout = localStorage.getItem("recipe-layout") || "grid"; // "grid" or "list"
  let sort = localStorage.getItem("recipe-sort") || "newest";   // "newest", "rating" or "az"
  const bookKey = (b) => (b ? b.isbn || `title:${b.title}` : "");

  const draw = (idx, loading = false) => {
    const sorters = {
      newest: (a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0) || a.title.localeCompare(b.title),
      az: (a, b) => a.title.localeCompare(b.title),
    };
    const recipes = (idx?.recipes || []).slice().sort(sorters[sort] || sorters.newest);

    // Cookbooks that have at least one recipe, for the filter dropdown.
    const books = new Map();
    for (const r of recipes) if (r.book) books.set(bookKey(r.book), r.book.title || r.book.isbn);
    if (bookFilter && bookFilter !== "none" && !books.has(bookFilter)) bookFilter = "";
    const hasUnbooked = recipes.some((r) => !r.book);
    const meta = (r) => [...r.cuisine, ...r.dishType].slice(0, 2).join(" · ");
    const bookLine = (r) => r.book ? `${r.book.title || "Cookbook"}${r.page ? `, p. ${r.page}` : ""}` : "";

    // Keep typing going if the list refreshes from GitHub mid-word.
    const old = view.querySelector("#q");
    const typing = old && document.activeElement === old ? old.selectionStart : null;

    render(view, html`
      <div class="search">
        <input type="search" id="q" placeholder="Search by name, ingredient or tag" value="${query}" autocomplete="off" autocorrect="off">
      </div>
      ${recipes.length ? html`
        <div class="list-tools">
          ${books.size ? html`
            <select id="book-filter" aria-label="Filter by cookbook">
              <option value="">All books</option>
              ${[...books].sort((a, b) => a[1].localeCompare(b[1])).map(([k, t]) => html`<option value="${k}" ${k === bookFilter ? "selected" : ""}>${t}</option>`)}
              ${hasUnbooked ? html`<option value="none" ${bookFilter === "none" ? "selected" : ""}>No book</option>` : ""}
            </select>` : raw(`<span class="spacer"></span>`)}
          <select id="sort" aria-label="Sort" class="sort">
            <option value="newest" ${sort === "newest" ? "selected" : ""}>Newest</option>
            <option value="rating" ${sort === "rating" ? "selected" : ""}>Top rated</option>
            <option value="az" ${sort === "az" ? "selected" : ""}>A–Z</option>
          </select>
          <div class="seg" role="group" aria-label="Layout">
            <button type="button" data-layout="grid" class="${layout === "grid" ? "on" : ""}" aria-label="Grid view" aria-pressed="${layout === "grid"}">&#9638;</button>
            <button type="button" data-layout="list" class="${layout === "list" ? "on" : ""}" aria-label="Condensed list" aria-pressed="${layout === "list"}">&#9776;</button>
          </div>
        </div>` : ""}
      <div id="results"></div>`);

    // Words to search, built once per draw rather than on every keystroke.
    const hay = new Map(recipes.map((r) => [r, [r.title, ...r.ingredients, ...r.cuisine, ...r.dishType, ...r.primaryIngredients, ...r.tags].join("\n").toLowerCase()]));
    const results = view.querySelector("#results");
    const drawResults = () => {
      const q = query.trim().toLowerCase();
      const matches = recipes.filter((r) =>
        (!bookFilter || (bookFilter === "none" ? !r.book : bookKey(r.book) === bookFilter)) &&
        (!q || hay.get(r).includes(q)));
      const filtered = Boolean(q || bookFilter);
      render(results, html`
        ${loading && !recipes.length ? raw(`<div class="empty"><div class="spinner"></div></div>`) : ""}
        ${!loading && !recipes.length ? html`<div class="empty"><p>No recipes yet.</p><a class="btn" href="#/new">Add your first recipe</a></div>` : ""}
        ${recipes.length && !matches.length ? html`<div class="empty"><p class="muted">No recipes match${q ? ` "${query}"` : ""}${bookFilter ? " in this cookbook" : ""}.</p></div>` : ""}
        ${filtered && matches.length ? html`<p class="muted small count">${matches.length} of ${recipes.length} recipes</p>` : ""}
        ${layout === "list" ? html`
          <ul class="rows">
            ${matches.map((r) => html`
              <li><a class="row-item" href="#/recipe/${encodeURIComponent(r.id)}">
                <div class="thumb small" data-img="${r.thumbnail}">${ratingBadge(r.rating)}</div>
                <div class="row-body">
                  <div class="card-title">${r.title || "Untitled"}</div>
                  <div class="card-meta">${[meta(r), bookLine(r)].filter(Boolean).join(" · ")}</div>
                </div>
              </a></li>`)}
          </ul>` : html`
          <ul class="grid">
            ${matches.map((r) => html`
              <li><a class="card" href="#/recipe/${encodeURIComponent(r.id)}">
                <div class="thumb" data-img="${r.thumbnail}">${ratingBadge(r.rating)}</div>
                <div class="card-body">
                  <div class="card-title">${r.title || "Untitled"}</div>
                  <div class="card-meta">${meta(r)}</div>
                </div>
              </a></li>`)}
          </ul>`}`);
      loadThumbs(results);
    };
    drawResults();
    if (typing != null) { const q = view.querySelector("#q"); q.focus(); q.setSelectionRange(typing, typing); }

    // Only the results redraw while typing, after a short pause, so the box
    // never loses letters.
    const input = view.querySelector("#q");
    let timer = 0;
    input.oninput = () => {
      query = input.value;
      clearTimeout(timer);
      timer = setTimeout(() => {
        sessionStorage.setItem("recipe-search", query);
        drawResults();
      }, 250);
    };
    input.onsearch = () => { query = input.value; clearTimeout(timer); sessionStorage.setItem("recipe-search", query); drawResults(); };
    view.querySelector("#sort")?.addEventListener("change", (e) => {
      sort = e.target.value;
      localStorage.setItem("recipe-sort", sort);
      draw(idx, loading);
    });
    view.querySelector("#book-filter")?.addEventListener("change", (e) => {
      bookFilter = e.target.value;
      sessionStorage.setItem("recipe-book", bookFilter);
      draw(idx, loading);
    });
    view.querySelectorAll("[data-layout]").forEach((b) => b.onclick = () => {
      layout = b.dataset.layout;
      localStorage.setItem("recipe-layout", layout);
      draw(idx, loading);
    });
  };

  draw(cachedIndex(), true);
  try { draw(await fetchIndex()); }
  catch (e) { toast(`Couldn't refresh recipes: ${e.message}`); draw(cachedIndex()); }
}

function loadThumbs(root) {
  root.querySelectorAll("[data-img]").forEach(async (el) => {
    const path = el.dataset.img;
    if (!path) { el.classList.add("no-img"); return; }
    try {
      const url = await gh.imageUrl(path);
      el.style.backgroundImage = `url("${url}")`;
    } catch { el.classList.add("no-img"); }
  });
}

// ---------------------------------------------------------------- stars + tags
const MAX_STARS = 10;

function starsHtml(rating, { interactive = false, size = "" } = {}) {
  const n = Number(rating) || 0;
  const all = Array.from({ length: MAX_STARS }, (_, i) => i + 1);
  if (!interactive) {
    return n ? html`<span class="stars ${size}" aria-label="${n} of ${MAX_STARS} stars">${all.map((i) => raw(i <= n ? "&#9733;" : "&#9734;"))}</span>` : "";
  }
  return html`<span class="stars interactive ${size}" role="radiogroup" aria-label="Rating out of ${MAX_STARS}">${all.map((i) =>
    html`<button type="button" data-star="${i}" class="${i <= n ? "on" : ""}" role="radio" aria-checked="${i === n}" aria-label="${i} star${i > 1 ? "s" : ""}">${raw(i <= n ? "&#9733;" : "&#9734;")}</button>`)}</span>
    <span class="rating-num">${n ? `${n}/${MAX_STARS}` : ""}</span>`;
}

/** Small "8★" badge for the corner of a thumbnail. */
function ratingBadge(rating) {
  const n = Number(rating) || 0;
  return n ? html`<span class="rating-badge" aria-label="Rated ${n} of ${MAX_STARS}">${n}&#9733;</span>` : "";
}

function normalizeTag(t) {
  return String(t || "").trim().toLowerCase().replace(/\s+/g, " ").replace(/^#/, "");
}

function allTags(r) {
  const a = r.tags?.auto || {};
  return [...(a.cuisine || []), ...(a.dishType || []), ...(a.primaryIngredients || []), ...(r.tags?.manual || [])];
}

/** Save only recipe.json and the index (rating changes and the like). */
async function saveRecipeData(r) {
  r.updatedAt = new Date().toISOString();
  const text = JSON.stringify(r, null, 2) + "\n";
  await gh.commit(async () => {
    const idx = await gh.readJson(INDEX_PATH, emptyIndex());
    idx.recipes = idx.recipes.filter((x) => x.id !== r.id).concat(toIndexEntry(r));
    idx.updatedAt = r.updatedAt;
    storeIndex(idx);
    return {
      message: `Update recipe: ${r.title}`,
      files: [{ path: recipePath(r.id), text }, { path: INDEX_PATH, text: JSON.stringify(idx, null, 2) + "\n" }],
    };
  });
  recipeCache.set(r.id, JSON.parse(text));
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "the web"; }
}

// ---------------------------------------------------------------- new recipe
// The draft survives navigating to Settings and back within a session.
let draft = null;
function newDraft() {
  return { photos: [], dish: null, recipe: emptyRecipe(), step: "capture" };
}

async function viewNew() {
  setHeader("Add recipe");
  setActiveTab("new");
  if (!isConfigured()) { location.hash = "#/settings"; toast("Set up GitHub first."); return; }
  if (!draft) draft = newDraft();
  if (draft.step === "paste") return renderPaste();
  if (draft.step === "link") return renderLink();
  if (draft.step === "review") {
    const dish = { entry: draft.dish ? { blob: draft.dish, isNew: true } : null };
    return renderEditor(draft.recipe, draft.photos.map((blob) => ({ blob, isNew: true })), { isNew: true, dish });
  }
  renderCapture();
}

function renderCapture() {
  const d = draft;
  render(view, html`
    <section class="panel">
      <h2>Recipe pages</h2>
      <p class="muted">Take one photo per page. Add as many as the recipe needs.</p>
      <ul class="photo-strip" id="photos">
        ${d.photos.map((_, i) => html`<li><img data-i="${i}" alt="Page ${i + 1}"><button class="x" data-remove="${i}" aria-label="Remove photo">&times;</button></li>`)}
      </ul>
      <div class="row">
        <label class="btn"><input type="file" accept="image/*" capture="environment" hidden id="take">Take photo</label>
        <label class="btn secondary"><input type="file" accept="image/*" multiple hidden id="pick">Choose photos</label>
      </div>
    </section>

    <section class="panel">
      <h2>Dish photo <span class="muted small">(optional)</span></h2>
      <p class="muted small">A picture of the finished dish, used as the recipe's thumbnail. Without one, the first recipe page is used.</p>
      ${d.dish ? html`<ul class="photo-strip"><li class="dish"><img id="dish-img" alt="Dish"><button class="x" id="dish-remove" aria-label="Remove dish photo">&times;</button></li></ul>` : ""}
      <div class="row">
        <label class="btn secondary"><input type="file" accept="image/*" capture="environment" hidden id="dish-take">${d.dish ? "Retake" : "Take photo"}</label>
        <label class="btn secondary"><input type="file" accept="image/*" hidden id="dish-pick">Choose photo</label>
      </div>
    </section>

    <section class="panel" id="book-panel"></section>

    <div class="stack">
      <button class="btn primary big" id="extract" ${d.photos.length ? "" : "disabled"}>Read recipe with Claude</button>
      <button class="btn secondary" id="link">Import from a webpage link</button>
      <button class="btn secondary" id="paste">Paste recipe text (free)</button>
      <button class="btn link" id="manual">Type it in myself instead</button>
      ${d.photos.length || d.dish ? html`<button class="btn link danger" id="discard">Start over</button>` : ""}
    </div>`);

  view.querySelectorAll("#photos img").forEach((img) => {
    img.src = URL.createObjectURL(d.photos[Number(img.dataset.i)]);
  });
  view.querySelectorAll("[data-remove]").forEach((b) => b.onclick = () => {
    d.photos.splice(Number(b.dataset.remove), 1);
    renderCapture();
  });
  const addFiles = async (files) => {
    if (!files.length) return;
    const b = busy("Preparing photos…");
    try { for (const f of files) d.photos.push(await resizePhoto(f)); }
    catch (e) { toast(`Couldn't read a photo: ${e.message}`); }
    finally { b.close(); }
    renderCapture();
  };
  view.querySelector("#take").onchange = (e) => addFiles([...e.target.files]);
  if (d.dish) {
    view.querySelector("#dish-img").src = URL.createObjectURL(d.dish);
    view.querySelector("#dish-remove").onclick = () => { d.dish = null; renderCapture(); };
  }
  const setDish = async (file) => {
    if (!file) return;
    const b = busy("Preparing photo…");
    try { d.dish = await resizePhoto(file); }
    catch (e) { toast(`Couldn't read the photo: ${e.message}`); }
    finally { b.close(); }
    renderCapture();
  };
  view.querySelector("#dish-take").onchange = (e) => setDish(e.target.files[0]);
  view.querySelector("#dish-pick").onchange = (e) => setDish(e.target.files[0]);
  view.querySelector("#pick").onchange = (e) => addFiles([...e.target.files]);

  bookPicker(view.querySelector("#book-panel"), d.recipe, () => {});

  view.querySelector("#paste").onclick = () => { d.step = "paste"; viewNew(); };
  view.querySelector("#link").onclick = () => { d.step = "link"; viewNew(); };
  view.querySelector("#manual").onclick = () => {
    if (!d.recipe.ingredients.length) d.recipe.ingredients.push(emptyIngredient());
    if (!d.recipe.instructions.length) d.recipe.instructions.push({ group: "", text: "" });
    d.step = "review";
    viewNew();
  };
  view.querySelector("#discard")?.addEventListener("click", () => { draft = newDraft(); renderCapture(); });

  view.querySelector("#extract").onclick = async () => {
    if (!hasAi()) { toast("Add your Claude API key in Settings first."); return; }
    const b = busy("Sending photos to Claude…");
    try {
      const data = await extractRecipe(d.photos, { onStatus: b.update });
      await applyExtraction(d.recipe, data);
      d.step = "review";
      b.close();
      viewNew();
    } catch (e) {
      b.close();
      toast(e.message || String(e), 5000);
    }
  };
}

function renderPaste() {
  const d = draft;
  render(view, html`
    <section class="panel stack">
      <h2>Paste recipe text</h2>
      <p class="muted small">Free, no Claude key needed. To copy text from a photo on iPhone: open the photo in <b>Photos</b>, tap the <b>Live Text</b> button (the box with lines, bottom right), then <b>Copy All</b>. Or long-press the text and drag to select it. Copy from a website works too.</p>
      <textarea id="paste-text" rows="14" placeholder="Paste the recipe here: title, ingredients, then steps">${d.pasted || ""}</textarea>
      <p class="muted small">Tip: it works best when the text includes "Ingredients" and "Directions" headings. You can fix anything on the next screen.</p>
    </section>
    <div class="stack">
      <button class="btn primary big" id="fill">Fill in recipe</button>
      <button class="btn link" id="paste-back">Back</button>
    </div>`);
  const ta = view.querySelector("#paste-text");
  ta.oninput = () => { d.pasted = ta.value; };
  view.querySelector("#paste-back").onclick = () => { d.step = "capture"; viewNew(); };
  view.querySelector("#fill").onclick = () => {
    const p = parseRecipeText(ta.value);
    if (!p.title && !p.ingredients.length && !p.instructions.length) { toast("Paste some recipe text first."); return; }
    const r = d.recipe;
    for (const k of ["title", "description", "yield", "prepTime", "cookTime", "totalTime"]) if (p[k]) r[k] = p[k];
    if (p.servings != null) r.servings = p.servings;
    r.ingredients = p.ingredients.length ? p.ingredients : [emptyIngredient()];
    r.instructions = p.instructions.length ? p.instructions : [{ group: "", text: "" }];
    if (p.notes) r.notes = p.notes;
    d.step = "review";
    viewNew();
  };
}

function renderLink() {
  const d = draft;
  render(view, html`
    <section class="panel stack">
      <h2>Import from a webpage</h2>
      <p class="muted small">Paste the link to a recipe page. In Safari, tap <b>Share</b> then <b>Copy</b> to copy the link. Most recipe sites include the recipe in a form the app can read for free. For other pages, Claude reads the page (about 0.3¢ with Haiku).</p>
      <input type="url" id="link-url" inputmode="url" autocapitalize="off" autocorrect="off" placeholder="https://…" value="${d.link || ""}" enterkeyhint="go">
      <button class="btn secondary" id="link-paste" type="button">Paste link</button>
    </section>
    <div class="stack">
      <button class="btn primary big" id="link-go">Import recipe</button>
      <button class="btn link" id="link-back">Back</button>
    </div>`);
  const input = view.querySelector("#link-url");
  input.oninput = () => { d.link = input.value; };
  view.querySelector("#link-back").onclick = () => { d.step = "capture"; viewNew(); };
  const pasteBtn = view.querySelector("#link-paste");
  if (!navigator.clipboard?.readText) pasteBtn.hidden = true;
  pasteBtn.onclick = async () => {
    try { input.value = d.link = (await navigator.clipboard.readText()).trim(); }
    catch { toast("Couldn't read the clipboard. Long-press the box and tap Paste."); }
  };
  const go = async () => {
    const url = web.normalizeUrl(input.value);
    if (!url) { toast("That doesn't look like a web link."); return; }
    d.link = url;
    const b = busy("Fetching the page…");
    try {
      const how = await importFromLink(d, url, b.update);
      b.close();
      d.step = "review";
      viewNew();
      toast(how, 4000);
    } catch (e) {
      b.close();
      toast(e.message || String(e), 6000);
    }
  };
  view.querySelector("#link-go").onclick = go;
  input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } };
}

// Fills the draft from a recipe webpage. Returns a note on how it was read.
async function importFromLink(d, url, onStatus) {
  const r = d.recipe;
  const htmlText = await web.fetchPage(url, { onStatus });
  let imageUrl = "", how = "";
  const doc = htmlText ? web.parseHtml(htmlText) : null;
  const node = doc ? web.findRecipeJsonLd(doc) : null;
  const fromLd = node ? web.recipeFromJsonLd(node) : null;

  if (fromLd && fromLd.ingredients.length && fromLd.instructions.length) {
    for (const k of ["title", "description", "yield", "prepTime", "cookTime", "totalTime"]) if (fromLd[k]) r[k] = fromLd[k];
    if (fromLd.servings != null) r.servings = fromLd.servings;
    r.ingredients = fromLd.ingredients;
    r.instructions = fromLd.instructions;
    r.tags.auto = { cuisine: fromLd.cuisine, dishType: fromLd.dishType, primaryIngredients: [] };
    imageUrl = fromLd.imageUrl;
    how = "Read the recipe from the page for free. Check it over, then save.";
  } else if (doc && hasAi()) {
    const x = await extractRecipeFromText(web.pageText(doc), url, { onStatus });
    await applyExtraction(r, x);
    imageUrl = x.imageUrl || fromLd?.imageUrl || "";
    how = "Claude read the page. Check it over, then save.";
  } else if (doc) {
    const p = parseRecipeText(web.pageText(doc));
    if (!p.ingredients.length) throw new Error("This page has no recipe data the app can read for free. Add a Claude key in Settings, or copy the recipe text and use Paste recipe text.");
    for (const k of ["title", "description", "yield", "prepTime", "cookTime", "totalTime"]) if (p[k]) r[k] = p[k];
    if (p.servings != null) r.servings = p.servings;
    r.ingredients = p.ingredients;
    r.instructions = p.instructions.length ? p.instructions : [{ group: "", text: "" }];
    imageUrl = fromLd?.imageUrl || "";
    how = "This page had no recipe data, so it was split up by guesswork. Check it carefully.";
  } else if (hasAi()) {
    const x = await extractRecipeFromUrl(url, { onStatus });
    await applyExtraction(r, x);
    imageUrl = x.imageUrl || "";
    how = "Claude opened the page. Check it over, then save.";
  } else {
    throw new Error("Couldn't open that page from here. Copy the recipe text and use Paste recipe text instead.");
  }

  if (!r.title && doc) r.title = web.cleanText(doc.querySelector('meta[property="og:title"]')?.content || doc.title);
  if (!r.ingredients.length) r.ingredients = [emptyIngredient()];
  if (!r.instructions.length) r.instructions = [{ group: "", text: "" }];
  r.source.url = url;

  imageUrl = web.absoluteUrl(imageUrl || (doc ? web.pageImage(doc) : ""), url);
  if (imageUrl && !d.dish) {
    onStatus?.("Getting the photo…");
    try {
      const blob = await web.fetchImage(imageUrl);
      if (blob) d.dish = await resizePhoto(blob);
    } catch { /* no photo is fine */ }
  }
  return how;
}

async function applyExtraction(r, x) {
  r.title = x.title || r.title;
  r.description = x.description || "";
  r.servings = x.servings ?? null;
  r.yield = x.yield || "";
  r.prepTime = x.prepTime || "";
  r.cookTime = x.cookTime || "";
  r.totalTime = x.totalTime || "";
  r.ingredients = (x.ingredients || []).map((i) => ({ ...emptyIngredient(), ...i }));
  r.instructions = (x.instructions || []).map((s) => ({ group: s.group || "", text: s.text || "" }));
  r.tags.auto = {
    cuisine: x.cuisine || [],
    dishType: x.dishType || [],
    primaryIngredients: x.primaryIngredients || [],
  };
  if (x.notes) r.notes = x.notes;
  if (!r.source.page && x.pageNumber) r.source.page = x.pageNumber;
  if (!r.source.book && x.isbn && isValidIsbn(x.isbn)) {
    try { r.source.book = await lookupBook(x.isbn); } catch {}
  }
  if (!r.source.book && x.bookTitle) {
    r.source.book = { isbn: "", title: x.bookTitle, authors: [], publisher: "", year: "", coverUrl: "" };
  }
}

// ---------------------------------------------------------------- book picker
async function bookPicker(el, recipe, onChange) {
  const draw = async () => {
    const b = recipe.source.book;
    const books = await getBooks().catch(() => ({}));
    const recent = Object.values(books).filter((x) => x.isbn !== b?.isbn).slice(-8).reverse();
    render(el, html`
      <h2>Cookbook <span class="muted small">(optional)</span></h2>
      ${b ? html`
        <div class="book">
          ${b.coverUrl ? html`<img src="${b.coverUrl}" alt="" referrerpolicy="no-referrer" data-cover>` : raw(`<div class="book-cover-blank">&#128214;</div>`)}
          <div>
            <div class="book-title">${b.title || "Unknown title"}</div>
            <div class="muted small">${(b.authors || []).join(", ")}${b.year ? ` · ${b.year}` : ""}</div>
            ${b.isbn ? html`<div class="muted small">ISBN ${b.isbn}</div>` : ""}
          </div>
          <button class="btn link danger" data-act="remove">Remove</button>
        </div>` : html`
        <div class="row">
          <button class="btn secondary" data-act="scan">Scan barcode</button>
          <button class="btn secondary" data-act="type">Type ISBN</button>
        </div>
        ${recent.length ? html`
          <label class="field"><span>Or pick a recent book</span>
            <select data-act="recent">
              <option value="">Choose…</option>
              ${recent.map((x) => html`<option value="${x.isbn}">${x.title}</option>`)}
            </select>
          </label>` : ""}`}
      <label class="field"><span>Page</span>
        <input type="text" inputmode="numeric" data-act="page" value="${recipe.source.page ?? ""}" placeholder="e.g. 112">
      </label>`);

    el.querySelector('[data-act="page"]').oninput = (e) => { recipe.source.page = e.target.value.trim() || null; onChange(); };
    el.querySelector('[data-act="remove"]')?.addEventListener("click", () => { recipe.source.book = null; onChange(); draw(); });
    el.querySelector('[data-act="recent"]')?.addEventListener("change", (e) => {
      if (books[e.target.value]) { recipe.source.book = books[e.target.value]; onChange(); draw(); }
    });
    const useIsbn = async (isbn) => {
      const bz = busy("Looking up the book…");
      try { recipe.source.book = await lookupBook(isbn); }
      finally { bz.close(); }
      if (!recipe.source.book.title) toast("Book not found online. Saved the ISBN; you can add the title later.", 4000);
      onChange(); draw();
    };
    el.querySelector('[data-act="scan"]')?.addEventListener("click", async () => {
      const isbn = await scanIsbn();
      if (isbn) await useIsbn(isbn);
    });
    el.querySelector('[data-act="type"]')?.addEventListener("click", async () => {
      const v = prompt("ISBN (10 or 13 digits)");
      if (!v) return;
      if (!isValidIsbn(v)) { toast("That doesn't look like a valid ISBN."); return; }
      await useIsbn(toIsbn13(v));
    });
  };
  await draw();
}

// ---------------------------------------------------------------- editor
/**
 * Shared editor for new and existing recipes.
 * photos: [{ name } for saved ones, { blob, isNew: true } for new ones]
 */
function renderEditor(recipe, photos, opts) {
  const { isNew, dish } = opts;
  const r = recipe;
  setHeader(isNew ? "Review recipe" : "Edit recipe", { back: !isNew });

  const ingRow = (i, idx) => html`
    <li class="ing" data-idx="${idx}">
      <div class="ing-line">
        <input class="qty" data-f="qty" value="${formatQuantity(i.quantity, i.quantityMax)}" placeholder="Qty" inputmode="decimal">
        <select data-f="unit">${UNITS.map((u) => html`<option value="${u}" ${u === i.unit ? "selected" : ""}>${u || "—"}</option>`)}</select>
        <input data-f="item" value="${i.item}" placeholder="Ingredient">
        <button class="x" data-del-ing="${idx}" aria-label="Remove ingredient">&times;</button>
      </div>
      <div class="ing-line sub">
        <input data-f="descriptor" value="${i.descriptor}" placeholder="Describe (large, boneless)">
        <input data-f="preparation" value="${i.preparation}" placeholder="Prep (chopped)">
      </div>
      <div class="ing-line sub">
        <input data-f="group" value="${i.group}" placeholder="Section (optional)">
        <label class="check"><input type="checkbox" data-f="optional" ${i.optional ? "checked" : ""}> Optional</label>
      </div>
    </li>`;

  const stepRow = (s, idx) => html`
    <li class="step" data-idx="${idx}">
      <input data-f="group" value="${s.group}" placeholder="Section (optional)" class="small-input">
      <textarea data-f="text" rows="3" placeholder="Step ${idx + 1}">${s.text}</textarea>
      <button class="x" data-del-step="${idx}" aria-label="Remove step">&times;</button>
    </li>`;

  r.tags ||= { auto: {}, manual: [] };
  r.tags.auto ||= {};
  for (const k of ["cuisine", "dishType", "primaryIngredients"]) r.tags.auto[k] ||= [];
  r.tags.manual ||= [];
  const auto = r.tags.auto;
  const tagGroups = [["manual", "Yours", r.tags.manual], ["cuisine", "Cuisine", auto.cuisine], ["dishType", "Dish", auto.dishType], ["primaryIngredients", "Main ingredient", auto.primaryIngredients]];
  const current = new Set(allTags(r));
  const knownTags = [...new Set((cachedIndex()?.recipes || []).flatMap((x) => [...x.tags, ...x.cuisine, ...x.dishType, ...x.primaryIngredients]))]
    .filter((t) => !current.has(t)).sort();
  render(view, html`
    <form id="editor" class="stack" autocomplete="off">
      <section class="panel">
        <label class="field"><span>Title</span><input name="title" value="${r.title}" required></label>
        <label class="field"><span>Description</span><textarea name="description" rows="2">${r.description}</textarea></label>
        <div class="grid-2">
          <label class="field"><span>Servings</span><input name="servings" inputmode="numeric" value="${r.servings ?? ""}"></label>
          <label class="field"><span>Yield</span><input name="yield" value="${r.yield}" placeholder="e.g. 2 loaves"></label>
          <label class="field"><span>Prep time</span><input name="prepTime" value="${r.prepTime}"></label>
          <label class="field"><span>Cook time</span><input name="cookTime" value="${r.cookTime}"></label>
        </div>
        <label class="field"><span>Web page <span class="muted small">(optional)</span></span><input name="sourceUrl" type="url" inputmode="url" autocapitalize="off" value="${r.source?.url || ""}" placeholder="https://…"></label>
        <div class="field"><span>Rating</span><div id="ed-rating">${starsHtml(r.rating, { interactive: true, size: "big" })}</div></div>
      </section>

      <section class="panel">
        <h2>Tags</h2>
        ${tagGroups.map(([key, label, list]) => list.length ? html`
          <div class="tag-row"><span class="tag-label">${label}</span>
            ${list.map((t, i) => html`<span class="chip removable ${key === "manual" ? "mine" : ""}">${t}<button type="button" data-tag-del="${key}:${i}" aria-label="Remove tag ${t}">&times;</button></span>`)}
          </div>` : "")}
        <div class="tag-add">
          <input id="tag-input" list="tag-suggest" placeholder="Add a tag, e.g. weeknight" autocapitalize="off" enterkeyhint="done">
          <button type="button" class="btn secondary" id="tag-add-btn">Add</button>
        </div>
        <datalist id="tag-suggest">${knownTags.map((t) => html`<option value="${t}"></option>`)}</datalist>
        <p class="muted small">Cuisine, dish type and main ingredient were filled in automatically. Remove any that don't fit.</p>
      </section>

      <section class="panel">
        <h2>Dish photo <span class="muted small">(optional)</span></h2>
        <p class="muted small">Used as the thumbnail. Without one, the first recipe page is used.</p>
        ${dish.entry ? html`<ul class="photo-strip"><li class="dish"><img id="ed-dish-img" alt="Dish"><button type="button" class="x" id="ed-dish-remove" aria-label="Remove dish photo">&times;</button></li></ul>` : ""}
        <label class="btn secondary"><input type="file" accept="image/*" hidden id="ed-dish">${dish.entry ? "Replace dish photo" : "Add dish photo"}</label>
      </section>

      <section class="panel">
        <h2>Recipe pages</h2>
        <ul class="photo-strip" id="ed-photos">
          ${photos.map((p, i) => html`<li><img data-i="${i}" alt="Photo ${i + 1}"><button type="button" class="x" data-del-photo="${i}" aria-label="Remove photo">&times;</button></li>`)}
        </ul>
        <label class="btn secondary"><input type="file" accept="image/*" multiple hidden id="ed-add">Add photos</label>
      </section>

      <section class="panel" id="ed-book"></section>

      <section class="panel">
        <h2>Ingredients</h2>
        <ul class="ings" id="ings">${r.ingredients.map(ingRow)}</ul>
        <button type="button" class="btn secondary" id="add-ing">Add ingredient</button>
      </section>

      <section class="panel">
        <h2>Instructions</h2>
        <ol class="steps" id="steps">${r.instructions.map(stepRow)}</ol>
        <button type="button" class="btn secondary" id="add-step">Add step</button>
      </section>

      <section class="panel">
        <label class="field"><span>Notes</span><textarea name="notes" rows="3">${r.notes}</textarea></label>
      </section>

      <button class="btn primary big" type="submit">Save recipe</button>
      ${isNew ? html`<button type="button" class="btn link" id="back-to-photos">Back to photos</button>` : html`<button type="button" class="btn link danger" id="delete">Delete recipe</button>`}
    </form>`);

  // Photos
  view.querySelectorAll("#ed-photos img").forEach(async (img) => {
    const p = photos[Number(img.dataset.i)];
    img.src = p.blob ? URL.createObjectURL(p.blob) : await gh.imageUrl(`${recipeDir(r.id)}/${p.name}`).catch(() => "");
  });
  const sync = () => readForm(r);
  view.querySelectorAll("#ed-rating [data-star]").forEach((b) => b.onclick = () => {
    sync();
    const n = Number(b.dataset.star);
    r.rating = r.rating === n ? null : n;
    renderEditor(r, photos, opts);
  });
  view.querySelectorAll("[data-tag-del]").forEach((b) => b.onclick = () => {
    sync();
    const [key, i] = b.dataset.tagDel.split(":");
    (key === "manual" ? r.tags.manual : r.tags.auto[key]).splice(Number(i), 1);
    renderEditor(r, photos, opts);
  });
  const addTag = () => {
    const input = view.querySelector("#tag-input");
    const tags = input.value.split(",").map(normalizeTag).filter(Boolean);
    if (!tags.length) return;
    sync();
    const have = new Set(allTags(r));
    for (const t of tags) if (!have.has(t)) { r.tags.manual.push(t); have.add(t); }
    renderEditor(r, photos, opts);
    view.querySelector("#tag-input").focus();
  };
  view.querySelector("#tag-add-btn").onclick = addTag;
  view.querySelector("#tag-input").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } };
  view.querySelector("#tag-input").onchange = (e) => { if (knownTags.includes(normalizeTag(e.target.value))) addTag(); };
  const syncDraft = () => { if (isNew) { draft.photos = photos.map((p) => p.blob); draft.dish = dish.entry?.blob || null; } };
  if (dish.entry) {
    const img = view.querySelector("#ed-dish-img");
    (dish.entry.blob ? Promise.resolve(URL.createObjectURL(dish.entry.blob)) : gh.imageUrl(`${recipeDir(r.id)}/${dish.entry.name}`))
      .then((u) => { img.src = u; }).catch(() => {});
    view.querySelector("#ed-dish-remove").onclick = () => { sync(); dish.entry = null; syncDraft(); renderEditor(r, photos, opts); };
  }
  view.querySelector("#ed-dish").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    sync();
    const bz = busy("Preparing photo…");
    try { dish.entry = { blob: await resizePhoto(file), isNew: true }; }
    finally { bz.close(); }
    syncDraft();
    renderEditor(r, photos, opts);
  };
  view.querySelectorAll("[data-del-photo]").forEach((b) => b.onclick = () => {
    sync();
    photos.splice(Number(b.dataset.delPhoto), 1);
    syncDraft();
    renderEditor(r, photos, opts);
  });
  view.querySelector("#ed-add").onchange = async (e) => {
    sync();
    const bz = busy("Preparing photos…");
    try { for (const f of e.target.files) photos.push({ blob: await resizePhoto(f), isNew: true }); }
    finally { bz.close(); }
    syncDraft();
    renderEditor(r, photos, opts);
  };

  bookPicker(view.querySelector("#ed-book"), r, () => {});

  view.querySelector("#add-ing").onclick = () => { sync(); r.ingredients.push(emptyIngredient()); renderEditor(r, photos, opts); focusLast("#ings .ing [data-f=item]"); };
  view.querySelector("#add-step").onclick = () => { sync(); r.instructions.push({ group: "", text: "" }); renderEditor(r, photos, opts); focusLast("#steps textarea"); };
  view.querySelectorAll("[data-del-ing]").forEach((b) => b.onclick = () => { sync(); r.ingredients.splice(Number(b.dataset.delIng), 1); renderEditor(r, photos, opts); });
  view.querySelectorAll("[data-del-step]").forEach((b) => b.onclick = () => { sync(); r.instructions.splice(Number(b.dataset.delStep), 1); renderEditor(r, photos, opts); });

  view.querySelector("#back-to-photos")?.addEventListener("click", () => { sync(); draft.step = "capture"; renderCapture(); setHeader("Add recipe"); });
  view.querySelector("#delete")?.addEventListener("click", () => deleteRecipe(r));

  view.querySelector("#editor").onsubmit = async (e) => {
    e.preventDefault();
    sync();
    if (!r.title.trim()) { toast("Give the recipe a title."); return; }
    const bz = busy("Saving to GitHub…");
    try {
      await saveRecipe(r, photos, dish);
      bz.close();
      toast("Saved");
      if (isNew) draft = null;
      location.hash = `#/recipe/${encodeURIComponent(r.id)}`;
    } catch (err) {
      bz.close();
      toast(`Save failed: ${err.message}`, 6000);
    }
  };
}

function focusLast(sel) {
  const all = view.querySelectorAll(sel);
  const el = all[all.length - 1];
  if (el) { el.focus(); el.scrollIntoView({ block: "center" }); }
}

function readForm(r) {
  const f = view.querySelector("#editor");
  if (!f) return;
  const v = (n) => f.elements[n]?.value ?? "";
  r.title = v("title").trim();
  r.description = v("description").trim();
  const sv = parseQuantity(v("servings")).quantity;
  r.servings = sv;
  r.yield = v("yield").trim();
  r.prepTime = v("prepTime").trim();
  r.cookTime = v("cookTime").trim();
  r.notes = v("notes").trim();
  r.source = { ...(r.source || {}), url: web.normalizeUrl(v("sourceUrl")) || "" };
  r.ingredients = [...f.querySelectorAll("#ings .ing")].map((li) => {
    const old = r.ingredients[Number(li.dataset.idx)] || emptyIngredient();
    const g = (k) => li.querySelector(`[data-f=${k}]`);
    const { quantity, quantityMax } = parseQuantity(g("qty").value);
    const next = {
      ...old,
      quantity, quantityMax,
      unit: g("unit").value,
      item: g("item").value.trim().toLowerCase(),
      descriptor: g("descriptor").value.trim(),
      preparation: g("preparation").value.trim(),
      group: g("group").value.trim(),
      optional: g("optional").checked,
    };
    if (!old.text || JSON.stringify(old) !== JSON.stringify({ ...next, text: old.text })) next.text = ingredientLabel(next);
    return next;
  });
  r.instructions = [...f.querySelectorAll("#steps .step")].map((li) => ({
    group: li.querySelector("[data-f=group]").value.trim(),
    text: li.querySelector("[data-f=text]").value.trim(),
  }));
}

// ---------------------------------------------------------------- save / delete
async function saveRecipe(r, photos, dish = { entry: null }) {
  const isFirstSave = !r.id;
  if (isFirstSave) r.id = newRecipeId(r.title);
  r.ingredients = r.ingredients.filter((i) => i.item || i.text);
  r.instructions = r.instructions.filter((s) => s.text);
  r.updatedAt = new Date().toISOString();

  // Name new photos after the highest existing number so names never clash.
  const existing = isFirstSave ? [] : await gh.listDir(recipeDir(r.id));
  let n = Math.max(0, ...[...existing, ...photos.filter((p) => p.name).map((p) => p.name)]
    .map((p) => Number((p.match(/photo-(\d+)\.jpg$/) || [])[1] || 0)));
  const newFiles = [];
  for (const p of photos) {
    if (p.blob && !p.name) { p.name = `photo-${++n}.jpg`; }
    if (p.blob && p.isNew) newFiles.push({ path: `${recipeDir(r.id)}/${p.name}`, blob: p.blob });
  }
  const removed = (r.photos || []).filter((name) => !photos.some((p) => p.name === name));
  r.photos = photos.map((p) => p.name);

  const files = [...newFiles];
  const deletes = removed.map((name) => `${recipeDir(r.id)}/${name}`);

  // Dish photo: saved under a new name whenever it's replaced.
  const d = dish.entry;
  if (d?.blob && d.isNew) {
    d.name = `dish-${Date.now().toString(36)}.jpg`;
    files.push({ path: `${recipeDir(r.id)}/${d.name}`, blob: d.blob });
    newFiles.push({ path: `${recipeDir(r.id)}/${d.name}`, blob: d.blob });
  }
  if (r.dishPhoto && r.dishPhoto !== d?.name) deletes.push(`${recipeDir(r.id)}/${r.dishPhoto}`);
  r.dishPhoto = d?.name || "";

  // Thumbnail from the dish photo, else the first recipe page. Rebuilt
  // whenever that source changes.
  const first = d || photos[0];
  let thumbBlob = null;
  const thumbSource = first ? `${first.name}` : "";
  if (first && (r.thumbnailFrom !== thumbSource || !r.thumbnail)) {
    const srcBlob = first.blob || await (await fetch(await gh.imageUrl(`${recipeDir(r.id)}/${first.name}`))).blob();
    thumbBlob = await makeThumbnail(srcBlob);
    const thumbName = `thumb-${Date.now().toString(36)}.jpg`;
    if (r.thumbnail) deletes.push(`${recipeDir(r.id)}/${r.thumbnail}`);
    r.thumbnail = thumbName;
    files.push({ path: `${recipeDir(r.id)}/${thumbName}`, blob: thumbBlob });
  } else if (!first && r.thumbnail) {
    deletes.push(`${recipeDir(r.id)}/${r.thumbnail}`);
    r.thumbnail = "";
  }
  r.thumbnailFrom = thumbSource;

  const recipeText = JSON.stringify(r, null, 2) + "\n";
  await gh.commit(async () => {
    const idx = await gh.readJson(INDEX_PATH, emptyIndex());
    idx.recipes = idx.recipes.filter((x) => x.id !== r.id).concat(toIndexEntry(r));
    idx.updatedAt = r.updatedAt;
    const out = [
      ...files,
      { path: recipePath(r.id), text: recipeText },
      { path: INDEX_PATH, text: JSON.stringify(idx, null, 2) + "\n" },
    ];
    if (r.source.book?.isbn) {
      const books = await gh.readJson(BOOKS_PATH, {});
      books[r.source.book.isbn] = r.source.book;
      booksCache = books;
      out.push({ path: BOOKS_PATH, text: JSON.stringify(books, null, 2) + "\n" });
    }
    storeIndex(idx);
    return { message: `${isFirstSave ? "Add" : "Update"} recipe: ${r.title}`, files: out, deletes };
  });

  for (const f of newFiles) await gh.primeImage(f.path, f.blob);
  if (thumbBlob) await gh.primeImage(`${recipeDir(r.id)}/${r.thumbnail}`, thumbBlob);
  photos.forEach((p) => { p.isNew = false; });
  if (d) d.isNew = false;
  recipeCache.set(r.id, JSON.parse(recipeText));
}

async function deleteRecipe(r) {
  if (!confirm(`Delete "${r.title}"? This removes it from your repository.`)) return;
  const bz = busy("Deleting…");
  try {
    const paths = await gh.listDir(recipeDir(r.id));
    await gh.commit(async () => {
      const idx = await gh.readJson(INDEX_PATH, emptyIndex());
      idx.recipes = idx.recipes.filter((x) => x.id !== r.id);
      idx.updatedAt = new Date().toISOString();
      storeIndex(idx);
      return {
        message: `Delete recipe: ${r.title}`,
        files: [{ path: INDEX_PATH, text: JSON.stringify(idx, null, 2) + "\n" }],
        deletes: paths,
      };
    });
    recipeCache.delete(r.id);
    bz.close();
    toast("Deleted");
    location.hash = "#/";
  } catch (e) {
    bz.close();
    toast(`Delete failed: ${e.message}`, 6000);
  }
}

// ---------------------------------------------------------------- shopping list
/** Sheet to choose which of a recipe's ingredients go on the list. */
function pickForList(r) {
  const ings = (r.ingredients || []).filter((i) => i.item || i.text);
  if (!ings.length) { toast("This recipe has no ingredients."); return; }
  const sheet = document.createElement("div");
  sheet.className = "sheet-wrap";
  sheet.innerHTML = html`
    <div class="sheet" role="dialog" aria-modal="true" aria-label="Add to shopping list">
      <div class="sheet-head">
        <h2>Add to shopping list</h2>
        <button type="button" class="btn link small-link" data-act="toggle-all">Select none</button>
      </div>
      <ul class="pick-list">
        ${ings.map((i, n) => html`<li><label><input type="checkbox" data-n="${n}" checked> <span>${ingredientLabel(i)}</span></label></li>`)}
      </ul>
      <div class="sheet-actions">
        <button type="button" class="btn secondary" data-act="cancel">Cancel</button>
        <button type="button" class="btn primary" data-act="add">Add ${ings.length} items</button>
      </div>
    </div>`.value;
  document.body.appendChild(sheet);
  const boxes = [...sheet.querySelectorAll("input[type=checkbox]")];
  const addBtn = sheet.querySelector('[data-act="add"]');
  const allBtn = sheet.querySelector('[data-act="toggle-all"]');
  const refresh = () => {
    const n = boxes.filter((b) => b.checked).length;
    addBtn.textContent = n ? `Add ${n} item${n > 1 ? "s" : ""}` : "Add";
    addBtn.disabled = !n;
    allBtn.textContent = n === boxes.length ? "Select none" : "Select all";
  };
  boxes.forEach((b) => b.onchange = refresh);
  allBtn.onclick = () => { const all = boxes.every((b) => b.checked); boxes.forEach((b) => { b.checked = !all; }); refresh(); };
  const close = () => sheet.remove();
  sheet.onclick = (e) => { if (e.target === sheet) close(); };
  sheet.querySelector('[data-act="cancel"]').onclick = close;
  addBtn.onclick = () => {
    const chosen = boxes.filter((b) => b.checked).map((b) => ings[Number(b.dataset.n)]);
    shop.addEntries(chosen, r);
    close();
    toast(`Added ${chosen.length} item${chosen.length > 1 ? "s" : ""} to your list`);
  };
}

async function viewShopping() {
  setHeader("Shopping list");
  setActiveTab("list");
  if (!isConfigured()) { location.hash = "#/settings"; toast("Set up GitHub first."); return; }

  let status = "";
  const draw = () => {
    const rows = shop.rows();
    const open = rows.filter((x) => !x.done).length;
    render(view, html`
      <form class="add-item" id="add-item" autocomplete="off">
        <input id="new-item" placeholder="Add an item, e.g. 2 lemons" enterkeyhint="done">
        <button class="btn secondary" type="submit">Add</button>
      </form>
      ${rows.length ? html`
        <p class="muted small list-meta">${open} to buy${rows.length - open ? `, ${rows.length - open} checked` : ""}<span class="save-state">${status}</span></p>
        <ul class="shop">
          ${rows.map((x) => html`
            <li class="${x.done ? "done" : ""}">
              <button type="button" class="shop-row" data-key="${x.key}" aria-pressed="${x.done}">
                <span class="tick">${raw(x.done ? "&#10003;" : "")}</span>
                <span class="shop-text">
                  <span class="shop-main">${x.amount ? html`<b>${x.amount}${x.partial ? "+" : ""}</b> ` : ""}${x.item}</span>
                  ${x.recipes.length ? html`<span class="shop-src">${x.recipes.join(", ")}</span>` : ""}
                </span>
              </button>
              <button type="button" class="x" data-del="${x.key}" aria-label="Remove ${x.item}">&times;</button>
            </li>`)}
        </ul>
        <div class="row list-actions">
          ${rows.length - open ? html`<button type="button" class="btn secondary" id="clear-checked">Remove checked</button>` : ""}
          <button type="button" class="btn link danger" id="clear-all">Clear list</button>
        </div>` : html`
        <div class="empty">
          <p>Your shopping list is empty.</p>
          <p class="muted small">Open a recipe and tap "Add to shopping list", or add items above.</p>
        </div>`}`);

    view.querySelector("#add-item").onsubmit = (e) => {
      e.preventDefault();
      const input = view.querySelector("#new-item");
      const lines = input.value.split(/[\n,;]+/).map((t) => t.trim()).filter(Boolean);
      if (!lines.length) return;
      shop.addEntries(lines.map((t) => parseIngredientLine(t)));
      draw();
      view.querySelector("#new-item").focus();
    };
    view.querySelectorAll("[data-key]").forEach((b) => b.onclick = () => { shop.toggle(b.dataset.key); draw(); });
    view.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { shop.removeRow(b.dataset.del); draw(); });
    view.querySelector("#clear-checked")?.addEventListener("click", () => { shop.clearChecked(); draw(); });
    view.querySelector("#clear-all")?.addEventListener("click", () => {
      if (!confirm("Remove everything from the shopping list?")) return;
      shop.clearAll(); draw();
    });
  };

  const off = shop.onSaveState((state, err) => {
    if (!view.querySelector(".shop, .empty")) return off();
    status = state === "pending" ? " · saving…" : state === "error" ? " · not saved" : "";
    if (state === "error") toast(`Couldn't save the list: ${err.message}`, 5000);
    const el = view.querySelector(".save-state");
    if (el) el.textContent = status;
  });

  if (shop.localList()) draw();
  else render(view, raw(`<div class="empty"><div class="spinner"></div></div>`));
  try { await shop.loadList(); }
  catch (e) { toast(`Couldn't load the list: ${e.message}`); }
  if (location.hash === "#/list") draw();
}

// ---------------------------------------------------------------- weekly plan
const calError = (e) => toast(`Couldn't save the plan: ${e.message}`, 5000);

function openSheet(innerHtml) {
  const wrap = document.createElement("div");
  wrap.className = "sheet-wrap";
  wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${innerHtml}</div>`;
  document.body.appendChild(wrap);
  const close = () => wrap.remove();
  wrap.onclick = (e) => { if (e.target === wrap) close(); };
  return { el: wrap, close };
}

/** From a recipe: choose which week to cook it. */
function pickWeek(r) {
  const now = cal.weekStart();
  const weeks = Array.from({ length: 8 }, (_, i) => cal.addWeeks(now, i));
  const { el, close } = openSheet(html`
    <div class="sheet-head"><h2>Add to a week</h2></div>
    <ul class="pick-list weeks-pick">
      ${weeks.map((m, i) => {
        const key = cal.weekKey(m);
        const n = cal.recipesFor(key).length;
        return html`<li><button type="button" class="week-choice" data-key="${key}">
          <b>${i === 0 ? "This week" : i === 1 ? "Next week" : `Week ${cal.isoWeek(m).week}`}</b>
          <span class="muted small">${i > 1 ? "" : `Week ${cal.isoWeek(m).week} · `}${cal.weekRange(m)}${n ? ` · ${n} planned` : ""}</span>
        </button></li>`;
      })}
    </ul>
    <div class="sheet-actions"><button type="button" class="btn secondary" data-act="cancel">Cancel</button></div>`.value);
  el.querySelector('[data-act="cancel"]').onclick = close;
  el.querySelectorAll("[data-key]").forEach((b) => b.onclick = () => {
    cal.addToWeek(b.dataset.key, r.id, calError);
    close();
    const label = b.querySelector("b").textContent;
    toast(`Added to ${label.startsWith("Week") ? label : label.toLowerCase()}`);
  });
}

/** From a week: choose a recipe. */
function pickRecipe(onPick) {
  const recipes = (cachedIndex()?.recipes || []).slice().sort((a, b) => a.title.localeCompare(b.title));
  const { el, close } = openSheet(html`
    <div class="sheet-head"><h2>Add a recipe</h2></div>
    <input type="search" class="sheet-search" placeholder="Search recipes" autocomplete="off">
    <ul class="pick-list recipe-pick"></ul>
    <div class="sheet-actions"><button type="button" class="btn secondary" data-act="cancel">Cancel</button></div>`.value);
  const list = el.querySelector(".recipe-pick");
  const search = el.querySelector(".sheet-search");
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const hits = recipes.filter((r) => !q || r.title.toLowerCase().includes(q) || r.ingredients.some((i) => i.includes(q)) || r.tags.some((t) => t.includes(q)));
    render(list, html`${hits.length ? hits.map((r) => html`
      <li><button type="button" class="recipe-choice" data-id="${r.id}">
        <div class="thumb small" data-img="${r.thumbnail}">${ratingBadge(r.rating)}</div>
        <span>${r.title}</span>
      </button></li>`) : html`<li class="muted small pad">No recipes found.</li>`}`);
    loadThumbs(list);
    list.querySelectorAll("[data-id]").forEach((b) => b.onclick = () => { close(); onPick(b.dataset.id); });
  };
  search.oninput = draw;
  el.querySelector('[data-act="cancel"]').onclick = close;
  draw();
}

const ordinal = (n) => {
  const t = n % 100, o = n % 10;
  return n + (t >= 11 && t <= 13 ? "th" : o === 1 ? "st" : o === 2 ? "nd" : o === 3 ? "rd" : "th");
};

/** "Last made Dec 14 – 20 · Made 3 times" for the recipe page, or "". */
function madeSummary(recipeId) {
  const thisKey = cal.weekKey(cal.weekStart());
  const { count, weeks } = cal.cookHistory(recipeId, thisKey);
  if (!count) return "";
  const last = weeks[weeks.length - 1];
  const parts = [];
  if (!(count === 1 && last === thisKey)) parts.push(`Last made ${cal.weekLabel(last)}`);
  if (count > 1) parts.push(`Made ${count} times`);
  return parts.join(" · ");
}

/** "Last made Nov 23 – 29 · 4th time" for a recipe on a week card, or "". */
function madeOnWeek(recipeId, key) {
  const { count, weeks } = cal.cookHistory(recipeId, key);
  const before = weeks.filter((k) => k < key);
  const parts = [];
  if (before.length) parts.push(`Last made ${cal.weekLabel(before[before.length - 1])}`);
  if (count > 1) parts.push(`${ordinal(count)} time`);
  return parts.join(" · ");
}

let weekRangeState = { before: 2, after: 8 };

async function viewWeek() {
  setHeader("Weekly plan");
  setActiveTab("week");
  if (!isConfigured()) { location.hash = "#/settings"; toast("Set up GitHub first."); return; }

  const byId = () => new Map((cachedIndex()?.recipes || []).map((r) => [r.id, r]));
  let firstDraw = true;
  const draw = () => {
    const index = byId();
    const now = cal.weekStart();
    const thisKey = cal.weekKey(now);
    const weeks = [];
    for (let i = -weekRangeState.before; i <= weekRangeState.after; i++) weeks.push(cal.addWeeks(now, i));
    render(view, html`
      <button type="button" class="btn link more-weeks" id="earlier">Show earlier weeks</button>
      ${weeks.map((m) => {
        const key = cal.weekKey(m);
        const items = cal.recipesFor(key);
        const { week } = cal.isoWeek(m);
        return html`
          <section class="week ${key === thisKey ? "current" : ""} ${m < now ? "past" : ""}" id="w-${key}">
            <header class="week-head">
              <span class="week-num">Week ${week}</span>
              <span class="week-dates">${cal.weekRange(m)}</span>
              ${key === thisKey ? html`<span class="badge">This week</span>` : ""}
            </header>
            <ul class="week-list">
              ${items.map((it, i) => {
                const r = index.get(it.recipeId);
                return html`<li>
                  <a class="row-item" href="#/recipe/${encodeURIComponent(it.recipeId)}">
                    <div class="thumb small" data-img="${r?.thumbnail || ""}"></div>
                    <div class="row-body"><div class="card-title">${r?.title || "Deleted recipe"}</div>${(() => { const m = madeOnWeek(it.recipeId, key); return m ? html`<div class="made muted small">${m}</div>` : ""; })()}</div>
                  </a>
                  <div class="week-item-actions">
                    ${i > 0 ? html`<button type="button" class="mini" data-up="${key}:${i}" aria-label="Move up">&#8593;</button>` : ""}
                    <button type="button" class="mini" data-rm="${key}:${i}" aria-label="Remove from week">&times;</button>
                  </div>
                </li>`;
              })}
            </ul>
            <div class="week-actions">
              <button type="button" class="btn link small-link" data-add="${key}">+ Add recipe</button>
              ${items.length ? html`<button type="button" class="btn link small-link" data-shop="${key}">Add week to shopping list</button>` : ""}
            </div>
          </section>`;
      })}
      <button type="button" class="btn link more-weeks" id="later">Show more weeks</button>`);

    loadThumbs(view);
    view.querySelector("#earlier").onclick = () => { weekRangeState.before += 4; draw(); };
    view.querySelector("#later").onclick = () => { weekRangeState.after += 8; draw(); };
    view.querySelectorAll("[data-add]").forEach((b) => b.onclick = () => pickRecipe((id) => {
      cal.addToWeek(b.dataset.add, id, calError);
      draw();
    }));
    view.querySelectorAll("[data-rm]").forEach((b) => b.onclick = () => {
      const [key, i] = b.dataset.rm.split(":");
      cal.removeFromWeek(key, Number(i), calError);
      draw();
    });
    view.querySelectorAll("[data-up]").forEach((b) => b.onclick = () => {
      const [key, i] = b.dataset.up.split(":");
      cal.move(key, Number(i), -1, calError);
      draw();
    });
    view.querySelectorAll("[data-shop]").forEach((b) => b.onclick = async () => {
      const bz = busy("Adding ingredients…");
      let n = 0;
      try {
        for (const it of cal.recipesFor(b.dataset.shop)) {
          const r = await getRecipe(it.recipeId);
          if (!r) continue;
          const ings = (r.ingredients || []).filter((i) => i.item || i.text);
          shop.addEntries(ings, r);
          n += ings.length;
        }
        bz.close();
        toast(`Added ${n} ingredient${n === 1 ? "" : "s"} to your shopping list`);
      } catch (e) {
        bz.close();
        toast(`Couldn't add: ${e.message}`, 5000);
      }
    });
    if (firstDraw) {
      firstDraw = false;
      view.querySelector(`#w-${thisKey}`)?.scrollIntoView({ block: "start" });
      window.scrollBy(0, -70);
    }
  };

  if (cal.localPlan()) draw();
  else render(view, raw(`<div class="empty"><div class="spinner"></div></div>`));
  try {
    await Promise.all([cal.loadPlan(), cachedIndex() ? Promise.resolve() : fetchIndex()]);
  } catch (e) { toast(`Couldn't load the plan: ${e.message}`); }
  if (location.hash === "#/week") { firstDraw = firstDraw || !view.querySelector(".week"); draw(); }
}

// ---------------------------------------------------------------- recipe view
async function viewRecipe(id) {
  setHeader("Recipe", { back: true });
  setActiveTab("recipes");
  render(view, raw(`<div class="empty"><div class="spinner"></div></div>`));
  const r = await getRecipe(id);
  if (!r) { render(view, html`<div class="empty"><p>Recipe not found.</p><a class="btn" href="#/">All recipes</a></div>`); return; }
  setHeader(r.title, { back: true });

  const groups = (items) => {
    const out = [];
    for (const it of items) {
      const last = out[out.length - 1];
      if (!last || last.group !== (it.group || "")) out.push({ group: it.group || "", items: [it] });
      else last.items.push(it);
    }
    return out;
  };
  const auto = r.tags?.auto || {};
  const tags = [...(auto.cuisine || []), ...(auto.dishType || []), ...(auto.primaryIngredients || []), ...(r.tags?.manual || [])];
  const b = r.source?.book;
  const times = [["Prep", r.prepTime], ["Cook", r.cookTime], ["Total", r.totalTime]].filter(([, t]) => t);
  let stepNo = 0;

  render(view, html`
    <article class="recipe">
      ${r.photos?.length || r.dishPhoto ? html`<div class="gallery">${[r.dishPhoto, ...(r.photos || [])].filter(Boolean).map((p) => html`<div class="gallery-item" data-img="${recipeDir(r.id)}/${p}"></div>`)}</div>` : ""}
      <h2 class="recipe-title">${r.title}</h2>
      <div id="rating">${starsHtml(r.rating, { interactive: true, size: "big" })}</div>
      <p class="made muted small" id="made">${madeSummary(r.id)}</p>
      ${r.description ? html`<p class="muted">${r.description}</p>` : ""}
      ${tags.length ? html`<div class="chips">${tags.map((t) => html`<a class="chip ${(r.tags?.manual || []).includes(t) ? "mine" : ""}" href="#/" data-tag-search="${t}">${t}</a>`)}</div>` : ""}
      <div class="facts">
        ${r.servings ? html`<span><b>Serves</b> ${r.servings}</span>` : ""}
        ${r.yield ? html`<span><b>Makes</b> ${r.yield}</span>` : ""}
        ${times.map(([k, t]) => html`<span><b>${k}</b> ${t}</span>`)}
      </div>
      ${b || r.source?.page ? html`
        <div class="book small">
          ${b?.coverUrl ? html`<img src="${b.coverUrl}" alt="" referrerpolicy="no-referrer" data-cover>` : ""}
          <div>
            <div class="book-title">${b?.title || "Cookbook"}</div>
            <div class="muted small">${(b?.authors || []).join(", ")}${r.source.page ? ` · page ${r.source.page}` : ""}</div>
          </div>
        </div>` : ""}
      ${/^https?:/.test(r.source?.url || "") ? html`<p class="small no-print"><a href="${r.source.url}" target="_blank" rel="noopener noreferrer">Original recipe on ${hostOf(r.source.url)} &#8599;</a></p>` : ""}

      <h3>Ingredients</h3>
      ${groups(r.ingredients || []).map((g) => html`
        ${g.group ? html`<h4>${g.group}</h4>` : ""}
        <ul class="ing-list">${g.items.map((i) => html`<li>${ingredientLabel(i)}</li>`)}</ul>`)}

      <h3>Instructions</h3>
      ${groups(r.instructions || []).map((g) => html`
        ${g.group ? html`<h4>${g.group}</h4>` : ""}
        <ol class="step-list" start="${stepNo + 1}">${g.items.map((s) => { stepNo++; return html`<li>${s.text}</li>`; })}</ol>`)}

      ${r.notes ? html`<h3>Notes</h3><p class="pre">${r.notes}</p>` : ""}

      ${/^https?:/.test(r.source?.url || "") ? html`<p class="print-only small">Source: ${r.source.url}</p>` : ""}

      <button type="button" class="btn primary" id="to-list">Add to shopping list</button>
      <button type="button" class="btn secondary" id="to-week">Add to a week</button>
      <button type="button" class="btn secondary" id="print">Print recipe</button>
      <a class="btn secondary" href="#/edit/${encodeURIComponent(r.id)}">Edit recipe</a>
    </article>`);
  view.querySelector("#to-list").onclick = () => pickForList(r);
  view.querySelector("#to-week").onclick = () => pickWeek(r);
  cal.loadPlan().then(() => {
    const el = view.querySelector("#made");
    if (el) el.textContent = madeSummary(r.id);
  }).catch(() => {});
  if (isIOS) preloadPdf().catch(() => {});
  view.querySelector("#print").onclick = async () => {
    try { await printRecipe(r); }
    catch (e) { toast(`Couldn't open the print sheet: ${e.message || e}`, 5000); }
  };
  loadThumbs(view);
  view.querySelectorAll("[data-tag-search]").forEach((a) => a.onclick = () => {
    sessionStorage.setItem("recipe-search", a.dataset.tagSearch);
  });
  view.querySelectorAll("#rating [data-star]").forEach((b) => b.onclick = async () => {
    const n = Number(b.dataset.star);
    const prev = r.rating;
    r.rating = r.rating === n ? null : n;
    const holder = view.querySelector("#rating");
    holder.innerHTML = starsHtml(r.rating, { interactive: true, size: "big" }).value;
    try {
      await saveRecipeData(r);
      toast(r.rating ? `Rated ${r.rating} out of ${MAX_STARS}` : "Rating cleared");
      viewRecipe(id);
    } catch (e) {
      r.rating = prev;
      toast(`Couldn't save rating: ${e.message}`, 5000);
      viewRecipe(id);
    }
  });
  view.querySelectorAll(".gallery-item").forEach((el) => el.onclick = async () => {
    const url = await gh.imageUrl(el.dataset.img);
    const ov = document.createElement("div");
    ov.className = "lightbox";
    ov.innerHTML = `<img alt="">`;
    ov.querySelector("img").src = url;
    ov.onclick = () => ov.remove();
    document.body.appendChild(ov);
  });
}

async function viewEdit(id) {
  setHeader("Edit recipe", { back: true });
  setActiveTab("recipes");
  const r = await getRecipe(id, { fresh: true });
  if (!r) { location.hash = "#/"; return; }
  const copy = structuredClone(r);
  if (!copy.instructions.length) copy.instructions.push({ group: "", text: "" });
  renderEditor(copy, (copy.photos || []).map((name) => ({ name })), { isNew: false, dish: { entry: copy.dishPhoto ? { name: copy.dishPhoto } : null } });
}

// ---------------------------------------------------------------- settings
function viewSettings() {
  setHeader("Settings");
  setActiveTab("settings");
  const s = loadSettings();
  render(view, html`
    <form id="settings" class="stack" autocomplete="off">
      <section class="panel">
        <h2>GitHub</h2>
        <p class="muted small">Recipes are saved as files in this repository. Use a fine-grained token limited to this one repository with <b>Contents: Read and write</b>.
          <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Create a token</a></p>
        <label class="field"><span>Token</span><input name="githubToken" type="password" value="${s.githubToken}" placeholder="github_pat_…" autocapitalize="off" spellcheck="false"></label>
        <div class="grid-2">
          <label class="field"><span>Owner</span><input name="owner" value="${s.owner}" autocapitalize="off" spellcheck="false"></label>
          <label class="field"><span>Repository</span><input name="repo" value="${s.repo}" autocapitalize="off" spellcheck="false"></label>
        </div>
        <label class="field"><span>Branch</span><input name="branch" value="${s.branch}" autocapitalize="off" spellcheck="false"></label>
        <button type="button" class="btn secondary" id="test-gh">Test GitHub</button>
      </section>

      <section class="panel">
        <h2>Claude</h2>
        <p class="muted small">Used to read recipe photos. Get a key from the
          <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener">Claude Console</a>. Usage is billed to that account.</p>
        <label class="field"><span>API key</span><input name="anthropicKey" type="password" value="${s.anthropicKey}" placeholder="sk-ant-…" autocapitalize="off" spellcheck="false"></label>
        <label class="field"><span>Model</span>
          <select name="model">
            ${MODELS.map((m) => html`<option value="${m.id}" ${m.id === s.model ? "selected" : ""}>${m.label}</option>`)}
            ${MODELS.some((m) => m.id === s.model) ? "" : html`<option value="${s.model}" selected>${s.model}</option>`}
          </select>
        </label>
      </section>

      <p class="muted small">Keys are stored only on this device and are never saved to the repository.</p>
      <button class="btn primary big" type="submit">Save settings</button>
      <button type="button" class="btn link danger" id="forget">Remove keys from this device</button>

      <section class="panel" id="theme-panel"></section>

      <section class="panel">
        <h2>About</h2>
        <p class="version-line"><b>Version ${APP_VERSION}</b> <span class="muted small">(${APP_DATE})</span></p>
        <p class="muted small" id="update-status">Checking for updates…</p>
        <button type="button" class="btn secondary" id="update-now">Reload latest version</button>
      </section>
    </form>`);

  const drawThemes = () => {
    const cur = loadTheme();
    const panel = view.querySelector("#theme-panel");
    render(panel, html`
      <h2>Colour theme</h2>
      <div class="themes" role="radiogroup" aria-label="Colour theme">
        ${THEMES.map((t) => html`<button type="button" class="theme-opt ${t.id === cur.theme ? "on" : ""}" data-theme-id="${t.id}" role="radio" aria-checked="${t.id === cur.theme}">
          <span class="theme-swatch">${t.colors.map((c) => raw(`<i style="background:${c}"></i>`))}</span>${t.name}</button>`)}
      </div>
      <label class="field"><span>Light or dark</span>
        <select id="theme-mode">${MODES.map((m) => html`<option value="${m.id}" ${m.id === cur.mode ? "selected" : ""}>${m.name}</option>`)}</select>
      </label>`);
    panel.querySelectorAll("[data-theme-id]").forEach((b) => b.onclick = () => { saveTheme({ theme: b.dataset.themeId }); drawThemes(); });
    panel.querySelector("#theme-mode").onchange = (e) => { saveTheme({ mode: e.target.value }); };
  };
  drawThemes();

  const f = view.querySelector("#settings");
  const read = () => {
    const out = {};
    for (const k of ["githubToken", "owner", "repo", "branch", "anthropicKey", "model"]) out[k] = f.elements[k].value.trim();
    out.branch ||= "main";
    out.model ||= DEFAULT_MODEL;
    return out;
  };
  f.onsubmit = (e) => {
    e.preventDefault();
    saveSettings({ ...loadSettings(), ...read() });
    indexCache = null; booksCache = null; recipeCache.clear();
    localStorage.removeItem(INDEX_CACHE);
    toast("Settings saved");
    location.hash = "#/";
  };
  view.querySelector("#test-gh").onclick = async () => {
    saveSettings({ ...loadSettings(), ...read() });
    const bz = busy("Checking GitHub…");
    try {
      const info = await gh.checkAccess();
      bz.close();
      toast(info.canPush ? `Connected to ${info.fullName}` : `Connected to ${info.fullName}, but the token can't write to it`, 4000);
    } catch (e) {
      bz.close();
      toast(`GitHub: ${e.message}`, 5000);
    }
  };
  // Save the model as soon as it's picked, so it can't be lost by leaving.
  f.elements.model.onchange = () => {
    saveSettings({ ...loadSettings(), model: f.elements.model.value });
    toast(`Model set to ${f.elements.model.selectedOptions[0].textContent.split(" · ")[0]}`);
  };
  checkForUpdate(view.querySelector("#update-status"));
  view.querySelector("#update-now").onclick = forceUpdate;
  view.querySelector("#forget").onclick = () => {
    if (!confirm("Remove the GitHub token and Claude key from this device?")) return;
    saveSettings({ ...loadSettings(), githubToken: "", anthropicKey: "" });
    viewSettings();
    toast("Keys removed");
  };
}

// ---------------------------------------------------------------- updates
async function latestVersion() {
  const res = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

async function checkForUpdate(el) {
  try {
    const latest = await latestVersion();
    if (!el.isConnected) return;
    el.textContent = latest.version > APP_VERSION
      ? `Version ${latest.version} is available. Tap below to load it.`
      : "You're on the latest version.";
    el.classList.toggle("update-available", latest.version > APP_VERSION);
  } catch {
    if (el.isConnected) el.textContent = "Couldn't check for updates (offline?).";
  }
}

/** Drop every cached app file and reload from the network. */
async function forceUpdate() {
  const bz = busy("Loading the latest version…");
  try {
    if ("serviceWorker" in navigator) {
      for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
    }
    if ("caches" in self) {
      for (const key of await caches.keys()) if (key.startsWith("recipe-shell-")) await caches.delete(key);
    }
  } catch {}
  bz.close();
  location.replace(`${location.pathname}?v=${Date.now()}#/settings`);
}

// ---------------------------------------------------------------- start
if ("serviceWorker" in navigator) {
  window.addEventListener("load", async () => {
    try {
      const reg = await navigator.serviceWorker.register("sw.js", { updateViaCache: "none" });
      // Home screen apps on iPhone resume rather than reload, so check for an
      // update whenever the app comes back to the foreground.
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    } catch {}
  });
  // Save pending shopping list changes when the app goes to the background.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { shop.flush(); cal.flush(); } });

// When a new version takes over, reload once so its files are used.
  let reloaded = false;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloaded || (draft && (draft.photos.length || draft.dish))) return;
    reloaded = true;
    location.reload();
  });
}
applyTheme();
route();
