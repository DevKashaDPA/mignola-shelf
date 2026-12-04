// Live barcode scanning with ZBar (WebAssembly). ZBar reads the 5-digit add-on that
// carries the issue number on comic covers, which the browser's own BarcodeDetector does not.
import { getDefaultScanner, scanImageData, ZBarSymbolType, ZBarConfigType } from './vendor/zbar.mjs';

let scannerP;
async function zbar() {
  if (!scannerP) scannerP = (async () => {
    const sc = await getDefaultScanner();
    sc.setConfig(ZBarSymbolType.ZBAR_EAN5, ZBarConfigType.ZBAR_CFG_ENABLE, 1);
    sc.setConfig(ZBarSymbolType.ZBAR_EAN2, ZBarConfigType.ZBAR_CFG_ENABLE, 1);
    return sc;
  })();
  return scannerP;
}

/** Decode all barcodes in an ImageData. Returns { main, addon } or null. */
export async function decodeImageData(imgData) {
  const syms = await scanImageData(imgData, await zbar());
  let main = '', addon = '';
  for (const s of syms) {
    const t = s.typeName, v = s.decode();
    if (t === 'ZBAR_EAN5' || t === 'ZBAR_EAN2') addon = v;
    else if (/EAN13|UPCA|ISBN13|EAN8|UPCE/.test(t)) main = v;
  }
  return main ? { main, addon } : null;
}

/** Decode a still photo (File/Blob), trying a few scales and rotations. */
export async function decodeFile(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  for (const maxSide of [1600, 1000, 2400]) {
    for (const rot of [0, 90]) {
      const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
      c.width = rot ? h : w; c.height = rot ? w : h;
      ctx.save();
      if (rot) { ctx.translate(h, 0); ctx.rotate(Math.PI / 2); }
      ctx.drawImage(bmp, 0, 0, w, h);
      ctx.restore();
      const r = await decodeImageData(ctx.getImageData(0, 0, c.width, c.height));
      if (r) return r;
    }
  }
  return null;
}

/**
 * Start the camera on a <video> element and call onCode({main, addon}) per new barcode.
 * The add-on often decodes a frame or two after the main code, so a code without an
 * add-on is held briefly before it is reported.
 */
export function startLive(video, onCode, onError) {
  let stream, timer, stopped = false, busy = false;
  let pending = null; // { main, at }
  let lastKey = '', lastAt = 0;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });

  // Report a comic once while it stays in view; again only after it has been out of view for 3s
  const emit = (r) => {
    const key = r.main + '+' + r.addon;
    const now = Date.now();
    const repeat = (key === lastKey || (lastKey.startsWith(r.main + '+') && !r.addon)) && now - lastAt < 3000;
    lastAt = now;
    if (repeat) return;
    lastKey = key;
    onCode(r);
  };

  async function tick() {
    if (stopped || busy || video.readyState < 2) return;
    busy = true;
    try {
      const vw = video.videoWidth, vh = video.videoHeight;
      const s = Math.min(1, 1280 / Math.max(vw, vh));
      c.width = Math.round(vw * s); c.height = Math.round(vh * s);
      ctx.drawImage(video, 0, 0, c.width, c.height);
      const r = await decodeImageData(ctx.getImageData(0, 0, c.width, c.height));
      const now = Date.now();
      if (r) {
        const isBook = /^97[89]/.test(r.main);
        if (r.addon || isBook) { pending = null; emit(r); }
        else if (lastKey.startsWith(r.main + '+') && now - lastAt < 3000) { lastAt = now; }
        else if (!pending || pending.main !== r.main) pending = { main: r.main, at: now };
      }
      if (pending && now - pending.at > 1500) { emit({ main: pending.main, addon: '' }); pending = null; }
    } catch (e) { console.warn(e); }
    busy = false;
  }

  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, focusMode: 'continuous' },
        audio: false,
      });
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = stream;
      video.setAttribute('playsinline', '');
      await video.play();
      await zbar();
      timer = setInterval(tick, 180);
    } catch (e) { onError?.(e); }
  })();

  return {
    stop() { stopped = true; clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); },
    torch(on) {
      const tr = stream?.getVideoTracks()[0];
      return tr?.applyConstraints({ advanced: [{ torch: !!on }] });
    },
    hasTorch() { const tr = stream?.getVideoTracks()[0]; return !!tr?.getCapabilities?.().torch; },
  };
}
