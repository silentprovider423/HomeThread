// Blätter/Fenster: neuer Raum, Raum-Infos, Abstimmung, Checkliste, Ort, Weiterleiten, Details, Betrachter,
// Vorschau vor dem Ablegen, Erinnerungen, Hintergrund, Export.
import { h, icon, isTouch, fmtFull, fmtSize, fmtDur, fmtTime, toast, download, colorFor, uuid } from './util.js';
import { sheet, field, avatar, confirmSheet, promptSheet, menu, layers } from './ui.js';
import { prepareImage, squareAvatar, videoInfo } from './media.js';
import { previewText } from './chat.js';

// ---------------------------------------------------------------- Neuer Chat / neue Gruppe
export function newRoomSheet(st, kind, done) {
  const name = h('input', { type: 'text', placeholder: kind === 'group' ? 'z. B. Urlaub Lissabon' : 'z. B. Einkauf' });
  let picture = null;
  const pic = h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' } });
  const fileIn = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    picture = await squareAvatar(f).catch(() => null);
    drawPic();
  } });
  const drawPic = () => {
    const prev = h('div', { class: 'avatar', style: { width: '64px', height: '64px', background: 'var(--search)', cursor: 'pointer' }, onclick: () => fileIn.click() },
      picture ? h('img', { src: URL.createObjectURL(picture) }) : icon('image'));
    pic.replaceChildren(prev, h('button', { class: 'link-btn', onclick: () => fileIn.click() }, picture ? 'Bild ändern' : 'Bild wählen (optional)'), fileIn);
  };
  drawPic();
  const chosen = new Set();
  const people = h('div');
  if (kind === 'group') {
    const others = st.users.filter((u) => u.id !== st.me);
    people.append(h('div', { class: 'sec-title' }, 'Personen (optional)'));
    if (!others.length) people.append(h('p', { class: 'muted small' }, 'Auf deinem Server gibt es (noch) keine weiteren Personen – die Gruppe ist erst einmal nur für dich.'));
    else people.append(h('div', { class: 'list-box' }, others.map((u) => {
      const cb = h('input', { type: 'checkbox', onchange: (e) => (e.target.checked ? chosen.add(u.id) : chosen.delete(u.id)) });
      return h('label', { class: 'lb-row click' }, cb, avatar(st, { title: u.display_name, key: u.id, blob: u.avatar, size: 30, person: true }), u.display_name, h('span', { class: 'muted small' }, '@' + u.username));
    })));
  }
  const s = sheet({ title: kind === 'group' ? 'Neue Gruppe' : 'Neuer Chat',
    body: h('div', null, pic, field('Name', name), people),
    actions: [{ label: 'Anlegen', primary: true, run: async () => {
      const t = name.value.trim();
      if (!t) { name.focus(); return false; }
      const av = picture ? await st.addFile(picture, 'image/jpeg', 'avatar.jpg') : null;
      const id = await st.createRoom(kind, t, { avatar: av, members: [...chosen] });
      done(id);
    } }] });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.buttons[0].click(); });
}

// ---------------------------------------------------------------- Raum-Infos
export function roomInfoSheet(st, roomId, { onLeave, onJump }) {
  const body = h('div');
  const s = sheet({ title: 'Chat-Infos', body, wide: true });
  const draw = () => {
    const r = st.rooms.get(roomId);
    if (!r || r.deleted) { s.close(); return; }
    const myRole = st.members.get(roomId + '|' + st.me)?.role;
    const owner = myRole === 'owner';
    const members = st.roomMembers(roomId);
    const state = st.roomState(roomId);
    const msgs = st.visibleMessages(roomId);
    const media = msgs.filter((m) => m.kind === 'image' || m.kind === 'video').slice(-60).reverse();
    const files = msgs.filter((m) => m.kind === 'file').slice(-30).reverse();
    const fileIn = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const b = await squareAvatar(f).catch(() => null);
      if (!b) { toast('Bild konnte nicht gelesen werden.'); return; }
      const id = await st.addFile(b, 'image/jpeg', 'avatar.jpg');
      await st.updateRoom(roomId, { avatar: id });
      draw();
    } });
    body.replaceChildren(
      h('div', { style: { textAlign: 'center' } },
        h('div', { style: { display: 'inline-block', cursor: 'pointer' }, title: 'Bild ändern', onclick: () => fileIn.click() },
          avatar(st, { title: r.title, key: r.id, blob: r.avatar, size: 96 })), fileIn,
        h('div', { style: { fontSize: '20px', fontWeight: 600, marginTop: '8px' } }, r.title),
        h('div', { class: 'muted small' }, (r.kind === 'group' ? 'Gruppe' : 'Chat') + ' · ' + (members.length > 1 ? members.length + ' Mitglieder' : 'nur ich') + ' · angelegt ' + fmtFull(r.created_at)),
        h('div', { style: { display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '10px', flexWrap: 'wrap' } },
          h('button', { class: 'btn', onclick: async () => { const t = await promptSheet('Umbenennen', 'Name', r.title); if (t && t.trim()) { await st.updateRoom(roomId, { title: t.trim() }); draw(); } } }, 'Umbenennen'),
          r.avatar ? h('button', { class: 'btn', onclick: async () => { await st.updateRoom(roomId, { avatar: null }); draw(); } }, 'Bild entfernen') : null,
          h('button', { class: 'btn', onclick: async () => { await st.updateRoom(roomId, { kind: r.kind === 'group' ? 'chat' : 'group' }); draw(); } }, r.kind === 'group' ? 'In Chat umwandeln' : 'In Gruppe umwandeln'))),
      h('div', { class: 'sec-title' }, 'Beschreibung'),
      h('div', { class: 'list-box' }, h('div', { class: 'lb-row click', onclick: async () => {
        const t = await promptSheet('Beschreibung', 'Worum geht es in diesem Raum?', r.about || '', { multiline: true });
        if (t !== null) { await st.updateRoom(roomId, { about: t.trim() }); draw(); }
      } }, h('span', { class: 'grow', style: { whiteSpace: 'pre-wrap' } }, r.about || h('span', { class: 'muted' }, 'Beschreibung hinzufügen …')), icon('edit'))),
      h('div', { class: 'sec-title' }, 'Einstellungen'),
      h('div', { class: 'list-box' },
        toggleRow('Oben anheften', state.pinned, (v) => st.setRoomState(roomId, { pinned: v })),
        toggleRow('Stummschalten', state.muted, (v) => st.setRoomState(roomId, { muted: v })),
        toggleRow('Archiviert', state.archived, (v) => st.setRoomState(roomId, { archived: v }))),
      h('div', { class: 'sec-title' }, `Mitglieder (${members.length})`),
      h('div', { class: 'list-box' }, members.map((m) => h('div', { class: 'lb-row' },
        avatar(st, { title: m.display_name, key: m.user_id, blob: m.user_avatar, size: 32, person: true }),
        h('div', { class: 'grow' }, m.user_id === st.me ? 'Ich' : m.display_name, h('span', { class: 'muted small' }, m.role === 'owner' ? ' · Ersteller' : '')),
        owner && m.user_id !== st.me ? h('button', { class: 'icon-btn', title: 'Entfernen', onclick: async () => {
          if (await confirmSheet('Aus dem Raum entfernen?', `${m.display_name} sieht den Raum danach nicht mehr.`, 'Entfernen')) { await st.removeMember(roomId, m.user_id); draw(); }
        } }, icon('close')) : null)),
      owner ? h('div', { class: 'lb-row click', onclick: () => addMemberMenu(st, roomId, draw) }, icon('plus'), h('span', { class: 'link-btn' }, 'Person hinzufügen')) : null),
      media.length ? h('div', null, h('div', { class: 'sec-title' }, `Medien (${media.length})`),
        h('div', { class: 'media-grid' }, media.map((m) => {
          const t = h('div', { class: 'thumb', onclick: () => mediaViewer(st, m, msgs) });
          st.blobURL(m.thumb || m.attachment).then((u) => t.append(h('img', { src: u, loading: 'lazy' }))).catch(() => {});
          if (m.kind === 'video') t.append(h('div', { class: 'play' }, h('span', null, icon('play'))));
          return t;
        }))) : null,
      files.length ? h('div', null, h('div', { class: 'sec-title' }, 'Dateien'),
        h('div', { class: 'list-box' }, files.map((m) => h('div', { class: 'lb-row click', onclick: () => { s.close(); onJump(m.id); } },
          icon('file'), h('span', { class: 'grow ell' }, m.payload?.filename || 'Datei'), h('span', { class: 'small muted' }, fmtSize(m.payload?.size)))))) : null,
      h('div', { class: 'sec-title' }, 'Aktionen'),
      h('div', { class: 'list-box' },
        h('div', { class: 'lb-row click', onclick: () => exportRoom(st, roomId) }, icon('export'), 'Als Text exportieren'),
        h('div', { class: 'lb-row click', onclick: async () => {
          if (await confirmSheet('Alle Einträge löschen?', 'Alle Einträge dieses Raums werden auf allen Geräten gelöscht. Der Raum bleibt.')) { await st.clearRoom(roomId); draw(); }
        } }, icon('eraser'), h('span', { style: { color: 'var(--danger)' } }, 'Alle Einträge löschen')),
        !owner ? h('div', { class: 'lb-row click', onclick: async () => {
          if (await confirmSheet('Raum verlassen?', 'Du siehst den Raum danach nicht mehr.', 'Verlassen')) { await st.removeMember(roomId, st.me); s.close(); onLeave(); }
        } }, icon('logout'), h('span', { style: { color: 'var(--danger)' } }, 'Raum verlassen')) : null,
        owner ? h('div', { class: 'lb-row click', onclick: async () => {
          if (await confirmSheet('Wirklich löschen?', 'Der Raum und alle Einträge werden auf allen Geräten und auf dem Server gelöscht.')) { await st.deleteRoom(roomId); s.close(); onLeave(); }
        } }, icon('trash'), h('span', { style: { color: 'var(--danger)' } }, 'Raum löschen')) : null));
  };
  draw();
}

function toggleRow(label, on, set) {
  const cb = h('input', { type: 'checkbox', checked: on, onchange: (e) => set(e.target.checked) });
  return h('label', { class: 'lb-row click' }, h('span', { class: 'grow' }, label), cb);
}

function addMemberMenu(st, roomId, redraw) {
  const present = new Set(st.roomMembers(roomId).map((m) => m.user_id));
  const cand = st.users.filter((u) => !present.has(u.id));
  if (!cand.length) { toast('Keine weiteren Personen auf deinem Server.'); return; }
  const body = h('div', { class: 'list-box' }, cand.map((u) => h('div', { class: 'lb-row click', onclick: async () => { await st.addMember(roomId, u); s.close(); redraw(); } },
    avatar(st, { title: u.display_name, key: u.id, blob: u.avatar, size: 30, person: true }), u.display_name, h('span', { class: 'muted small' }, '@' + u.username))));
  const s = sheet({ title: 'Person hinzufügen', body });
}

// ---------------------------------------------------------------- Abstimmung
export function pollSheet(st, roomId) {
  const q = h('input', { type: 'text', placeholder: 'Frage' });
  const opts = h('div');
  const addOpt = (v = '') => {
    const inp = h('input', { type: 'text', value: v, placeholder: 'Antwort ' + (opts.children.length + 1) });
    inp.addEventListener('input', () => { const all = [...opts.querySelectorAll('input')]; if (all[all.length - 1] === inp && inp.value) addOpt(); });
    opts.append(h('div', { class: 'field' }, inp));
  };
  addOpt(); addOpt();
  const multi = h('input', { type: 'checkbox' });
  const interim = h('input', { type: 'checkbox', checked: true });
  sheet({ title: 'Abstimmung anlegen', body: h('div', null, field('Frage', q), h('div', { class: 'sec-title' }, 'Antworten'), opts,
    h('label', { class: 'check-line' }, multi, 'Mehrere Antworten erlauben'),
    h('label', { class: 'check-line' }, interim, 'Zwischenstand vor dem Abstimmen zeigen')),
  actions: [{ label: 'Anlegen', primary: true, run: async () => {
    const options = [...opts.querySelectorAll('input')].map((i) => i.value.trim()).filter(Boolean);
    if (!q.value.trim() || options.length < 2) { toast('Frage und mindestens zwei Antworten eingeben.'); return false; }
    await st.addMessage(roomId, 'poll', { payload: { question: q.value.trim(), options: options.map((t, i) => ({ id: String.fromCharCode(97 + i) + uuid().slice(0, 4), text: t })),
      multi: multi.checked, show_interim: interim.checked, closed: false } });
  } }] });
}

// ---------------------------------------------------------------- Checkliste
export function checklistSheet(st, roomId) {
  const t = h('input', { type: 'text', placeholder: 'z. B. Einkauf' });
  const items = h('textarea', { rows: 8, placeholder: 'Ein Punkt pro Zeile' });
  sheet({ title: 'Checkliste anlegen', body: h('div', null, field('Titel', t), field('Punkte', items)),
    actions: [{ label: 'Anlegen', primary: true, run: async () => {
      const list = items.value.split('\n').map((x) => x.trim()).filter(Boolean);
      if (!t.value.trim() && !list.length) return false;
      await st.addMessage(roomId, 'checklist', { body: t.value.trim() || 'Checkliste', items: list });
    } }] });
}

// ---------------------------------------------------------------- Ort
export function locationSheet(st, roomId) {
  const name = h('input', { type: 'text', placeholder: 'z. B. Parkplatz' });
  const coords = h('input', { type: 'text', placeholder: '48.137, 11.575 oder Link aus Google Maps/OSM' });
  const status = h('div', { class: 'small muted' });
  const here = h('button', { class: 'btn', onclick: () => {
    if (!navigator.geolocation) { status.textContent = 'Standort geht in diesem Browser nicht.'; return; }
    status.textContent = 'Standort wird ermittelt …';
    navigator.geolocation.getCurrentPosition((p) => { coords.value = p.coords.latitude.toFixed(6) + ', ' + p.coords.longitude.toFixed(6); status.textContent = `Genauigkeit ~${Math.round(p.coords.accuracy)} m`; },
      () => { status.textContent = 'Kein Zugriff auf den Standort.'; }, { enableHighAccuracy: true, timeout: 15000 });
  } }, icon('map'), ' Aktueller Standort');
  sheet({ title: 'Ort festhalten', body: h('div', null, field('Name', name), field('Koordinaten', coords), h('div', { class: 'row' }, here, status)),
    actions: [{ label: 'Ablegen', primary: true, run: async () => {
      const m = /(-?\d{1,2}\.\d+)[,\s/]+(-?\d{1,3}\.\d+)/.exec(coords.value.replace(/@/g, ' '));
      if (!m) { toast('Koordinaten nicht erkannt.'); return false; }
      const lat = Number(m[1]), lon = Number(m[2]);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) { toast('Koordinaten ungültig.'); return false; }
      await st.addMessage(roomId, 'location', { payload: { lat, lon, name: name.value.trim() || 'Ort' } });
    } }] });
}

// ---------------------------------------------------------------- Weiterleiten (Kopie inkl. Anhang)
export function forwardSheet(st, msgs, done) {
  const q = h('input', { type: 'search', placeholder: 'Chat suchen …' });
  const list = h('div', { class: 'list-box' });
  const draw = () => {
    const f = q.value.trim().toLowerCase();
    const rooms = [...st.summaries(false), ...st.summaries(true)].filter((s) => !f || s.room.title.toLowerCase().includes(f)).slice(0, 60);
    list.replaceChildren(...rooms.map((s) => h('div', { class: 'lb-row click', onclick: async () => {
      sh.close();
      for (const m of msgs) await forwardOne(st, m, s.room.id);
      done?.(s.room);
    } }, avatar(st, { title: s.room.title, key: s.room.id, blob: s.room.avatar, size: 32 }), h('span', { class: 'grow ell' }, s.room.title))));
  };
  q.addEventListener('input', draw);
  const sh = sheet({ title: msgs.length > 1 ? `${msgs.length} Einträge weiterleiten` : 'Weiterleiten an …', body: h('div', null, h('div', { class: 'field' }, q), list) });
  draw();
}

async function forwardOne(st, m, roomId) {
  const copy = async (id, name, mime) => {
    if (!id) return null;
    try { const b = await st.blobData(id); return await st.addFile(b, mime || b.type, name); } catch { return null; }
  };
  const p = { ...(m.payload || {}) };
  delete p.history;
  const att = await copy(m.attachment, p.filename || 'datei', p.mime);
  const thumb = await copy(m.thumb, 'thumb.jpg', 'image/jpeg');
  if (m.attachment && !att) { toast('Anhang konnte nicht kopiert werden.'); return; }
  if (m.kind === 'poll') { p.closed = false; delete p.closed_at; }
  const items = m.kind === 'checklist' ? st.itemsOf(m.id).map((i) => i.text) : [];
  await st.addMessage(roomId, m.kind, { body: m.body, payload: p, attachment: att, thumb, items });
}

// ---------------------------------------------------------------- Details
export function detailsSheet(st, m) {
  const p = m.payload || {};
  const kinds = { text: 'Text', image: 'Foto', video: 'Video', voice: 'Sprachnotiz', file: 'Datei', location: 'Ort', poll: 'Abstimmung', checklist: 'Checkliste' };
  const rows = [
    ['Art', kinds[m.kind] || m.kind],
    ['Verfasser', st.userName(m.author_id)],
    ['Gerät', st.deviceName(m.device_id) || (m.device_id === st.myDevice ? 'dieses Gerät' : (m.device_id || '').slice(0, 8))],
    ['Angelegt', fmtFull(m.created_at)],
    m.server_at ? ['Beim Server', fmtFull(m.server_at)] : null,
    m.edited_at ? ['Bearbeitet', fmtFull(m.edited_at)] : null,
    ['Abgleich', st.failed.get(m.id) ? 'Fehler: ' + st.failed.get(m.id) : (m.seq ? 'gesichert (Nr. ' + m.seq + ')' : 'wartet')],
    p.size ? ['Größe', fmtSize(p.size)] : null,
    p.w ? ['Abmessungen', p.w + ' × ' + p.h] : null,
    p.duration ? ['Dauer', fmtDur(p.duration)] : null,
    p.filename ? ['Dateiname', p.filename] : null,
    m.kind === 'text' ? ['Zeichen', String([...m.body].length)] : null,
  ].filter(Boolean);
  const hist = (p.history || []).slice().reverse();
  sheet({ title: 'Details', body: h('div', null,
    h('div', { class: 'list-box' }, rows.map(([k, v]) => h('div', { class: 'lb-row' }, h('span', { class: 'muted', style: { minWidth: '120px' } }, k), h('span', { class: 'grow', style: { overflowWrap: 'anywhere' } }, v)))),
    hist.length ? h('div', null, h('div', { class: 'sec-title' }, `Frühere Fassungen (${hist.length})`),
      h('div', { class: 'list-box' }, hist.map((x) => h('div', { class: 'lb-row', style: { display: 'block' } },
        h('div', { class: 'small muted' }, 'ab ' + fmtFull(x.at)), h('div', { style: { whiteSpace: 'pre-wrap' } }, x.body))))) : null) });
}

// ---------------------------------------------------------------- Betrachter (Fotos/Videos durchblättern, zoomen)
export function mediaViewer(st, start, all) {
  const list = all.filter((m) => (m.kind === 'image' || m.kind === 'video') && !m.deleted && (m.attachment || m.thumb));
  let i = Math.max(0, list.findIndex((m) => m.id === start.id));
  let scale = 1, tx = 0, ty = 0;
  const title = h('span', { class: 't' });
  const stage = h('div', { class: 'stage' });
  const cap = h('div', { class: 'cap' });
  const layer = { close: () => close() };
  const close = () => { const k = layers.indexOf(layer); if (k >= 0) layers.splice(k, 1); v.remove(); removeEventListener('keydown', onKey, true); stage.querySelector('video')?.pause(); };
  const v = h('div', { class: 'viewer', role: 'dialog' },
    h('div', { class: 'vh' }, h('button', { onclick: close }, 'Fertig'), title,
      h('button', { title: 'Sichern', onclick: async () => { const m = list[i]; try { download(await st.blobData(m.attachment || m.thumb), m.payload?.filename || (m.kind === 'image' ? 'foto.jpg' : 'video.mp4')); } catch { toast('Laden fehlgeschlagen.'); } } }, icon('download'))),
    stage, cap);
  const apply = () => { const el = stage.querySelector('img'); if (el) el.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`; };
  const show = async () => {
    const m = list[i];
    scale = 1; tx = ty = 0;
    title.textContent = `${i + 1} / ${list.length} · ${new Date(m.created_at * 1000).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })}, ${fmtTime(m.created_at)}`;
    cap.textContent = m.body || '';
    stage.replaceChildren(h('div', { class: 'muted' }, 'Lade …'));
    if (i > 0) stage.append(h('button', { class: 'nav l', onclick: () => go(-1) }, icon('back')));
    if (i < list.length - 1) stage.append(h('button', { class: 'nav r', onclick: () => go(1) }, icon('next')));
    try {
      if (m.kind === 'image') {
        const thumbU = m.thumb ? await st.blobURL(m.thumb).catch(() => null) : null;
        const img = h('img', { src: thumbU || '', alt: '', draggable: false });
        stage.firstChild.replaceWith(img);
        if (m.attachment) st.blobURL(m.attachment).then((u) => { if (list[i] === m) img.src = u; }).catch(() => {});
        img.addEventListener('dblclick', (e) => { scale = scale > 1 ? 1 : 2.5; if (scale === 1) tx = ty = 0; else { const r = img.getBoundingClientRect(); tx = (r.left + r.width / 2 - e.clientX) * 1.5; ty = (r.top + r.height / 2 - e.clientY) * 1.5; } apply(); });
      } else {
        const u = await st.blobURL(m.attachment);
        const vid = h('video', { src: u, controls: true, autoplay: true, playsInline: true });
        stage.firstChild.replaceWith(vid);
      }
    } catch { stage.firstChild.replaceWith(h('div', null, 'Konnte nicht geladen werden.')); }
  };
  const go = (d) => { if (i + d < 0 || i + d >= list.length) return; stage.querySelector('video')?.pause(); i += d; show(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
  };
  stage.addEventListener('wheel', (e) => {
    if (!stage.querySelector('img')) return;
    e.preventDefault();
    scale = Math.min(8, Math.max(1, scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
    if (scale === 1) tx = ty = 0;
    apply();
  }, { passive: false });
  // Ein Finger/Maus: vergrößertes Bild schieben, sonst wischen (links/rechts blättern, runter schließen); zwei Finger: vergrößern
  const pts = new Map();
  let g = null;
  const begin = () => {
    const p = [...pts.values()];
    g = p.length === 2 ? { pinch: Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1, scale, tx, ty, cx: (p[0].x + p[1].x) / 2, cy: (p[0].y + p[1].y) / 2 }
      : p.length === 1 ? { x: p[0].x, y: p[0].y, tx, ty, swipe: scale === 1 } : null;
  };
  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button, video') || (e.pointerType === 'mouse' && scale === 1)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.setPointerCapture(e.pointerId);
    begin();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!g || !pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const p = [...pts.values()];
    if (g.pinch && p.length === 2) {
      scale = Math.min(8, Math.max(1, g.scale * Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) / g.pinch));
      const r = stage.getBoundingClientRect(), ox = g.cx - r.left - r.width / 2, oy = g.cy - r.top - r.height / 2, k = scale / g.scale;
      tx = ox - (ox - g.tx) * k + (p[0].x + p[1].x) / 2 - g.cx; ty = oy - (oy - g.ty) * k + (p[0].y + p[1].y) / 2 - g.cy;
    } else if (!g.pinch) { tx = g.tx + e.clientX - g.x; ty = g.ty + e.clientY - g.y; if (g.swipe && Math.abs(tx) > Math.abs(ty)) ty = 0; else if (g.swipe) tx = 0; }
    apply();
  });
  const end = (e) => {
    if (!pts.delete(e.pointerId) || !g) return;
    const one = !g.pinch && g.swipe, dx = tx, dy = ty;
    begin();
    if (scale === 1) { tx = ty = 0; apply(); }
    if (!one || e.type === 'pointercancel') return;
    if (dy > 90) close(); else if (dx < -60) go(1); else if (dx > 60) go(-1);
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
  addEventListener('keydown', onKey, true);
  document.activeElement?.blur?.();
  document.body.append(v);
  layers.push(layer);
  show();
}

// ---------------------------------------------------------------- Vorschau vor dem Ablegen (Bildunterschrift je Foto/Video)
export function composeSheet(st, roomId, files, replyTo, done) {
  const items = files.map((f) => ({ f, caption: '', url: URL.createObjectURL(f), video: f.type.startsWith('video/') }));
  let cur = 0;
  const stageEl = h('div', { class: 'compose-stage' });
  const strip = h('div', { class: 'compose-strip' });
  const caption = h('input', { type: 'text', placeholder: 'Bildunterschrift hinzufügen …' });
  caption.addEventListener('input', () => { items[cur].caption = caption.value; });
  const draw = () => {
    const it = items[cur];
    stageEl.replaceChildren(it.video ? h('video', { src: it.url, controls: true, muted: true }) : h('img', { src: it.url }));
    if (items.length > 1) stageEl.append(h('button', { class: 'btn', style: { position: 'absolute', top: '8px', right: '8px' }, onclick: () => {
      URL.revokeObjectURL(items[cur].url); items.splice(cur, 1); cur = Math.min(cur, items.length - 1); draw();
    } }, icon('trash'), ' Entfernen'));
    caption.value = it.caption;
    strip.replaceChildren(...items.map((x, j) => h('div', { class: 'ct' + (j === cur ? ' on' : ''), onclick: () => { cur = j; draw(); } },
      x.video ? icon('play') : h('img', { src: x.url }))));
    strip.classList.toggle('hidden', items.length < 2);
    s.buttons[0].textContent = items.length > 1 ? `Ablegen (${items.length})` : 'Ablegen';
    if (!isTouch) caption.focus();
  };
  const s = sheet({ title: 'Vorschau', wide: true, body: h('div', null, stageEl, strip, h('div', { class: 'field', style: { marginTop: '10px' } }, caption)),
    onClose: () => items.forEach((x) => URL.revokeObjectURL(x.url)),
    actions: [{ label: 'Ablegen', primary: true, run: async () => {
      const list = items.slice();
      done?.();
      toast(list.length > 1 ? `${list.length} Einträge werden vorbereitet …` : 'Wird vorbereitet …', 1500);
      for (const [j, it] of list.entries()) {
        try { await sendMedia(st, roomId, it.f, it.caption.trim(), j === 0 ? replyTo : null); }
        catch (e) { toast('Konnte „' + it.f.name + '“ nicht verarbeiten – als Datei abgelegt.'); await sendAsFile(st, roomId, it.f); }
      }
    } }] });
  caption.addEventListener('keydown', (e) => { if (e.key === 'Enter') s.buttons[0].click(); });
  draw();
}

async function sendMedia(st, roomId, f, caption, replyTo) {
  if (f.type.startsWith('video/')) {
    const info = await videoInfo(f);
    const att = await st.addFile(f, f.type, f.name || 'video.mp4');
    const thumb = info.thumb ? await st.addFile(info.thumb, 'image/jpeg', 'thumb.jpg') : null;
    await st.addMessage(roomId, 'video', { body: caption, attachment: att, thumb, replyTo,
      payload: { w: info.w, h: info.h, duration: info.duration, filename: f.name || 'video.mp4', mime: f.type, size: f.size } });
    return;
  }
  if (f.type === 'image/gif') {
    // bewegte GIFs nicht neu kodieren
    const info = await prepareImage(f);
    const att = await st.addFile(f, 'image/gif', f.name || 'bild.gif');
    const thumb = await st.addFile(info.thumb, 'image/jpeg', 'thumb.jpg');
    await st.addMessage(roomId, 'image', { body: caption, attachment: att, thumb, replyTo, payload: { w: info.w, h: info.h, mime: 'image/gif', size: f.size, filename: f.name || 'bild.gif' } });
    return;
  }
  const p = await prepareImage(f);
  const att = await st.addFile(p.full, 'image/jpeg', 'foto.jpg');
  const thumb = await st.addFile(p.thumb, 'image/jpeg', 'thumb.jpg');
  await st.addMessage(roomId, 'image', { body: caption, attachment: att, thumb, replyTo, payload: { w: p.w, h: p.h, mime: 'image/jpeg', size: p.full.size, filename: 'foto.jpg' } });
}

async function sendAsFile(st, roomId, f) {
  const att = await st.addFile(f, f.type || 'application/octet-stream', f.name);
  await st.addMessage(roomId, 'file', { attachment: att, payload: { filename: f.name, size: f.size, mime: f.type || 'application/octet-stream' } });
}

// ---------------------------------------------------------------- Erinnerungen (in diesem Browser)
function loadReminders(st) { try { return JSON.parse(localStorage.getItem(st.lsKey('reminders')) || '[]'); } catch { return []; } }
function saveReminders(st, l) { localStorage.setItem(st.lsKey('reminders'), JSON.stringify(l)); }

export function reminderSheet(st, m) {
  const now = new Date();
  const at = (d) => d.getTime() / 1000;
  const inHour = new Date(now.getTime() + 3600e3);
  const evening = new Date(now); evening.setHours(19, 0, 0, 0); if (evening <= now) evening.setDate(evening.getDate() + 1);
  const morning = new Date(now); morning.setDate(morning.getDate() + 1); morning.setHours(8, 0, 0, 0);
  const custom = h('input', { type: 'datetime-local' });
  const add = (t) => {
    const l = loadReminders(st); l.push({ id: m.id, room: m.room_id, at: t, text: previewText(st, m).slice(0, 120) }); saveReminders(st, l);
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    toast('Erinnerung am ' + new Date(t * 1000).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }));
  };
  const s = sheet({ title: 'Erinnern', body: h('div', null,
    h('div', { class: 'list-box' },
      h('div', { class: 'lb-row click', onclick: () => { add(at(inHour)); s.close(); } }, icon('clock'), 'In 1 Stunde'),
      h('div', { class: 'lb-row click', onclick: () => { add(at(evening)); s.close(); } }, icon('clock'), 'Heute Abend (19:00)'),
      h('div', { class: 'lb-row click', onclick: () => { add(at(morning)); s.close(); } }, icon('clock'), 'Morgen früh (8:00)')),
    h('div', { class: 'sec-title' }, 'Eigener Zeitpunkt'), h('div', { class: 'field' }, custom),
    h('p', { class: 'muted small' }, 'Die Erinnerung meldet sich in diesem Browser, solange HomeThread in einem Tab geöffnet ist.')),
  actions: [{ label: 'Erinnern', primary: true, run: () => { if (!custom.value) return false; add(new Date(custom.value).getTime() / 1000); } }] });
}

export function checkReminders(st, openRoom) {
  const l = loadReminders(st);
  const now = Date.now() / 1000;
  const due = l.filter((r) => r.at <= now);
  if (!due.length) return;
  saveReminders(st, l.filter((r) => r.at > now));
  for (const r of due) {
    const room = st.rooms.get(r.room);
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification('Erinnerung: ' + (room?.title || 'HomeThread'), { body: r.text, tag: 'rem-' + r.id });
        n.onclick = () => { focus(); openRoom(r.room, r.id); };
      } catch { /* Handy-Browser: nur der Hinweis unten */ }
    }
    toast('⏰ ' + (room?.title || '') + ': ' + r.text, 6000);
  }
}

// ---------------------------------------------------------------- Hintergrund je Chat (nur dieser Browser)
export function wallpaperSheet(st, roomId, apply) {
  const key = st.lsKey('wall:' + roomId);
  const colors = ['', '#0B734E22', '#1565C022', '#AD145722', '#F9A80022', '#7B3AB722', '#00000033'];
  const fileIn = h('input', { type: 'file', accept: 'image/*', class: 'hidden', onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const p = await prepareImage(f).catch(() => null); if (!p) return;
    const id = 'wall-' + uuid();
    const c = await caches.open('homethread-blobs-v1');
    await c.put('/__blob/' + id, new Response(p.full, { headers: { 'Content-Type': 'image/jpeg' } }));
    localStorage.setItem(key, id); apply(); s.close();
  } });
  const s = sheet({ title: 'Hintergrund', body: h('div', null,
    h('div', { class: 'row', style: { flexWrap: 'wrap' } }, colors.map((c) => h('button', { style: { width: '48px', height: '48px', borderRadius: '10px', border: '1px solid var(--hair)', background: c || 'var(--chat-bg)' },
      title: c ? c : 'Ohne', onclick: () => { if (c) localStorage.setItem(key, c); else localStorage.removeItem(key); apply(); s.close(); } }))),
    h('div', { style: { marginTop: '12px' } }, h('button', { class: 'btn', onclick: () => fileIn.click() }, icon('image'), ' Eigenes Bild …'), fileIn),
    h('p', { class: 'muted small' }, 'Gilt nur in diesem Browser.')) });
}

// ---------------------------------------------------------------- Export
export function exportRoom(st, roomId) {
  const r = st.rooms.get(roomId);
  const lines = [`${r.title}`, `Exportiert am ${new Date().toLocaleString('de-DE')}`, ''];
  for (const m of st.visibleMessages(roomId)) {
    const when = new Date(m.created_at * 1000).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
    let t = previewText(st, m);
    if (m.kind === 'text') t = m.body;
    if (m.kind === 'checklist') t = (m.body || 'Checkliste') + '\n' + st.itemsOf(m.id).map((i) => (i.done ? '  [x] ' : '  [ ] ') + i.text).join('\n');
    if (m.kind === 'poll') t = '📊 ' + (m.payload?.question || '') + '\n' + (m.payload?.options || []).map((o) => '  - ' + o.text).join('\n');
    lines.push(`[${when}] ${st.userName(m.author_id)}: ${t}`);
  }
  download(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }), (r.title || 'chat').replace(/[\\/:*?"<>|]/g, '_') + '.txt');
}
