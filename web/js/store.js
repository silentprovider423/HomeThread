// Datenmodell + Abgleich – nach dem Vorbild von AppModel/LocalStore der App:
// alles liegt zuerst lokal (IndexedDB + Speicher), Änderungen gehen als Operationen in die Warteschlange,
// der Abgleich holt alles seit der letzten Nummer (/api/sync?since=…) und wartet beim Server auf Neues (wait=25).

import { Api, ApiError } from './api.js';
import { LocalDB, KINDS } from './db.js';
import { uuid, nowSec } from './util.js';

const keyOf = {
  rooms: (d) => d.id,
  members: (d) => d.room_id + '|' + d.user_id,
  messages: (d) => d.id,
  reactions: (d) => d.message_id + '|' + d.user_id + '|' + d.emoji,
  stars: (d) => d.message_id + '|' + d.user_id,
  votes: (d) => d.message_id + '|' + d.user_id,
  items: (d) => d.id,
  roomstate: (d) => d.room_id + '|' + d.user_id,
};
const KIND_STORE = { room: 'rooms', member: 'members', message: 'messages', reaction: 'reactions', star: 'stars',
  vote: 'votes', item: 'items', roomstate: 'roomstate' };

export class Store extends EventTarget {
  constructor(session) {
    super();
    this.session = session;          // {token, device_id, user}
    this.me = session.user.id;
    this.myDevice = session.device_id;
    this.api = new Api(session.token);
    for (const k of KINDS) this[k] = new Map();
    this.kv = new Map();
    this.files = new Map();          // noch nicht hochgeladene Dateien (id → {blob, mime, name})
    this.progress = new Map();       // Datei-ID → 0…1, solange sie hochlädt
    this.failed = new Map();         // message id → Fehlercode
    this.users = [];
    this.devices = [];
    this.byRoom = new Map();         // room → [msg] sortiert (zwischengespeichert)
    this.revision = 0;
    this.state = 'idle';             // idle | syncing | offline | error
    this.pending = 0;
  }

  static async open(session) {
    const s = new Store(session);
    s.db = await LocalDB.open('homethread-' + session.user.id);
    for (const k of KINDS) for (const [key, v] of await s.db.all(k)) s[k].set(key, v);
    for (const [k, v] of await s.db.all('kv')) s.kv.set(k, v);
    for (const [k, v] of await s.db.all('files')) s.files.set(k, v);
    try { s.users = JSON.parse(s.kv.get('users') || '[]'); } catch { s.users = []; }
    s.pending = await s.db.outboxCount();
    return s;
  }

  // ---------------------------------------------------------------- Lesen
  changed(rooms) {
    if (rooms) for (const r of rooms) this.byRoom.delete(r); else this.byRoom.clear();
    this.revision++;
    this.dispatchEvent(new Event('change'));
  }

  get cursor() { return Number(this.kv.get('cursor') || 0); }

  isMember(roomId, uid = this.me) {
    const m = this.members.get(roomId + '|' + uid);
    return m && !m.removed;
  }

  roomState(id) {
    const s = this.roomstate.get(id + '|' + this.me) || {};
    return { pinned: !!s.pinned, archived: !!s.archived, muted: !!s.muted };
  }

  roomMembers(id) {
    const out = [];
    for (const m of this.members.values()) if (m.room_id === id && !m.removed) out.push(m);
    return out.sort((a, b) => (a.display_name || '').localeCompare(b.display_name || ''));
  }

  messagesOf(roomId) {
    let l = this.byRoom.get(roomId);
    if (!l) {
      l = [];
      for (const m of this.messages.values()) if (m.room_id === roomId) l.push(m);
      l.sort((a, b) => (a.created_at - b.created_at) || ((a.seq || 1e15) - (b.seq || 1e15)));
      this.byRoom.set(roomId, l);
    }
    return l;
  }

  visibleMessages(roomId) { return this.messagesOf(roomId).filter((m) => !m.deleted); }

  lastMessage(roomId) {
    const l = this.messagesOf(roomId);
    for (let i = l.length - 1; i >= 0; i--) if (!l[i].deleted) return l[i];
    return null;
  }

  maxSeq(roomId) {
    let s = 0;
    for (const m of this.messagesOf(roomId)) if (m.seq > s) s = m.seq;
    return s;
  }

  unread(roomId) {
    const read = Number(this.kv.get('read:' + roomId) || 0);
    let n = 0;
    for (const m of this.messagesOf(roomId)) if (m.seq > read && !m.deleted && m.device_id !== this.myDevice) n++;
    return n;
  }

  firstUnreadSeq(roomId) {
    const read = Number(this.kv.get('read:' + roomId) || 0);
    for (const m of this.messagesOf(roomId)) if (m.seq > read && !m.deleted && m.device_id !== this.myDevice) return m.seq;
    return null;
  }

  summaries(archived) {
    const out = [];
    for (const r of this.rooms.values()) {
      if (r.deleted || !this.isMember(r.id)) continue;
      const st = this.roomState(r.id);
      if (!!st.archived !== !!archived) continue;
      const last = this.lastMessage(r.id);
      out.push({ room: r, state: st, last, unread: this.unread(r.id), draft: this.draft(r.id),
        sort: Math.max(last?.created_at || 0, r.created_at || 0), members: this.roomMembers(r.id).length });
    }
    out.sort((a, b) => (b.state.pinned - a.state.pinned) || (b.sort - a.sort));
    return out;
  }

  reactionsOf(mid) {
    const map = new Map();
    for (const r of this.reactions.values()) {
      if (r.message_id !== mid || !r.active) continue;
      const e = map.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false, users: [] };
      e.count++; e.users.push(r.user_id);
      if (r.user_id === this.me) e.mine = true;
      map.set(r.emoji, e);
    }
    return [...map.values()];
  }

  starred(mid) { const s = this.stars.get(mid + '|' + this.me); return !!(s && s.active); }

  starredMessages() {
    const out = [];
    for (const s of this.stars.values()) {
      if (s.user_id !== this.me || !s.active) continue;
      const m = this.messages.get(s.message_id);
      if (m && !m.deleted && this.rooms.get(m.room_id) && !this.rooms.get(m.room_id).deleted) out.push(m);
    }
    return out.sort((a, b) => b.created_at - a.created_at);
  }

  votesOf(mid) {
    const out = [];
    for (const v of this.votes.values()) if (v.message_id === mid) out.push(v);
    return out;
  }

  itemsOf(mid) {
    const out = [];
    for (const it of this.items.values()) if (it.message_id === mid && !it.deleted) out.push(it);
    return out.sort((a, b) => a.position - b.position);
  }

  userName(uid) {
    if (uid === this.me) return this.session.user.display_name || 'Ich';
    const u = this.users.find((x) => x.id === uid);
    if (u) return u.display_name;
    for (const m of this.members.values()) if (m.user_id === uid && m.display_name) return m.display_name;
    return 'Unbekannt';
  }

  deviceName(id) {
    const d = this.devices.find((x) => x.id === id);
    return d ? d.name : null;
  }

  draft(roomId) { return localStorage.getItem(this.lsKey('draft:' + roomId)) || ''; }
  setDraft(roomId, t) {
    const k = this.lsKey('draft:' + roomId);
    if (t) localStorage.setItem(k, t); else localStorage.removeItem(k);
  }
  lsKey(k) { return 'ht.' + this.me + '.' + k; }

  search(q, limit = 200) {
    q = q.trim().toLowerCase();
    if (q.length < 2) return [];
    const out = [];
    for (const m of this.messages.values()) {
      if (m.deleted) continue;
      const hay = (m.body + ' ' + (m.payload?.question || '') + ' ' + (m.payload?.name || '') + ' ' + (m.payload?.filename || '')).toLowerCase();
      if (!hay.includes(q)) continue;
      const r = this.rooms.get(m.room_id);
      if (!r || r.deleted || !this.isMember(r.id)) continue;
      out.push(m);
    }
    return out.sort((a, b) => b.created_at - a.created_at).slice(0, limit);
  }

  // ---------------------------------------------------------------- Lokale Änderungen
  async markRead(roomId) {
    const s = this.maxSeq(roomId);
    if (Number(this.kv.get('read:' + roomId) || 0) >= s) return;
    this.kv.set('read:' + roomId, s);
    await this.db.put('kv', 'read:' + roomId, s);
    this.changed([]);
  }

  async markUnread(roomId) {
    const l = this.messagesOf(roomId).filter((m) => !m.deleted && m.seq);
    if (!l.length) return;
    const v = l[l.length - 1].seq - 1;
    this.kv.set('read:' + roomId, v);
    await this.db.put('kv', 'read:' + roomId, v);
    this.changed([]);
  }

  async op(type, fields, localWrites = [], rooms = []) {
    const op = { op_id: uuid(), type, ...fields };
    await this.db.outboxAdd({ kind: 'op', op });
    if (localWrites.length) await this.applyLocal(localWrites);
    this.pending++;
    this.changed(rooms);
    this.syncSoon();
    return op;
  }

  async applyLocal(list) {
    const w = [];
    for (const [store, val] of list) {
      const k = keyOf[store](val);
      this[store].set(k, val);
      w.push([store, k, val]);
    }
    await this.db.write(w);
  }

  async addFile(blob, mime, name) {
    const id = uuid();
    const f = { blob, mime: mime || blob.type || 'application/octet-stream', name: name || 'datei' };
    this.files.set(id, f);
    await this.db.put('files', id, f);
    await this.db.outboxAdd({ kind: 'blob', id });
    this.pending++;
    return id;
  }

  async addMessage(roomId, kind, { body = '', payload = {}, replyTo = null, attachment = null, thumb = null, items = [] } = {}) {
    const id = uuid();
    const now = nowSec();
    const itemOps = items.map((t, i) => ({ id: uuid(), text: t, position: i }));
    const m = { id, room_id: roomId, author_id: this.me, device_id: this.myDevice, kind, body, payload, reply_to: replyTo,
      attachment, thumb, created_at: now, server_at: null, seq: null, pinned: 0, deleted: 0, edited_at: null, pending: true };
    const local = [['messages', m]];
    for (const it of itemOps) local.push(['items', { id: it.id, message_id: id, room_id: roomId, text: it.text, done: 0, position: it.position, deleted: 0 }]);
    const msg = { id, room_id: roomId, kind, body, payload, created_at: now, items: itemOps };
    if (replyTo) msg.reply_to = replyTo;
    if (attachment) msg.attachment = attachment;
    if (thumb) msg.thumb = thumb;
    await this.op('msg.create', { msg }, local, [roomId]);
    return id;
  }

  async editText(m, body) {
    const history = [...(m.payload?.history || []), { body: m.body, at: m.edited_at || m.created_at }].slice(-20);
    const payload = { ...(m.payload || {}), history };
    const nm = { ...m, body, payload, edited_at: nowSec() };
    await this.op('msg.edit', { id: m.id, body, payload }, [['messages', nm]], [m.room_id]);
  }

  async deleteMessage(m) {
    const nm = { ...m, deleted: 1, body: '', payload: {}, attachment: null, thumb: null, pinned: 0 };
    await this.op('msg.delete', { id: m.id }, [['messages', nm]], [m.room_id]);
  }

  async togglePin(m) {
    await this.op('msg.pin', { id: m.id, pinned: !m.pinned }, [['messages', { ...m, pinned: m.pinned ? 0 : 1 }]], [m.room_id]);
  }

  async toggleReaction(m, emoji) {
    const k = m.id + '|' + this.me + '|' + emoji;
    const on = !(this.reactions.get(k)?.active);
    await this.op('reaction.set', { message_id: m.id, emoji, on },
      [['reactions', { message_id: m.id, user_id: this.me, emoji, active: on ? 1 : 0, room_id: m.room_id }]], [m.room_id]);
  }

  async toggleStar(m) {
    const on = !this.starred(m.id);
    await this.op('star.set', { message_id: m.id, on },
      [['stars', { message_id: m.id, user_id: this.me, active: on ? 1 : 0, room_id: m.room_id }]], [m.room_id]);
  }

  async vote(m, choices) {
    await this.op('vote.set', { message_id: m.id, choices },
      [['votes', { message_id: m.id, user_id: this.me, choices, room_id: m.room_id }]], [m.room_id]);
  }

  async closePoll(m) {
    const nm = { ...m, payload: { ...m.payload, closed: true, closed_at: nowSec() } };
    await this.op('poll.close', { message_id: m.id }, [['messages', nm]], [m.room_id]);
  }

  async addItem(m, text) {
    const items = this.itemsOf(m.id);
    const pos = items.length ? items[items.length - 1].position + 1 : 0;
    const id = uuid();
    await this.op('item.add', { id, message_id: m.id, text, position: pos },
      [['items', { id, message_id: m.id, room_id: m.room_id, text, done: 0, position: pos, deleted: 0 }]], [m.room_id]);
  }

  async updateItem(it, fields) {
    const n = { ...it, ...fields };
    if ('done' in fields) { n.done = fields.done ? 1 : 0; n.done_by = fields.done ? this.me : null; }
    if (fields.deleted) { n.deleted = 1; n.text = ''; }
    await this.op('item.update', { id: it.id, ...fields }, [['items', n]], [it.room_id]);
  }

  async setRoomState(roomId, fields) {
    const cur = this.roomState(roomId);
    const n = { room_id: roomId, user_id: this.me, ...cur, ...fields };
    for (const k of ['pinned', 'archived', 'muted']) n[k] = n[k] ? 1 : 0;
    await this.op('roomstate.set', { room_id: roomId, ...fields }, [['roomstate', n]], [roomId]);
  }

  async createRoom(kind, title, { avatar = null, members = [] } = {}) {
    const id = uuid();
    const now = nowSec();
    const room = { id, kind, title, avatar, about: '', created_by: this.me, created_at: now, updated_at: now, deleted: 0 };
    const local = [['rooms', room], ['members', { room_id: id, user_id: this.me, role: 'owner', removed: 0,
      display_name: this.session.user.display_name, username: this.session.user.username, color: this.session.user.color }]];
    for (const uid of members) {
      const u = this.users.find((x) => x.id === uid);
      local.push(['members', { room_id: id, user_id: uid, role: 'member', removed: 0, display_name: u?.display_name, username: u?.username, color: u?.color }]);
    }
    const r = { id, kind, title, created_at: now, members };
    if (avatar) r.avatar = avatar;
    await this.op('room.create', { room: r }, local, [id]);
    this.kv.set('read:' + id, 0);
    return id;
  }

  async updateRoom(roomId, fields) {
    const r = { ...this.rooms.get(roomId), ...fields };
    await this.op('room.update', { room_id: roomId, ...fields }, [['rooms', r]], [roomId]);
  }

  async deleteRoom(roomId) {
    const r = { ...this.rooms.get(roomId), deleted: 1, title: '', about: '', avatar: null };
    await this.op('room.delete', { room_id: roomId }, [['rooms', r]], [roomId]);
  }

  async clearRoom(roomId) {
    const local = this.messagesOf(roomId).filter((m) => !m.deleted)
      .map((m) => ['messages', { ...m, deleted: 1, body: '', payload: {}, attachment: null, thumb: null, pinned: 0 }]);
    await this.op('room.clear', { room_id: roomId }, local, [roomId]);
  }

  async addMember(roomId, user) {
    await this.op('member.add', { room_id: roomId, user_id: user.id }, [['members', { room_id: roomId, user_id: user.id, role: 'member',
      removed: 0, display_name: user.display_name, username: user.username, color: user.color }]], [roomId]);
  }

  async removeMember(roomId, uid) {
    const m = this.members.get(roomId + '|' + uid);
    await this.op('member.remove', { room_id: roomId, user_id: uid }, m ? [['members', { ...m, removed: 1 }]] : [], [roomId]);
  }

  async retry(mid) {
    const m = this.messages.get(mid);
    this.failed.delete(mid);
    if (m) {
      for (const id of [m.attachment, m.thumb]) if (id && this.files.has(id)) await this.db.outboxAdd({ kind: 'blob', id });
      const msg = { id: m.id, room_id: m.room_id, kind: m.kind, body: m.body, payload: m.payload, created_at: m.created_at,
        items: this.itemsOf(mid).map((i) => ({ id: i.id, text: i.text, position: i.position })) };
      if (m.reply_to) msg.reply_to = m.reply_to;
      if (m.attachment) msg.attachment = m.attachment;
      if (m.thumb) msg.thumb = m.thumb;
      await this.db.outboxAdd({ kind: 'op', op: { op_id: uuid(), type: 'msg.create', msg } });
      this.changed([m.room_id]);
    }
    this.syncSoon();
  }

  // ---------------------------------------------------------------- Abgleich
  start() {
    this.stopped = false;
    this.timer = setInterval(() => this.syncSoon(), 15000);
    this.syncSoon();
    this.watch();
    this.refreshUsers();
    this.onOnline = () => this.syncSoon();
    addEventListener('online', this.onOnline);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.watchAbort?.abort();
    removeEventListener('online', this.onOnline);
  }

  /** Zurück aus dem Hintergrund (Handy): die wartende Anfrage ist dort oft unbemerkt gestorben – neu aufbauen, sofort abgleichen */
  wake() {
    if (this.stopped) return;
    this.watchAbort?.abort();
    this.syncSoon();
    this.watch();
  }

  setState(s) { if (this.state !== s) { this.state = s; this.dispatchEvent(new Event('state')); } }

  syncSoon() {
    if (this.syncing) { this.again = true; return this.syncing; }
    this.syncing = (async () => {
      try {
        do { this.again = false; await this.syncOnce(); } while (this.again && !this.stopped);
      } finally { this.syncing = null; }
    })();
    return this.syncing;
  }

  async syncOnce() {
    if (this.stopped) return;
    this.setState('syncing');
    try {
      // Abholen läuft immer, auch wenn das Senden gerade scheitert
      let pushError = null;
      try { await this.push(); } catch (e) { if (e instanceof ApiError && e.code === 'unauthorized') throw e; pushError = e; }
      await this.pull();
      this.startUploads();
      if (pushError) throw pushError;
      this.lastSync = Date.now();
      this.setState('idle');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'unauthorized') { this.dispatchEvent(new Event('unauthorized')); return; }
      this.setState(e instanceof ApiError && e.network ? 'offline' : 'error');
      this.lastError = e;
      if (this.pending > 0 && !this.retryT) this.retryT = setTimeout(() => { this.retryT = null; this.syncSoon(); }, 5000);
    }
  }

  // Wartende Operationen senden. Dateien laufen in einer eigenen Spur; nur was eine noch nicht hochgeladene Datei
  // braucht – oder auf so einem Eintrag aufbaut – wartet, alles andere geht sofort raus.
  async push() {
    for (;;) {
      const rows = await this.db.outboxList(100000);
      this.pending = rows.length;
      const batch = sendable(rows).slice(0, 60);
      if (!batch.length) return;
      const res = await this.api.ops(batch.map((r) => r.op));
      const byId = new Map((res.results || []).map((x) => [x.op_id, x]));
      const writes = [];
      const touched = new Set();
      for (const r of batch) {
        const x = byId.get(r.op.op_id);
        if (!x) continue;
        if (!x.ok && x.error === 'blob_missing') {
          const here = fileRefs(r.op).filter((id) => this.files.has(id));
          if (here.length) { for (const id of here) await this.db.outboxAdd({ kind: 'blob', id }); continue; }
        }
        if (!x.ok && x.error !== 'exists') this.markFailed(r.op, x.error || 'unknown', touched);
        writes.push(['outbox', r.n, undefined]);
      }
      await this.db.write(writes);
      if (touched.size) this.changed([...touched]);
      if (!writes.length) return;
    }
  }

  // ---- Dateien: eigene Spur, blockiert nie den Abgleich
  startUploads() {
    this.wakeUpload?.();
    if (this.uploading) return;
    this.uploading = this.uploadLoop().finally(() => { this.uploading = null; });
  }

  async uploadLoop() {
    let failures = 0;
    const skip = new Set();
    while (!this.stopped) {
      const rows = (await this.db.outboxList(100000)).filter((r) => r.kind === 'blob' && !skip.has(r.id));
      if (!rows.length) return;
      // kleine zuerst, damit Fotos nicht hinter einem großen Archiv warten
      rows.sort((x, y) => (this.files.get(x.id)?.blob.size || 0) - (this.files.get(y.id)?.blob.size || 0));
      const { id, n } = rows[0];
      const f = this.files.get(id);
      if (!f) { await this.db.del('outbox', n); continue; }
      try {
        this.setProgress(id, 0);
        await this.api.uploadFile(id, f.blob, f.mime, f.name, (p) => this.setProgress(id, p));
        await putCachedBlob(id, f.blob);
        this.files.delete(id);
        await this.db.write([['files', id, undefined], ['outbox', n, undefined]]);
        this.setProgress(id, null);
        failures = 0;
        this.syncSoon();      // der wartende Eintrag kann jetzt raus
      } catch (e) {
        this.setProgress(id, null);
        if (this.stopped || (e instanceof ApiError && e.code === 'unauthorized')) return;
        if (e instanceof ApiError && e.temporary) {
          failures++; skip.add(id);
          if (skip.size >= rows.length || failures >= 3) {
            skip.clear();
            await new Promise((r) => { this.wakeUpload = r; setTimeout(r, Math.min(60000, 5000 * failures)); });
            this.wakeUpload = null;
          }
          continue;
        }
        // endgültig nicht möglich (z. B. zu groß, Datei nicht lesbar): Eintrag markieren, der Rest läuft weiter
        const touched = new Set(), writes = [['outbox', n, undefined]];
        for (const r of await this.db.outboxList(100000)) {
          if (r.kind === 'op' && fileRefs(r.op).includes(id)) { this.markFailed(r.op, e.code || 'unlesbar', touched); writes.push(['outbox', r.n, undefined]); }
        }
        await this.db.write(writes);
        this.changed([...touched]);
      }
    }
  }

  setProgress(id, p) {
    if (p == null) this.progress.delete(id); else this.progress.set(id, p);
    for (const el of document.querySelectorAll(`[data-upload="${id}"]`)) el.textContent = p == null ? '' : Math.round(p * 100) + ' %';
  }

  markFailed(op, code, touched) {
    const mid = op.msg?.id || op.id || op.message_id;
    if (mid && this.messages.has(mid)) {
      this.failed.set(mid, code);
      touched.add(this.messages.get(mid).room_id);
    }
    this.dispatchEvent(new CustomEvent('opfailed', { detail: { op, code } }));
  }

  async pull() {
    const initial = this.cursor === 0;
    const newRooms = new Set();
    for (;;) {
      const page = await this.api.sync(this.cursor, { limit: 500 });
      const touched = this.applyChanges(page.changes, newRooms, initial);
      this.kv.set('cursor', page.next);
      await this.flush([['kv', 'cursor', page.next]]);
      if (page.changes.length) this.changed(touched);
      if (!page.more) break;
    }
    if (initial) {
      const w = [];
      for (const r of this.rooms.values()) { const s = this.maxSeq(r.id); this.kv.set('read:' + r.id, s); w.push(['kv', 'read:' + r.id, s]); }
      await this.db.write(w);
      this.changed([]);
    } else {
      // neu hinzugekommene Räume (z. B. in eine Gruppe aufgenommen) vollständig nachladen
      for (const rid of newRooms) {
        if (this.kv.get('backfilled:' + rid)) continue;
        let since = 0;
        for (;;) {
          const page = await this.api.sync(since, { limit: 500, room: rid });
          this.applyChanges(page.changes, null, false);
          await this.flush([]);
          since = page.next;
          if (!page.more) break;
        }
        this.kv.set('backfilled:' + rid, 1);
        await this.db.put('kv', 'backfilled:' + rid, 1);
        this.changed([rid]);
      }
    }
  }

  applyChanges(changes, newRooms, initial) {
    const touched = new Set();
    this.pendingWrites = this.pendingWrites || [];
    for (const c of changes) {
      const store = KIND_STORE[c.kind];
      if (!store) continue;
      const d = { ...c.data };
      if (store === 'messages') { this.failed.delete(d.id); }
      if (store === 'rooms' && newRooms && !initial && !this.rooms.has(d.id)) newRooms.add(d.id);
      if (store === 'members' && d.user_id === this.me && !d.removed && newRooms && !initial && !this.isMember(d.room_id)) newRooms.add(d.room_id);
      if (store === 'votes' && typeof d.choices === 'string') { try { d.choices = JSON.parse(d.choices); } catch { d.choices = []; } }
      if (store === 'messages' && typeof d.payload === 'string') { try { d.payload = JSON.parse(d.payload); } catch { d.payload = {}; } }
      const k = keyOf[store](d);
      this[store].set(k, d);
      this.pendingWrites.push([store, k, d]);
      touched.add(d.room_id || d.id);
    }
    return [...touched];
  }

  async flush(extra) {
    const w = [...(this.pendingWrites || []), ...extra];
    this.pendingWrites = [];
    await this.db.write(w);
  }

  // Sofort-Abgleich: wartende Anfrage, der Server antwortet, sobald es Neues gibt
  async watch() {
    const run = this.watchRun = (this.watchRun || 0) + 1;   // eine neuere Warteschleife löst diese ab
    let failures = 0;
    while (!this.stopped && run === this.watchRun) {
      this.watchAbort = new AbortController();
      const started = Date.now(), since = this.cursor;
      try {
        const page = await this.api.sync(since, { limit: 1, wait: 25, signal: this.watchAbort.signal });
        if (!page.wait) return;                       // älterer Server: nur der 15-s-Takt
        if (page.changes.length || page.more) {
          await this.syncSoon();
          // Abgleich kam nicht voran: nicht sofort wieder fragen, sonst dreht es sich im Kreis
          if (this.cursor === since) { failures++; await sleep(Math.min(30000, 3000 * failures)); } else failures = 0;
        } else {
          failures = 0;
          if (Date.now() - started < 1000) await sleep(5000);
        }
      } catch (e) {
        if (this.stopped || run !== this.watchRun || e.name === 'AbortError') return;
        if (e instanceof ApiError && e.code === 'unauthorized') return;
        failures++;
        await sleep(Math.min(30000, 2000 * failures));
      }
    }
  }

  async refreshUsers() {
    try {
      const u = await this.api.users();
      this.users = u.users || [];
      this.kv.set('users', JSON.stringify(this.users));
      await this.db.put('kv', 'users', JSON.stringify(this.users));
      const d = await this.api.devices();
      this.devices = d.devices || [];
      this.changed([]);
    } catch { /* später */ }
  }

  // ---------------------------------------------------------------- Dateien anzeigen
  async blobURL(id) {
    if (!id) return null;
    if (blobURLs.has(id)) return blobURLs.get(id);
    let p = blobLoads.get(id);
    if (!p) {
      p = (async () => {
        let b = this.files.get(id)?.blob || await getCachedBlob(id);
        if (!b) {
          b = await this.api.getBlob(id);
          await putCachedBlob(id, b);
        }
        const u = URL.createObjectURL(b);
        blobURLs.set(id, u);
        return u;
      })().finally(() => blobLoads.delete(id));
      blobLoads.set(id, p);
    }
    return p;
  }

  async blobData(id) {
    return this.files.get(id)?.blob || await getCachedBlob(id) || await this.api.getBlob(id);
  }
}

// Dateien, die eine Operation beim Server voraussetzt
function fileRefs(op) { return [op.msg?.attachment, op.msg?.thumb, op.room?.avatar, op.avatar].filter(Boolean); }

// Operationen, die jetzt gesendet werden können (in Reihenfolge); übersprungen wird nur, was auf eine Datei wartet
export function sendable(rows) {
  const waiting = new Set(rows.filter((r) => r.kind === 'blob').map((r) => r.id));
  const blocked = new Set(), out = [];
  for (const r of rows) {
    if (r.kind !== 'op') continue;
    const o = r.op;
    if (fileRefs(o).some((x) => waiting.has(x)) || [o.id, o.message_id, o.room_id, o.msg?.room_id].some((x) => x && blocked.has(x))) {
      for (const id of [o.msg?.id, o.room?.id]) if (id) blocked.add(id);
    } else out.push(r);
  }
  return out;
}

const blobURLs = new Map();
const blobLoads = new Map();
const CACHE = 'homethread-blobs-v1';

async function getCachedBlob(id) {
  try {
    const c = await caches.open(CACHE);
    const r = await c.match('/__blob/' + id);
    return r ? await r.blob() : null;
  } catch { return null; }
}
async function putCachedBlob(id, blob) {
  try {
    const c = await caches.open(CACHE);
    await c.put('/__blob/' + id, new Response(blob, { headers: { 'Content-Type': blob.type || 'application/octet-stream' } }));
  } catch { /* privates Fenster o. ä. */ }
}
export async function clearBlobCache() { try { await caches.delete(CACHE); } catch { /* */ } }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
