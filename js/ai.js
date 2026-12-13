// Reads recipe photos with Claude and returns structured recipe data.
import { Anthropic } from "../vendor/anthropic-sdk.js";
import { loadSettings, DEFAULT_MODEL } from "./settings.js";
import { UNITS } from "./model.js";
import { blobToBase64 } from "./images.js";

const nullable = (schema) => ({ anyOf: [schema, { type: "null" }] });
const strArray = { type: "array", items: { type: "string" } };

const INGREDIENT = {
  type: "object",
  additionalProperties: false,
  required: ["group", "quantity", "quantityMax", "unit", "item", "descriptor", "preparation", "optional", "text"],
  properties: {
    group: { type: "string", description: "Section heading this line sits under, e.g. 'For the sauce'. Empty if none." },
    quantity: nullable({ type: "number", description: "Amount as a decimal (1 1/2 -> 1.5). Lower end of a range. Null if not given." }),
    quantityMax: nullable({ type: "number", description: "Upper end of a range ('2-3' -> 3). Null if not a range." }),
    unit: { type: "string", enum: UNITS, description: "Normalized unit. Empty string for countable items like '2 eggs'." },
    item: { type: "string", description: "Core ingredient name, lowercase and singular, without size/prep words, so the same ingredient matches across recipes: 'onion', 'all-purpose flour', 'chicken thigh', 'black bean'." },
    descriptor: { type: "string", description: "Words describing the item that are not preparation: 'large', 'boneless skinless', 'canned, drained'." },
    preparation: { type: "string", description: "Preparation: 'finely chopped', 'melted', 'at room temperature'." },
    optional: { type: "boolean" },
    text: { type: "string", description: "The line exactly as printed." },
  },
};

const RECIPE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "found", "title", "description", "servings", "yield", "prepTime", "cookTime", "totalTime",
    "ingredients", "instructions", "cuisine", "dishType", "primaryIngredients",
    "pageNumber", "isbn", "bookTitle", "notes",
  ],
  properties: {
    found: { type: "boolean", description: "False if the photos don't contain a recipe." },
    title: { type: "string" },
    description: { type: "string", description: "Headnote or one-line summary, if printed. Empty otherwise." },
    servings: nullable({ type: "number" }),
    yield: { type: "string", description: "Yield if given as something other than servings, e.g. '2 loaves'." },
    prepTime: { type: "string" },
    cookTime: { type: "string" },
    totalTime: { type: "string" },
    ingredients: { type: "array", items: INGREDIENT },
    instructions: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["group", "text"],
        properties: {
          group: { type: "string", description: "Section heading for this step, empty if none." },
          text: { type: "string", description: "One step, without its leading number." },
        },
      },
    },
    cuisine: { ...strArray, description: "1-2 lowercase cuisines/ethnicities, e.g. 'italian', 'mexican', 'thai', 'american southern'. Infer if not stated." },
    dishType: { ...strArray, description: "1-3 lowercase dish types, e.g. 'pasta', 'salad', 'stew', 'soup', 'bread', 'dessert', 'casserole', 'stir-fry', 'side dish'." },
    primaryIngredients: { ...strArray, description: "1-3 lowercase main ingredients that define the dish, e.g. 'chicken', 'beef', 'pork', 'shrimp', 'black bean', 'chickpea', 'lentil', 'tofu', 'mushroom'." },
    pageNumber: nullable({ type: "string", description: "Printed page number(s) of the recipe if visible, e.g. '112' or '112-113'." }),
    isbn: nullable({ type: "string", description: "ISBN if one is visible in the photos (digits only)." }),
    bookTitle: nullable({ type: "string", description: "Book title if visible (running header, cover)." }),
    notes: { type: "string", description: "Tips, variations or storage notes printed with the recipe. Empty if none." },
  },
};

const SYSTEM = `You transcribe recipes from photos of cookbook pages, magazine clippings, recipe cards and handwritten notes.
The photos may be several pages of the same recipe, in any order; combine them into one recipe.
Copy wording faithfully; do not invent ingredients or steps that aren't shown. Fix obvious OCR-style errors only.
Split every ingredient line into quantity, unit, item, descriptor and preparation so amounts can be added up on a shopping list.
Use the 'unit' enum: map 'tablespoons'/'T' to 'tbsp', 'teaspoons'/'t' to 'tsp', 'ounces' to 'oz', 'pounds' to 'lb', 'grams' to 'g', and so on.
Tags (cuisine, dishType, primaryIngredients) should be short, lowercase and reusable across many recipes.`;

function client() {
  const s = loadSettings();
  if (!s.anthropicKey) throw new Error("Add your Claude API key in Settings first.");
  // The key is the user's own and stays on this device; there is no server.
  return { s, client: new Anthropic({ apiKey: s.anthropicKey, dangerouslyAllowBrowser: true }) };
}

function friendlyError(e) {
  if (e instanceof Anthropic.AuthenticationError) return new Error("Claude rejected the API key. Check it in Settings.");
  if (e instanceof Anthropic.PermissionDeniedError) return new Error("This API key isn't allowed to use that model.");
  if (e instanceof Anthropic.RateLimitError) return new Error("Claude is rate limiting requests. Try again in a minute.");
  if (e instanceof Anthropic.BadRequestError) return new Error(`Claude couldn't process the request: ${e.message}`);
  if (e instanceof Anthropic.APIConnectionError) return new Error("Couldn't reach Claude. Check your connection.");
  return e;
}

// Sends one request (continuing server-tool turns that pause) and returns the
// parsed JSON answer.
async function ask({ system, content, schema, tools, what }) {
  const { s, client: c } = client();
  const model = s.model || DEFAULT_MODEL;
  // Server-side refusal fallback exists for Opus and Sonnet, not for Haiku.
  const fallback = /^claude-haiku/.test(model) ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
  const messages = [{ role: "user", content }];
  let response;
  for (let turn = 0; turn < 4; turn++) {
    try {
      response = await c.beta.messages.create({
        model,
        max_tokens: 16000,
        ...fallback,
        ...(tools ? { tools } : {}),
        output_config: { effort: "medium", format: { type: "json_schema", schema } },
        system,
        messages,
      });
    } catch (e) {
      throw friendlyError(e);
    }
    if (response.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: response.content });
  }

  if (response.stop_reason === "refusal") throw new Error(`Claude declined to read ${what}.`);
  if (response.stop_reason === "max_tokens") throw new Error("The recipe was too long to read in one go.");
  if (response.stop_reason === "pause_turn") throw new Error("Claude took too long reading the page. Try again.");
  const blocks = response.content.filter((b) => b.type === "text");
  const text = blocks.length ? blocks[blocks.length - 1].text : "";
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("Claude's answer couldn't be read. Try again."); }
  if (!data.found) throw new Error(`No recipe found in ${what}.`);
  return data;
}

export async function extractRecipe(photoBlobs, { onStatus } = {}) {
  const content = [];
  for (const [i, blob] of photoBlobs.entries()) {
    content.push({ type: "text", text: `Photo ${i + 1} of ${photoBlobs.length}:` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: await blobToBase64(blob) } });
  }
  content.push({ type: "text", text: "Transcribe this recipe." });
  onStatus?.("Reading the recipe…");
  return ask({ system: SYSTEM, content, schema: RECIPE_SCHEMA, what: "these photos" });
}

// ------------------------------------------------------------ web pages
const WEB_SCHEMA = {
  ...RECIPE_SCHEMA,
  required: [...RECIPE_SCHEMA.required, "imageUrl"],
  properties: {
    ...RECIPE_SCHEMA.properties,
    found: { type: "boolean", description: "False if the page doesn't contain a recipe." },
    imageUrl: nullable({ type: "string", description: "Absolute URL of the main photo of the finished dish, if the page has one." }),
  },
};

const WEB_SYSTEM = `You copy recipes from web pages into structured data.
Recipe blogs wrap the recipe in long stories, ads and comments: ignore those and take only the recipe itself (usually the recipe card).
Copy wording faithfully; do not invent ingredients or steps. Set pageNumber, isbn and bookTitle to null.
Split every ingredient line into quantity, unit, item, descriptor and preparation so amounts can be added up on a shopping list.
Use the 'unit' enum: map 'tablespoons'/'T' to 'tbsp', 'teaspoons'/'t' to 'tsp', 'ounces' to 'oz', 'pounds' to 'lb', 'grams' to 'g', and so on.
Tags (cuisine, dishType, primaryIngredients) should be short, lowercase and reusable across many recipes.`;

/** Page text already fetched on the device: Claude only reads it. */
export async function extractRecipeFromText(text, url, { onStatus } = {}) {
  onStatus?.("Reading the page with Claude…");
  const content = [{ type: "text", text: `Recipe page ${url}\n\n<page>\n${text}\n</page>\n\nCopy the recipe from this page.` }];
  return ask({ system: WEB_SYSTEM, content, schema: WEB_SCHEMA, what: "that page" });
}

/** The page couldn't be fetched from the phone: Claude fetches it itself. */
export async function extractRecipeFromUrl(url, { onStatus } = {}) {
  onStatus?.("Asking Claude to open the page…");
  const content = [{ type: "text", text: `Open ${url} with web_fetch and copy the recipe on it.` }];
  return ask({
    system: WEB_SYSTEM,
    content,
    schema: WEB_SCHEMA,
    tools: [{ type: "web_fetch_20260318", name: "web_fetch", max_uses: 2 }],
    what: "that page",
  });
}
