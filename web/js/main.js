// Einstieg: Anmeldung, Grundgerüst (Leiste | Liste | Chat), Chat-Liste, Gemerkt, Archiv, Einstellungen.
import { h, icon, fmtListDate, debounce, toast, fmtFull, isPhone, isTouch, onPhoneChange, enterSends, trackKeyboard, touchable, fromFinger, isDark } from './util.js';
import { Api, errorText } from './api.js';
import { Store, clearBlobCache } from './store.js';
import { LocalDB } from './db.js';
import { avatar, menu, sheet, field, confirmSheet, promptSheet, closeTop } from './ui.js';
import { ChatView, previewText } from './chat.js';
import { newRoomSheet } from './sheets.js';

const SESSION = 'ht.session';
const app = { store: null, view: 'chats', roomId: null, query: '', settingsOpen: false, scroll: {}, scrolledAt: 0 };
window.__ht = app; // nur zur Fehlersuche in der Konsole

applyTheme();
trackKeyboard();
boot();

function applyTheme() {
  const t = localStorage.getItem('ht.theme') || 'auto';
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  // Streifen über der App; als Home-Bildschirm-App übernimmt iOS ihn erst beim nächsten Start
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isDark() ? '#151513' : '#F3F4F6');
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { applyTheme(); if (app.store) renderList(); });

async function boot() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(SESSION) || 'null'); } catch { s = null; }
  if (!s?.token) return showLogin();
  try {
    app.store = await Store.open(s);
  } catch (e) {
    document.getElementById('app').replaceChildren(h('div', { class: 'boot' }, 'Lokaler Speicher nicht verfügbar: ' + e.message));
    return;
  }
  app.store.addEventListener('unauthorized', () => signOut(false, 'Dieses Gerät wurde abgemeldet. Bitte neu anmelden.'));
  app.store.api.onUnauthorized = () => signOut(false, 'Dieses Gerät wurde abgemeldet. Bitte neu anmelden.');
  showShell();
  app.store.start();
  const fromHash = decodeURIComponent(location.hash.slice(1));
  if (isPhone()) history.replaceState(null, '', location.pathname);   // darunter liegt die Liste, damit „Zurück“ dorthin führt
  if (fromHash && app.store.rooms.has(fromHash)) openRoom(fromHash);
}

// ---------------------------------------------------------------- Anmeldung
function deviceName() {
  const ua = navigator.userAgent;
  // iPhones nennen sich „like Mac OS X“, iPads geben sich als Mac aus (aber mit Touch-Bildschirm)
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' :
    /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg(iOS|A)?\//.test(ua) ? 'Edge' : /(Firefox|FxiOS)\//.test(ua) ? 'Firefox' : /(Chrome|CriOS)\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `Web (${br}${os ? ', ' + os : ''})`;
}

function showLogin(reason) {
  const user = h('input', { type: 'text', autocomplete: 'username', autocapitalize: 'off', spellcheck: false });
  const pw = h('input', { type: 'password', autocomplete: 'current-password' });
  const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 8, placeholder: '123456' });
  const dev = h('input', { type: 'text', value: deviceName() });
  const err = h('div', { class: 'err' }, reason || '');
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Anmelden');
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = ''; btn.disabled = true;
    try {
      const r = await Api.login(user.value.trim(), pw.value, code.value.replace(/\s/g, ''), dev.value.trim() || deviceName());
      localStorage.setItem(SESSION, JSON.stringify({ token: r.token, device_id: r.device_id, user: r.user }));
      pw.value = '';
      boot();
    } catch (ex) { err.textContent = errorText(ex); } finally { btn.disabled = false; }
  } },
  field('Benutzername', user), field('Passwort', pw), field('Code aus der Authenticator-App', code), field('Name dieses Geräts', dev), err, btn);
  const card = h('div', { class: 'card' },
    h('h1', null, h('b', null, 'HOME'), h('span', null, 'THREAD')),
    h('p', null, 'Deine Notizen als Chats – auf deinem eigenen Server.'), form,
    h('div', { class: 'alt' }, h('button', { class: 'link-btn', type: 'button', onclick: resetSheet }, 'Passwort vergessen?')));
  document.getElementById('app').replaceChildren(h('div', { class: 'login' }, card));
  if (!isTouch) setTimeout(() => user.focus(), 50);
}

function resetSheet() {
  const u = h('input', { type: 'text', autocapitalize: 'off' });
  const c = h('input', { type: 'text', inputmode: 'numeric', maxlength: 8 });
  const p = h('input', { type: 'password', autocomplete: 'new-password' });
  const err = h('div', { class: 'err' });
  sheet({ title: 'Passwort zurücksetzen', body: h('div', null,
    h('p', { class: 'muted' }, 'Mit dem Code aus deiner Authenticator-App setzt du ein neues Passwort. Danach sind alle Geräte abgemeldet.'),
    field('Benutzername', u), field('Code aus der Authenticator-App', c), field('Neues Passwort (mind. 10 Zeichen)', p), err),
  actions: [{ label: 'Passwort setzen', primary: true, run: async () => {
    try { await Api.reset(u.value.trim(), c.value.trim(), p.value); toast('Passwort geändert – jetzt anmelden.'); }
    catch (e) { err.textContent = errorText(e); return false; }
  } }] });
}

async function signOut(revoke = true, reason) {
  const s = app.store;
  app.store = null;
  if (s) {
    s.stop();
    if (revoke) { try { await s.api.logout(); } catch { /* */ } }
    s.db.db.close();
    await LocalDB.remove(s.db.name);
    for (const k of Object.keys(localStorage)) if (k.startsWith('ht.' + s.me + '.')) localStorage.removeItem(k);
  }
  localStorage.removeItem(SESSION);
  await clearBlobCache();
  chat = null;
  showLogin(reason);
}

// ---------------------------------------------------------------- Grundgerüst
let shell, railEl, listEl, mainEl, chat = null;

function showShell() {
  railEl = h('nav', { id: 'rail' });
  listEl = h('section', { id: 'list' });
  mainEl = h('main', { id: 'main' });
  shell = h('div', { id: 'shell' }, railEl, listEl, mainEl);
  document.getElementById('app').replaceChildren(shell);
  const st = app.store;
  const rerender = debounce(() => {
    // nicht unter dem Finger neu aufbauen; am Handy ist die Liste hinter einem offenen Chat unsichtbar
    if (Date.now() - app.scrolledAt < 300) return rerender();
    renderRail();
    if (!(isPhone() && shell.classList.contains('chat-open'))) renderList();
  }, 60);
  st.addEventListener('change', rerender);
  st.addEventListener('state', () => renderSyncState());
  st.addEventListener('opfailed', (e) => {
    const c = e.detail.code;
    if (c !== 'exists') toast('Nicht übernommen: ' + errorText({ code: c, message: c }));
  });
  renderRail(); renderList(); renderMain();
}

function renderRail() {
  const st = app.store; if (!st) return;
  const unreadRooms = st.summaries(false).filter((s) => s.unread > 0).length;
  const b = (view, ic, label, badge) => h('button', { class: 'rail-btn' + (app.view === view ? ' on' : ''), title: label,
    onclick: () => {
    const was = app.view;
    app.view = view; app.query = ''; app.settingsOpen = false;
    renderRail(); renderList();
    if (view === 'settings' || was === 'settings') renderMain();
  } },
  icon(ic), label, badge ? h('span', { class: 'badge' }, badge) : null);
  railEl.replaceChildren(
    b('chats', 'chat', 'Chats', unreadRooms),
    b('starred', 'star', 'Gemerkt'),
    b('archive', 'archive', 'Archiv'),
    h('div', { class: 'spacer' }),
    b('settings', 'gear', 'Einstellungen'),
    h('div', { class: 'me', style: { marginTop: '10px' }, title: st.session.user.display_name },
      avatar(st, { title: st.session.user.display_name, key: st.me, blob: st.session.user.avatar, size: 36, person: true })));
}

let searchInput;
function renderList() {
  const st = app.store; if (!st) return;
  const v = app.view;
  if (v === 'settings') { listEl.replaceChildren(settingsList()); return; }
  const head = h('div', { class: 'list-head' });
  const title = v === 'chats' ? h('h1', null, h('b', null, 'HOME'), h('span', null, 'THREAD')) : h('h1', null, v === 'starred' ? 'Gemerkt' : 'Archiv');
  const actions = [];
  if (v === 'chats') {
    actions.push(h('button', { class: 'icon-btn', title: 'Jetzt abgleichen', onclick: () => st.syncSoon() }, icon('sync')));
    actions.push(h('button', { class: 'icon-btn', title: 'Neuer Chat oder Gruppe (Strg+N)', onclick: (e) => newMenu(e.currentTarget) }, icon('compose')));
  }
  head.append(h('div', { class: 'list-title' }, title, ...actions));
  if (v !== 'starred') {
    const keep = document.activeElement === searchInput;
    searchInput = h('input', { type: 'search', placeholder: 'Suchen…', value: app.query, oninput: debounce((e) => { app.query = e.target.value; renderList(); }, 150) });
    head.append(h('div', { class: 'search' }, icon('search'), searchInput));
    if (keep) setTimeout(() => { searchInput.focus(); searchInput.setSelectionRange(9999, 9999); });
  }
  const body = h('div', { class: 'list-body' });
  if (v === 'starred') renderStarred(body);
  else renderRooms(body, v === 'archive');
  listEl.replaceChildren(head, syncStateEl(), body);
  // Stelle in der Liste behalten
  const key = v + '|' + app.query;
  body.scrollTop = app.scroll[key] || 0;
  body.addEventListener('scroll', () => { if (body.offsetParent) { app.scroll[key] = body.scrollTop; app.scrolledAt = Date.now(); } }, { passive: true });
}

function syncStateEl() {
  const st = app.store;
  const el = h('div', { class: 'sync-state', id: 'syncstate' });
  fillSyncState(el, st);
  return el;
}
function renderSyncState() { const el = document.getElementById('syncstate'); if (el && app.store) fillSyncState(el, app.store); }
function fillSyncState(el, st) {
  el.className = 'sync-state' + (st.state === 'offline' || st.state === 'error' ? ' off' : st.state === 'syncing' ? ' busy' : '');
  const t = st.state === 'offline' ? 'Offline – Änderungen warten' : st.state === 'error' ? 'Abgleich-Fehler' :
    st.state === 'syncing' ? 'Abgleich läuft …' : 'Abgeglichen';
  el.replaceChildren(h('span', { class: 'dot' }), t + (st.pending ? ` · ${st.pending} warten` : ''));
}

function renderRooms(body, archived) {
  const st = app.store;
  const q = app.query.trim().toLowerCase();
  let list = st.summaries(archived);
  if (q) list = list.filter((s) => s.room.title.toLowerCase().includes(q));
  if (!list.length && !q) body.append(h('div', { class: 'empty-main', style: { padding: '40px 20px' } },
    archived ? 'Keine archivierten Chats.' : isTouch ? 'Noch keine Chats. Oben rechts auf den Stift tippen.' : 'Noch keine Chats. Lege mit Strg+N einen an.'));
  if (q && list.length) body.append(h('div', { class: 'list-section' }, 'Chats'));
  for (const s of list) body.append(roomRow(s));
  if (q.length >= 2) {
    const hits = st.search(q, 150).filter((m) => !archived || st.roomState(m.room_id).archived);
    body.append(h('div', { class: 'list-section' }, `Einträge (${hits.length})`));
    for (const m of hits) {
      const r = st.rooms.get(m.room_id);
      body.append(h('div', { class: 'hit', onclick: () => openRoom(m.room_id, m.id) },
        h('div', { class: 'row' }, h('span', { class: 'h-room grow ell' }, r?.title || ''), h('span', { class: 'small muted' }, fmtListDate(m.created_at))),
        h('div', { class: 'h-body' }, highlight(previewText(st, m), q))));
    }
  }
}

function highlight(text, q) {
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return text;
  const from = Math.max(0, i - 40);
  return [from ? '…' : '', text.slice(from, i), h('mark', null, text.slice(i, i + q.length)), text.slice(i + q.length, i + q.length + 160)];
}

function roomRow(s) {
  const st = app.store, r = s.room;
  const last = s.last;
  let sub;
  if (s.draft) sub = [h('span', { style: { color: 'var(--danger)' } }, 'Entwurf: '), s.draft];
  else if (last) sub = [(last.author_id === st.me ? 'Ich: ' : st.userName(last.author_id) + ': '), previewText(st, last)];
  else sub = 'Noch keine Einträge';
  const statusIcon = last && last.author_id === st.me ? (last.pending || !last.seq ? icon('clock') : icon('checks')) : null;
  const row = h('div', { class: 'room-row' + (app.roomId === r.id ? ' on' : '') + (s.unread ? ' unread' : ''), dataset: { id: r.id },
    onclick: () => openRoom(r.id),
    oncontextmenu: (e) => { e.preventDefault(); if (!fromFinger(e)) roomMenu(s, { x: e.clientX, y: e.clientY }); } },
  avatar(st, { title: r.title, key: r.id, blob: r.avatar, size: 46, badge: s.unread }),
  h('div', { class: 'main' },
    h('div', { class: 'top' }, h('span', { class: 'title ell' }, r.title),
      h('span', { class: 'flags' }, s.state.muted ? icon('mute') : null, s.state.pinned ? icon('pin', 'pin fill') : null)),
    h('div', { class: 'sub' }, h('span', { class: 'ell' }, sub), h('span', { class: 'time' }, last ? fmtListDate(last.created_at) : fmtListDate(r.created_at)), statusIcon)));
  touchable(row, { long: (at) => roomMenu(s, at) });
  return row;
}

function roomMenu(s, at) {
  const st = app.store, id = s.room.id;
  menu([
    { label: s.state.pinned ? 'Nicht mehr anheften' : 'Anheften', icon: 'pin', run: () => st.setRoomState(id, { pinned: !s.state.pinned }) },
    { label: s.unread ? 'Als gesehen markieren' : 'Als neu markieren', icon: 'check', run: () => (s.unread ? st.markRead(id) : st.markUnread(id)) },
    { label: s.state.muted ? 'Stummschaltung aufheben' : 'Stummschalten', icon: 'mute', run: () => st.setRoomState(id, { muted: !s.state.muted }) },
    { label: s.state.archived ? 'Aus dem Archiv holen' : 'Archivieren', icon: 'archive', run: () => { st.setRoomState(id, { archived: !s.state.archived }); if (app.roomId === id) closeRoom(); } },
    '-',
    { label: 'Löschen …', icon: 'trash', danger: true, run: async () => {
      if (await confirmSheet('Wirklich löschen?', 'Der Raum und alle Einträge werden auf allen Geräten und auf dem Server gelöscht.')) {
        await st.deleteRoom(id); if (app.roomId === id) closeRoom();
      }
    } },
  ], at);
}

function newMenu(at) {
  menu([
    { label: 'Neuer Chat', icon: 'chat', run: () => newRoom('chat') },
    { label: 'Neue Gruppe', icon: 'users', run: () => newRoom('group') },
  ], at);
}

function newRoom(kind) {
  newRoomSheet(app.store, kind, (id) => { app.view = 'chats'; renderRail(); openRoom(id); });
}

function renderStarred(body) {
  const st = app.store;
  const list = st.starredMessages();
  if (!list.length) { body.append(h('div', { class: 'empty-main', style: { padding: '40px 20px' } }, 'Noch nichts gemerkt. Im Menü eines Eintrags: „Merken“.')); return; }
  for (const m of list) {
    const r = st.rooms.get(m.room_id);
    body.append(h('div', { class: 'hit', onclick: () => openRoom(m.room_id, m.id) },
      h('div', { class: 'row' }, h('span', { class: 'h-room grow ell' }, r?.title || ''), h('span', { class: 'small muted' }, fmtListDate(m.created_at))),
      h('div', { class: 'h-body' }, previewText(st, m))));
  }
}

// ---------------------------------------------------------------- Chat öffnen
export function openRoom(id, jumpTo) {
  if (!app.store?.rooms.has(id)) return;
  if (app.view === 'settings') { app.view = 'chats'; renderRail(); renderList(); }
  if (app.roomId === id && chat) { if (jumpTo) chat.jump(jumpTo); return; }
  app.roomId = id;
  enter('#' + encodeURIComponent(id));
  renderMain(jumpTo);
  for (const el of listEl.querySelectorAll('.room-row')) el.classList.toggle('on', el.dataset.id === id);
}

// Am Handy ist ein offener Chat (oder eine Einstellungs-Seite) ein eigener Schritt im Verlauf des Browsers:
// Zurück-Taste und Wischgeste führen zur Liste statt aus der App.
let skipPop = false;
function enter(hash) {
  if (isPhone() && !history.state?.ht) history.pushState({ ht: 1 }, '', hash);
  else history.replaceState(history.state, '', hash);
}
function leave() {
  app.settingsOpen = false;
  if (app.view !== 'settings') app.roomId = null;
  renderMain();
  renderList();
}
function closeRoom() {
  if (!app.roomId && !app.settingsOpen) return;
  leave();
  if (history.state?.ht) { skipPop = true; history.back(); }
  else history.replaceState(null, '', location.pathname);
}
addEventListener('popstate', (e) => {
  if (skipPop) { skipPop = false; return; }
  if (!app.store) return;
  const open = app.settingsOpen ? '#einstellungen' : app.roomId ? '#' + encodeURIComponent(app.roomId) : null;
  if (open && !e.state?.ht && closeTop()) { history.pushState({ ht: 1 }, '', open); return; }   // erst Menü/Blatt/Foto schließen
  if (e.state?.ht) { const id = decodeURIComponent(location.hash.slice(1)); if (app.store.rooms.has(id)) openRoom(id); }
  else if (open) leave();
});
const markOpen = () => shell?.classList.toggle('chat-open', app.view === 'settings' ? (!isPhone() || app.settingsOpen) : !!app.roomId);
onPhoneChange(() => { if (app.store) { markOpen(); renderList(); } });

function renderMain(jumpTo) {
  chat?.destroy(); chat = null;
  markOpen();
  if (app.view === 'settings') { mainEl.replaceChildren(settingsMain()); return; }
  if (!app.roomId) {
    mainEl.replaceChildren(h('div', { class: 'empty-main' }, h('div', null,
      h('div', { style: { fontSize: '22px', fontWeight: 800, letterSpacing: '.05em', marginBottom: '8px' } }, 'HOMETHREAD'),
      'Wähle links einen Chat.', h('br'), h('span', { class: 'small' }, 'Strg+N neuer Chat · Strg+Umschalt+N neue Gruppe · Strg+K Suche'))));
    return;
  }
  chat = new ChatView(app.store, app.roomId, { jumpTo, onClose: closeRoom, openRoom });
  mainEl.replaceChildren(chat.el);
  chat.mounted();
}

// ---------------------------------------------------------------- Einstellungen
let settingsTab = 'general';
function settingsList() {
  const tabs = [['general', 'Allgemein', 'gear'], ['devices', 'Geräte', 'users'], ['account', 'Konto & Passwort', 'user'], ['about', 'Über', 'info']];
  return h('div', null,
    h('div', { class: 'list-head' }, h('div', { class: 'list-title' }, h('h1', null, 'Einstellungen'))),
    h('div', { class: 'list-body' }, tabs.map(([k, l, ic]) => h('div', { class: 'room-row' + (settingsTab === k ? ' on' : ''),
      onclick: () => {
        settingsTab = k; app.settingsOpen = true;
        if (isPhone()) enter('#einstellungen');
        renderList(); renderMain();
      } }, icon(ic), h('div', { class: 'main' }, h('div', { class: 'title' }, l)), h('span', { class: 'phone-only muted' }, icon('next'))))));
}

function settingsMain() {
  const wrap = h('div', { class: 'settings-body' });
  const st = app.store;
  const back = h('button', { class: 'icon-btn', title: 'Zurück', onclick: () => {
    if (isPhone()) return closeRoom();
    app.view = 'chats'; renderRail(); renderList(); renderMain();
  } }, icon('back'));
  const head = h('div', { class: 'chat-head' }, back, h('div', { class: 'who' }, h('div', { class: 't' }, isPhone() ? { general: 'Allgemein', devices: 'Geräte', account: 'Konto & Passwort', about: 'Über' }[settingsTab] : 'Einstellungen')));
  if (settingsTab === 'general') {
    const theme = localStorage.getItem('ht.theme') || 'auto';
    const sel = h('select', { onchange: (e) => { localStorage.setItem('ht.theme', e.target.value); applyTheme(); renderList(); } },
      [['auto', 'Wie das System'], ['light', 'Hell'], ['dark', 'Dunkel']].map(([v, l]) => h('option', { value: v, selected: v === theme }, l)));
    const enter = h('input', { type: 'checkbox', checked: enterSends(),
      onchange: (e) => localStorage.setItem('ht.enterSends', e.target.checked ? '1' : '0') });
    const quick = h('select', { onchange: (e) => localStorage.setItem('ht.quickReaction', e.target.value) },
      ['', '👍', '❤️', '😂', '🙏', '✅'].map((v) => h('option', { value: v, selected: (localStorage.getItem('ht.quickReaction') ?? '👍') === v }, v || 'Aus')));
    const notif = h('input', { type: 'checkbox', checked: localStorage.getItem('ht.notify') === '1', onchange: async (e) => {
      if (e.target.checked && 'Notification' in window && Notification.permission !== 'granted') {
        const p = await Notification.requestPermission();
        if (p !== 'granted') { e.target.checked = false; toast('Benachrichtigungen wurden im Browser nicht erlaubt.'); return; }
      }
      localStorage.setItem('ht.notify', e.target.checked ? '1' : '0');
    } });
    wrap.append(
      h('div', { class: 'sec-title' }, 'Darstellung'),
      field('Erscheinungsbild', sel),
      h('label', { class: 'check-line' }, enter, isTouch ? 'Eingabetaste legt ab (sonst neue Zeile)' : 'Enter legt ab (Umschalt+Enter = neue Zeile)'),
      field((isTouch ? 'Doppeltippen' : 'Doppelklick') + ' auf einen Eintrag = Schnellreaktion', quick),
      h('div', { class: 'sec-title' }, 'Hinweise'),
      isTouch ? '' : h('label', { class: 'check-line' }, notif, 'Benachrichtigen, wenn ein anderes Gerät etwas ablegt und dieser Tab nicht vorne ist'),
      h('p', { class: 'muted small' }, 'Erinnerungen an Einträge melden sich, solange HomeThread in einem Tab geöffnet ist.'));
  } else if (settingsTab === 'devices') {
    const box = h('div', { class: 'list-box' }, h('div', { class: 'lb-row muted' }, 'Lade …'));
    wrap.append(h('div', { class: 'sec-title' }, 'Angemeldete Geräte'), box,
      h('p', { class: 'muted small' }, 'Verlorenes Gerät? Hier einzeln abmelden – es verliert sofort den Zugang.'));
    const load = async () => {
      try {
        const d = (await st.api.devices()).devices;
        st.devices = d;
        box.replaceChildren(...d.map((x) => h('div', { class: 'lb-row' },
          icon(x.platform === 'web' ? 'chat' : x.platform === 'mac' ? 'image' : 'user'),
          h('div', { class: 'grow' }, h('div', null, x.name, x.current ? h('b', { style: { color: 'var(--accent)' } }, ' · dieses Gerät') : null),
            h('div', { class: 'small muted' }, (x.platform || '') + ' · zuletzt ' + fmtFull(x.last_seen))),
          h('button', { class: 'icon-btn', title: 'Umbenennen', onclick: async () => {
            const n = await promptSheet('Gerät umbenennen', 'Name', x.name);
            if (n && n.trim()) { await st.api.renameDevice(x.id, n.trim()); load(); }
          } }, icon('edit')),
          x.current ? null : h('button', { class: 'icon-btn', title: 'Abmelden', onclick: async () => {
            if (await confirmSheet('Gerät abmelden?', `„${x.name}“ verliert sofort den Zugang.`, 'Abmelden')) { await st.api.revokeDevice(x.id); load(); }
          } }, icon('logout')))));
      } catch (e) { box.replaceChildren(h('div', { class: 'lb-row err' }, errorText(e))); }
    };
    load();
  } else if (settingsTab === 'account') {
    const u = st.session.user;
    const cur = h('input', { type: 'password', autocomplete: 'current-password' });
    const neu = h('input', { type: 'password', autocomplete: 'new-password' });
    const code = h('input', { type: 'text', inputmode: 'numeric', maxlength: 8 });
    const err = h('div', { class: 'err' });
    wrap.append(
      h('div', { class: 'sec-title' }, 'Konto'),
      h('div', { class: 'list-box' }, h('div', { class: 'lb-row' }, avatar(st, { title: u.display_name, key: u.id, blob: u.avatar, size: 40, person: true }),
        h('div', null, h('div', { style: { fontWeight: 600 } }, u.display_name), h('div', { class: 'small muted' }, '@' + u.username)))),
      h('div', { class: 'sec-title' }, 'Passwort ändern'),
      field('Aktuelles Passwort', cur), field('Neues Passwort (mind. 10 Zeichen)', neu), field('Code aus der Authenticator-App', code), err,
      h('button', { class: 'btn primary', onclick: async () => {
        err.textContent = '';
        try { await st.api.changePassword(cur.value, neu.value, code.value.trim()); toast('Passwort geändert. Andere Geräte sind abgemeldet.'); cur.value = neu.value = code.value = ''; }
        catch (e) { err.textContent = errorText(e); }
      } }, 'Passwort ändern'),
      h('div', { class: 'sec-title' }, 'Abmelden'),
      h('p', { class: 'muted small' }, 'Löscht die lokalen Daten in diesem Browser. Alles bleibt auf deinem Server.'),
      h('button', { class: 'btn danger', onclick: async () => {
        const n = await st.db.outboxCount();
        const warn = n ? ` ${n} Änderungen sind noch nicht abgeglichen und gehen verloren.` : '';
        if (await confirmSheet('Abmelden?', 'Dieses Gerät wird abgemeldet.' + warn, 'Abmelden')) signOut(true);
      } }, 'Abmelden'));
  } else {
    wrap.append(h('div', { class: 'sec-title' }, 'HomeThread Web'),
      h('p', null, 'Deine Notizen als Chats – gleicher Server und gleiche Daten wie auf iPhone und Mac. Alles liegt zuerst in diesem Browser und wird mit deinem Server abgeglichen; neue Einträge anderer Geräte erscheinen sofort.'),
      h('div', { class: 'sec-title' }, isTouch ? 'Bedienung' : 'Tastenkürzel'),
      h('div', { class: 'list-box' }, (isTouch ? [['Gedrückt halten', 'Menü zu Chat oder Eintrag'], ['Nach rechts wischen', 'Auf einen Eintrag antworten'], ['Doppeltippen', 'Schnellreaktion'], ['Vom linken Rand wischen', 'Zurück']] : [['Strg+N', 'Neuer Chat'], ['Strg+Umschalt+N', 'Neue Gruppe'], ['Strg+K', 'Chats durchsuchen'], ['Strg+F', 'Im Chat suchen'],
        ['Enter / Umschalt+Enter', 'Ablegen / neue Zeile'], ['Strg+V', 'Bild oder Datei einfügen'], ['Esc', 'Antworten/Bearbeiten abbrechen'], ['↑ (leeres Feld)', 'Letzten eigenen Text bearbeiten']])
        .map(([k, v]) => h('div', { class: 'lb-row' }, h('b', { style: { minWidth: '170px' } }, k), v))),
      h('p', { class: 'muted small' }, `Angemeldet als ${st.session.user.username} · Gerät ${st.myDevice.slice(0, 8)} · Lokal: ${st.messages.size} Einträge in ${st.rooms.size} Räumen`));
  }
  return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%' } }, head, wrap);
}

// ---------------------------------------------------------------- Tastatur, Benachrichtigungen
addEventListener('keydown', (e) => {
  if (!app.store) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newRoom(e.shiftKey ? 'group' : 'chat'); }
  else if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); app.view = app.view === 'archive' ? 'archive' : 'chats'; renderRail(); renderList(); searchInput?.focus(); }
  else if (mod && e.key.toLowerCase() === 'f' && chat) { e.preventDefault(); chat.openFind(); }
  else if (mod && e.key.toLowerCase() === 'r' && !e.shiftKey) { e.preventDefault(); app.store.syncSoon(); }
});

// Handys halten die App im Hintergrund an und beenden sie auch: Entwurf vorher sichern, danach sofort abgleichen
document.addEventListener('visibilitychange', () => {
  if (!app.store) return;
  if (document.hidden) chat?.saveDraft(); else app.store.wake();
});
addEventListener('pagehide', () => chat?.saveDraft());

let lastNotified = 0;
setInterval(() => {
  const st = app.store;
  if (!st || localStorage.getItem('ht.notify') !== '1' || !('Notification' in window) || Notification.permission !== 'granted') return;
  if (!document.hidden) { lastNotified = Date.now() / 1000; return; }
  for (const m of st.messages.values()) {
    if (m.server_at && m.server_at > lastNotified && m.device_id !== st.myDevice && !m.deleted && !st.roomState(m.room_id).muted) {
      const r = st.rooms.get(m.room_id);
      let n; try { n = new Notification(r?.title || 'HomeThread', { body: previewText(st, m), tag: m.room_id }); } catch { continue; }   // Handy-Browser
      n.onclick = () => { focus(); openRoom(m.room_id, m.id); };
    }
  }
  lastNotified = Date.now() / 1000;
}, 4000);
