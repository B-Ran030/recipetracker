// Printing a recipe.
//
// On iPhone, window.print() does nothing inside the installed home-screen app,
// so there we build a simple text PDF (jsPDF, loaded on demand) and hand it to
// the share sheet, which offers Print, Save to Files, Mail and so on.
// Everywhere else we use the browser's own print dialog with the print
// stylesheet in css/app.css.
import { ingredientLabel } from "./model.js";

export const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

let jspdfMod = null;
/** Start loading jsPDF early so the share sheet opens straight after a tap. */
export function preloadPdf() {
  if (!jspdfMod) jspdfMod = import("../vendor/jspdf.js");
  return jspdfMod;
}

/**
 * Print a recipe. Returns "printed", "shared", "cancelled".
 * Throws if sharing the PDF fails for any reason other than the user closing it.
 */
export async function printRecipe(r) {
  if (isIOS && navigator.share && navigator.canShare) {
    const blob = await recipePdf(r);
    const name = `${(r.title || "recipe").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) || "recipe"}.pdf`;
    const file = new File([blob], name, { type: "application/pdf" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: r.title || "Recipe" });
        return "shared";
      } catch (e) {
        if (e?.name === "AbortError") return "cancelled";
        throw e;
      }
    }
  }
  window.print();
  return "printed";
}

// Standard PDF fonts only cover Windows-1252, so swap anything outside it for
// a plain-text equivalent.
const SWAPS = {
  "\u2153": "1/3", "\u2154": "2/3", "\u215B": "1/8", "\u215C": "3/8", "\u215D": "5/8", "\u215E": "7/8",
  "\u2155": "1/5", "\u2159": "1/6", "\u2044": "/", "\u2212": "-", "\u2010": "-", "\u2011": "-",
  "\u00A0": " ", "\u2009": " ", "\u202F": " ", "\u2192": "->", "\u2197": "", "\u2605": "*",
};
const CP1252_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");
function clean(s) {
  return String(s ?? "")
    .replace(/[\u2153-\u215E\u2044\u2212\u2010\u2011\u00A0\u2009\u202F\u2192\u2197\u2605]/g, (c) => SWAPS[c] ?? "")
    .replace(/[^\n\x20-\xFF]/g, (c) => (CP1252_EXTRA.has(c) ? c : ""));
}

/** Build a plain A4/Letter-friendly PDF of the recipe text (no photos). */
export async function recipePdf(r) {
  const { jsPDF } = await preloadPdf();
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const M = 54, width = W - 2 * M;
  let y = M;

  const ensure = (h) => { if (y + h > H - M) { doc.addPage(); y = M; } };
  const text = (s, { size = 11, style = "normal", indent = 0, gap = 0, color = 0, lead = 1.35 } = {}) => {
    doc.setFont("helvetica", style);
    doc.setFontSize(size);
    doc.setTextColor(color);
    const lines = doc.splitTextToSize(clean(s), width - indent);
    const lh = size * lead;
    for (const line of lines) {
      ensure(lh);
      doc.text(line, M + indent, y + size);
      y += lh;
    }
    y += gap;
  };
  const heading = (s) => { y += 8; ensure(40); text(s, { size: 14, style: "bold", gap: 4 }); };
  const groups = (items) => {
    const out = [];
    for (const it of items || []) {
      const last = out[out.length - 1];
      if (!last || last.group !== (it.group || "")) out.push({ group: it.group || "", items: [it] });
      else last.items.push(it);
    }
    return out;
  };

  text(r.title || "Recipe", { size: 20, style: "bold", gap: 4, lead: 1.2 });
  if (r.description) text(r.description, { size: 10.5, color: 70, gap: 4 });

  const b = r.source?.book;
  if (b || r.source?.page) {
    const by = (b?.authors || []).length ? ` by ${b.authors.join(", ")}` : "";
    text(`${b?.title || "Cookbook"}${by}${r.source?.page ? `, page ${r.source.page}` : ""}`, { size: 10.5, color: 70, gap: 2 });
  }
  const facts = [
    r.servings && `Serves ${r.servings}`, r.yield && `Makes ${r.yield}`,
    r.prepTime && `Prep ${r.prepTime}`, r.cookTime && `Cook ${r.cookTime}`, r.totalTime && `Total ${r.totalTime}`,
  ].filter(Boolean);
  if (facts.length) text(facts.join("    "), { size: 10.5, gap: 2 });

  // A list item: a marker (bullet or step number) beside wrapped text.
  const item = (marker, body, indent, gap) => {
    ensure(11 * 1.35);
    const page = doc.getNumberOfPages(), top = y;
    text(body, { indent, gap });
    const now = doc.getNumberOfPages();
    doc.setPage(page);
    doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.setTextColor(0);
    doc.text(marker, M + 2, top + 11);
    doc.setPage(now);
  };

  heading("Ingredients");
  for (const g of groups(r.ingredients)) {
    if (g.group) text(g.group, { style: "bold", gap: 1 });
    for (const i of g.items) item("\u2022", ingredientLabel(i), 14, 2);
  }

  heading("Instructions");
  let n = 0;
  for (const g of groups(r.instructions)) {
    if (g.group) text(g.group, { style: "bold", gap: 1 });
    for (const st of g.items) item(`${++n}.`, st.text, 22, 5);
  }

  if (r.notes) { heading("Notes"); text(r.notes); }
  if (/^https?:/.test(r.source?.url || "")) { y += 6; text(`Source: ${r.source.url}`, { size: 9, color: 90 }); }

  return doc.output("blob");
}
