# Recipe Tracker

An installable iPhone web app for capturing recipes. Snap one or more photos of
a recipe, and Claude reads the title, ingredients and steps. Scan a cookbook's
barcode to record which book and page it came from. Every recipe is saved as
files in this repository.

It is a static site with no server, hosted on GitHub Pages. Your GitHub token
and Claude API key are stored only on your phone.

## Set up

### 1. Turn on GitHub Pages

1. In this repository, open **Settings > Pages**.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Choose branch **main** and folder **/ (root)**, then **Save**.
4. After a minute the page shows the site address, e.g.
   `https://<your-username>.github.io/recipetracker/`.

### 2. Create a GitHub token

1. Go to **GitHub > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token**
   ([direct link](https://github.com/settings/personal-access-tokens/new)).
2. **Repository access**: *Only select repositories* and pick this repository.
3. **Permissions > Repository permissions > Contents**: *Read and write*.
4. Generate and copy the token (it starts with `github_pat_`).

### 3. Get a Claude API key

Create a key in the [Claude Console](https://platform.claude.com/settings/keys).
Photo reading is billed to that Console account. The app uses
Claude Haiku 5.5 by default, at roughly a third of a cent per recipe page. You
can pick Sonnet or Opus in Settings for harder pages (handwriting, busy
layouts).

### 4. Install on your iPhone

1. Open the Pages address in **Safari**.
2. Tap the **Share** button, then **Add to Home Screen**, then **Add**.
3. Open **Recipes** from your home screen, go to **Settings**, paste the token
   and API key, check that owner and repository are filled in, and tap
   **Test GitHub**, then **Save settings**.

## Using it

- **Add**: tap **Take photo** for each page (or **Choose photos** from your
  library), optionally **Scan barcode** on the back of the cookbook and enter a
  page number, then **Read recipe with Claude**. Check the result and **Save**.
- **Free option**: tap **Paste recipe text (free)** instead. Copy the text out
  of a photo with iPhone Live Text (Photos > Live Text button > Copy All) and
  paste it in. Simple rules split it into ingredients and steps; no Claude key
  needed, but no automatic tags.
- **From a website**: tap **Import from a webpage link** and paste the link.
  Most recipe sites publish their recipe as structured data, which the app
  reads for free (ingredients, steps, times and the dish photo). Pages without
  it are read by Claude (about 0.3¢ with Haiku). The app can't load other
  sites directly, so pages are fetched through free public CORS proxies
  (corsproxy.io, allorigins.win, codetabs.com); if all of them fail, Claude
  fetches the page instead.
- **Shopping list**: on a recipe, tap **Add to shopping list** and untick
  anything you already have. The **List** tab adds up matching ingredients
  (1 cup + 4 tbsp butter shows as 1 1/4 cups), tap a row to cross it off, and
  **Remove checked** when you're done. You can type extra items too.
- **Weekly plan**: the **Week** tab scrolls through weeks, each headed with
  its week number and dates. Tap **+ Add recipe** under a week (or **Add to a
  week** on a recipe), reorder or remove, and **Add week to shopping list**
  to put every ingredient for that week on the list.
- **Edit**: open a recipe and tap **Edit recipe** to fix anything, add or remove
  photos, or delete it.
- **Find**: search matches names, ingredients and tags. Filter by cookbook,
  sort by newest, rating or name, and switch between grid and a condensed list.
- **Tags and ratings**: tap the stars on a recipe to rate it out of 10; the
  rating shows as a badge (e.g. 8★) on the thumbnail. Add your own tags (and
  remove automatic ones) when editing. Tap a tag to search for it.
- **Themes**: Settings > Colour theme has six colour themes, plus light, dark
  or matching the iPhone. The choice is kept on each device.

## How data is stored

See [docs/data-model.md](docs/data-model.md). In short, each recipe is
`data/recipes/<id>/recipe.json` plus its photos, and `data/index.json` lists
them all. Each save is one commit.

This repository is public, so saved recipes and photos are public too. Make
the repository private if you'd rather they weren't; the app works the same,
but GitHub Pages on a private repository needs a paid GitHub plan.

## Development

No build step. Serve the folder with any static server, e.g.
`npx http-server -c-1 .`, and open it in a browser.

`vendor/` holds pre-bundled browser builds of the
[Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript)
(1.20.0) and [ZXing](https://github.com/zxing-js/browser) (0.2.1, barcode
scanning on iPhone, which lacks the native `BarcodeDetector`). To rebuild:

```sh
npm i @anthropic-ai/sdk @zxing/browser @zxing/library esbuild
echo 'export { default as Anthropic } from "@anthropic-ai/sdk";' > sdk-entry.js
printf 'export { BrowserMultiFormatReader } from "@zxing/browser";\nexport { BarcodeFormat, DecodeHintType } from "@zxing/library";\n' > zxing-entry.js
npx esbuild sdk-entry.js --bundle --format=esm --platform=browser --minify --outfile=vendor/anthropic-sdk.js
npx esbuild zxing-entry.js --bundle --format=esm --platform=browser --minify --outfile=vendor/zxing.js
```

When you change app files, bump the version in `js/version.js`, `version.json`
and `VERSION` in `sw.js` together. Settings > About shows the installed
version, compares it with `version.json` on the site, and has a button to load
the latest.
