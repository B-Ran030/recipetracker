// Barcode scanner for book ISBNs. Uses the browser's BarcodeDetector when it
// exists and falls back to ZXing (needed on iPhone Safari).
//
// To make scanning forgiving we run our own decode loop instead of ZXing's:
// a high-resolution camera feed with continuous focus, each frame cropped to
// the on-screen box (so the barcode fills more pixels), ZXing's TRY_HARDER
// mode, and alternating crop / full-frame / rotated passes. The scanner also
// offers a torch and zoom (where the phone allows), a "Take photo" fallback
// that decodes a full-resolution still, and a "Type ISBN" button.
import { isBookEan, cleanIsbn, isValidIsbn, toIsbn13 } from "./books.js";

let zxingMod = null;
async function zxing() {
  if (!zxingMod) zxingMod = await import("../vendor/zxing.js");
  return zxingMod;
}

const FORMATS = ["ean_13", "upc_a", "ean_8"];

async function nativeDetector() {
  if (!("BarcodeDetector" in self)) return null;
  try {
    const supported = await self.BarcodeDetector.getSupportedFormats();
    const formats = FORMATS.filter((f) => supported.includes(f));
    if (!formats.includes("ean_13")) return null;
    return new self.BarcodeDetector({ formats });
  } catch { return null; }
}

let zxReader = null;
async function zxingReader() {
  if (zxReader) return zxReader;
  const { BrowserMultiFormatReader, BarcodeFormat, DecodeHintType } = await zxing();
  const hints = new Map([
    [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.UPC_A, BarcodeFormat.EAN_8]],
    [DecodeHintType.TRY_HARDER, true],
  ]);
  zxReader = new BrowserMultiFormatReader(hints);
  return zxReader;
}

/**
 * Build a decoder: (canvas) => Promise<string|null>. Prefers BarcodeDetector,
 * and falls back to ZXing if the native one finds nothing.
 */
async function makeDecoder() {
  const native = await nativeDetector();
  const zx = await zxingReader().catch(() => null);
  return async (canvas) => {
    if (native) {
      try {
        const codes = await native.detect(canvas);
        if (codes[0]?.rawValue) return codes[0].rawValue;
      } catch {}
    }
    if (zx) {
      try { return zx.decodeFromCanvas(canvas).getText(); } catch {}
    }
    return null;
  };
}

/** Draw a region of a source (video/image) to a canvas, scaled and optionally rotated. */
function draw(canvas, src, sx, sy, sw, sh, maxW, rotate = false) {
  const scale = Math.min(1, maxW / sw);
  const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
  canvas.width = rotate ? h : w;
  canvas.height = rotate ? w : h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.save();
  if (rotate) { ctx.translate(h, 0); ctx.rotate(Math.PI / 2); }
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
  ctx.restore();
  return canvas;
}

/** Turn a decoded value into an ISBN-13 (an EAN-13 starting 978/979), or null. */
function toBookCode(text) {
  const code = cleanIsbn(text);
  return isBookEan(code) ? code : null;
}

/**
 * Decode a still photo (File/Blob). Tries several sizes, crops and rotations
 * because a phone photo is far larger than any decoder needs.
 */
export async function decodeImageFile(file, decode) {
  decode = decode || await makeDecoder();
  const img = await loadImage(file);
  const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
  const canvas = document.createElement("canvas");
  const regions = [
    [0, 0, W, H],                                   // whole photo
    [W * 0.1, H * 0.25, W * 0.8, H * 0.5],          // middle band
    [W * 0.2, H * 0.3, W * 0.6, H * 0.4],           // tighter middle
    [0, 0, W, H * 0.55], [0, H * 0.45, W, H * 0.55] // top / bottom halves
  ];
  let other = null;
  for (const maxW of [1600, 1000, 2400, 640]) {
    for (const rotate of [false, true]) {
      for (const [sx, sy, sw, sh] of regions) {
        const text = await decode(draw(canvas, img, sx, sy, sw, sh, maxW, rotate));
        if (!text) continue;
        const code = toBookCode(text);
        if (code) return { code };
        other = text;
      }
    }
  }
  return { code: null, other };
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read that photo.")); };
    img.src = url;
  });
}

/**
 * Open a full-screen scanner. Resolves with an ISBN-13 string, or null if the
 * user cancels.
 */
export function scanIsbn() {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "scanner";
    overlay.innerHTML = `
      <video playsinline muted autoplay></video>
      <div class="scanner-frame"><div class="scanner-line"></div></div>
      <p class="scanner-hint">Point the camera at the barcode on the back of the book. Hold it about a hand's width away.</p>
      <div class="scanner-tools">
        <button type="button" class="scanner-tool" data-act="torch" hidden aria-pressed="false">&#128294; Light</button>
        <label class="scanner-zoom" hidden>Zoom <input type="range" data-act="zoom"></label>
      </div>
      <div class="scanner-actions">
        <button type="button" class="btn secondary" data-act="photo">Take photo</button>
        <button type="button" class="btn secondary" data-act="type">Type ISBN</button>
        <button type="button" class="btn secondary" data-act="cancel">Cancel</button>
      </div>
      <input type="file" accept="image/*" capture="environment" hidden>`;
    document.body.appendChild(overlay);
    const video = overlay.querySelector("video");
    const frame = overlay.querySelector(".scanner-frame");
    const hint = overlay.querySelector(".scanner-hint");
    const fileInput = overlay.querySelector('input[type="file"]');
    const torchBtn = overlay.querySelector('[data-act="torch"]');
    const zoomLabel = overlay.querySelector(".scanner-zoom");
    const zoomInput = overlay.querySelector('[data-act="zoom"]');
    const say = (t) => { hint.textContent = t; };

    let stream = null, track = null, stopped = false, timer = 0, decode = null, busy = false, pass = 0;
    const canvas = document.createElement("canvas");

    const stopCamera = () => {
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      stream = null; track = null;
    };
    const finish = (value) => {
      if (stopped) return;
      stopped = true;
      stopCamera();
      overlay.remove();
      resolve(value);
    };

    const onText = (text) => {
      const code = toBookCode(text);
      if (code) { navigator.vibrate?.(60); finish(code); return true; }
      say("That barcode isn't a book ISBN. Look for the one starting 978 or 979 (usually the bigger one).");
      return false;
    };

    // Map the on-screen frame to video pixels (the video uses object-fit: cover).
    const frameRegion = (pad) => {
      const vw = video.videoWidth, vh = video.videoHeight;
      const vr = video.getBoundingClientRect(), fr = frame.getBoundingClientRect();
      const scale = Math.max(vr.width / vw, vr.height / vh);
      const offX = (vr.width - vw * scale) / 2, offY = (vr.height - vh * scale) / 2;
      let x = (fr.left - vr.left - offX) / scale, y = (fr.top - vr.top - offY) / scale;
      let w = fr.width / scale, h = fr.height / scale;
      x -= w * pad; y -= h * pad; w *= 1 + 2 * pad; h *= 1 + 2 * pad;
      x = Math.max(0, x); y = Math.max(0, y);
      w = Math.min(vw - x, w); h = Math.min(vh - y, h);
      return [x, y, w, h];
    };

    const tick = async () => {
      if (stopped || !stream) return;
      if (!busy && video.readyState >= 2 && video.videoWidth) {
        busy = true;
        try {
          // Cycle through passes: the box at two sizes, a wider band, the
          // whole frame, and the box rotated (for barcodes held sideways).
          const p = pass++ % 5;
          let text = null;
          if (p === 0) text = await decode(draw(canvas, video, ...frameRegion(0.15), 1280));
          else if (p === 1) text = await decode(draw(canvas, video, ...frameRegion(0.15), 720));
          else if (p === 2) text = await decode(draw(canvas, video, ...frameRegion(0.6), 1280));
          else if (p === 3) text = await decode(draw(canvas, video, 0, 0, video.videoWidth, video.videoHeight, 1280));
          else text = await decode(draw(canvas, video, ...frameRegion(0.6), 1280, true));
          if (text && onText(text)) return;
        } catch {}
        busy = false;
      }
      timer = setTimeout(tick, 60);
    };

    const setupControls = () => {
      const caps = track?.getCapabilities?.() || {};
      if (caps.focusMode?.includes("continuous")) {
        track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
      }
      if (caps.torch) {
        torchBtn.hidden = false;
        torchBtn.onclick = async () => {
          const on = torchBtn.getAttribute("aria-pressed") !== "true";
          try {
            await track.applyConstraints({ advanced: [{ torch: on }] });
            torchBtn.setAttribute("aria-pressed", String(on));
          } catch {}
        };
      }
      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        const settings = track.getSettings?.() || {};
        zoomInput.min = caps.zoom.min;
        zoomInput.max = Math.min(caps.zoom.max, caps.zoom.min * 6);
        zoomInput.step = caps.zoom.step || 0.1;
        zoomInput.value = settings.zoom || caps.zoom.min;
        zoomLabel.hidden = false;
        zoomInput.oninput = () => {
          track.applyConstraints({ advanced: [{ zoom: Number(zoomInput.value) }] }).catch(() => {});
        };
      }
    };

    const startCamera = async () => {
      try {
        decode = decode || await makeDecoder();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        });
        if (stopped) { stopCamera(); return; }
        track = stream.getVideoTracks()[0];
        video.srcObject = stream;
        video.play().catch(() => {});
        setupControls();
        busy = false;
        tick();
      } catch (e) {
        say(e?.name === "NotAllowedError"
          ? "Camera access was blocked. Allow it in Settings > Safari > Camera, or use Take photo or Type ISBN."
          : `Couldn't start the camera (${e?.message || e}). Use Take photo or Type ISBN instead.`);
      }
    };

    overlay.querySelector('[data-act="cancel"]').onclick = () => finish(null);

    overlay.querySelector('[data-act="type"]').onclick = () => {
      const v = prompt("ISBN (10 or 13 digits, usually printed above the barcode)");
      if (!v) return;
      if (!isValidIsbn(v)) { say("That doesn't look like a valid ISBN. Check the digits and try again."); return; }
      finish(toIsbn13(v));
    };

    overlay.querySelector('[data-act="photo"]').onclick = () => {
      // Free the camera so the photo picker can use it.
      stopCamera();
      fileInput.value = "";
      fileInput.click();
      // If the picker is dismissed without a photo, restart the live scanner.
      const onFocus = () => setTimeout(() => {
        if (!stopped && !stream && !fileInput.files?.length && !reading) startCamera();
      }, 800);
      window.addEventListener("focus", onFocus, { once: true });
    };
    let reading = false;
    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) { if (!stream) startCamera(); return; }
      reading = true;
      say("Reading the barcode from your photo…");
      try {
        decode = decode || await makeDecoder();
        const { code, other } = await decodeImageFile(file, decode);
        if (code) { navigator.vibrate?.(60); finish(code); return; }
        say(other
          ? "That photo's barcode isn't a book ISBN. Look for the one starting 978 or 979."
          : "Couldn't find a barcode in that photo. Try again closer up with the barcode filling most of the picture, or type the ISBN.");
      } catch (e) {
        say(e.message || "Couldn't read that photo.");
      } finally {
        reading = false;
      }
      if (!stopped && !stream) startCamera();
    };

    startCamera();
  });
}
