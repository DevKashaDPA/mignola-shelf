// Backup to the user's own Google Drive, in the hidden app-data folder.
// Only this app can see that folder; it does not show in the user's Drive file list,
// and the app cannot see any of the user's other files (scope drive.appdata).
import { GOOGLE_CLIENT_ID } from './config.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const FILE = 'mignola-shelf-backup.json';
let gisP, tokenClient, token = null, tokenExp = 0;

export const configured = () => !!GOOGLE_CLIENT_ID;

function loadGis() {
  if (!gisP) gisP = new Promise((res, rej) => {
    if (window.google?.accounts?.oauth2) return res();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = () => res(); s.onerror = () => rej(new Error('Could not reach Google sign-in. Are you online?'));
    document.head.appendChild(s);
  });
  return gisP;
}

/** Get an access token. interactive=false tries silently and fails if Google needs the user. */
export async function getToken(interactive) {
  if (token && Date.now() < tokenExp - 60000) return token;
  await loadGis();
  return new Promise((res, rej) => {
    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: SCOPE,
      callback: (r) => {
        if (r.error) return rej(new Error(r.error_description || r.error));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000; res(token);
      },
      error_callback: (e) => rej(new Error(e?.message || e?.type || 'Google sign-in was closed')),
    });
    tokenClient.requestAccessToken({ prompt: interactive ? 'consent' : '' });
  });
}
export function signOut() {
  if (token) try { window.google?.accounts?.oauth2?.revoke(token, () => {}); } catch {}
  token = null; tokenExp = 0;
}

async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) } });
  if (r.status === 401) { token = null; throw new Error('Google sign-in expired'); }
  if (!r.ok) throw new Error('Google Drive error ' + r.status);
  return r;
}
async function findFile() {
  const q = encodeURIComponent(`name='${FILE}'`);
  const r = await api(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,modifiedTime)`);
  return (await r.json()).files?.[0] || null;
}

/** Upload (create or replace) the backup. Returns the Drive modified time. */
export async function upload(obj, interactive = false) {
  await getToken(interactive);
  const existing = await findFile();
  const boundary = 'mshelf' + Date.now();
  const meta = existing ? {} : { name: FILE, parents: ['appDataFolder'] };
  const body = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(obj)}\r\n--${boundary}--`;
  const url = existing
    ? `https://www.googleapis.com/upload/drive/v3/files/${existing.id}?uploadType=multipart&fields=id,modifiedTime`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime';
  const r = await api(url, { method: existing ? 'PATCH' : 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
  return (await r.json()).modifiedTime;
}

/** Download the backup, or null if there is none. */
export async function download(interactive = true) {
  await getToken(interactive);
  const f = await findFile();
  if (!f) return null;
  const r = await api(`https://www.googleapis.com/drive/v3/files/${f.id}?alt=media`);
  return { data: await r.json(), modifiedTime: f.modifiedTime };
}
