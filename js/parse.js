// Free, rule-based recipe parser for text pasted from iPhone Live Text (or
// anywhere else). No AI: it uses headings, numbering and quantities to split
// the text into a title, ingredients and steps.
import { emptyIngredient, parseQuantity } from "./model.js";

const UNIT_WORDS = [
  [/^(?:[Tt]ablespoons?|[Tt]bsps?\.?|TBSP|[Tt]bs\.?|[Tt]bl\.?|T)$/, "tbsp"],
  [/^(?:[Tt]easpoons?|[Tt]sps?\.?|TSP|t)$/, "tsp"],
  [/^(?:cups?|c\.?)$/i, "cup"],
  [/^(?:fluid ounces?|fl\.? ?oz\.?)$/i, "fl oz"],
  [/^(?:ounces?|oz\.?)$/i, "oz"],
  [/^(?:pounds?|lbs?\.?)$/i, "lb"],
  [/^(?:grams?|g|gr)$/i, "g"],
  [/^(?:kilograms?|kgs?)$/i, "kg"],
  [/^(?:millilit(?:er|re)s?|ml|mls)$/i, "ml"],
  [/^(?:lit(?:er|re)s?|l)$/i, "l"],
  [/^(?:pints?|pts?\.?)$/i, "pint"],
  [/^(?:quarts?|qts?\.?)$/i, "quart"],
  [/^(?:gallons?|gals?\.?)$/i, "gallon"],
  [/^(?:pinch(?:es)?)$/i, "pinch"],
  [/^(?:dash(?:es)?)$/i, "dash"],
  [/^(?:cloves?)$/i, "clove"],
  [/^(?:slices?)$/i, "slice"],
  [/^(?:pieces?)$/i, "piece"],
  [/^(?:cans?|tins?)$/i, "can"],
  [/^(?:jars?)$/i, "jar"],
  [/^(?:packages?|pkgs?\.?|packets?)$/i, "package"],
  [/^(?:bunch(?:es)?)$/i, "bunch"],
  [/^(?:sprigs?)$/i, "sprig"],
  [/^(?:stalks?|ribs?)$/i, "stalk"],
  [/^(?:heads?)$/i, "head"],
  [/^(?:sticks?)$/i, "stick"],
  [/^(?:handfuls?)$/i, "handful"],
];

const DESCRIPTORS = new Set([
  "large", "small", "medium", "extra-large", "jumbo", "fresh", "dried", "frozen", "boneless", "skinless",
  "lean", "ripe", "whole", "unsalted", "salted", "low-sodium", "packed", "heaping", "level", "cold",
  "warm", "hot", "softened", "organic", "raw", "cooked", "canned", "light", "dark",
]);

// Words left alone when making an ingredient singular.
const NO_SINGULAR = new Set(["molasses", "hummus", "couscous", "asparagus", "swiss", "grits", "brussels", "lemongrass", "bass", "citrus", "watercress", "series"]);

const SECTION = {
  ingredients: /^(?:ingredients?|you(?:'ll| will) need|what you need)\s*:?$/i,
  steps: /^(?:instructions?|directions?|method|preparation|steps?|how to make(?: it)?)\s*:?$/i,
  notes: /^(?:notes?|tips?|cook'?s notes?|variations?)\s*:?$/i,
};

const FRACTION_CHARS = "½¼¾⅓⅔⅛⅜⅝⅞";
const QTY_RE = new RegExp(
  `^((?:\\d+\\s+)?\\d+\\/\\d+|\\d+\\s*[${FRACTION_CHARS}]|[${FRACTION_CHARS}]|\\d+(?:\\.\\d+)?)` +
  `(?:\\s*(?:-|–|to)\\s*((?:\\d+\\s+)?\\d+\\/\\d+|\\d+\\s*[${FRACTION_CHARS}]|[${FRACTION_CHARS}]|\\d+(?:\\.\\d+)?))?\\s*`,
);
const STEP_NUM_RE = /^(?:step\s*)?(\d{1,2})\s*[.):-]?\s+(?=\S)/i;

function singular(word) {
  const w = word.toLowerCase();
  if (NO_SINGULAR.has(w) || w.length <= 3 || w.endsWith("ss") || w.endsWith("us")) return w;
  if (w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (/(?:oes|ches|shes|xes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s")) return w.slice(0, -1);
  return w;
}

function looksLikeIngredient(line) {
  if (line.length > 90) return false;
  if (QTY_RE.test(line)) return true;
  if (/^[•·*\-–]\s*/.test(line)) return true;
  return /\b(?:to taste|for serving|for garnish|optional)\b/i.test(line) && line.length < 60;
}

/** Parse one ingredient line into the structured shape. */
export function parseIngredientLine(line, group = "") {
  const ing = { ...emptyIngredient(), group, text: line };
  let rest = line.replace(/^[•·*\-–]\s*/, "").trim();

  if (/\boptional\b/i.test(rest)) {
    ing.optional = true;
    rest = rest.replace(/\s*[,(]?\s*optional\s*\)?/i, "").trim();
  }
  if (/\bto taste\b/i.test(rest)) {
    ing.unit = "to taste";
    rest = rest.replace(/\s*,?\s*to taste/i, "").trim();
  }

  const q = rest.match(QTY_RE);
  if (q) {
    const range = q[2] ? `${q[1]}-${q[2]}` : q[1];
    Object.assign(ing, parseQuantity(range));
    rest = rest.slice(q[0].length);
  }

  // "(15 oz)" right after the quantity describes the package size.
  const paren = rest.match(/^\(([^)]*)\)\s*/);
  if (paren) { ing.descriptor = paren[1]; rest = rest.slice(paren[0].length); }

  const firstWord = rest.split(/\s+/)[0] || "";
  const unit = UNIT_WORDS.find(([re]) => re.test(firstWord.replace(/[,.]$/, "")));
  if (unit && rest.split(/\s+/).length > 1 && ing.unit !== "to taste") {
    ing.unit = unit[1];
    rest = rest.slice(firstWord.length).trim().replace(/^of\s+/i, "");
  }

  // Everything after the first comma is preparation.
  const comma = rest.indexOf(",");
  let name = comma >= 0 ? rest.slice(0, comma) : rest;
  const prep = comma >= 0 ? rest.slice(comma + 1).trim() : "";
  name = name.replace(/\([^)]*\)/g, (m) => { ing.descriptor = [ing.descriptor, m.slice(1, -1)].filter(Boolean).join(", "); return ""; }).trim();

  const words = name.split(/\s+/).filter(Boolean);
  const desc = [];
  while (words.length > 1 && DESCRIPTORS.has(words[0].toLowerCase().replace(/,$/, ""))) desc.push(words.shift());
  if (desc.length) ing.descriptor = [desc.join(" "), ing.descriptor].filter(Boolean).join(", ");
  if (words.length) words[words.length - 1] = singular(words[words.length - 1]);
  ing.item = words.join(" ").toLowerCase();
  ing.preparation = prep;
  return ing;
}

/** Join lines that Live Text wrapped mid-sentence back into steps. */
function buildSteps(lines) {
  const steps = [];
  let group = "";
  const numbered = lines.filter((l) => STEP_NUM_RE.test(l)).length >= 2;
  for (const line of lines) {
    if (line.endsWith(":") && line.length < 40) { group = line.slice(0, -1).trim(); continue; }
    const m = line.match(STEP_NUM_RE);
    const prev = steps[steps.length - 1];
    const startsNew = numbered
      ? Boolean(m) || !prev
      : !prev || /[.!?)]$/.test(prev.text) && /^[A-Z"']/.test(line);
    const text = m && numbered ? line.slice(m[0].length) : line;
    if (startsNew) steps.push({ group, text });
    else prev.text = `${prev.text} ${text}`.replace(/(\w)- (\w)/g, "$1$2");
  }
  return steps;
}

/**
 * Parse free text into recipe fields.
 * Returns { title, servings, yield, prepTime, cookTime, totalTime, ingredients, instructions, notes }.
 */
export function parseRecipeText(text) {
  const lines = String(text || "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const out = { title: "", description: "", servings: null, yield: "", prepTime: "", cookTime: "", totalTime: "", ingredients: [], instructions: [], notes: "" };
  const head = [], ingLines = [], stepLines = [], noteLines = [];
  let mode = null;

  const metaLine = (l) => {
    let hit = false;
    const serves = l.match(/\b(?:serves|servings?|portions?)\s*:?\s*(\d+)/i);
    if (serves) { out.servings = Number(serves[1]); hit = true; }
    const makes = l.match(/\b(?:makes|yield)\s*:?\s*(.+)$/i);
    if (makes && !serves) { out.yield = makes[1].trim(); hit = true; }
    for (const [key, re] of [["prepTime", /prep(?:aration)?\s*(?:time)?\s*:?\s*([\d][^,;|]*)/i], ["cookTime", /cook(?:ing)?\s*(?:time)?\s*:?\s*([\d][^,;|]*)/i], ["totalTime", /total\s*(?:time)?\s*:?\s*([\d][^,;|]*)/i]]) {
      const m = l.match(re);
      if (m) { out[key] = m[1].trim(); hit = true; }
    }
    return hit && l.length < 80;
  };

  const hasHeadings = lines.some((l) => SECTION.ingredients.test(l) || SECTION.steps.test(l));
  for (const l of lines) {
    if (SECTION.ingredients.test(l)) { mode = "ing"; continue; }
    if (SECTION.steps.test(l)) { mode = "steps"; continue; }
    if (SECTION.notes.test(l)) { mode = "notes"; continue; }
    // Servings and times only appear above the ingredients.
    const beforeBody = hasHeadings ? mode === null : !ingLines.length;
    if (beforeBody && metaLine(l)) continue;
    if (hasHeadings) {
      if (mode === "ing") ingLines.push(l);
      else if (mode === "steps") stepLines.push(l);
      else if (mode === "notes") noteLines.push(l);
      else head.push(l);
    } else if (!out.title && !head.length && !looksLikeIngredient(l)) {
      head.push(l);
    } else if (looksLikeIngredient(l) && !stepLines.length) {
      ingLines.push(l);
    } else if (!stepLines.length && ingLines.length && /^[a-z(]/.test(l) && l.length < 60) {
      ingLines.push(l); // wrapped ingredient line
    } else if (!ingLines.length) {
      head.push(l);
    } else {
      stepLines.push(l);
    }
  }

  out.title = head.shift() || "";
  out.description = head.join(" ");

  // Ingredients: section labels ("For the sauce:") become groups, and lines
  // without a quantity that start lowercase continue the previous one.
  let group = "";
  for (const l of ingLines) {
    if (/:$/.test(l) || /^for the\b/i.test(l) && !QTY_RE.test(l)) { group = l.replace(/:$/, "").trim(); continue; }
    const prev = out.ingredients[out.ingredients.length - 1];
    if (prev && !QTY_RE.test(l) && /^[a-z(]/.test(l)) {
      const merged = parseIngredientLine(`${prev.text} ${l}`, prev.group);
      out.ingredients[out.ingredients.length - 1] = merged;
      continue;
    }
    out.ingredients.push(parseIngredientLine(l, group));
  }

  out.instructions = buildSteps(stepLines);
  out.notes = noteLines.join("\n");
  return out;
}
