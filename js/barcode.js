// Live barcode scanner for book ISBNs. Uses the browser's BarcodeDetector when
// it exists and falls back to ZXing (needed on iPhone Safari).
import { isBookEan, cleanIsbn } from "./books.js";

let zxingMod = null;
async function zxing() {
  if (!zxingMod) zxingMod = await import("../vendor/zxing.js");
  return zxingMod;
}

async function nativeDetector() {
  if (!("BarcodeDetector" in self)) return null;
  try {
    const formats = await self.BarcodeDetector.getSupportedFormats();
    if (!formats.includes("ean_13")) return null;
    return new self.BarcodeDetector({ formats: ["ean_13"] });
  } catch { return null; }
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
      <div class="scanner-frame"></div>
      <p class="scanner-hint">Point the camera at the barcode on the back of the book</p>
      <div class="scanner-actions">
        <button type="button" class="btn secondary" data-act="cancel">Cancel</button>
      </div>`;
    document.body.appendChild(overlay);
    const video = overlay.querySelector("video");
    const hint = overlay.querySelector(".scanner-hint");

    let stream = null, stopped = false, zxControls = null, raf = 0;
    const finish = (value) => {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(raf);
      try { zxControls?.stop(); } catch {}
      stream?.getTracks().forEach((t) => t.stop());
      overlay.remove();
      resolve(value);
    };
    overlay.querySelector('[data-act="cancel"]').onclick = () => finish(null);

    const onCode = (text) => {
      const code = cleanIsbn(text);
      if (isBookEan(code)) { navigator.vibrate?.(60); finish(code); }
      else hint.textContent = "That barcode isn't a book ISBN. Look for the one starting 978 or 979.";
    };

    (async () => {
      try {
        const native = await nativeDetector();
        if (native) {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
          video.srcObject = stream;
          await video.play();
          const tick = async () => {
            if (stopped) return;
            try {
              const codes = await native.detect(video);
              if (codes[0]) onCode(codes[0].rawValue);
            } catch {}
            raf = requestAnimationFrame(tick);
          };
          tick();
        } else {
          const { BrowserMultiFormatReader, BarcodeFormat, DecodeHintType } = await zxing();
          const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13]]]);
          const reader = new BrowserMultiFormatReader(hints);
          zxControls = await reader.decodeFromConstraints(
            { video: { facingMode: "environment" }, audio: false },
            video,
            (result) => { if (result) onCode(result.getText()); },
          );
        }
      } catch (e) {
        hint.textContent = e?.name === "NotAllowedError"
          ? "Camera access was blocked. Allow it in Settings > Safari > Camera, or type the ISBN instead."
          : `Couldn't start the camera (${e?.message || e}). You can type the ISBN instead.`;
      }
    })();
  });
}
