// Gemeinsame Bausteine: Avatar, Kontextmenü, Blätter (Dialoge), Rückfragen, Emoji-Auswahl.
import { h, icon, colorFor, initials, isPhone, isTouch } from './util.js';

export function avatar(store, { title, key, blob, size = 46, person = false, badge = 0 }) {
  const c = colorFor(key || title);
  const el = h('div', { class: 'avatar', style: { width: size + 'px', height: size + 'px', fontSize: Math.round(size * 0.36) + 'px',
    background: `color-mix(in srgb, ${c} 22%, transparent)`, color: c } });
  if (person && !title) el.append(icon('user'));
  else el.append(initials(title));
  if (blob && store) {
    store.blobURL(blob).then((u) => { if (u) { el.textContent = ''; el.append(h('img', { src: u, alt: '' })); if (badge) el.append(h('span', { class: 'badge' }, badge > 99 ? '99+' : badge)); } }).catch(() => {});
  }
  if (badge) el.append(h('span', { class: 'badge' }, badge > 99 ? '99+' : badge));
  return el;
}

// ---------------- Kontextmenü
let openMenu = null, menuBack = null;
export function closeMenu() { openMenu?.remove(); menuBack?.remove(); openMenu = menuBack = null; }
addEventListener('keydown', (e) => { if (e.key === 'Escape' && openMenu) { e.stopPropagation(); closeMenu(); } }, true);
addEventListener('mousedown', (e) => { if (openMenu && !menuBack && !openMenu.contains(e.target)) closeMenu(); }, true);
// am Handy ändert schon die Tastatur Größe und Fokus; dort schließt der Hintergrund
addEventListener('blur', () => { if (!menuBack) closeMenu(); });
addEventListener('resize', () => { if (!menuBack) closeMenu(); });

/** items: [{label, icon, run, danger}|'-'|{node}] ; at: {x,y} oder Element */
export function menu(items, at, head) {
  closeMenu();
  const m = h('div', { class: 'menu', role: 'menu' });
  if (head) m.append(head);
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { m.append(h('div', { class: 'sep' })); continue; }
    if (it.node) { m.append(it.node); continue; }
    m.append(h('button', { class: 'mi' + (it.danger ? ' danger' : ''), role: 'menuitem',
      onclick: (e) => { e.stopPropagation(); closeMenu(); it.run(); } }, it.icon ? icon(it.icon) : null, it.label));
  }
  if (isPhone()) {
    document.activeElement?.blur?.();
    menuBack = h('div', { class: 'menu-back', onclick: closeMenu });
    m.classList.add('bottom');
    document.body.append(menuBack, m);
    openMenu = m;
    return m;
  }
  document.body.append(m);
  let x, y;
  if (at instanceof Element) { const r = at.getBoundingClientRect(); x = r.left; y = r.bottom + 4; } else { x = at.x; y = at.y; }
  const r = m.getBoundingClientRect();
  if (x + r.width > innerWidth - 8) x = innerWidth - r.width - 8;
  if (y + r.height > innerHeight - 8) y = Math.max(8, innerHeight - r.height - 8);
  m.style.left = Math.max(8, x) + 'px'; m.style.top = y + 'px';
  openMenu = m;
  return m;
}

// ---------------- Blätter
const sheets = [];
/** weitere Vollbild-Ebenen (Foto-Betrachter): {close} */
export const layers = [];
/** oberste Ebene schließen (Zurück-Taste/-Geste); true = es war eine offen */
export function closeTop() {
  if (openMenu) { closeMenu(); return true; }
  const top = layers[layers.length - 1] || sheets[sheets.length - 1];
  top?.close();
  return !!top;
}
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && sheets.length && !openMenu) { e.preventDefault(); sheets[sheets.length - 1].close(); }
});

/** sheet({title, body, actions:[{label, primary, danger, run, disabled}], wide, onClose}) */
export function sheet({ title, body, actions = [], wide = false, onClose, cancel = 'Abbrechen', bare = false }) {
  const ov = h('div', { class: 'overlay' });
  const foot = h('div', { class: 'sheet-foot' });
  const s = h('div', { class: 'sheet' + (wide ? ' wide' : ''), role: 'dialog', 'aria-label': title });
  const api = {
    el: s, body,
    close() { ov.remove(); const i = sheets.indexOf(api); if (i >= 0) sheets.splice(i, 1); onClose?.(); },
    buttons: [],
  };
  if (!bare) {
    s.append(h('div', { class: 'sheet-head' },
      h('button', { class: 'icon-btn', onclick: () => api.close(), 'aria-label': 'Schließen' }, icon('close')),
      h('h2', null, title), h('span', { style: { width: '30px' } })));
  }
  s.append(h('div', { class: 'sheet-body' }, body));
  if (actions.length) {
    if (cancel) foot.append(h('button', { class: 'btn', onclick: () => api.close() }, cancel));
    for (const a of actions) {
      const b = h('button', { class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), disabled: !!a.disabled,
        onclick: async () => { b.disabled = true; try { const r = await a.run(api); if (r !== false) api.close(); } finally { b.disabled = false; } } }, a.label);
      api.buttons.push(b);
      foot.append(b);
    }
    s.append(foot);
  }
  ov.append(s);
  // erst beim Loslassen schließen, sonst trifft der Fingertipp noch das, was darunter liegt
  let down = false;
  ov.addEventListener('mousedown', (e) => { down = e.target === ov; });
  ov.addEventListener('click', (e) => { if (down && e.target === ov) api.close(); });
  document.body.append(ov);
  sheets.push(api);
  const first = () => s.querySelector('input:not([type=checkbox]):not([type=file]), textarea, select');
  // am Handy nicht sofort die Tastatur über das Blatt schieben
  if (isTouch) { document.activeElement?.blur?.(); return api; }
  first()?.focus();
  setTimeout(() => { if (!s.contains(document.activeElement)) first()?.focus(); }, 30);
  return api;
}

export function confirmSheet(title, text, label = 'Löschen', danger = true) {
  return new Promise((res) => {
    let ok = false;
    sheet({ title, body: h('p', { style: { margin: 0 } }, text), onClose: () => res(ok),
      actions: [{ label, danger, primary: !danger, run: () => { ok = true; } }] });
  });
}

export function promptSheet(title, label, value = '', { multiline = false, placeholder = '' } = {}) {
  return new Promise((res) => {
    let out = null;
    const inp = multiline ? h('textarea', { rows: 5, value, placeholder }) : h('input', { type: 'text', value, placeholder });
    const s = sheet({ title, body: h('label', { class: 'field' }, h('span', null, label), inp), onClose: () => res(out),
      actions: [{ label: 'Sichern', primary: true, run: () => { out = inp.value; } }] });
    inp.focus();
    if (!multiline) inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { out = inp.value; s.close(); } });
  });
}

export function field(label, input) { return h('label', { class: 'field' }, h('span', null, label), input); }

// ---------------- Emoji
const EMOJI = {
  'Häufig': '👍 👎 ❤️ 😂 😢 🙏 🔥 🎉 👏 😮 😍 🤔 ✅ ❌ ⭐ 💯 🙌 👀 😅 🥲 😊 😉 😎 🤝 💪 🚀 ✨ 📌'.split(' '),
  'Gesichter': '😀 😃 😄 😁 😆 🥹 😂 🤣 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 🤨 🧐 🤓 😎 🥳 😏 😒 😞 😔 😟 😕 🙁 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🫡 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🥴 🤢 🤮 🤧 😷 🤒 🤕 🤑 🤠 😈 👻 💀 🤖 💩'.split(' '),
  'Gesten': '👍 👎 👊 ✊ 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✌️ 🤞 🫶 🤟 🤘 👌 🤌 🤏 👈 👉 👆 👇 ☝️ ✋ 🤚 🖐 🖖 👋 🤙 💪 ✍️ 👀 🧠'.split(' '),
  'Herzen': '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝'.split(' '),
  'Dinge': '📌 📍 📎 📝 📅 📆 ⏰ ⌛ 💡 🔑 🔒 🔓 🛒 🎁 📦 📷 🎥 📱 💻 🖥 ⌚ 📞 ✉️ 📨 💶 💰 💳 🧾 🏠 🏡 🚗 ✈️ 🚆 ⛽ 🍕 🍔 ☕ 🍺 🍷 🎂 ⚽ 🎵 🎮 📚 🩺 💊 🌱 🌞 🌧 ❄️ 🌍'.split(' '),
  'Zeichen': '✅ ☑️ ✔️ ❌ ❎ ⚠️ ❗ ❓ ‼️ ⁉️ 💯 🔴 🟠 🟡 🟢 🔵 🟣 ⚫ ⚪ ⬆️ ⬇️ ➡️ ⬅️ 🔁 🔄 ➕ ➖ ✖️ 🆗 🆕 🔝 🔜'.split(' '),
};
export const QUICK_REACTIONS = ['👍', '👎', '❤️', '😂', '😢', '🙏'];

export function emojiPicker(onPick, recentKey = 'ht.emoji.recent') {
  let recent = [];
  try { recent = JSON.parse(localStorage.getItem(recentKey) || '[]'); } catch { /* */ }
  const body = h('div');
  const pick = (e) => {
    recent = [e, ...recent.filter((x) => x !== e)].slice(0, 27);
    localStorage.setItem(recentKey, JSON.stringify(recent));
    onPick(e);
    s.close();
  };
  const groups = recent.length ? { 'Zuletzt': recent, ...EMOJI } : EMOJI;
  for (const [name, list] of Object.entries(groups)) {
    body.append(h('div', { class: 'sec-title' }, name),
      h('div', { class: 'emoji-grid' }, [...new Set(list)].map((e) => h('button', { onclick: () => pick(e), title: e }, e))));
  }
  if (!isTouch) body.append(h('p', { class: 'muted small' }, 'Alle Emoji: Windows-Taste + Punkt (.) im Eingabefeld.'));
  const s = sheet({ title: 'Emoji', body });
  return s;
}
