// Unit conversion so the shopping list can add "1 cup" and "4 tbsp" together.
import { formatQuantity } from "./model.js";

// Base units: teaspoons for volume, grams for weight.
const VOLUME = { tsp: 1, tbsp: 3, "fl oz": 6, cup: 48, pint: 96, quart: 192, gallon: 768, ml: 0.202884, l: 202.884 };
const WEIGHT = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 };
const METRIC = new Set(["ml", "l", "g", "kg"]);

export function unitFamily(unit) {
  if (unit in VOLUME) return "volume";
  if (unit in WEIGHT) return "weight";
  return `unit:${unit || ""}`;
}

/** Key that decides which shopping entries are combined into one row. */
export function combineKey(entry) {
  return `${(entry.item || entry.text || "").toLowerCase().trim()}|${unitFamily(entry.unit)}`;
}

function bestVolume(tsp, metric) {
  if (metric) {
    const ml = tsp / VOLUME.ml;
    return ml >= 1000 ? [ml / 1000, "l"] : [Math.round(ml), "ml"];
  }
  if (tsp >= 12) return [tsp / 48, "cup"];
  if (tsp >= 3) return [tsp / 3, "tbsp"];
  return [tsp, "tsp"];
}

function bestWeight(g, metric) {
  if (metric) return g >= 1000 ? [g / 1000, "kg"] : [Math.round(g), "g"];
  const oz = g / WEIGHT.oz;
  return oz >= 16 ? [oz / 16, "lb"] : [oz, "oz"];
}

const PLURAL = { pinch: "pinches", dash: "dashes", bunch: "bunches" };
const COUNTABLE = new Set(["cup", "pint", "quart", "gallon", "clove", "slice", "piece", "can", "jar", "package", "sprig", "stalk", "head", "stick", "handful"]);
export function pluralUnit(unit, quantity) {
  if (!(quantity > 1)) return unit;
  if (PLURAL[unit]) return PLURAL[unit];
  return COUNTABLE.has(unit) ? `${unit}s` : unit;
}

/** Round to a sensible shopping amount (quarters for small numbers). */
function tidy(n) {
  if (n >= 10) return Math.round(n);
  return Math.round(n * 4) / 4 || Math.round(n * 100) / 100;
}

/**
 * Combine entries that share a combineKey into one amount.
 * Returns { quantity, unit, label, partial } where `partial` means some
 * entries had no amount (e.g. "salt to taste").
 */
export function combineAmounts(entries) {
  const withQty = entries.filter((e) => e.quantity != null);
  const partial = withQty.length < entries.length;
  if (!withQty.length) return { quantity: null, unit: entries[0]?.unit === "to taste" ? "" : entries[0]?.unit || "", partial, label: "" };

  const amount = (e) => (e.quantityMax != null ? e.quantityMax : e.quantity);
  const units = new Set(withQty.map((e) => e.unit));
  let quantity, unit;
  if (units.size === 1) {
    unit = withQty[0].unit;
    quantity = withQty.reduce((s, e) => s + amount(e), 0);
  } else {
    const fam = unitFamily(withQty[0].unit);
    const metric = METRIC.has(withQty[0].unit);
    if (fam === "volume") [quantity, unit] = bestVolume(withQty.reduce((s, e) => s + amount(e) * VOLUME[e.unit], 0), metric);
    else if (fam === "weight") [quantity, unit] = bestWeight(withQty.reduce((s, e) => s + amount(e) * WEIGHT[e.unit], 0), metric);
    else { unit = withQty[0].unit; quantity = withQty.reduce((s, e) => s + amount(e), 0); }
  }
  quantity = tidy(quantity);
  const label = [formatQuantity(quantity), pluralUnit(unit, quantity)].filter(Boolean).join(" ");
  return { quantity, unit, label, partial };
}

/** "egg" -> "eggs" for counted items ("2 eggs"). */
export function pluralItem(item, quantity, unit) {
  if (unit || !(quantity > 1) || !item) return item;
  const words = item.split(" ");
  let w = words.pop();
  if (/(s|x|z|ch|sh)$/.test(w)) w += "es";
  else if (/[^aeiou]y$/.test(w)) w = `${w.slice(0, -1)}ies`;
  else if (/(tomato|potato)$/.test(w)) w += "es";
  else if (/leaf$/.test(w)) w = w.replace(/leaf$/, "leaves");
  else w += "s";
  return [...words, w].join(" ");
}
