# Data model

Everything the app saves lives under `data/` in this repository. Each save is a
single Git commit made through the GitHub API, so the history of every recipe is
in the repo's commit log.

```
data/
  index.json                     summary of every recipe, used for the list, search and filters
  books.json                     cookbooks scanned so far, keyed by ISBN-13
  recipes/<id>/recipe.json       one recipe
  recipes/<id>/photo-1.jpg ...   the recipe page photos it was read from (long edge 1600px)
  recipes/<id>/dish-<stamp>.jpg  optional photo of the finished dish
  recipes/<id>/thumb-<stamp>.jpg square thumbnail (360px)
  shopping-list.json             step 3
  calendar.json                  step 4
```

`<id>` is a slug of the title plus four random characters, e.g.
`weeknight-turkey-chili-c4ui`. It never changes, even if the title does.

## recipe.json

| Field | Type | Notes |
|---|---|---|
| `schemaVersion` | number | `1` |
| `id`, `title`, `description` | string | |
| `servings` | number or null | |
| `yield`, `prepTime`, `cookTime`, `totalTime` | string | free text |
| `ingredients` | array | see below |
| `instructions` | array of `{ group, text }` | `group` is an optional section heading |
| `tags.auto` | `{ cuisine[], dishType[], primaryIngredients[] }` | filled in by Claude; lowercase |
| `tags.manual` | string[] | your own tags (step 2) |
| `rating` | 1-10 or null | star rating out of 10 (ratings saved before Version 10 were out of 5 and are doubled once; `index.json` then has `"ratingScale": 10`) |
| `source.book` | `{ isbn, title, authors[], publisher, year, coverUrl }` or null | |
| `source.page` | string or null | e.g. `"112"` or `"112-113"` |
| `source.url`, `source.notes` | string | `url` is the web page a recipe was imported from |
| `photos` | string[] | recipe page photos, file names in the recipe folder |
| `dishPhoto` | string | optional photo of the finished dish; empty if none |
| `thumbnail`, `thumbnailFrom` | string | thumbnail file and the photo it was made from (the dish photo, else the first page) |
| `notes` | string | |
| `createdAt`, `updatedAt` | ISO date string | |

### Ingredients

Each line is split so the shopping list can add amounts together:

```json
{
  "group": "",
  "quantity": 1.5,
  "quantityMax": null,
  "unit": "lb",
  "item": "ground turkey",
  "descriptor": "lean",
  "preparation": "",
  "optional": false,
  "text": "1 1/2 lb lean ground turkey"
}
```

- `quantity` is a decimal. Ranges like "2-3" use `quantity: 2, quantityMax: 3`.
- `unit` is one of a fixed list (`tsp`, `tbsp`, `cup`, `oz`, `lb`, `g`, `kg`, `ml`, `l`, `can`, `clove`, ...; see `UNITS` in `js/model.js`). Empty for counted items like "2 eggs".
- `item` is the core ingredient, lowercase and singular, so "Onions, diced" and "1 large onion" both become `onion`. Ingredient filtering (step 2) and combining (step 3) match on this.
- `text` is the line as printed, kept for reference.

## index.json

```json
{
  "schemaVersion": 1,
  "updatedAt": "…",
  "recipes": [
    {
      "id": "weeknight-turkey-chili-c4ui",
      "title": "Weeknight Turkey Chili",
      "thumbnail": "data/recipes/weeknight-turkey-chili-c4ui/thumb-mxieyzg4.jpg",
      "cuisine": ["american"],
      "dishType": ["chili", "stew"],
      "primaryIngredients": ["turkey", "kidney bean"],
      "tags": [],
      "ingredients": ["ground turkey", "kidney bean", "sour cream"],
      "rating": null,
      "book": { "isbn": "9780307268815", "title": "…" },
      "page": "112",
      "createdAt": "…",
      "updatedAt": "…"
    }
  ]
}
```

## shopping-list.json

Each ingredient added is kept as its own entry, so you can see which recipe
asked for it. Entries with the same `item` and a compatible unit (any volume,
any weight, or the same count unit) are shown as one row with the amounts
added up. Checked rows are listed in `done` by that combined key.

```json
{
  "schemaVersion": 1,
  "updatedAt": "…",
  "entries": [
    {
      "id": "mxn1a2b",
      "item": "flour",
      "quantity": 1,
      "quantityMax": null,
      "unit": "cup",
      "text": "1 cup flour",
      "recipeId": "pancakes-x1y2",
      "recipeTitle": "Pancakes",
      "addedAt": "…"
    }
  ],
  "done": ["flour|volume"]
}
```

## calendar.json

The weekly plan, keyed by ISO week (Monday to Sunday). Recipes are listed in
the order they show under the week.

```json
{
  "schemaVersion": 1,
  "updatedAt": "…",
  "weeks": {
    "2026-W50": [{ "recipeId": "weeknight-turkey-chili-c4ui" }, { "recipeId": "pancakes-x1y2" }]
  }
}
```
