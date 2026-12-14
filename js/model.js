// Data model for everything the app stores in the repository.
// See docs/data-model.md for the full description.
//
// data/
//   index.json                 summary of every recipe (list, search, filters)
//   books.json                 recipe books seen so far, keyed by ISBN
//   recipes/<id>/recipe.json   one recipe
//   recipes/<id>/photo-1.jpg   recipe page photos (one or more)
//   recipes/<id>/dish-*.jpg    optional photo of the finished dish
//   recipes/<id>/thumb.jpg     small square thumbnail
//   shopping-list.json         (step 3) shopping list
//   calendar.json              (step 4) weekly plan

import { pluralUnit, pluralItem } from "./units.js";

export const SCHEMA_VERSION = 1;
export const DATA_DIR = "data";
export const INDEX_PATH = `${DATA_DIR}/index.json`;
export const BOOKS_PATH = `${DATA_DIR}/books.json`;
export const SHOPPING_PATH = `${DATA_DIR}/shopping-list.json`;
export const CALENDAR_PATH = `${DATA_DIR}/calendar.json`;

export const recipeDir = (id) => `${DATA_DIR}/recipes/${id}`;
export const recipePath = (id) => `${recipeDir(id)}/recipe.json`;

// Units are normalized so that later the shopping list can add up amounts.
export const UNITS = [
  "", "tsp", "tbsp", "cup", "fl oz", "pint", "quart", "gallon", "ml", "l",
  "oz", "lb", "g", "kg",
  "pinch", "dash", "clove", "slice", "piece", "can", "jar", "package", "bunch",
  "sprig", "stalk", "head", "stick", "handful", "to taste",
];

export function slugify(s) {
  return (s || "recipe")
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "recipe";
}

export function newRecipeId(title) {
  const rand = Math.random().toString(36).slice(2, 6);
  return `${slugify(title)}-${rand}`;
}

/** An empty recipe with every field later steps rely on. */
export function emptyRecipe() {
  const now = new Date().toISOString();
  return {
    schemaVersion: SCHEMA_VERSION,
    id: "",
    title: "",
    description: "",
    servings: null,          // number, e.g. 4
    yield: "",               // free text, e.g. "2 loaves"
    prepTime: "",            // free text, e.g. "15 min"
    cookTime: "",
    totalTime: "",
    ingredients: [],         // see emptyIngredient()
    instructions: [],        // [{ group, text }]
    tags: {
      auto: { cuisine: [], dishType: [], primaryIngredients: [] }, // set by AI (step 2 adds editing)
      manual: [],                                                  // your own tags (step 2)
    },
    rating: null,            // 1-10 stars
    source: {
      book: null,            // { isbn, title, authors[], publisher, year, coverUrl }
      page: null,            // number or string like "112-113"
      url: "",
      notes: "",
    },
    photos: [],              // recipe pages: ["photo-1.jpg", ...] relative to the recipe folder
    dishPhoto: "",           // optional picture of the finished dish, "dish-<stamp>.jpg"
    thumbnail: "",           // "thumb-<stamp>.jpg"
    thumbnailFrom: "",       // which photo the thumbnail was made from (dish photo, else first page)
    notes: "",
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * One ingredient line. `quantity`, `unit` and `item` are structured so the
 * shopping list can combine "1 cup flour" and "2 cups flour" into "3 cups".
 */
export function emptyIngredient() {
  return {
    group: "",          // section heading, e.g. "For the sauce"
    quantity: null,     // number (fractions converted, e.g. 1.5)
    quantityMax: null,  // upper end of a range, e.g. 3 for "2-3"
    unit: "",           // one of UNITS, "" for countable items ("2 eggs")
    item: "",           // core ingredient, lowercase singular: "onion", "chicken thigh"
    descriptor: "",     // "large, yellow", "boneless skinless"
    preparation: "",    // "finely chopped"
    optional: false,
    text: "",           // the line as printed
  };
}

/** Summary row kept in data/index.json for each recipe. */
export function toIndexEntry(r) {
  const t = r.tags || {};
  const auto = t.auto || {};
  return {
    id: r.id,
    title: r.title,
    thumbnail: r.thumbnail ? `${recipeDir(r.id)}/${r.thumbnail}` : "",
    cuisine: auto.cuisine || [],
    dishType: auto.dishType || [],
    primaryIngredients: auto.primaryIngredients || [],
    tags: t.manual || [],
    ingredients: [...new Set((r.ingredients || []).map((i) => (i.item || "").toLowerCase()).filter(Boolean))],
    rating: r.rating ?? null,
    book: r.source?.book ? { isbn: r.source.book.isbn, title: r.source.book.title } : null,
    page: r.source?.page ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

export function emptyIndex() {
  return { schemaVersion: SCHEMA_VERSION, ratingScale: 10, updatedAt: new Date().toISOString(), recipes: [] };
}

/** Format a quantity like 1.5 as "1 1/2" for display. */
export function formatQuantity(q, qMax) {
  if (q == null || q === "") return "";
  const one = (n) => {
    const whole = Math.floor(n + 1e-9);
    const frac = n - whole;
    const fracs = [[1 / 8, "1/8"], [1 / 4, "1/4"], [1 / 3, "1/3"], [3 / 8, "3/8"], [1 / 2, "1/2"], [5 / 8, "5/8"], [2 / 3, "2/3"], [3 / 4, "3/4"], [7 / 8, "7/8"]];
    if (frac < 0.02) return String(whole);
    const hit = fracs.find(([v]) => Math.abs(v - frac) < 0.02);
    if (!hit) return String(Math.round(n * 100) / 100);
    return whole ? `${whole} ${hit[1]}` : hit[1];
  };
  return qMax != null && qMax !== q ? `${one(q)}-${one(qMax)}` : one(q);
}

/** Parse "1 1/2", "1.5", "½", "2-3" into { quantity, quantityMax }. */
export function parseQuantity(s) {
  if (s == null) return { quantity: null, quantityMax: null };
  const str = String(s).trim()
    .replace(/½/g, " 1/2").replace(/¼/g, " 1/4").replace(/¾/g, " 3/4")
    .replace(/⅓/g, " 1/3").replace(/⅔/g, " 2/3").replace(/⅛/g, " 1/8").trim();
  if (!str) return { quantity: null, quantityMax: null };
  const num = (p) => {
    p = p.trim();
    const parts = p.split(/\s+/);
    let total = 0;
    for (const part of parts) {
      if (part.includes("/")) {
        const [a, b] = part.split("/").map(Number);
        if (!b) return NaN;
        total += a / b;
      } else total += Number(part);
    }
    return total;
  };
  const [lo, hi] = str.split(/\s*(?:-|–|to)\s*/);
  const q = num(lo);
  const qm = hi != null ? num(hi) : null;
  return {
    quantity: Number.isFinite(q) ? q : null,
    quantityMax: qm != null && Number.isFinite(qm) ? qm : null,
  };
}

export function ingredientLabel(i) {
  const qty = formatQuantity(i.quantity, i.quantityMax);
  const n = i.quantityMax ?? i.quantity;
  const unit = i.unit && i.unit !== "to taste" ? pluralUnit(i.unit, n) : "";
  const name = [i.descriptor, pluralItem(i.item, n, i.unit && i.unit !== "to taste" ? i.unit : "")].filter(Boolean).join(" ");
  let s = [qty, unit, name].filter(Boolean).join(" ");
  if (i.preparation) s += `, ${i.preparation}`;
  if (i.unit === "to taste") s += ", to taste";
  if (i.optional) s += " (optional)";
  return s || i.text || "";
}
