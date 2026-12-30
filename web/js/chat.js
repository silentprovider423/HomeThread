// Chat-Ansicht: Kopf, angeheftete Einträge, Verlauf (alle Eintragsarten), Eingabe, Mehrfachauswahl.
import { h, icon, richText, fmtTime, fmtDay, dayKey, fmtDur, fmtSize, largeEmojiCount, colorFor, debounce, toast, copyText, download, isDark, isPhone, isTouch, enterSends, touchable, fromFinger } from './util.js';
import { avatar, menu, closeMenu, confirmSheet, emojiPicker, QUICK_REACTIONS, promptSheet, sheet } from './ui.js';
import { Recorder, drawWave, extOf } from './media.js';
import * as S from './sheets.js';

const PAGE = 150;

export function previewText(st, m) {
  if (!m) return '';
  if (m.deleted) return 'Gelöscht';
  const p = m.payload || {};
  switch (m.kind) {
    case 'image': return '🖼 ' + (m.body || 'Foto');
    case 'video': return '🎬 ' + (m.body || 'Video');
    case 'voice': return '🎤 Sprachnotiz (' + fmtDur(p.duration) + ')';
    case 'file': return '📎 ' + (p.filename || 'Datei');
    case 'location': return '📍 ' + (p.name || 'Ort');
    case 'poll': return '📊 ' + (p.question || 'Abstimmung');
    case 'checklist': return '☑️ ' + (m.body || 'Checkliste');
    default: return (m.body || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/(^|\s)[_*]([^_*\n]+)[_*](?=\s|$)/g, '$1$2').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ').slice(0, 300);
  }
}

export class ChatView {
  constructor(store, roomId, { jumpTo, onClose, openRoom }) {
    this.st = store; this.roomId = roomId; this.onClose = onClose; this.openRoom = openRoom;
    this.limit = PAGE;
    this.replyTo = null; this.editing = null;
    this.selection = null;         // Set oder null
    this.findQuery = ''; this.findHits = []; this.findIndex = 0;
    this.pinIndex = 0;
    this.jumpTo = jumpTo;
    this.firstUnread = store.firstUnreadSeq(roomId);
    this.el = h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' } });
    this.head = h('div', { class: 'chat-head' });
    this.pinbar = h('div');
    this.findbar = h('div');
    this.timeline = h('div', { class: 'timeline', tabindex: -1 });
    this.bottom = h('div');
    this.el.append(this.head, this.pinbar, this.findbar, this.timeline, this.bottom);
    this.onChange = debounce(() => { if (Date.now() - (this.scrolledAt || 0) < 200) this.onChange(); else this.refresh(); }, 40);
    store.addEventListener('change', this.onChange);
    this.timeline.addEventListener('scroll', () => { this.scrolledAt = isTouch ? Date.now() : 0; this.onScroll(); }, { passive: true });
    // Tastatur auf/zu, Drehen: unten bleibt unten
    this.sizeWatch = new ResizeObserver(() => { this.seenHeight = this.timeline.clientHeight; if (this.atBottom) this.scrollToBottom(); });
    this.sizeWatch.observe(this.timeline);
    this.setupDrop();
    this.reminderTimer = setInterval(() => S.checkReminders(store, openRoom), 30000);
  }

  destroy() {
    this.st.removeEventListener('change', this.onChange);
    this.recorder?.cancel();
    clearInterval(this.reminderTimer);
    this.sizeWatch.disconnect();
    this.saveDraft();
  }

  mounted() {
    this.renderHead();
    this.renderBottom();
    this.refresh(true);
    if (this.jumpTo) { this.jump(this.jumpTo); this.jumpTo = null; }
    else this.scrollToBottom();
    if (!isTouch) this.input?.focus();   // am Handy erst lesen, die Tastatur kommt beim Antippen
    this.st.markRead(this.roomId);
  }

  get room() { return this.st.rooms.get(this.roomId); }
  get isGroup() { return this.room?.kind === 'group' && this.st.roomMembers(this.roomId).length > 1; }

  // ---------------------------------------------------------------- Kopf
  renderHead() {
    const r = this.room; if (!r) return;
    const st = this.st;
    const members = st.roomMembers(r.id);
    const sub = members.length > 1 ? members.length + ' Mitglieder' : 'Ich';
    this.head.replaceChildren(
      h('button', { class: 'icon-btn back-btn', title: 'Zurück', onclick: () => this.onClose() }, icon('back')),
      avatar(st, { title: r.title, key: r.id, blob: r.avatar, size: 38 }),
      h('div', { class: 'who', onclick: () => S.roomInfoSheet(st, r.id, { onLeave: () => this.onClose(), onJump: (id) => this.jump(id) }) },
        h('div', { class: 't ell' }, r.title), h('div', { class: 's ell' }, sub)),
      h('button', { class: 'icon-btn', title: 'Im Chat suchen (Strg+F)', onclick: () => this.openFind() }, icon('search')),
      h('button', { class: 'icon-btn wide-only', title: 'Chat-Infos', onclick: () => S.roomInfoSheet(st, r.id, { onLeave: () => this.onClose(), onJump: (id) => this.jump(id) }) }, icon('info')),
      h('button', { class: 'icon-btn', title: 'Mehr', onclick: (e) => this.chatMenu(e.currentTarget) }, icon('more')));
  }

  chatMenu(at) {
    const st = this.st, id = this.roomId, s = st.roomState(id);
    menu([
      { label: 'Im Chat suchen', icon: 'search', run: () => this.openFind() },
      { label: 'Einträge auswählen …', icon: 'select', run: () => this.startSelection() },
      { label: s.pinned ? 'Chat nicht mehr anheften' : 'Chat anheften', icon: 'pin', run: () => st.setRoomState(id, { pinned: !s.pinned }) },
      { label: s.muted ? 'Stummschaltung aufheben' : 'Stummschalten', icon: 'mute', run: () => st.setRoomState(id, { muted: !s.muted }) },
      { label: s.archived ? 'Aus dem Archiv holen' : 'Archivieren', icon: 'archive', run: () => { st.setRoomState(id, { archived: !s.archived }); if (!s.archived) this.onClose(); } },
      { label: 'Hintergrund …', icon: 'wall', run: () => S.wallpaperSheet(st, id, () => this.applyWallpaper()) },
      { label: 'Als Text exportieren', icon: 'export', run: () => S.exportRoom(st, id) },
      '-',
      { label: 'Chat-Infos', icon: 'info', run: () => S.roomInfoSheet(st, id, { onLeave: () => this.onClose(), onJump: (x) => this.jump(x) }) },
    ], at);
  }

  applyWallpaper() {
    const w = localStorage.getItem(this.st.lsKey('wall:' + this.roomId));
    if (w && w.startsWith('blob:')) { this.timeline.style.backgroundImage = ''; return; }
    if (w && w.startsWith('#')) { this.timeline.style.background = w; this.timeline.style.backgroundImage = ''; return; }
    if (w) this.st.blobURL(w).then((u) => { this.timeline.style.backgroundImage = `url("${u}")`; }).catch(() => {});
    else { this.timeline.style.background = ''; this.timeline.style.backgroundImage = ''; }
  }

  renderPinbar() {
    const pinned = this.st.visibleMessages(this.roomId).filter((m) => m.pinned);
    if (!pinned.length) { this.pinbar.replaceChildren(); return; }
    const i = this.pinIndex % pinned.length;
    const m = pinned[pinned.length - 1 - i];
    this.pinbar.replaceChildren(h('div', { class: 'pinbar', onclick: () => { this.jump(m.id); this.pinIndex++; this.renderPinbar(); } },
      h('div', { class: 'bar' }),
      h('div', { class: 'grow' }, h('div', { class: 'l' }, pinned.length > 1 ? `Angeheftet (${i + 1}/${pinned.length})` : 'Angeheftet'),
        h('div', { class: 'ell small' }, previewText(this.st, m))),
      icon('pin', 'fill')));
  }

  // ---------------------------------------------------------------- Suche im Chat
  openFind() {
    const inp = h('input', { type: 'search', placeholder: 'Im Chat suchen …', value: this.findQuery });
    const count = h('span', { class: 'small muted' });
    const run = debounce(() => {
      this.findQuery = inp.value.trim().toLowerCase();
      this.findHits = this.findQuery.length < 2 ? [] : this.st.visibleMessages(this.roomId)
        .filter((m) => (m.body + ' ' + (m.payload?.question || '') + ' ' + (m.payload?.filename || '')).toLowerCase().includes(this.findQuery)).map((m) => m.id);
      this.findIndex = this.findHits.length - 1;
      count.textContent = this.findHits.length ? `${this.findIndex + 1}/${this.findHits.length}` : (this.findQuery.length >= 2 ? '0 Treffer' : '');
      if (this.findHits.length) this.jump(this.findHits[this.findIndex]);
    }, 200);
    const step = (d) => {
      if (!this.findHits.length) return;
      this.findIndex = (this.findIndex + d + this.findHits.length) % this.findHits.length;
      count.textContent = `${this.findIndex + 1}/${this.findHits.length}`;
      this.jump(this.findHits[this.findIndex]);
    };
    inp.addEventListener('input', run);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? 1 : -1); }
      if (e.key === 'Escape') { e.stopPropagation(); this.closeFind(); }
    });
    this.findbar.replaceChildren(h('div', { class: 'findbar' }, icon('search'), inp, count,
      h('button', { class: 'icon-btn', title: 'Älterer Treffer', onclick: () => step(-1) }, icon('up')),
      h('button', { class: 'icon-btn', title: 'Neuerer Treffer', onclick: () => step(1) }, icon('down')),
      h('button', { class: 'icon-btn', title: 'Schließen', onclick: () => this.closeFind() }, icon('close'))));
    inp.focus();
    if (this.findQuery) run();
  }
  closeFind() { this.findQuery = ''; this.findHits = []; this.findbar.replaceChildren(); this.refresh(); if (!isTouch) this.input?.focus(); }

  // ---------------------------------------------------------------- Verlauf
  onScroll() {
    const t = this.timeline;
    // Höhe ändert sich gerade (Tastatur): nicht als Hochscrollen werten, sizeWatch rückt gleich nach
    if (!(this.atBottom && t.clientHeight !== this.seenHeight)) this.atBottom = t.scrollHeight - t.scrollTop - t.clientHeight < 90;
    if (t.scrollTop < 200 && this.hasOlder && !this.loadingOlder) this.loadOlder();
    if (this.atBottom) this.st.markRead(this.roomId);
  }

  loadOlder() {
    this.loadingOlder = true;
    const t = this.timeline, before = t.scrollHeight - t.scrollTop;
    this.limit += PAGE;
    this.refresh();
    t.scrollTop = t.scrollHeight - before;
    setTimeout(() => { this.loadingOlder = false; }, 100);
  }

  scrollToBottom() { this.timeline.scrollTop = this.timeline.scrollHeight; this.atBottom = true; }

  refresh(first) {
    if (!this.room || this.room.deleted || !this.st.isMember(this.roomId)) { this.onClose(); return; }
    const t = this.timeline;
    const wasBottom = first || this.atBottom !== false && (t.scrollHeight - t.scrollTop - t.clientHeight < 90);
    // Ankerpunkt halten, wenn nicht unten
    let anchor = null, anchorTop = 0;
    if (!wasBottom) {
      for (const el of t.querySelectorAll('.msg')) {
        const r = el.getBoundingClientRect();
        if (r.bottom > t.getBoundingClientRect().top) { anchor = el.dataset.id; anchorTop = r.top; break; }
      }
    }
    const all = this.st.visibleMessages(this.roomId);
    const list = all.slice(-this.limit);
    this.hasOlder = all.length > list.length;
    this.msgIndex = new Map(all.map((m, i) => [m.id, i]));
    const frag = document.createDocumentFragment();
    if (this.hasOlder) frag.append(h('button', { class: 'load-older', onclick: () => this.loadOlder() }, 'Ältere Einträge laden'));
    let prevDay = null, prev = null;
    for (const m of list) {
      const dk = dayKey(m.created_at);
      if (dk !== prevDay) { frag.append(h('div', { class: 'daypill' }, h('span', null, fmtDay(m.created_at)))); prevDay = dk; prev = null; }
      if (this.firstUnread && m.seq === this.firstUnread) {
        const n = all.filter((x) => x.seq >= this.firstUnread && x.device_id !== this.st.myDevice).length;
        frag.append(h('div', { class: 'newline' }, h('span', null, `${n} neu von anderem Gerät`)));
      }
      frag.append(this.renderMessage(m, prev));
      prev = m;
    }
    if (!list.length) frag.append(h('div', { class: 'empty-main', style: { height: '60%' } }, 'Noch keine Einträge. Schreib unten etwas.'));
    t.replaceChildren(frag);
    this.renderPinbar();
    this.renderHead();
    if (wasBottom) this.scrollToBottom();
    else if (anchor) {
      const el = t.querySelector(`.msg[data-id="${anchor}"]`);
      if (el) t.scrollTop += el.getBoundingClientRect().top - anchorTop;
    }
    if (first) this.applyWallpaper();
  }

  jump(id) {
    const all = this.st.visibleMessages(this.roomId);
    const i = all.findIndex((m) => m.id === id);
    if (i < 0) { toast('Eintrag nicht gefunden.'); return; }
    const need = all.length - i + 20;
    if (need > this.limit) { this.limit = need; this.refresh(); }
    const el = this.timeline.querySelector(`.msg[data-id="${id}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    this.atBottom = false;
    el.classList.add('hl');
    setTimeout(() => el.classList.remove('hl'), 1600);
  }

  // ---------------------------------------------------------------- Ein Eintrag
  renderMessage(m, prev) {
    const st = this.st;
    const mine = m.author_id === st.me;
    const grouped = prev && prev.author_id === m.author_id && m.created_at - prev.created_at < 300;
    const sel = this.selection;
    const row = h('div', { class: 'msg' + (mine ? ' mine' : '') + (grouped ? '' : ' gap') + (sel ? ' selecting' : '') + (sel?.has(m.id) ? ' hl' : '')
      + (this.findQuery && this.findHits[this.findIndex] === m.id ? ' hl' : ''), dataset: { id: m.id } });
    if (sel) {
      row.append(h('span', { class: 'sel-box' + (sel.has(m.id) ? ' on' : '') }, h('span', { class: 'circle' + (sel.has(m.id) ? ' on' : '') }, sel.has(m.id) ? icon('check') : null)));
      row.addEventListener('click', () => { sel.has(m.id) ? sel.delete(m.id) : sel.add(m.id); this.refresh(); this.renderBottom(); });
    }
    const wrap = h('div', { class: 'bubble-wrap' });
    const big = m.kind === 'text' ? largeEmojiCount(m.body) : 0;
    const media = (m.kind === 'image' || m.kind === 'video') && !m.reply_to;
    const b = h('div', { class: 'bubble' + (media ? ' media' : '') + (big ? ' big-emoji' : '') });
    if (this.isGroup && !mine && !grouped) b.append(h('div', { class: 'author', style: { color: colorFor(m.author_id) } }, st.userName(m.author_id)));
    if (m.reply_to) b.append(this.quote(m.reply_to));
    b.append(this.content(m, big));
    b.append(this.meta(m, mine));
    wrap.append(b);
    const reacts = st.reactionsOf(m.id);
    if (reacts.length) {
      wrap.append(h('div', { class: 'reactions' }, reacts.map((r) => h('button', { class: 'react-pill' + (r.mine ? ' mine' : ''),
        title: r.users.map((u) => st.userName(u)).join(', '), onclick: (e) => { e.stopPropagation(); st.toggleReaction(m, r.emoji); } },
      r.emoji, r.count > 1 ? h('b', null, r.count) : null))));
    }
    if (!sel) {
      wrap.append(h('div', { class: 'msg-actions' },
        h('button', { title: 'Reagieren', onclick: (e) => { e.stopPropagation(); this.reactMenu(m, e.currentTarget); } }, icon('smile')),
        h('button', { title: 'Mehr', onclick: (e) => { e.stopPropagation(); this.messageMenu(m, e.currentTarget); } }, icon('chev'))));
      b.addEventListener('contextmenu', (e) => {
        if (window.getSelection()?.toString()) return;  // markierter Text: Browser-Menü (Kopieren)
        e.preventDefault(); if (!fromFinger(e)) this.messageMenu(m, { x: e.clientX, y: e.clientY });
      });
      touchable(b, { long: (at) => this.messageMenu(m, at), swipe: () => this.setReply(m) });
      b.addEventListener('dblclick', (e) => {
        const q = localStorage.getItem('ht.quickReaction') ?? '👍';
        if (!q || e.target.closest('a,button,input,canvas,.thumb')) return;
        window.getSelection()?.removeAllRanges();
        st.toggleReaction(m, q);
      });
    }
    row.append(wrap);
    return row;
  }

  quote(id) {
    const st = this.st;
    const q = st.messages.get(id);
    const author = q ? st.userName(q.author_id) : '';
    return h('div', { class: 'quote', style: { borderColor: q ? colorFor(q.author_id) : 'var(--text2)' }, onclick: (e) => { e.stopPropagation(); if (q && !q.deleted) this.jump(id); } },
      h('div', { class: 'qa', style: { color: q ? colorFor(q.author_id) : '' } }, q ? author : 'Eintrag'),
      h('div', { class: 'qb' }, q ? (q.deleted ? 'Gelöscht' : previewText(st, q)) : 'Nicht mehr verfügbar'));
  }

  meta(m, mine) {
    const st = this.st;
    const failed = st.failed.get(m.id);
    const el = h('div', { class: 'meta' });
    if (m.pinned) el.append(h('span', { style: { color: 'var(--pinned)', display: 'inline-flex' } }, icon('pin', 'fill')));
    if (st.starred(m.id)) el.append(icon('star', 'fill star'));
    if (m.edited_at) el.append(h('span', { class: 'edited' }, 'bearbeitet'));
    el.append(fmtTime(m.created_at));
    if (failed) el.append(h('button', { title: 'Nicht übernommen: ' + failed + ' – erneut versuchen', style: { color: 'var(--danger)' }, onclick: (e) => { e.stopPropagation(); st.retry(m.id); } }, icon('warn')));
    else if (mine) {
      if (m.pending && m.attachment) {
        const p = st.progress.get(m.attachment);
        el.append(h('span', { dataset: { upload: m.attachment } }, p == null ? '' : Math.round(p * 100) + ' %'));
      }
      el.append(m.pending || !m.seq ? icon('clock') : icon('check'));
    }
    return el;
  }

  content(m, big) {
    const st = this.st, p = m.payload || {};
    const link = (href) => this.entryLink(href);
    switch (m.kind) {
      case 'text':
        if (big) return h('div', { class: 'big' }, m.body.replace(/\s/g, ''));
        return h('div', { class: 'text' }, richText(m.body, link));
      case 'image':
      case 'video': {
        const frag = h('div');
        const maxW = isPhone() ? Math.min(320, Math.round(innerWidth * 0.76)) : 320;
        let w = p.w || 320, hh = p.h || 240;
        const s = Math.min(1, maxW / w, 360 / hh);
        w = Math.max(120, Math.round(w * s)); hh = Math.max(90, Math.round(hh * s));
        const box = h('div', { class: 'thumb', style: { width: w + 'px', height: hh + 'px' }, onclick: (e) => { e.stopPropagation(); if (!this.selection) S.mediaViewer(st, m, this.st.visibleMessages(this.roomId)); } });
        const id = m.thumb || (m.kind === 'image' ? m.attachment : null);
        if (id) st.blobURL(id).then((u) => box.prepend(h('img', { src: u, alt: '', loading: 'lazy' }))).catch(() => box.append(h('div', { class: 'play' }, icon('warn'))));
        if (m.kind === 'video') box.append(h('div', { class: 'play' }, h('span', null, icon('play'))), p.duration ? h('span', { class: 'dur' }, fmtDur(p.duration)) : null);
        if (p.missing) box.append(h('div', { class: 'play' }, h('span', { class: 'small' }, 'fehlt')));
        frag.append(box);
        if (m.body) frag.append(h('div', { class: 'caption text' }, richText(m.body, link)));
        return frag;
      }
      case 'voice': return this.voice(m);
      case 'file':
        return h('div', { class: 'file-row', onclick: (e) => { e.stopPropagation(); this.openFile(m); } },
          h('div', { class: 'ficon' }, extOf(p.filename)),
          h('div', { class: 'grow' }, h('div', { class: 'ell', style: { fontWeight: 600 } }, p.filename || 'Datei'),
            h('div', { class: 'small muted' }, p.missing ? 'Nicht mehr verfügbar' : fmtSize(p.size))),
          icon('download'));
      case 'location': {
        const url = `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=16/${p.lat}/${p.lon}`;
        return h('div', { class: 'loc' }, h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', style: { textDecoration: 'none' } },
          h('div', { class: 'map' }, icon('map'))),
        h('div', { class: 'ln' }, p.name || 'Ort'),
        h('div', { class: 'small muted' }, `${Number(p.lat).toFixed(5)}, ${Number(p.lon).toFixed(5)}`),
        h('div', { class: 'small' }, h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, 'In OpenStreetMap öffnen'), ' · ',
          h('a', { href: `https://maps.google.com/?q=${p.lat},${p.lon}`, target: '_blank', rel: 'noopener noreferrer' }, 'Google Maps')));
      }
      case 'poll': return this.poll(m);
      case 'checklist': return this.checklist(m);
      default: return h('div', { class: 'text deleted-text' }, 'Unbekannte Eintragsart');
    }
  }

  entryLink(href) {
    const mm = /^homethread:\/\/entry\/([A-Za-z0-9-]+)\/([A-Za-z0-9-]+)/.exec(href);
    if (!mm) return;
    const [, room, mid] = mm;
    const msg = this.st.messages.get(mid);
    if (!msg || msg.deleted || msg.room_id !== room) { toast('Den Eintrag gibt es hier nicht (mehr).'); return; }
    if (room === this.roomId) this.jump(mid); else this.openRoom(room, mid);
  }

  async openFile(m) {
    if (!m.attachment) { toast('Datei nicht mehr verfügbar.'); return; }
    try {
      const b = await this.st.blobData(m.attachment);
      const p = m.payload || {};
      const mime = p.mime || b.type;
      if (!isTouch && /^(application\/pdf|text\/plain|image\/)/.test(mime)) {
        const u = URL.createObjectURL(new Blob([b], { type: mime }));
        window.open(u, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(u), 60000);
      } else download(b, p.filename || 'datei');
    } catch { toast('Datei konnte nicht geladen werden.'); }
  }

  voice(m) {
    const p = m.payload || {};
    const wave = p.wave?.length ? p.wave : Array(40).fill(0.3);
    const c = h('canvas');
    const t = h('span', { class: 'vt' }, fmtDur(p.duration));
    const btn = h('button', { class: 'pbtn' }, icon('play'));
    const rateBtn = h('button', { class: 'rate' }, (localStorage.getItem('ht.voiceRate') || '1') + '×');
    const col = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const rest = isDark() ? 'rgba(255,255,255,.3)' : 'rgba(0,0,0,.25)';
    let audio = null;
    const draw = () => drawWave(c, wave, audio && audio.duration ? audio.currentTime / audio.duration : 0, col(), rest);
    requestAnimationFrame(draw);
    const load = async () => {
      if (audio) return audio;
      const u = await this.st.blobURL(m.attachment);
      audio = new Audio(u);
      audio.playbackRate = Number(localStorage.getItem('ht.voiceRate') || 1);
      audio.ontimeupdate = () => { draw(); t.textContent = fmtDur(audio.currentTime) + ' / ' + fmtDur(p.duration || audio.duration); };
      audio.onended = () => { btn.replaceChildren(icon('play')); draw(); };
      audio.onpause = () => btn.replaceChildren(icon('play'));
      audio.onplay = () => btn.replaceChildren(icon('pause'));
      return audio;
    };
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!m.attachment) { toast('Sprachnotiz nicht mehr verfügbar.'); return; }
      try {
        const a = await load();
        if (a.paused) { document.querySelectorAll('audio').forEach((x) => x !== a && x.pause()); ChatView.playing?.pause(); ChatView.playing = a; a.play(); } else a.pause();
      } catch { toast('Diese Sprachnotiz kann der Browser nicht abspielen.'); }
    });
    c.addEventListener('click', async (e) => {
      e.stopPropagation();
      const a = await load();
      const r = c.getBoundingClientRect();
      const go = () => { a.currentTime = (e.clientX - r.left) / r.width * a.duration; draw(); };
      if (isFinite(a.duration)) go(); else a.onloadedmetadata = go;
    });
    rateBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const rates = [1, 1.5, 2];
      const cur = Number(localStorage.getItem('ht.voiceRate') || 1);
      const n = rates[(rates.indexOf(cur) + 1) % rates.length];
      localStorage.setItem('ht.voiceRate', String(n));
      rateBtn.textContent = n + '×';
      if (audio) audio.playbackRate = n;
    });
    return h('div', { class: 'voice' }, btn, c, h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end' } }, rateBtn, t));
  }

  poll(m) {
    const st = this.st, p = m.payload || {};
    const votes = st.votesOf(m.id);
    const mineVote = votes.find((v) => v.user_id === st.me)?.choices || [];
    const counts = new Map();
    for (const v of votes) for (const c of v.choices || []) counts.set(c, (counts.get(c) || 0) + 1);
    const voters = votes.filter((v) => (v.choices || []).length).length;
    const closed = !!p.closed;
    const showResults = closed || p.show_interim !== false || mineVote.length > 0;
    const max = Math.max(0, ...counts.values());
    const opts = (p.options || []).map((o) => {
      const n = counts.get(o.id) || 0;
      const on = mineVote.includes(o.id);
      return h('button', { class: 'opt' + (closed && n === max && max > 0 ? ' win' : ''), disabled: closed,
        onclick: (e) => {
          e.stopPropagation();
          let ch = p.multi ? (on ? mineVote.filter((x) => x !== o.id) : [...mineVote, o.id]) : (on ? [] : [o.id]);
          st.vote(m, ch);
        } },
      h('div', { class: 'ol' }, h('span', { class: 'circle' + (p.multi ? ' square' : '') + (on ? ' on' : '') }, on ? icon('check') : null),
        h('span', { class: 'ot grow' }, o.text), showResults ? h('b', { class: 'small' }, n) : null),
      showResults ? h('div', { class: 'bar' }, h('i', { style: { width: (voters ? n / voters * 100 : 0) + '%' } })) : null);
    });
    const canClose = !closed && (m.author_id === st.me || st.members.get(m.room_id + '|' + st.me)?.role === 'owner');
    return h('div', { class: 'poll' }, h('div', { class: 'q' }, icon('poll'), p.question || 'Abstimmung'),
      h('div', { class: 'small muted', style: { marginBottom: '4px' } }, (p.multi ? 'Mehrere Antworten möglich' : 'Eine Antwort') + (closed ? ' · beendet' : '')),
      opts,
      h('div', { class: 'foot' }, h('span', null, `${voters} ${voters === 1 ? 'Stimme' : 'Stimmen'}`),
        canClose ? h('button', { onclick: async (e) => { e.stopPropagation(); if (await confirmSheet('Abstimmung beenden?', 'Danach kann niemand mehr abstimmen.', 'Beenden', false)) st.closePoll(m); } }, 'Beenden') : null));
  }

  checklist(m) {
    const st = this.st;
    const items = st.itemsOf(m.id);
    const hideKey = st.lsKey('hideDone:' + m.id);
    const hide = localStorage.getItem(hideKey) === '1';
    const done = items.filter((i) => i.done).length;
    const rows = items.filter((i) => !(hide && i.done)).map((it) => h('div', { class: 'check-item' + (it.done ? ' done' : '') },
      h('button', { class: 'cb', onclick: (e) => { e.stopPropagation(); st.updateItem(it, { done: !it.done }); } },
        h('span', { class: 'circle' + (it.done ? ' on' : '') }, it.done ? icon('check') : null)),
      h('span', { class: 'ct', ondblclick: async (e) => { e.stopPropagation(); const t = await promptSheet('Punkt bearbeiten', 'Text', it.text); if (t && t.trim()) st.updateItem(it, { text: t.trim() }); } }, it.text),
      h('button', { class: 'del', title: 'Punkt löschen', onclick: (e) => { e.stopPropagation(); st.updateItem(it, { deleted: true }); } }, icon('close'))));
    const inp = h('input', { type: 'text', placeholder: 'Punkt hinzufügen …', onclick: (e) => e.stopPropagation(),
      onkeydown: (e) => { if (e.key === 'Enter' && inp.value.trim()) { st.addItem(m, inp.value.trim()); inp.value = ''; } } });
    return h('div', { class: 'checklist' }, h('div', { class: 'q' }, icon('list'), m.body || 'Checkliste'), rows,
      h('div', { class: 'check-add' }, inp),
      h('div', { class: 'foot' }, h('span', null, `${done}/${items.length} erledigt`),
        done ? h('button', { onclick: (e) => { e.stopPropagation(); localStorage.setItem(hideKey, hide ? '0' : '1'); this.refresh(); } }, hide ? 'Erledigte zeigen' : 'Erledigte ausblenden') : null));
  }

  // ---------------------------------------------------------------- Menüs
  reactMenu(m, at) {
    const st = this.st;
    const mine = new Set(st.reactionsOf(m.id).filter((r) => r.mine).map((r) => r.emoji));
    const bar = h('div', { class: 'reactbar' }, QUICK_REACTIONS.map((e) => h('button', { class: mine.has(e) ? 'on' : '', onclick: () => { closeMenu(); st.toggleReaction(m, e); } }, e)),
      h('button', { title: 'Weitere', onclick: () => { closeMenu(); emojiPicker((e) => st.toggleReaction(m, e)); } }, '＋'));
    menu([], at, bar);
  }

  messageMenu(m, at) {
    const st = this.st, mine = m.author_id === st.me;
    const role = st.members.get(m.room_id + '|' + st.me)?.role;
    const mineR = new Set(st.reactionsOf(m.id).filter((r) => r.mine).map((r) => r.emoji));
    const bar = h('div', { class: 'reactbar' }, QUICK_REACTIONS.map((e) => h('button', { class: mineR.has(e) ? 'on' : '', onclick: () => { closeMenu(); st.toggleReaction(m, e); } }, e)),
      h('button', { title: 'Weitere', onclick: () => { closeMenu(); emojiPicker((e) => st.toggleReaction(m, e)); } }, '＋'));
    const text = m.kind === 'text' || m.body;
    menu([
      { label: 'Darauf antworten', icon: 'reply', run: () => this.setReply(m) },
      text ? { label: 'Text kopieren', icon: 'copy', run: async () => { if (await copyText(m.body)) toast('Kopiert'); } } : null,
      text && isTouch ? { label: 'Text auswählen …', icon: 'edit', run: () => sheet({ title: 'Text auswählen', body: h('div', { class: 'select-text' }, m.body) }) } : null,
      { label: 'Weiterleiten …', icon: 'forward', run: () => S.forwardSheet(st, [m], (r) => toast(`Weitergeleitet an „${r.title}“`)) },
      { label: st.starred(m.id) ? 'Nicht mehr merken' : 'Merken', icon: 'star', run: () => st.toggleStar(m) },
      { label: m.pinned ? 'Nicht mehr anheften' : 'Anheften', icon: 'pin', run: () => st.togglePin(m) },
      mine && m.kind === 'text' ? { label: 'Bearbeiten', icon: 'edit', run: () => this.setEdit(m) } : null,
      { label: 'Link zum Eintrag kopieren', icon: 'link', run: async () => { if (await copyText(`homethread://entry/${m.room_id}/${m.id}`)) toast('Link kopiert – in eine andere Notiz einfügen'); } },
      text ? { label: 'Vorlesen', icon: 'speak', run: () => speak(m.body) } : null,
      { label: 'Erinnern …', icon: 'bell', run: () => S.reminderSheet(st, m) },
      (m.kind === 'image' || m.kind === 'video' || m.kind === 'file' || m.kind === 'voice') && m.attachment ? { label: 'Sichern unter …', icon: 'download', run: async () => {
        try { download(await st.blobData(m.attachment), m.payload?.filename || (m.kind === 'image' ? 'foto.jpg' : 'datei')); } catch { toast('Laden fehlgeschlagen.'); }
      } } : null,
      { label: 'Auswählen …', icon: 'select', run: () => this.startSelection(m.id) },
      { label: 'Details', icon: 'info', run: () => S.detailsSheet(st, m) },
      '-',
      mine || role === 'owner' ? { label: 'Löschen …', icon: 'trash', danger: true, run: async () => {
        if (await confirmSheet('Eintrag auf allen Geräten löschen?', 'Das lässt sich nicht rückgängig machen.')) st.deleteMessage(m);
      } } : null,
    ], at, bar);
  }

  // ---------------------------------------------------------------- Auswahl
  startSelection(first) {
    this.selection = new Set(first ? [first] : []);
    this.refresh(); this.renderBottom();
  }
  endSelection() { this.selection = null; this.refresh(); this.renderBottom(); }
  selectedMessages() { return this.st.visibleMessages(this.roomId).filter((m) => this.selection?.has(m.id)); }

  // ---------------------------------------------------------------- Eingabe
  renderBottom() {
    if (this.selection) {
      const n = this.selection.size;
      const st = this.st;
      this.bottom.replaceChildren(h('div', { class: 'selbar' },
        h('button', { class: 'btn', onclick: () => this.endSelection() }, 'Fertig'),
        h('span', { class: 'grow' }, `${n} ausgewählt`),
        h('button', { class: 'btn', disabled: !n, onclick: async () => {
          const t = this.selectedMessages().map((m) => `[${new Date(m.created_at * 1000).toLocaleString('de-DE')}] ${st.userName(m.author_id)}: ${previewText(st, m)}`).join('\n');
          if (await copyText(t)) toast('Kopiert');
        } }, icon('copy'), h('span', { class: 'lbl' }, ' Kopieren')),
        h('button', { class: 'btn', disabled: !n, onclick: () => S.forwardSheet(st, this.selectedMessages(), (r) => { toast(`Weitergeleitet an „${r.title}“`); this.endSelection(); }) }, icon('forward'), h('span', { class: 'lbl' }, ' Weiterleiten')),
        h('button', { class: 'btn danger', disabled: !n, onclick: async () => {
          const list = this.selectedMessages().filter((m) => m.author_id === st.me || st.members.get(m.room_id + '|' + st.me)?.role === 'owner');
          if (await confirmSheet(`${list.length} Einträge auf allen Geräten löschen?`, 'Das lässt sich nicht rückgängig machen.')) {
            for (const m of list) await st.deleteMessage(m);
            this.endSelection();
          }
        } }, icon('trash'), h('span', { class: 'lbl' }, ' Löschen'))));
      return;
    }
    if (this.recorder) { this.renderRecording(); return; }
    const st = this.st;
    const banner = this.replyTo || this.editing ? h('div', { class: 'banner' },
      icon(this.editing ? 'edit' : 'reply'),
      h('div', { class: 'bl' }, h('div', { class: 'bt' }, this.editing ? 'Bearbeiten' : 'Antwort auf ' + st.userName(this.replyTo.author_id)),
        h('div', { class: 'ell small' }, previewText(st, this.editing || this.replyTo))),
      h('button', { class: 'icon-btn', title: 'Abbrechen (Esc)', onclick: () => this.cancelReplyEdit() }, icon('close'))) : null;
    this.mentionBox = h('div', { class: 'mentions hidden' });
    const ta = h('textarea', { rows: 1, placeholder: 'Neue Nachricht…', 'aria-label': 'Nachricht' });
    ta.value = this.editing ? this.editing.body : (this.inputValue ?? st.draft(this.roomId));
    this.input = ta;
    const sendBtn = h('button', { class: 'cbtn send', title: 'Ablegen', onmousedown: (e) => e.preventDefault(), onclick: () => this.send() }, icon('send'));   // Tastatur bleibt offen
    const micBtn = h('button', { class: 'cbtn', title: 'Sprachnotiz aufnehmen', onclick: () => this.startRecording() }, icon('mic'));
    const update = () => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(220, ta.scrollHeight) + 'px';
      const empty = !ta.value.trim() && !this.editing;
      sendBtn.classList.toggle('hidden', empty);
      micBtn.classList.toggle('hidden', !empty);
      this.updateMentions();
    };
    this.inputChanged = update;
    ta.addEventListener('input', () => { update(); if (!this.editing) this.draftSave(); });
    ta.addEventListener('keydown', (e) => this.onKey(e));
    ta.addEventListener('paste', (e) => this.onPaste(e));
    const fileInput = h('input', { type: 'file', multiple: true, class: 'hidden', onchange: (e) => { this.handleFiles([...e.target.files]); e.target.value = ''; } });
    const mediaInput = h('input', { type: 'file', multiple: true, accept: 'image/*,video/*', class: 'hidden', onchange: (e) => { this.handleFiles([...e.target.files]); e.target.value = ''; } });
    const plus = h('button', { class: 'cbtn', title: 'Anhang', onclick: (e) => menu([
      { label: 'Fotos oder Videos', icon: 'photo', run: () => mediaInput.click() },
      { label: 'Datei anhängen', icon: 'file', run: () => fileInput.click() },
      { label: 'Ort festhalten', icon: 'map', run: () => S.locationSheet(st, this.roomId) },
      { label: 'Abstimmung anlegen', icon: 'poll', run: () => S.pollSheet(st, this.roomId) },
      { label: 'Checkliste anlegen', icon: 'list', run: () => S.checklistSheet(st, this.roomId) },
    ], e.currentTarget) }, icon('plus'));
    const emoji = h('button', { class: 'cbtn', title: 'Emoji', onclick: () => emojiPicker((x) => { insertAtCursor(ta, x); update(); }) }, icon('smile'));
    this.bottom.replaceChildren(h('div', { class: 'composer' }, banner, this.mentionBox,
      h('div', { class: 'inrow' }, plus, ta, emoji, micBtn, sendBtn, fileInput, mediaInput)));
    update();
  }

  draftSave = debounce(() => { if (this.input && !this.editing) this.st.setDraft(this.roomId, this.input.value); }, 400);
  saveDraft() { if (this.input && !this.editing) this.st.setDraft(this.roomId, this.input.value); }

  onKey(e) {
    const direct = enterSends();
    if (e.key === 'Enter' && !e.isComposing) {
      if (this.mentionHits?.length && !e.shiftKey) { e.preventDefault(); this.pickMention(this.mentionHits[0]); return; }
      if ((direct && !e.shiftKey) || (!direct && (e.ctrlKey || e.metaKey))) { e.preventDefault(); this.send(); }
    } else if (e.key === 'Escape') {
      if (this.replyTo || this.editing) { e.preventDefault(); e.stopPropagation(); this.cancelReplyEdit(); }
    } else if (e.key === 'ArrowUp' && !this.input.value && !this.editing) {
      const last = [...this.st.visibleMessages(this.roomId)].reverse().find((m) => m.author_id === this.st.me && m.kind === 'text');
      if (last) { e.preventDefault(); this.setEdit(last); }
    }
  }

  setReply(m) { this.replyTo = m; this.editing = null; this.inputValue = this.input?.value; this.renderBottom(); this.input.focus(); }
  setEdit(m) { this.editing = m; this.replyTo = null; this.inputValue = null; this.renderBottom(); const t = this.input; t.focus(); t.setSelectionRange(t.value.length, t.value.length); }
  cancelReplyEdit() {
    const wasEdit = !!this.editing;
    this.replyTo = null; this.editing = null;
    this.inputValue = wasEdit ? this.st.draft(this.roomId) : this.input?.value;
    this.renderBottom(); this.input.focus();
  }

  async send() {
    const t = this.input.value.trim();
    if (this.editing) {
      const m = this.editing;
      if (t && t !== m.body) await this.st.editText(m, t);
      this.editing = null; this.inputValue = this.st.draft(this.roomId);
      this.renderBottom(); this.input.focus();
      return;
    }
    if (!t) return;
    const reply = this.replyTo?.id || null;
    this.replyTo = null; this.inputValue = '';
    this.st.setDraft(this.roomId, '');
    if (reply) this.renderBottom(); else { this.input.value = ''; this.inputChanged(); }
    this.input.focus();
    this.atBottom = true;
    await this.st.addMessage(this.roomId, 'text', { body: t, replyTo: reply });
  }

  updateMentions() {
    const st = this.st;
    this.mentionHits = [];
    const box = this.mentionBox; if (!box) return;
    const v = this.input.value;
    const at = v.lastIndexOf('@');
    if (!this.isGroup || at < 0 || (at > 0 && !/\s/.test(v[at - 1]))) { box.classList.add('hidden'); return; }
    const q = v.slice(at + 1);
    if (/\s|\n/.test(q) && q.split(/\s/).length > 2 || q.length > 30) { box.classList.add('hidden'); return; }
    const hits = st.roomMembers(this.roomId).filter((m) => m.user_id !== st.me)
      .filter((m) => !q || (m.display_name || '').toLowerCase().includes(q.toLowerCase()) || (m.username || '').includes(q.toLowerCase())).slice(0, 5);
    this.mentionHits = hits;
    box.classList.toggle('hidden', !hits.length);
    box.replaceChildren(...hits.map((m) => h('button', { onclick: () => this.pickMention(m) },
      avatar(st, { title: m.display_name, key: m.user_id, size: 22, person: true }), m.display_name)));
  }

  pickMention(m) {
    const v = this.input.value, at = v.lastIndexOf('@');
    this.input.value = v.slice(0, at) + '@' + m.display_name + ' ';
    this.mentionHits = [];
    this.mentionBox.classList.add('hidden');
    this.input.focus();
    this.draftSave();
  }

  // ---------------------------------------------------------------- Sprachnotiz
  async startRecording() {
    this.recorder = new Recorder();
    try {
      await this.recorder.start(() => this.drawRec?.());
    } catch {
      this.recorder = null;
      toast('Kein Zugriff aufs Mikrofon. Im Browser erlauben (Schloss-Symbol in der Adresszeile).');
      return;
    }
    this.renderRecording();
  }

  renderRecording() {
    const c = h('canvas');
    const t = h('span', { class: 'vt' }, '0:00');
    this.drawRec = () => {
      const l = this.recorder?.levels || [];
      drawWave(c, l.slice(-80), 1, getComputedStyle(document.documentElement).getPropertyValue('--danger').trim(), 'transparent');
      t.textContent = fmtDur(this.recorder?.elapsed());
    };
    this.bottom.replaceChildren(h('div', { class: 'composer' }, h('div', { class: 'recbar' },
      h('button', { class: 'cbtn', title: 'Verwerfen', onclick: () => { this.recorder.cancel(); this.recorder = null; this.renderBottom(); } }, icon('trash')),
      h('span', { class: 'dot' }), t, c,
      h('button', { class: 'cbtn send', title: 'Ablegen', onclick: () => this.stopRecording() }, icon('send')))));
  }

  async stopRecording() {
    const r = this.recorder; this.recorder = null;
    const res = await r.stop();
    this.renderBottom();
    if (res.duration < 0.6) { toast('Zu kurz.'); return; }
    const ext = res.mime.includes('mp4') ? 'm4a' : 'webm';
    const att = await this.st.addFile(res.blob, res.mime, 'sprachnotiz.' + ext);
    const reply = this.replyTo?.id || null; this.replyTo = null;
    this.atBottom = true;
    await this.st.addMessage(this.roomId, 'voice', { attachment: att, replyTo: reply,
      payload: { duration: Math.round(res.duration * 10) / 10, wave: res.wave, mime: res.mime, filename: 'sprachnotiz.' + ext, size: res.blob.size } });
    this.renderBottom();
  }

  // ---------------------------------------------------------------- Dateien
  onPaste(e) {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); this.handleFiles(files); }
  }

  setupDrop() {
    let hint = null, depth = 0;
    this.el.addEventListener('dragenter', (e) => {
      if (![...e.dataTransfer.types].includes('Files')) return;
      depth++;
      if (!hint) { hint = h('div', { class: 'drop-hint' }, 'Hier ablegen'); this.el.append(hint); }
    });
    this.el.addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; hint?.remove(); hint = null; } });
    this.el.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
    this.el.addEventListener('drop', (e) => {
      depth = 0; hint?.remove(); hint = null;
      const files = [...e.dataTransfer.files];
      if (files.length) { e.preventDefault(); this.handleFiles(files); }
    });
  }

  handleFiles(files) {
    if (!files.length) return;
    const media = files.filter((f) => /^image\/(jpeg|png|gif|webp|bmp|avif)$/.test(f.type) || f.type.startsWith('video/'));
    const other = files.filter((f) => !media.includes(f));
    const reply = this.replyTo?.id || null;
    if (other.length) {
      (async () => {
        for (const f of other) {
          // Ordner lassen sich im Browser nicht lesen
          try { await f.slice(0, 1).arrayBuffer(); } catch { toast(`„${f.name}“ ist ein Ordner oder nicht lesbar – bitte vorher als ZIP verpacken.`, 5000); continue; }
          const att = await this.st.addFile(f, f.type || 'application/octet-stream', f.name);
          await this.st.addMessage(this.roomId, 'file', { attachment: att, replyTo: reply,
            payload: { filename: f.name, size: f.size, mime: f.type || 'application/octet-stream' } });
        }
      })();
    }
    if (media.length) S.composeSheet(this.st, this.roomId, media, reply, () => { this.replyTo = null; this.renderBottom(); this.atBottom = true; });
    else if (reply) { this.replyTo = null; this.renderBottom(); }
  }
}

function insertAtCursor(ta, text) {
  const s = ta.selectionStart ?? ta.value.length, e = ta.selectionEnd ?? s;
  ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
  ta.selectionStart = ta.selectionEnd = s + text.length;
  ta.focus();
}

function speak(text) {
  if (!('speechSynthesis' in window)) { toast('Vorlesen geht in diesem Browser nicht.'); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = /[äöüß]|\b(der|die|das|und|ist|nicht)\b/i.test(text) ? 'de-DE' : document.documentElement.lang || 'de-DE';
  speechSynthesis.speak(u);
}
