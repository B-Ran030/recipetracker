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

export async function extractRecipe(photoBlobs, { onStatus } = {}) {
  const s = loadSettings();
  if (!s.anthropicKey) throw new Error("Add your Claude API key in Settings first.");

  const client = new Anthropic({
    apiKey: s.anthropicKey,
    // The key is the user's own and stays on this device; there is no server.
    dangerouslyAllowBrowser: true,
  });

  const content = [];
  for (const [i, blob] of photoBlobs.entries()) {
    content.push({ type: "text", text: `Photo ${i + 1} of ${photoBlobs.length}:` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: await blobToBase64(blob) } });
  }
  content.push({ type: "text", text: "Transcribe this recipe." });

  onStatus?.("Reading the recipe…");
  const model = s.model || DEFAULT_MODEL;
  // Server-side refusal fallback exists for Opus and Sonnet, not for Haiku.
  const fallback = /^claude-haiku/.test(model) ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
  let response;
  try {
    response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      ...fallback,
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: RECIPE_SCHEMA },
      },
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error("Claude rejected the API key. Check it in Settings.");
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error("This API key isn't allowed to use that model.");
    if (e instanceof Anthropic.RateLimitError) throw new Error("Claude is rate limiting requests. Try again in a minute.");
    if (e instanceof Anthropic.BadRequestError) throw new Error(`Claude couldn't process the request: ${e.message}`);
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Couldn't reach Claude. Check your connection.");
    throw e;
  }

  if (response.stop_reason === "refusal") throw new Error("Claude declined to read these photos.");
  if (response.stop_reason === "max_tokens") throw new Error("The recipe was too long to read in one go. Try fewer photos.");
  const text = response.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  let data;
  try { data = JSON.parse(text); } catch { throw new Error("Claude's answer couldn't be read. Try again."); }
  if (!data.found) throw new Error("No recipe found in these photos.");
  return data;
}
