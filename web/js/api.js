// Server-Schnittstelle (dieselbe wie iPhone/Mac): /auth/*, /api/*. Die Web-App liegt auf derselben Adresse.

export class ApiError extends Error {
  constructor(status, code, extra = {}) {
    super(code || 'error_' + status);
    this.status = status; this.code = code; this.extra = extra;
  }
  get network() { return this.status === 0; }
}

const MESSAGES = {
  invalid: 'Benutzername, Passwort oder Code stimmt nicht.',
  locked: 'Zu viele Versuche – bitte später erneut.',
  rate_limited: 'Zu viele Anfragen – kurz warten.',
  weak_password: 'Das neue Passwort ist zu kurz.',
  unauthorized: 'Dieses Gerät ist nicht mehr angemeldet.',
  not_owner: 'Nur die Person, die den Raum angelegt hat, darf das.',
  not_author: 'Nur der Verfasser darf das.',
  poll_closed: 'Die Abstimmung ist beendet.',
  too_large: 'Die Datei ist zu groß.',
};
export function errorText(e) {
  if (!(e instanceof ApiError)) return String(e?.message || e);
  if (e.network) return 'Keine Verbindung zum Server.';
  let t = MESSAGES[e.code] || ('Fehler: ' + e.code);
  if (e.code === 'invalid' && e.extra.left != null) t += ` (noch ${e.extra.left} Versuche)`;
  if (e.code === 'locked' && e.extra.retry_after) t += ` (${Math.ceil(e.extra.retry_after / 60)} Min.)`;
  return t;
}

export class Api {
  constructor(token) { this.token = token; this.onUnauthorized = null; }

  async req(method, path, { json, body, headers = {}, signal, raw } = {}) {
    const h = { ...headers };
    if (this.token) h.Authorization = 'Bearer ' + this.token;
    if (json !== undefined) { h['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    let r;
    try {
      r = await fetch(path, { method, headers: h, body, signal, cache: 'no-store', credentials: 'omit' });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new ApiError(0, 'network');
    }
    if (raw && r.ok) return r;
    let d = null;
    try { d = await r.json(); } catch { d = null; }
    if (!r.ok) {
      const code = d?.error || d?.detail?.error || (typeof d?.detail === 'string' ? d.detail : null) || 'http_' + r.status;
      const err = new ApiError(r.status, code, d || {});
      if (r.status === 401 && code === 'unauthorized' && this.onUnauthorized) this.onUnauthorized();
      throw err;
    }
    return d;
  }

  static login(username, password, code, deviceName) {
    return new Api(null).req('POST', '/auth/login', { json: { username, password, code, device_name: deviceName, platform: 'web' } });
  }
  static reset(username, code, newPassword) {
    return new Api(null).req('POST', '/auth/reset', { json: { username, code, new_password: newPassword } });
  }
  logout() { return this.req('POST', '/auth/logout'); }
  me() { return this.req('GET', '/api/me'); }
  users() { return this.req('GET', '/api/users'); }
  devices() { return this.req('GET', '/api/devices'); }
  renameDevice(id, name) { return this.req('PATCH', '/api/devices/' + id, { json: { name } }); }
  revokeDevice(id) { return this.req('DELETE', '/api/devices/' + id); }
  changePassword(current, neu, code) { return this.req('POST', '/api/account/password', { json: { current, new: neu, code } }); }
  ops(ops) { return this.req('POST', '/api/ops', { json: { ops } }); }

  sync(since, { limit = 500, room = null, wait = 0, signal } = {}) {
    let p = `/api/sync?since=${since}&limit=${limit}`;
    if (room) p += '&room=' + encodeURIComponent(room);
    if (wait) p += '&wait=' + wait;
    return this.req('GET', p, { signal });
  }

  putBlob(id, blob, mime, filename, sha) {
    return this.req('PUT', '/api/blobs/' + id, {
      body: blob,
      headers: { 'Content-Type': mime || 'application/octet-stream', 'X-Filename': encodeURIComponent(filename || ''), 'X-Sha256': sha },
    });
  }

  async getBlob(id) {
    const r = await this.req('GET', '/api/blobs/' + id, { raw: true });
    return r.blob();
  }
}
