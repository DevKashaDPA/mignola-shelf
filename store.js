// Tiny IndexedDB key-value store. Everything lives on the phone.
const DB = 'mignola-shelf';
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
export async function get(key, fallback) {
  const d = await db();
  return new Promise((res, rej) => {
    const q = d.transaction('kv').objectStore('kv').get(key);
    q.onsuccess = () => res(q.result === undefined ? fallback : q.result);
    q.onerror = () => rej(q.error);
  });
}
export async function set(key, val) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(val, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}
export async function persist() {
  try { if (navigator.storage?.persist) return await navigator.storage.persist(); } catch {}
  return false;
}
// All entries whose key starts with a prefix, as { key: value }
export async function getPrefix(prefix) {
  const d = await db();
  return new Promise((res, rej) => {
    const out = {};
    const range = IDBKeyRange.bound(prefix, prefix + '￿');
    const q = d.transaction('kv').objectStore('kv').openCursor(range);
    q.onsuccess = () => { const c = q.result; if (c) { out[String(c.key).slice(prefix.length)] = c.value; c.continue(); } else res(out); };
    q.onerror = () => rej(q.error);
  });
}
export async function del(key) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').delete(key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
}
