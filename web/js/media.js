// Medien wie in der App: Fotos auf 2560 px (+ Vorschau 480 px) als JPEG neu kodiert – dabei fallen EXIF/Ort weg,
// Videos mit Vorschaubild, Sprachnotizen mit Wellenform.

async function decode(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* */ }
  return await new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img); img.onerror = rej;
    img.src = URL.createObjectURL(blob);
  });
}

function toJPEG(src, maxPixel, quality) {
  const w0 = src.width, h0 = src.height;
  const s = Math.min(1, maxPixel / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * s)), h = Math.max(1, Math.round(h0 * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, w, h);
  g.drawImage(src, 0, 0, w, h);
  return new Promise((res) => c.toBlob((b) => res({ blob: b, w, h }), 'image/jpeg', quality));
}

export async function prepareImage(blob) {
  const img = await decode(blob);
  const full = await toJPEG(img, 2560, 0.85);
  const thumb = await toJPEG(img, 480, 0.7);
  img.close?.();
  return { full: full.blob, thumb: thumb.blob, w: full.w, h: full.h };
}

export async function squareAvatar(blob) {
  const img = await decode(blob);
  const side = Math.min(img.width, img.height);
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 512, 512);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
}

export function videoInfo(blob) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'metadata'; v.playsInline = true;
    const url = URL.createObjectURL(blob);
    const done = (r) => { URL.revokeObjectURL(url); resolve(r); };
    const t = setTimeout(() => done({ thumb: null, w: 0, h: 0, duration: 0 }), 12000);
    v.onloadedmetadata = () => { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); };
    v.onseeked = async () => {
      clearTimeout(t);
      const r = await toJPEG(v, 480, 0.7).catch(() => null);
      done({ thumb: r?.blob || null, w: v.videoWidth, h: v.videoHeight, duration: isFinite(v.duration) ? v.duration : 0 });
    };
    v.onerror = () => { clearTimeout(t); done({ thumb: null, w: 0, h: 0, duration: 0 }); };
    v.src = url;
  });
}

// ---------------- Sprachnotizen
export class Recorder {
  async start(onLevel) {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const types = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
    this.mime = types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';
    this.rec = new MediaRecorder(this.stream, this.mime ? { mimeType: this.mime } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.ctx = new AudioContext();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.an = this.ctx.createAnalyser(); this.an.fftSize = 1024;
    src.connect(this.an);
    this.levels = [];
    const buf = new Float32Array(this.an.fftSize);
    this.tick = setInterval(() => {
      this.an.getFloatTimeDomainData(buf);
      let s = 0; for (const x of buf) s += x * x;
      const l = Math.min(1, Math.sqrt(s / buf.length) * 4);
      this.levels.push(l); onLevel?.(this.levels);
    }, 100);
    this.started = performance.now();
    this.rec.start(250);
  }

  elapsed() { return this.started ? (performance.now() - this.started) / 1000 : 0; }

  stop() {
    return new Promise((res) => {
      clearInterval(this.tick);
      const duration = this.elapsed();
      this.rec.onstop = () => {
        this.stream.getTracks().forEach((t) => t.stop());
        this.ctx.close();
        const type = (this.rec.mimeType || this.mime || 'audio/webm').split(';')[0];
        res({ blob: new Blob(this.chunks, { type }), mime: type, duration, wave: downsample(this.levels, 60) });
      };
      this.rec.stop();
    });
  }

  cancel() {
    clearInterval(this.tick);
    try { this.rec.stop(); } catch { /* */ }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
  }
}

function downsample(a, n) {
  if (!a.length) return Array(n).fill(0.05);
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = Math.floor(i * a.length / n), e = Math.max(s + 1, Math.floor((i + 1) * a.length / n));
    let m = 0; for (let j = s; j < e && j < a.length; j++) m = Math.max(m, a[j]);
    out.push(Math.round(m * 100) / 100);
  }
  return out;
}

export function drawWave(canvas, wave, progress, color, rest) {
  const dpr = devicePixelRatio || 1;
  const w = canvas.clientWidth || 160, h = canvas.clientHeight || 30;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  const n = wave.length || 1, bw = w / n;
  for (let i = 0; i < n; i++) {
    const v = Math.max(0.08, wave[i] || 0);
    const bh = Math.max(2, v * h);
    g.fillStyle = i / n <= progress ? color : rest;
    g.fillRect(i * bw + bw * 0.2, (h - bh) / 2, Math.max(1, bw * 0.6), bh);
  }
}

export function extOf(name) { const m = /\.([A-Za-z0-9]{1,6})$/.exec(name || ''); return m ? m[1].toUpperCase() : 'DATEI'; }
