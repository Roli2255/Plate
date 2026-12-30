// Reads grocery barcodes from the camera, on the phone. Loaded only when Scan is first used.
import { prepareZXingModule, readBarcodes } from "../vendor/zxing/reader/index.js";
import { normalizeCode } from "./lookup.js";

const EVERY_MS = 120;
prepareZXingModule({ overrides: { locateFile: (f, dir) => (f.endsWith(".wasm") ? new URL("../vendor/zxing/zxing_reader.wasm", import.meta.url).href : dir + f) } });

// Calls onCode once with a checked barcode. Returns stop(). Throws when the camera can't be used.
export async function startScan(video, onCode) {
  let stream = null, stopped = false, last = null;
  const stop = () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
  stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
  video.srcObject = stream;
  await video.play();
  const canvas = document.createElement("canvas"), g = canvas.getContext("2d", { willReadFrequently: true });
  (async () => {
    while (!stopped) {
      const w = video.videoWidth, h = video.videoHeight;
      if (w && h) {
        canvas.width = w; canvas.height = h; g.drawImage(video, 0, 0);
        try {
          for (const r of await readBarcodes(g.getImageData(0, 0, w, h), { formats: ["EAN13", "EAN8", "UPCA", "UPCE"], tryHarder: true, maxNumberOfSymbols: 1 })) {
            const code = r.isValid ? normalizeCode(r.text, r.format) : null;
            if (stopped || !code) continue;
            if (code === last) { stop(); onCode(code); return; }   // two frames must agree
            last = code;
          }
        } catch (e) { console.error(e); }
      }
      await new Promise((r) => setTimeout(r, EVERY_MS));
    }
  })();
  return stop;
}
