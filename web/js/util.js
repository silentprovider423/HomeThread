// Kleine Hilfen: DOM-Bau ohne innerHTML (alles Fremde landet als Text im DOM), Symbole, Formatierung.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k in el && k !== 'list' && k !== 'form') { try { el[k] = v; } catch { el.setAttribute(k, v); } }
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  add(el, kids);
  return el;
}

function add(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) add(el, k);
    else el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}

// ---------------- Gerät: Handy-Aufteilung (eine Spalte) und Bedienung mit dem Finger. Dieselbe Abfrage steht in app.css.
const phoneQuery = matchMedia('(max-width: 760px), (max-height: 500px) and (pointer: coarse)');
export const isPhone = () => phoneQuery.matches;
export const onPhoneChange = (fn) => phoneQuery.addEventListener('change', fn);
export const isTouch = matchMedia('(pointer: coarse)').matches;
/** Eingabetaste legt ab? Am Handy gibt es kein Umschalt+Enter, dort macht sie ohne eigene Einstellung eine neue Zeile. */
export const enterSends = () => { const v = localStorage.getItem('ht.enterSends'); return v == null ? !isTouch : v !== '0'; };

/** Sichtbare Höhe an die Bildschirmtastatur anpassen: iOS legt sie über die Seite, statt die Seite zu verkleinern. */
export function trackKeyboard() {
  const vv = window.visualViewport; if (!vv || !isTouch) return;
  const root = document.documentElement;
  const set = () => {
    if (vv.scale > 1.05) return;
    const gone = root.clientHeight - vv.height;   // innerHeight schrumpft unter iOS 26 mit der Tastatur mit
    // mit Bluetooth-Tastatur zeigt iOS nur die schmale Zusatzleiste (gut 50 px)
    const open = gone > 120 || (gone > 30 && !!document.activeElement?.matches('input, textarea, [contenteditable]'));
    root.classList.toggle('kb', open);
    if (open) { root.style.setProperty('--vh', vv.height + 'px'); root.style.setProperty('--vtop', vv.offsetTop + 'px'); }
    else { root.style.removeProperty('--vh'); root.style.removeProperty('--vtop'); }
  };
  vv.addEventListener('resize', set);
  vv.addEventListener('scroll', set);
}

/** Finger-Bedienung: gedrückt halten → long({x, y}), nach rechts wischen → swipe() */
export function touchable(el, { long, swipe }) {
  if (!isTouch) return;
  let x = 0, y = 0, dx = 0, timer = 0, mode = '';
  const reset = () => { clearTimeout(timer); el.style.transform = ''; el.style.transition = ''; };
  el.addEventListener('touchstart', (e) => {
    reset(); mode = ''; dx = 0;
    if (e.touches.length > 1 || e.target.closest('input, textarea')) { mode = 'off'; return; }
    x = e.touches[0].clientX; y = e.touches[0].clientY;
    if (long) timer = setTimeout(() => { mode = 'long'; navigator.vibrate?.(12); long({ x, y }); }, 430);
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (mode === 'off' || mode === 'long') return;
    dx = e.touches[0].clientX - x; const dy = e.touches[0].clientY - y;
    if (Math.hypot(dx, dy) > 9) clearTimeout(timer);
    // ganz links beginnt die Zurück-Geste des Systems
    if (!mode && swipe && x > 30 && dx > 12 && dx > Math.abs(dy) * 1.6) mode = 'swipe';
    else if (!mode && Math.abs(dy) > 12) mode = 'off';
    if (mode === 'swipe') el.style.transform = `translateX(${Math.max(0, Math.min(72, dx))}px)`;
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    clearTimeout(timer);
    if (mode === 'long') e.preventDefault();   // sonst löst das Loslassen noch einen Klick aus
    if (mode === 'swipe') { reset(); el.style.transition = 'transform .15s'; if (dx > 55) { e.preventDefault(); swipe(); } }
  });
  el.addEventListener('touchcancel', () => { mode = 'off'; reset(); });
}
/** Kontextmenü-Ereignis eines Fingers (Android)? Das übernimmt touchable(). */
export const fromFinger = (e) => isTouch && e.pointerType !== 'mouse';

const SVGNS = 'http://www.w3.org/2000/svg';
// Linien-Symbole (24er Raster)
const ICONS = {
  chat: 'M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9l-5 4V6a1 1 0 0 1 1-1z',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z',
  archive: 'M3 4h18v4H3zM5 8v11h14V8M10 12h4',
  gear: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-2.7-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3.6 15H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.1-2.7l-.1-.1A2 2 0 1 1 6.9 5.4l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V4a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V10a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z',
  compose: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3',
  plus: 'M12 5v14M5 12h14',
  send: 'M12 19V5M5 12l7-7 7 7',
  mic: 'M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM19 11a7 7 0 0 1-14 0M12 18v3',
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14.5s1.3 2 3.5 2 3.5-2 3.5-2M9 9.5h.01M15 9.5h.01',
  close: 'M18 6 6 18M6 6l12 12',
  back: 'M15 18l-6-6 6-6',
  next: 'M9 18l6-6-6-6',
  up: 'M18 15l-6-6-6 6',
  down: 'M6 9l6 6 6-6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  chev: 'M6 9l6 6 6-6',
  pin: 'M15 3l6 6-3 1-4 4 1 5-2 2-4-4-5 5M9 11 4 6',
  reply: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  forward: 'M15 14l5-5-5-5M20 9H9.5A5.5 5.5 0 0 0 4 14.5V20',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
  speak: 'M11 5 6 9H3v6h3l5 4zM16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12',
  bell: 'M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  check: 'M20 6 9 17l-5-5',
  checks: 'M2 12l5 5L18 6M13 17l1 0L22 6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  warn: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  photo: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.5 9.5h.01',
  file: 'M14 3H6v18h12V7zM14 3v4h4',
  map: 'M12 21s-6-5.3-6-11a6 6 0 0 1 12 0c0 5.7-6 11-6 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  poll: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  list: 'M9 6h12M9 12h12M9 18h12M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2',
  play: 'M7 4v16l13-8z',
  pause: 'M7 4h4v16H7zM14 4h4v16h-4z',
  stop: 'M6 6h12v12H6z',
  download: 'M12 4v12M6 11l6 6 6-6M4 20h16',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
  users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 7.5M22 21a7 7 0 0 0-4-6.3',
  mute: 'M11 5 6 9H3v6h3l5 4zM23 9l-6 6M17 9l6 6',
  sync: 'M21 12a9 9 0 0 1-15.5 6.3L3 16M3 12A9 9 0 0 1 18.5 5.7L21 8M21 3v5h-5M3 21v-5h5',
  select: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6',
  logout: 'M9 21H5V3h4M16 17l5-5-5-5M21 12H9',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4',
  image: 'M3 5h18v14H3zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 19',
  export: 'M12 3v12M7 8l5-5 5 5M5 21h14',
  eraser: 'M20 20H9l-6-6 10-10 7 7-6 6M6 11l7 7',
  wall: 'M3 3h18v18H3zM3 9h18M3 15h18M9 3v6M15 9v6M9 15v6',
  zoom: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3M11 8v6M8 11h6',
};

export function icon(name, cls = '') {
  const s = document.createElementNS(SVGNS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'i ' + cls);
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVGNS, 'path');
  p.setAttribute('d', ICONS[name] || ICONS.info);
  s.append(p);
  if (name === 'star' && cls.includes('fill')) { s.style.fill = 'currentColor'; }
  if (name === 'pin' && cls.includes('fill')) { s.style.fill = 'currentColor'; }
  return s;
}

export function uuid() {
  return crypto.randomUUID().toLowerCase();
}

export const nowSec = () => Date.now() / 1000;

// Personen-/Raumfarbe wie Theme.color(for:) der App (FNV-1a)
const COLORS = [[0xFF8F00, 0xFFCA28], [0x1565C0, 0x42A5F5], [0x0097A7, 0x26C6DA], [0xD84315, 0xFF7043],
  [0x7B3AB7, 0x7E57D6], [0x2E7D32, 0x66BB6A], [0x283593, 0x6371FF], [0x0288D1, 0x4FC3F7],
  [0x7CB342, 0x8BC34A], [0x9E9D24, 0x9E9D24], [0xEF6C00, 0xFFA726], [0xAD1457, 0xEC407A],
  [0xAC24AA, 0xAB47BC], [0xC62828, 0xEF5350], [0x00796B, 0x26A69A], [0xF9A800, 0xFFF176]];
export function isDark() {
  const t = document.documentElement.dataset.theme;
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
}
export function colorFor(key) {
  let x = 2166136261 >>> 0;
  for (const b of new TextEncoder().encode(key || '')) { x = Math.imul((x ^ b) >>> 0, 16777619) >>> 0; }
  const c = COLORS[(x % 0x7FFFFFFF) % COLORS.length];
  return '#' + (isDark() ? c[1] : c[0]).toString(16).padStart(6, '0');
}

export function initials(t) {
  const w = (t || '?').trim().split(/\s+/).filter(Boolean);
  const s = w.length > 1 ? w[0][0] + w[1][0] : (w[0] || '?').slice(0, 2);
  return s.toUpperCase();
}

// ---------------- Zeit
const dayFmt = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short' });
const dayYFmt = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const wdFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'long' });
const longFmt = new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fullFmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'medium' });

function startOfDay(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
export function fmtTime(sec) { return timeFmt.format(new Date(sec * 1000)); }
export function fmtFull(sec) { return fullFmt.format(new Date(sec * 1000)); }
export function fmtListDate(sec) {
  const d = new Date(sec * 1000), today = startOfDay(new Date());
  const diff = (today - startOfDay(d)) / 86400000;
  if (diff === 0) return timeFmt.format(d);
  if (diff === 1) return 'Gestern, ' + timeFmt.format(d);
  if (diff < 7) return cap(wdFmt.format(d)) + ', ' + timeFmt.format(d);
  return (d.getFullYear() === today.getFullYear() ? dayFmt : dayYFmt).format(d) + ', ' + timeFmt.format(d);
}
export function fmtDay(sec) {
  const d = new Date(sec * 1000), today = startOfDay(new Date());
  const diff = (today - startOfDay(d)) / 86400000;
  if (diff === 0) return 'Heute';
  if (diff === 1) return 'Gestern';
  return longFmt.format(d);
}
export function dayKey(sec) { const d = new Date(sec * 1000); return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate(); }
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
export function fmtDur(s) {
  s = Math.max(0, Math.round(s || 0));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
export function fmtSize(n) {
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0; while (n >= 1000 && i < 3) { n /= 1000; i++; }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i];
}

// ---------------- Text: Links, **fett**, _kursiv_, `code`, @Erwähnungen
const LINK_RE = /(homethread:\/\/entry\/[A-Za-z0-9-]+\/[A-Za-z0-9-]+|https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]}»“]|www\.[^\s<>"']+[^\s<>"'.,;:!?)\]}»“])/gi;

export function richText(text, onEntryLink) {
  const frag = document.createDocumentFragment();
  // Markdown-Links [Text](URL) zuerst
  const parts = [];
  const md = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+|homethread:\/\/[^\s)]+)\)/g;
  let last = 0, m;
  while ((m = md.exec(text))) {
    if (m.index > last) parts.push({ t: text.slice(last, m.index) });
    parts.push({ t: m[1], href: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ t: text.slice(last) });
  for (const p of parts) {
    if (p.href) { frag.append(linkEl(p.href, p.t, onEntryLink)); continue; }
    let i = 0;
    for (const lm of p.t.matchAll(LINK_RE)) {
      if (lm.index > i) inline(frag, p.t.slice(i, lm.index));
      const raw = lm[0];
      frag.append(linkEl(/^www\./i.test(raw) ? 'https://' + raw : raw, raw, onEntryLink));
      i = lm.index + raw.length;
    }
    if (i < p.t.length) inline(frag, p.t.slice(i));
  }
  return frag;
}

function linkEl(href, label, onEntryLink) {
  const a = h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label);
  if (href.startsWith('homethread://')) {
    a.removeAttribute('target');
    a.addEventListener('click', (e) => { e.preventDefault(); onEntryLink?.(href); });
  }
  return a;
}

function inline(frag, s) {
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`|(?<![\w*])_[^_\n]+_(?!\w)|(?<![\w*])\*[^*\n]+\*(?!\w)|(?<![\w@])@[\p{L}\p{N}_.-]+)/gu;
  let i = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > i) frag.append(s.slice(i, m.index));
    const t = m[0];
    if (t.startsWith('**')) frag.append(h('b', null, t.slice(2, -2)));
    else if (t.startsWith('`')) frag.append(h('code', null, t.slice(1, -1)));
    else if (t.startsWith('@')) frag.append(h('span', { class: 'mention' }, t));
    else frag.append(h('i', null, t.slice(1, -1)));
    i = m.index + t.length;
  }
  if (i < s.length) frag.append(s.slice(i));
}

export function firstWebLink(text) {
  for (const m of (text || '').matchAll(LINK_RE)) if (!m[0].startsWith('homethread')) return m[0];
  return null;
}

// 1–3 Emoji ohne weiteren Text → groß
export function largeEmojiCount(text) {
  const t = (text || '').replace(/\s/g, '');
  if (!t || t.length > 40) return 0;
  const seg = [...new Intl.Segmenter('de', { granularity: 'grapheme' }).segment(t)].map((x) => x.segment);
  if (seg.length > 3) return 0;
  return seg.every((g) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g)) ? seg.length : 0;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function toast(text, ms = 2200) {
  const el = h('div', { class: 'toast', role: 'status' }, text);
  document.body.append(el);
  setTimeout(() => el.remove(), ms);
}

export async function sha256Hex(blob) {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function saveLink(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** Datei sichern. Am Handy über das Teilen-Menü des Systems (In Dateien/Fotos sichern, öffnen in …), sonst als Download. */
export async function download(blob, name) {
  if (isTouch && navigator.canShare) {
    const f = new File([blob], name, { type: blob.type || 'application/octet-stream' });
    if (navigator.canShare({ files: [f] })) {
      try { await navigator.share({ files: [f] }); return; }
      catch (e) {
        if (e.name === 'AbortError') return;
        // Laden hat zu lange gedauert, der Browser will einen frischen Fingertipp
        const { sheet } = await import('./ui.js');
        sheet({ title: 'Datei bereit', body: h('p', { style: { margin: 0 } }, name),
          actions: [{ label: 'Öffnen oder sichern', primary: true, run: () => navigator.share({ files: [f] }).catch((x) => { if (x.name !== 'AbortError') saveLink(blob, name); }) }] });
        return;
      }
    }
  }
  saveLink(blob, name);
}

export async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch { return false; }
}
