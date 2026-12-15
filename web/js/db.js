// IndexedDB: lokaler Stand je Konto (offline lesbar), Warteschlange, noch nicht hochgeladene Dateien.

export const KINDS = ['rooms', 'members', 'messages', 'reactions', 'stars', 'votes', 'items', 'roomstate'];
const STORES = [...KINDS, 'kv', 'outbox', 'files'];

function promisify(req) {
  return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
}

export class LocalDB {
  static async open(name) {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (db.objectStoreNames.contains(s)) continue;
        if (s === 'outbox') db.createObjectStore(s, { autoIncrement: true });
        else db.createObjectStore(s);
      }
    };
    const db = await promisify(req);
    const x = new LocalDB(); x.db = db; x.name = name;
    return x;
  }

  static remove(name) {
    return new Promise((res) => {
      const r = indexedDB.deleteDatabase(name);
      r.onsuccess = r.onerror = () => res();
      r.onblocked = () => setTimeout(res, 1500);   // nicht ewig warten, falls ein anderer Tab sie noch offen hat
    });
  }

  tx(stores, mode = 'readonly') { return this.db.transaction(stores, mode); }

  async all(store) {
    const t = this.tx([store]);
    const os = t.objectStore(store);
    const [keys, vals] = await Promise.all([promisify(os.getAllKeys()), promisify(os.getAll())]);
    return keys.map((k, i) => [k, vals[i]]);
  }

  get(store, key) { return promisify(this.tx([store]).objectStore(store).get(key)); }
  put(store, key, val) { return this.write([[store, key, val]]); }
  del(store, key) { return promisify(this.tx([store], 'readwrite').objectStore(store).delete(key)); }

  // mehrere Schreibvorgänge in einer Transaktion: [[store, key, value|undefined(=löschen)], …]
  write(list) {
    if (!list.length) return Promise.resolve();
    const stores = [...new Set(list.map((x) => x[0]))];
    const t = this.tx(stores, 'readwrite');
    for (const [s, k, v] of list) {
      const os = t.objectStore(s);
      if (v === undefined) os.delete(k); else os.put(v, k);
    }
    return new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  }

  async outboxAdd(entry) { return promisify(this.tx(['outbox'], 'readwrite').objectStore('outbox').add(entry)); }
  async outboxList(limit = 60) {
    const os = this.tx(['outbox']).objectStore('outbox');
    const [keys, vals] = await Promise.all([promisify(os.getAllKeys(null, limit)), promisify(os.getAll(null, limit))]);
    return keys.map((k, i) => ({ n: k, ...vals[i] }));
  }
  outboxCount() { return promisify(this.tx(['outbox']).objectStore('outbox').count()); }
}
