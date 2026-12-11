// ISBN helpers and book lookup (Open Library, then Google Books).

export function cleanIsbn(s) {
  return String(s || "").toUpperCase().replace(/[^0-9X]/g, "");
}

export function isValidIsbn(s) {
  const d = cleanIsbn(s);
  if (d.length === 13 && /^\d{13}$/.test(d)) {
    const sum = [...d].reduce((acc, c, i) => acc + Number(c) * (i % 2 ? 3 : 1), 0);
    return sum % 10 === 0;
  }
  if (d.length === 10 && /^\d{9}[\dX]$/.test(d)) {
    const sum = [...d].reduce((acc, c, i) => acc + (c === "X" ? 10 : Number(c)) * (10 - i), 0);
    return sum % 11 === 0;
  }
  return false;
}

/** Convert ISBN-10 to ISBN-13; leave ISBN-13 alone. */
export function toIsbn13(s) {
  const d = cleanIsbn(s);
  if (d.length !== 10) return d;
  const core = `978${d.slice(0, 9)}`;
  const sum = [...core].reduce((acc, c, i) => acc + Number(c) * (i % 2 ? 3 : 1), 0);
  return core + ((10 - (sum % 10)) % 10);
}

/** A scanned EAN-13 is a book barcode if it starts with 978 or 979. */
export function isBookEan(code) {
  const d = cleanIsbn(code);
  return d.length === 13 && /^97[89]/.test(d) && isValidIsbn(d);
}

async function fromOpenLibrary(isbn) {
  const res = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`);
  if (!res.ok) return null;
  const j = await res.json();
  const b = j[`ISBN:${isbn}`];
  if (!b) return null;
  const year = (b.publish_date || "").match(/\d{4}/)?.[0] || "";
  return {
    isbn,
    title: [b.title, b.subtitle].filter(Boolean).join(": "),
    authors: (b.authors || []).map((a) => a.name),
    publisher: b.publishers?.[0]?.name || "",
    year,
    coverUrl: b.cover?.medium || `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`,
  };
}

async function fromGoogleBooks(isbn) {
  const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
  if (!res.ok) return null;
  const j = await res.json();
  const v = j.items?.[0]?.volumeInfo;
  if (!v) return null;
  return {
    isbn,
    title: [v.title, v.subtitle].filter(Boolean).join(": "),
    authors: v.authors || [],
    publisher: v.publisher || "",
    year: (v.publishedDate || "").slice(0, 4),
    coverUrl: (v.imageLinks?.thumbnail || "").replace(/^http:/, "https:"),
  };
}

/** Look up a book by ISBN. Always returns an object; title may be empty if not found. */
export async function lookupBook(raw) {
  const isbn = toIsbn13(raw);
  for (const source of [fromOpenLibrary, fromGoogleBooks]) {
    try {
      const b = await source(isbn);
      if (b && b.title) return b;
    } catch { /* try the next source */ }
  }
  return { isbn, title: "", authors: [], publisher: "", year: "", coverUrl: "" };
}
