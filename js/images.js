// Image helpers: shrink phone photos before sending them to Claude and saving
// them in the repo, and make square thumbnails.

async function decode(file) {
  // createImageBitmap honours EXIF orientation on current iOS Safari.
  if ("createImageBitmap" in self) {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch {}
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function toBlob(canvas, quality) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode image"))), "image/jpeg", quality));
}

/** Resize so the long edge is at most `maxEdge`, as JPEG. */
export async function resizePhoto(file, maxEdge = 1600, quality = 0.82) {
  const src = await decode(file);
  const w = src.width, h = src.height;
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d").drawImage(src, 0, 0, canvas.width, canvas.height);
  if (src.close) src.close();
  return toBlob(canvas, quality);
}

/** Centre-cropped square thumbnail. */
export async function makeThumbnail(blob, size = 360, quality = 0.78) {
  const src = await decode(blob);
  const side = Math.min(src.width, src.height);
  const sx = (src.width - side) / 2, sy = (src.height - side) / 2;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  canvas.getContext("2d").drawImage(src, sx, sy, side, side, 0, 0, size, size);
  if (src.close) src.close();
  return toBlob(canvas, quality);
}

export async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}
