// Backup to the user's own Google Drive, in a visible folder "Mignola Shelf Backups".
// Scope drive.file: the app can only see files and folders it created itself,
// never the rest of the user's Drive.
import { GOOGLE_CLIENT_ID } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'Mignola Shelf Backups';
const LATEST = 'mignola-shelf-backup.json';
const KEEP_DAILY = 14; // dated copies kept besides the latest one
let gisP, token = null, tokenExp = 0, folderId = null;

export const configured = () => !!GOOGLE_CLIENT_ID;

function loadGis() {
  if (!gisP) gisP = new Promise((res, rej) => {
    if (window.google?.accounts?.oauth2) return res();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = () => res(); s.onerror = () => { gisP = null; rej(new Error('Could not reach Google sign-in. Are you online?')); };
    document.head.appendChild(s);
  });
  return gisP;
}

/** Get an access token. interactive=false tries silently and fails if Google needs the user. */
export async function getToken(interactive) {
  if (token && Date.now() < tokenExp - 60000) return token;
  await loadGis();
  return new Promise((res, rej) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: SCOPE,
      callback: (r) => {
        if (r.error) return rej(new Error(r.error_description || r.error));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000; res(token);
      },
      error_callback: (e) => rej(new Error(e?.message || e?.type || 'Google sign-in was closed')),
    });
    client.requestAccessToken({ prompt: interactive ? '' : 'none' });
  });
}
export function signOut() {
  if (token) try { window.google?.accounts?.oauth2?.revoke(token, () => {}); } catch {}
  token = null; tokenExp = 0; folderId = null;
}

async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
  if (r.status === 401) { token = null; throw new Error('Google sign-in expired'); }
  if (!r.ok) throw new Error('Google Drive error ' + r.status);
  return r;
}
const list = async (q, fields = 'files(id,name,modifiedTime)', order = '') =>
  (await (await api(`https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=${fields}${order ? '&orderBy=' + order : ''}&pageSize=100`)).json()).files || [];

async function folder() {
  if (folderId) return folderId;
  const found = await list(`name='${FOLDER}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
  if (found[0]) return (folderId = found[0].id);
  const r = await api('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }),
  });
  return (folderId = (await r.json()).id);
}

async function put(name, obj, existingId, parent) {
  const boundary = 'mshelf' + Date.now();
  const meta = existingId ? {} : { name, parents: [parent], mimeType: 'application/json' };
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(obj)}\r\n--${boundary}--`;
  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,modifiedTime`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime';
  const r = await api(url, { method: existingId ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  return (await r.json()).modifiedTime;
}

/** Save the latest backup, plus one dated copy per day (the last 14 are kept). */
export async function upload(obj, interactive = false) {
  await getToken(interactive);
  const dir = await folder();
  const files = await list(`'${dir}' in parents and trashed=false`);
  const latest = files.find((f) => f.name === LATEST);
  const t = await put(LATEST, obj, latest?.id, dir);
  const today = `mignola-shelf-${new Date().toISOString().slice(0, 10)}.json`;
  const daily = files.find((f) => f.name === today);
  await put(today, obj, daily?.id, dir);
  const old = files.filter((f) => /^mignola-shelf-\d{4}-\d\d-\d\d\.json$/.test(f.name) && f.name !== today)
    .sort((a, b) => b.name.localeCompare(a.name)).slice(KEEP_DAILY - 1);
  for (const f of old) await api(`https://www.googleapis.com/drive/v3/files/${f.id}`, { method: 'DELETE' }).catch(() => {});
  return t;
}

/** Download the latest backup, or null if there is none. */
export async function download(interactive = true) {
  await getToken(interactive);
  const dir = await folder();
  const f = (await list(`'${dir}' in parents and name='${LATEST}' and trashed=false`))[0];
  if (!f) return null;
  const r = await api(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`);
  return { data: await r.json(), modifiedTime: f.modifiedTime };
}
