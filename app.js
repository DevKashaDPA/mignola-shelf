import * as store from './store.js';
import { buildIndex, resolveBarcode, rankByText, status, isIssue, isTrade, numKey } from './catalog.js';
import { startLive, decodeFile } from './scanner.js';
import * as drive from './drive.js';

const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  idx: null,
  owned: {},            // itemId -> { copies, at, src }
  settings: { tradesCover: false, countVariants: false, batch: true, scope: 'started', homeSort: 'az' },
  learned: { codes: {}, bases: {} },
  custom: { series: [], items: [] }, // series and issues added by hand on the phone
  news: { at: null, ids: [] },        // items that arrived in the latest catalog update
  review: { approved: {}, hidden: {} }, // decisions on suggested related series
  pending: [],                        // suggested series waiting for a decision
  base: null,
  ro: null,             // reading order (reading_order.json)
  log: [],              // recent scans this session
  live: null,
  bk: { lastAt: null, driveAt: null, auto: false, dirty: false, needsSignIn: false }, // backup status
};

// ---------- persistence ----------
const save = {
  owned: () => { markDirty(); return store.set('owned', S.owned); },
  settings: () => store.set('settings', S.settings),
  learned: () => { markDirty(); return store.set('learned', S.learned); },
};

// ---------- backup: file download, Google Drive (automatic), 7-day reminder ----------
const DAY = 86400000;
const backupObj = () => ({ app: 'mignola-shelf', v: 2, at: new Date().toISOString(), owned: S.owned, learned: S.learned, settings: S.settings, custom: S.custom, review: S.review });
const saveBk = () => store.set('bk', S.bk);
let bkTimer;
function markDirty() {
  S.bk.dirty = true; saveBk();
  if (S.bk.auto && drive.configured()) { clearTimeout(bkTimer); bkTimer = setTimeout(() => autoBackup(false), 8000); }
}
async function autoBackup(interactive) {
  clearTimeout(bkTimer);
  // Never let an automatic run overwrite the Drive copy with an empty collection (e.g. after "Clear")
  if (!interactive && !Object.keys(S.owned).length) return false;
  try {
    await drive.upload(backupObj(), interactive);
    S.bk = { ...S.bk, lastAt: Date.now(), driveAt: Date.now(), dirty: false, needsSignIn: false };
    await saveBk();
    return true;
  } catch (e) {
    console.warn('backup failed', e);
    S.bk.needsSignIn = true; await saveBk();
    if (interactive) toast('Backup failed: ' + e.message);
    return false;
  } finally { if (location.hash === '' || location.hash === '#/' || location.hash.startsWith('#/settings')) rerender(); }
}
async function restoreFrom(b) {
  if (!b || !b.owned) throw new Error('Not a backup file');
  S.owned = b.owned; S.learned = { codes: {}, bases: {}, ...(b.learned || {}) };
  if (b.review) { S.review = { approved: {}, hidden: {}, ...b.review }; await store.set('review', S.review); }
  if (b.custom) { S.custom = { series: [], items: [], ...b.custom }; await store.set('custom', S.custom); }
  rebuild();
  await store.set('owned', S.owned); await store.set('learned', S.learned);
  S.bk.dirty = false; await saveBk();
}
async function backupNow() {
  if (S.bk.auto && drive.configured()) { if (await autoBackup(true)) toast('Backed up to Google Drive'); return; }
  download(`mignola-collection-${new Date().toISOString().slice(0, 10)}.json`, backupObj());
  S.bk = { ...S.bk, lastAt: Date.now(), dirty: false }; await saveBk(); rerender();
}
function backupBanner() {
  const n = Object.keys(S.owned).length;
  if (S.bk.auto && S.bk.needsSignIn) return `<div class="card"><div class="t" style="font-weight:700">Google Drive backup is paused</div><div class="muted small">Google needs you to sign in again.</div><div class="btns"><button class="btn primary small" data-bk="1">Sign in and back up</button></div></div>`;
  if (!n) return '';
  const age = S.bk.lastAt ? Math.floor((Date.now() - S.bk.lastAt) / DAY) : null;
  if (age !== null && age < 7) return '';
  return `<div class="card"><div class="t" style="font-weight:700">${age === null ? 'Your collection has never been backed up' : `Last backup ${age} days ago`}</div>
    <div class="muted small">${n} comics live only on this phone. ${drive.configured() ? 'Turn on Google Drive backup in Settings to make this automatic.' : ''}</div>
    <div class="btns"><button class="btn primary small" data-bk="1">Back up now</button></div></div>`;
}

// The reading order lives in its own file next to the catalog; the phone keeps the last copy for offline use
async function loadReadingOrder(bust = false) {
  try {
    const r = await fetch('reading_order.json' + (bust ? '?t=' + Date.now() : ''), { cache: bust ? 'reload' : 'default' });
    if (!r.ok) throw new Error('reading_order.json ' + r.status);
    const ro = await r.json();
    if (!Array.isArray(ro.steps)) throw new Error('not a reading order');
    S.ro = ro; await store.set('readingOrder', ro);
  } catch (e) { S.ro = S.ro || (await store.get('readingOrder', null)); }
}

async function loadBundledCatalog(bust) {
  const r = await fetch('catalog.json' + (bust ? '?t=' + Date.now() : ''), { cache: bust ? 'reload' : 'default' });
  if (!r.ok) throw new Error('No catalog.json found (' + r.status + ')');
  return r.json();
}
function setCatalog(cat) {
  if (!cat || !Array.isArray(cat.items)) throw new Error('This file is not a catalog (no "items" list).');
  S.base = cat;
  rebuild();
}
// Merge the catalog with the series and issues added by hand
function rebuild() {
  const cat = S.base || { version: 'none', series: [], items: [] };
  // Suggested series stay out of the collection until approved
  const blocked = new Set((cat.series || []).filter((x) => x.suggested && !S.review.approved[revKey(x)]).map((x) => x.id));
  S.pending = (cat.series || []).filter((x) => blocked.has(x.id) && !S.review.hidden[revKey(x)]);
  S.idx = buildIndex({ ...cat,
    series: [...(cat.series || []).filter((x) => !blocked.has(x.id)), ...S.custom.series],
    items: [...cat.items.filter((i) => !blocked.has(i.series_id)), ...S.custom.items] });
}
// Decisions on suggested series are keyed on the GCD series id, which survives renames
const revKey = (x) => (x.gcd_series_id != null ? String(x.gcd_series_id) : x.id);
const isCustom = (x) => String(x?.id || '').startsWith('custom-');
const slug = (t) => String(t).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'x';
async function saveCustom() { await store.set('custom', S.custom); rebuild(); markDirty(); }

// Remember what a catalog update added, so the app can show "New in the catalog"
async function noteNewItems(oldCat, newCat) {
  if (!oldCat || !oldCat.items?.length || String(oldCat.version).includes('sample')) return;
  const had = new Set(oldCat.items.map((i) => i.id));
  const fresh = newCat.items.filter((i) => !had.has(i.id)).map((i) => i.id);
  if (!fresh.length) return;
  S.news = { at: Date.now(), ids: fresh, version: newCat.version };
  await store.set('news', S.news);
}

async function init() {
  S.owned = await store.get('owned', {});
  S.settings = { ...S.settings, ...(await store.get('settings', {})) };
  S.learned = { codes: {}, bases: {}, ...(await store.get('learned', {})) };
  S.custom = { series: [], items: [], ...(await store.get('custom', {})) };
  S.covers = await store.getPrefix('cover:');
  S.news = await store.get('news', S.news);
  S.bk = { ...S.bk, ...(await store.get('bk', {})) };
  S.review = { approved: {}, hidden: {}, ...(await store.get('review', {})) };
  let cat = await store.get('catalog');
  // Pick up a newer bundled catalog automatically
  try {
    const bundled = await loadBundledCatalog(false);
    if (!cat || bundled.version !== cat.version || bundled.items?.length !== cat.items?.length || bundled.generated_at !== cat.generated_at) {
      await noteNewItems(cat, bundled);
      cat = bundled; await store.set('catalog', cat);
    }
  } catch (e) { if (!cat) console.warn(e); }
  if (cat) setCatalog(cat); else if (S.custom.series.length) rebuild();
  await loadReadingOrder();
  store.persist();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  window.addEventListener('hashchange', route);
  // Automatic backup: catch up on open, and flush when the app goes to the background
  if (S.bk.auto && S.bk.dirty && drive.configured()) setTimeout(() => autoBackup(false), 3000);
  document.addEventListener('visibilitychange', () => { if (document.hidden && S.bk.auto && S.bk.dirty && drive.configured()) autoBackup(false); });
  route();
}

// ---------- helpers ----------
const st = () => status(S.idx, S.owned, S.settings);
const series = (id) => S.idx.seriesById.get(id) || { id, title: id };
function label(it, withSeries = true) {
  const s = series(it.series_id);
  let t = withSeries ? s.title : '';
  if (it.number != null && it.number !== '') t += (t ? ' ' : '') + '#' + it.number;
  if (it.title && (!withSeries || (it.title !== s.title && !s.title.includes(it.title)))) t += (t ? ' · ' : '') + it.title;
  if (it.variant) t += ' (' + it.variant + ')';
  return t || it.id;
}
const fmtTag = (it) => isTrade(it) ? `<span class="tag">${esc((it.format || 'TPB').toUpperCase())}</span>` : (it.variant ? '<span class="tag">variant</span>' : '');
// Cover to show: the user's own photo first, then a catalog image from a host that allows display.
// GCD (comics.org) blocks other sites from showing its scans, so those URLs are not used here.
const coverSrc = (it) => S.covers?.[it.id] || it.cover_url_cv || (it.cover_url && !/comics\.org/.test(it.cover_url) ? it.cover_url : '');
const coverImg = (it, cls = 'cv') => coverSrc(it)
  ? `<img class="${cls}" loading="lazy" referrerpolicy="no-referrer" src="${esc(coverSrc(it))}" alt="">`
  : `<div class="ph">${esc(it.number ?? (isTrade(it) ? 'TP' : '?'))}</div>`;
// Shrink a photo to a small cover thumbnail and keep it on the phone
async function saveCoverPhoto(it, file) {
  const bmp = await createImageBitmap(file);
  const w = 300, h = Math.round(300 * 1.5);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const sc = Math.max(w / bmp.width, h / bmp.height);
  const dw = bmp.width * sc, dh = bmp.height * sc;
  c.getContext('2d').drawImage(bmp, (w - dw) / 2, (h - dh) / 2, dw, dh);
  const url = c.toDataURL('image/jpeg', 0.72);
  S.covers[it.id] = url;
  await store.set('cover:' + it.id, url);
}
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
function bar(a, b) { const p = pct(a, b); return `<div class="bar ${b && a >= b ? 'done' : ''}"><i style="width:${p}%"></i></div>`; }

let toastTimer;
function toast(msg, undo, actionLabel = 'Undo') {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>` + (undo ? `<button id="undoBtn">${esc(actionLabel)}</button>` : '');
  t.classList.remove('hidden');
  if (undo) $('#undoBtn').onclick = () => { undo(); t.classList.add('hidden'); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), undo ? 5000 : 2500);
}
function openSheet(html, onMount) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').classList.remove('hidden');
  onMount?.($('#sheetBody'));
}
function closeSheet() { $('#sheet').classList.add('hidden'); $('#sheetBody').innerHTML = ''; }
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });

function updateTop() {
  if (!S.idx) { $('#topStat').textContent = ''; return; }
  const { tot } = st();
  $('#topStat').textContent = `${tot.issuesOwned + tot.issuesVia} / ${tot.issues} issues`;
}

function setOwned(id, copies, src = 'manual') {
  const prev = S.owned[id] ? { ...S.owned[id] } : null;
  if (copies <= 0) delete S.owned[id];
  else S.owned[id] = { copies, at: prev?.at || Date.now(), src: prev?.src || src };
  save.owned();
  updateTop();
  return () => { if (prev) S.owned[id] = prev; else delete S.owned[id]; save.owned(); updateTop(); rerender(); };
}
function rerender() { if (!location.hash.startsWith('#/scan')) route(); }

// ---------- routing ----------
function route() {
  closeSheet(); $('#toast').classList.add('hidden'); // a sheet never outlives the screen it was opened on
  const h = location.hash || '#/';
  for (const a of document.querySelectorAll('.tabs a')) a.classList.toggle('on', h === a.getAttribute('href') || (a.dataset.tab === 'home' && (h.startsWith('#/series') || h.startsWith('#/step'))));
  if (!h.startsWith('#/scan') && S.live) { S.live.stop(); S.live = null; }
  updateTop();
  if (!S.idx && !h.startsWith('#/settings')) return renderNoCatalog();
  if (h.startsWith('#/series/')) return renderSeries(decodeURIComponent(h.slice(9)));
  if (h.startsWith('#/step/')) return renderStep(h.slice(7));
  if (h.startsWith('#/scan')) return renderScan();
  if (h.startsWith('#/missing')) return renderMissing();
  if (h.startsWith('#/settings')) return renderSettings();
  if (h.startsWith('#/new')) return renderNew();
  if (h.startsWith('#/suggested')) return renderSuggested();
  return renderHome();
}

function renderNoCatalog() {
  view.innerHTML = `<div class="empty"><h1>No catalog loaded yet</h1>
  <p>The app needs the Mignolaverse catalog file to know which issues exist.</p>
  <a class="btn primary" href="#/settings">Load catalog</a></div>`;
}

// ---------- home ----------
let homeFilter = 'all', homeQuery = ''; // homeQuery = exactly what was typed (spaces kept)
const homeSort = () => (S.ro && S.settings.homeSort === 'reading' ? 'reading' : 'az');
function renderHome() {
  const { perSeries, tot } = st();
  const hq = homeQuery.toLowerCase().replace(/\s+/g, ' ').trim();
  const lines = new Map();
  for (const [sid, s] of perSeries) {
    if (!s.issues && !s.trades) continue;
    const ser = series(sid);
    const got = s.issuesOwned + s.issuesVia + s.tradesOwned;
    const state = s.issues ? (s.issuesOwned + s.issuesVia >= s.issues ? 'complete' : got ? 'progress' : 'none') : (s.tradesOwned ? 'progress' : 'none');
    if (homeFilter !== 'all' && homeFilter !== state) continue;
    if (hq && !ser.title.toLowerCase().includes(hq)) continue;
    const line = ser.line || 'Other';
    if (!lines.has(line)) lines.set(line, []);
    lines.get(line).push({ ser, s });
  }
  const sortedLines = [...lines.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [, l] of sortedLines) l.sort((a, b) => (a.ser.start_year || 9999) - (b.ser.start_year || 9999) || a.ser.title.localeCompare(b.ser.title));
  const iss = tot.issuesOwned + tot.issuesVia;
  view.innerHTML = `
  <div class="stats">
    <div class="card"><div class="big">${pct(iss, tot.issues)}%</div><div class="muted small">${iss} of ${tot.issues} single issues${tot.issuesVia ? ` (${tot.issuesVia} via trades)` : ''}</div>${bar(iss, tot.issues)}</div>
    <div class="card"><div class="big">${tot.tradesOwned}</div><div class="muted small">of ${tot.trades} collected editions</div>${bar(tot.tradesOwned, tot.trades)}</div>
  </div>
  ${backupBanner()}${newsBanner()}
  ${S.ro ? `<div class="seg" role="group" aria-label="Order">${[['az', 'A to Z'], ['reading', 'Reading order']]
    .map(([k, t]) => `<button class="${homeSort() === k ? 'on' : ''}" data-sort="${k}" aria-pressed="${homeSort() === k}">${t}</button>`).join('')}</div>` : ''}
  <input type="search" id="q" placeholder="${homeSort() === 'reading' ? 'Find a book or series' : 'Find a series'}" value="${esc(homeQuery)}" style="margin-top:8px">
  <div class="chips">${[['all', 'All'], ['progress', 'In progress'], ['complete', 'Complete'], ['none', 'Not started']]
    .map(([k, t]) => `<button class="chip ${homeFilter === k ? 'on' : ''}" data-f="${k}">${t}</button>`).join('')}</div>
  ${homeSort() === 'reading' ? readingList(hq) : sortedLines.map(([line, list]) => `<h2>${esc(line)}</h2>` + list.map(({ ser, s }) => {
    const a = s.issuesOwned + s.issuesVia;
    return `<a class="series" href="#/series/${encodeURIComponent(ser.id)}">
      <div class="row"><div class="grow t">${esc(ser.title)}</div>
      <div class="n">${s.issues ? `${a}/${s.issues}` : ''}${s.trades ? ` · ${s.tradesOwned}/${s.trades} TP` : ''}</div></div>
      ${s.issues ? bar(a, s.issues) : ''}</a>`;
  }).join('')).join('') || '<div class="empty">Nothing matches.</div>'}`;
  view.querySelectorAll('[data-sort]').forEach((b) => (b.onclick = () => { S.settings.homeSort = b.dataset.sort; save.settings(); renderHome(); }));
  const q = $('#q');
  q.oninput = () => { homeQuery = q.value; renderHome(); const n = $('#q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
  view.querySelectorAll('.chip').forEach((c) => (c.onclick = () => { homeFilter = c.dataset.f; renderHome(); }));
  view.querySelectorAll('[data-bk]').forEach((b) => (b.onclick = backupNow));
}

// ---------- catalog updates: new items and suggested series ----------
function newsBanner() {
  const nNew = (S.news.ids || []).filter((id) => S.idx.itemsById.has(id)).length;
  const nSug = S.pending.length;
  let h = '';
  if (nNew) h += `<a class="series" href="#/new"><div class="row"><div class="grow t">🆕 ${nNew} new in the catalog</div><div class="n">${S.news.at ? new Date(S.news.at).toLocaleDateString() : ''}</div></div><div class="muted small">Tap to see them and mark the ones you have.</div></a>`;
  if (nSug) h += `<a class="series" href="#/suggested"><div class="row"><div class="grow t">❓ ${nSug} possible related title${nSug > 1 ? 's' : ''} to review</div></div><div class="muted small">Decide whether they belong in your collection.</div></a>`;
  return h;
}
function renderNew() {
  const items = (S.news.ids || []).map((id) => S.idx.itemsById.get(id)).filter(Boolean);
  view.innerHTML = `<a href="#/" class="muted small">‹ Collection</a><h1>New in the catalog</h1>
    <div class="muted small">${items.length} added in the update of ${S.news.at ? new Date(S.news.at).toLocaleDateString() : '—'}.</div>
    <div class="list">${items.map((m) => `<div class="it" data-id="${esc(m.id)}">${coverSrc(m) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(coverSrc(m))}" alt="">` : ''}<div class="grow">${esc(label(m))} ${fmtTag(m)}<div class="muted small">${esc(m.release_date || '')}${S.owned[m.id] ? ' · owned' : ''}</div></div></div>`).join('')}</div>
    <div class="btns"><button class="btn" id="clearNew">Done, hide this list</button></div>`;
  view.querySelectorAll('.list .it').forEach((r) => (r.onclick = () => itemSheet(S.idx.itemsById.get(r.dataset.id))));
  $('#clearNew').onclick = async () => { S.news = { at: null, ids: [] }; await store.set('news', S.news); location.hash = '#/'; };
}
function renderSuggested() {
  const cat = S.base;
  view.innerHTML = `<a href="#/" class="muted small">‹ Collection</a><h1>Possible related titles</h1>
    <div class="muted small">The monthly update found these. Add the ones you count as part of the Mignolaverse.</div>
    ${S.pending.map((x) => {
      const n = cat.items.filter((i) => i.series_id === x.id).length;
      return `<div class="card"><div class="t" style="font-weight:650">${esc(x.title)}</div>
        <div class="muted small">${esc([x.start_year, n + ' item' + (n === 1 ? '' : 's'), x.suggested_reason].filter(Boolean).join(' · '))}</div>
        <div class="btns"><button class="btn primary small" data-ok="${esc(revKey(x))}">Add to my collection</button><button class="btn small" data-no="${esc(revKey(x))}">Not for me</button></div></div>`;
    }).join('') || '<div class="empty">Nothing to review.</div>'}`;
  const done = async () => { await store.set('review', S.review); markDirty(); rebuild(); renderSuggested(); updateTop(); };
  view.querySelectorAll('[data-ok]').forEach((b) => (b.onclick = () => { S.review.approved[b.dataset.ok] = Date.now(); done(); }));
  view.querySelectorAll('[data-no]').forEach((b) => (b.onclick = () => { S.review.hidden[b.dataset.no] = Date.now(); done(); }));
}

// ---------- series ----------
function renderSeries(sid) {
  const ser = series(sid);
  const { perSeries, hasIssue, viaTrade } = st();
  const s = perSeries.get(sid) || { issues: 0, issuesOwned: 0, issuesVia: 0, trades: 0, tradesOwned: 0 };
  const list = S.idx.itemsBySeries.get(sid) || [];
  const tile = (it) => issueTile(it, hasIssue, viaTrade, false);
  const issues = list.filter(isIssue), trades = list.filter(isTrade), other = list.filter((i) => !isIssue(i) && !isTrade(i));
  view.innerHTML = `
  <a href="#/" class="muted small">‹ All series</a>
  <h1>${esc(ser.title)}</h1>
  <div class="muted small">${s.issuesOwned + s.issuesVia} of ${s.issues} issues${s.trades ? ` · ${s.tradesOwned} of ${s.trades} trades` : ''}. Tap a cover to mark it.</div>
  ${bar(s.issuesOwned + s.issuesVia, s.issues)}
  ${issues.length ? `<h2>Issues</h2><div class="grid">${issues.map(tile).join('')}</div>` : ''}
  ${trades.length ? `<h2>Collected editions</h2><div class="grid">${trades.map(tile).join('')}</div>` : ''}
  ${other.length ? `<h2>Other</h2><div class="grid">${other.map(tile).join('')}</div>` : ''}
  <div class="btns" style="margin-top:16px"><button class="btn" id="addIss">+ Add an issue to this series</button>
  ${isCustom(ser) ? '<button class="btn" id="delSer">Delete this series</button>' : ''}</div>
  ${isCustom(ser) ? '<div class="muted small">You added this series by hand.</div>' : ''}`;
  view.querySelectorAll('.issue').forEach((b) => (b.onclick = () => itemSheet(S.idx.itemsById.get(b.dataset.id))));
  $('#addIss').onclick = () => addItemSheet({ seriesId: sid, onDone: (it) => { setOwned(it.id, 1, 'manual'); renderSeries(sid); } });
  $('#delSer')?.addEventListener('click', async () => {
    if (!confirm(`Delete “${ser.title}” and its hand-added issues?`)) return;
    const ids = new Set(S.custom.items.filter((i) => i.series_id === sid).map((i) => i.id));
    S.custom.items = S.custom.items.filter((i) => !ids.has(i.id));
    S.custom.series = S.custom.series.filter((x) => x.id !== sid);
    for (const id of ids) delete S.owned[id];
    await save.owned(); await saveCustom(); location.hash = '#/';
  });
}

// One cover in a grid; withSeries adds the series name (for screens that mix series)
function issueTile(it, hasIssue, viaTrade, withSeries) {
  const own = isIssue(it) ? hasIssue(it) : !!S.owned[it.id];
  const via = !own && isIssue(it) && viaTrade(it.id);
  const n = S.owned[it.id]?.copies;
  return `<button class="issue ${own ? 'own' : via ? 'via' : ''}" data-id="${esc(it.id)}">
    ${coverImg(it)}${own ? `<span class="badge">${n > 1 ? '×' + n : '✓'}</span>` : via ? '<span class="badge via">TP</span>' : ''}
    <div class="lb">${esc(label(it, withSeries))} ${fmtTag(it)}</div></button>`;
}

// ---------- reading order ----------
// Steps from reading_order.json, resolved against the catalog on this phone. Variant covers follow
// their main issue; anything the order doesn't place yet (new catalog items, issues added by hand)
// is collected in a last step, "Not in the reading order".
function readingSteps() {
  const idx = S.idx;
  const variants = new Map();
  for (const it of idx.itemsById.values()) if (it.variant_of) { if (!variants.has(it.variant_of)) variants.set(it.variant_of, []); variants.get(it.variant_of).push(it); }
  const seen = new Set();
  const take = (id) => { const it = idx.itemsById.get(id); if (!it || seen.has(id)) return []; seen.add(id); const out = [it]; for (const v of variants.get(id) || []) if (!seen.has(v.id)) { seen.add(v.id); out.push(v); } return out; };
  const steps = S.ro.steps.map((x) => ({ ...x, key: String(x.n), trades: x.collections.flatMap(take), issues: x.items.flatMap(take) }));
  const rest = [...idx.itemsById.values()].filter((it) => !seen.has(it.id) && !(it.variant_of && seen.has(it.variant_of)) && (isIssue(it) || isTrade(it)));
  if (rest.length) {
    rest.sort((a, b) => series(a.series_id).title.localeCompare(series(b.series_id).title) || numKey(a.number) - numKey(b.number));
    steps.push({ key: 'rest', n: null, era: 'Not in the reading order', title: 'Art books, new and hand-added titles', note: 'Art books, new catalog issues and issues you added by hand. New issues get a place when the reading order is next updated.',
      trades: rest.filter(isTrade), issues: rest.filter(isIssue), collections: [], items: [] });
  }
  return steps;
}
function stepCount(step, hasIssue, viaTrade) {
  const c = { issues: 0, got: 0, trades: step.trades.length, tradesOwned: step.trades.filter((t) => S.owned[t.id]).length };
  for (const it of step.issues) {
    if (it.variant && !S.settings.countVariants) continue;
    c.issues++;
    if (hasIssue(it) || viaTrade(it.id)) c.got++;
  }
  c.state = c.issues ? (c.got >= c.issues ? 'complete' : c.got || c.tradesOwned ? 'progress' : 'none') : (c.tradesOwned ? (c.tradesOwned >= c.trades ? 'complete' : 'progress') : 'none');
  return c;
}
function readingList(hq) {
  const { hasIssue, viaTrade } = st();
  let era = null, html = '';
  for (const step of readingSteps()) {
    const c = stepCount(step, hasIssue, viaTrade);
    if (homeFilter !== 'all' && homeFilter !== c.state) continue;
    if (hq && !step.title.toLowerCase().includes(hq) && ![...step.issues, ...step.trades].some((it) => series(it.series_id).title.toLowerCase().includes(hq))) continue;
    if (step.era !== era) { era = step.era; html += `<h2>${esc(era)}</h2>`; }
    const counts = [c.issues ? `${c.got}/${c.issues}` : '', c.trades ? `${c.tradesOwned}/${c.trades} TP` : ''].filter(Boolean).join(' · ');
    html += `<a class="series step" href="#/step/${step.key}">
      <div class="row">${step.n ? `<span class="sn">${step.n}</span>` : ''}<div class="grow t">${esc(step.title)}</div><div class="n">${counts || (step.missing ? 'not in catalog' : '')}</div></div>
      ${c.issues ? bar(c.got, c.issues) : ''}</a>`;
  }
  return html || '<div class="empty">Nothing matches.</div>';
}
function renderStep(key) {
  if (!S.ro) { location.hash = '#/'; return; }
  const steps = readingSteps();
  const i = steps.findIndex((x) => x.key === key);
  if (i < 0) { location.hash = '#/'; return; }
  const step = steps[i], prev = steps[i - 1], next = steps[i + 1];
  const { hasIssue, viaTrade } = st();
  const c = stepCount(step, hasIssue, viaTrade);
  const tile = (it) => issueTile(it, hasIssue, viaTrade, true);
  const nav = `<div class="btns stepnav">${prev ? `<a class="btn small" href="#/step/${prev.key}">‹ ${esc(prev.title)}</a>` : ''}${next ? `<a class="btn small" href="#/step/${next.key}">${esc(next.title)} ›</a>` : ''}</div>`;
  view.innerHTML = `
  <a href="#/" class="muted small">‹ Reading order</a>
  <div class="muted small" style="margin-top:6px">${step.n ? `Step ${step.n} of ${S.ro.steps.length} · ` : ''}${esc(step.era)}</div>
  <h1>${esc(step.title)}</h1>
  ${c.issues ? `<div class="muted small">${c.got} of ${c.issues} issues${c.trades ? ` · ${c.tradesOwned} of ${c.trades} collected editions` : ''}. Tap a cover to mark it.</div>${bar(c.got, c.issues)}` : ''}
  ${step.note ? `<div class="card small">${esc(step.note)}</div>` : ''}
  ${step.missing ? '<div class="card small">These issues are not in the catalog yet. You can add them by hand in Settings.</div>' : ''}
  ${step.trades.length ? `<h2>${step.issues.length ? 'Collected editions' : 'Collected edition'}</h2><div class="grid">${step.trades.map(tile).join('')}</div>` : ''}
  ${step.issues.length ? `<h2>Issues, in reading order</h2><div class="grid">${step.issues.map(tile).join('')}</div>` : ''}
  ${!step.issues.length && !step.trades.length ? '<div class="empty">No single issues for this book.</div>' : ''}
  ${nav}`;
  view.querySelectorAll('.issue').forEach((b) => (b.onclick = () => itemSheet(S.idx.itemsById.get(b.dataset.id))));
  window.scrollTo(0, 0);
}

function itemSheet(it, extraTop = '') {
  const o = S.owned[it.id];
  const collects = (it.collects || []).map((id) => S.idx.itemsById.get(id)).filter(Boolean);
  const inTrades = (S.idx.collectedBy.get(it.id) || []).map((id) => S.idx.itemsById.get(id)).filter(Boolean);
  openSheet(`${extraTop}
    ${coverSrc(it) ? `<img class="cover" referrerpolicy="no-referrer" src="${esc(coverSrc(it))}" alt="">` : ''}
    <h1>${esc(label(it))} ${fmtTag(it)}</h1>
    <div class="muted small">${esc([it.release_date, it.format, it.upc && 'UPC ' + it.upc, it.isbn && 'ISBN ' + it.isbn].filter(Boolean).join(' · '))}</div>
    <div class="btns" style="clear:both;padding-top:8px">
      ${o ? `<button class="btn" id="minus">−</button><span class="btn" style="cursor:default">${o.copies} ${o.copies > 1 ? 'copies' : 'copy'}</span><button class="btn" id="plus">+</button><button class="btn" id="rm">Remove</button>`
          : `<button class="btn primary" id="add">I have this</button>`}
      <label class="btn">📷 ${S.covers[it.id] ? 'New cover photo' : 'Add my cover photo'}<input type="file" accept="image/*" capture="environment" id="covPh" hidden></label>
      ${it.source_url ? `<a class="btn" href="${esc(it.source_url)}" target="_blank" rel="noopener">${/darkhorse/.test(it.source_url) ? 'Dark Horse page' : 'Details page'}</a>` : ''}
    </div>
    ${collects.length ? `<h2>Collects</h2><div class="list">${collects.map((c) => `<div class="it">${esc(label(c))} ${S.owned[c.id] ? '✓' : ''}</div>`).join('')}</div>` : ''}
    ${inTrades.length ? `<h2>Collected in</h2><div class="list">${inTrades.map((c) => `<div class="it">${esc(label(c))} ${S.owned[c.id] ? '✓' : ''}</div>`).join('')}</div>` : ''}
    <div class="btns"><button class="btn" id="close">Close</button>${isCustom(it) ? '<button class="btn" id="delIt">Delete this entry</button>' : ''}</div>
    ${isCustom(it) ? '<div class="muted small">Added by you.</div>' : ''}`,
  (el) => {
    const re = () => { itemSheet(it, extraTop); rerender(); };
    $('#delIt', el)?.addEventListener('click', async () => {
      S.custom.items = S.custom.items.filter((i) => i.id !== it.id); delete S.owned[it.id];
      await save.owned(); await saveCustom(); closeSheet(); rerender();
    });
    $('#close', el).onclick = closeSheet;
    $('#covPh', el)?.addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; await saveCoverPhoto(it, f); re(); toast('Cover saved'); });
    $('#add', el)?.addEventListener('click', () => { setOwned(it.id, 1, 'manual'); re(); });
    $('#plus', el)?.addEventListener('click', () => { setOwned(it.id, o.copies + 1); re(); });
    $('#minus', el)?.addEventListener('click', () => { setOwned(it.id, o.copies - 1); re(); });
    $('#rm', el)?.addEventListener('click', () => { setOwned(it.id, 0); re(); });
  });
}

// ---------- picker (search / OCR results / unknown barcode) ----------
function pickerSheet({ title, note = '', seriesId = null, issueNo = null, text = '', candidates = null, photoUrl = '', onPick, onAddNew = null }) {
  openSheet(`
    ${photoUrl ? `<img class="cover" src="${photoUrl}" alt="">` : ''}
    <h1>${esc(title)}</h1><div class="muted small">${note}</div>
    <div style="clear:both"></div>
    <input type="search" id="pq" placeholder="Type series and number, e.g. hellboy in hell 3" value="${esc(text)}" style="margin:8px 0">
    <div class="list" id="pres"></div>
    <div class="btns"><button class="btn" id="pnew">Not listed? Add it</button><button class="btn" id="pclose">Cancel</button></div>`,
  (el) => {
    const res = $('#pres', el), q = $('#pq', el);
    $('#pnew', el).onclick = () => addItemSheet({ seriesId, number: issueNo, ...(onAddNew || {}), onDone: (it) => onPick(it) });
    const show = (arr) => {
      res.innerHTML = arr.length ? arr.map((it) => `<div class="it" data-id="${esc(it.id)}">${coverSrc(it) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(coverSrc(it))}" alt="">` : ''}
        <div class="grow">${esc(label(it))} ${fmtTag(it)}<div class="muted small">${esc(it.release_date || '')}${S.owned[it.id] ? ' · owned' : ''}</div></div>
        <button class="btn small primary">This one</button></div>`).join('') : '<div class="empty">No matches. Try other words.</div>';
      res.querySelectorAll('.it').forEach((r) => (r.onclick = () => onPick(S.idx.itemsById.get(r.dataset.id))));
    };
    const initial = () => {
      if (candidates) return candidates;
      if (seriesId) {
        const all = (S.idx.itemsBySeries.get(seriesId) || []);
        if (issueNo != null) { const hit = all.filter((i) => numKey(i.number) === issueNo); return [...hit, ...all.filter((i) => !hit.includes(i))]; }
        return all;
      }
      return text ? rankByText(S.idx, text, 20).map((r) => r.item) : [];
    };
    show(initial());
    // When the barcode told us the issue number, float that number to the top
    const boost = (arr) => issueNo == null ? arr : [...arr.filter((i) => isIssue(i) && numKey(i.number) === issueNo), ...arr.filter((i) => !(isIssue(i) && numKey(i.number) === issueNo))];
    let deb;
    q.oninput = () => { clearTimeout(deb); deb = setTimeout(() => show(q.value.trim() ? boost(rankByText(S.idx, q.value, 30).map((r) => r.item)) : initial()), 150); };
    $('#pclose', el).onclick = closeSheet;
  });
}

// ---------- adding series and issues by hand ----------
function addItemSheet({ seriesId = null, number = null, upc = '', isbn = '', onDone }) {
  const all = [...S.idx.seriesById.values()].sort((a, b) => a.title.localeCompare(b.title));
  openSheet(`
    <h1>Add a comic</h1>
    <div class="muted small">For titles you count as part of the collection that the catalog doesn't list, like The Foundry or The Amazing Screw-On Head.</div>
    <h2>Series</h2>
    <select id="aSer"><option value="__new">➕ New series…</option>${all.map((x) => `<option value="${esc(x.id)}" ${x.id === seriesId ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}</select>
    <div id="newSer" style="margin-top:8px">
      <input type="text" id="aTitle" placeholder="Series title, e.g. The Foundry">
      <input type="text" id="aLine" placeholder="Group (default: Related)" style="margin-top:8px">
      <input type="text" id="aCount" inputmode="numeric" placeholder="How many issues does it have? (optional, e.g. 4)" style="margin-top:8px">
    </div>
    <h2>This comic</h2>
    <div class="row"><select id="aFmt" style="width:44%"><option value="single">Single issue</option><option value="oneshot">One-shot</option><option value="tpb">Trade paperback</option><option value="hc">Hardcover</option></select>
    <input type="text" id="aNum" placeholder="Issue #" value="${esc(number ?? '')}" style="width:28%"></div>
    <input type="text" id="aItTitle" placeholder="Title or story (optional)" style="margin-top:8px">
    <input type="text" id="aCode" placeholder="Barcode (optional)" value="${esc(upc || isbn)}" style="margin-top:8px">
    <div class="sw"><span>I own this one</span><input type="checkbox" id="aOwn" checked></div>
    <div class="btns"><button class="btn primary" id="aSave">Add</button><button class="btn" id="aCancel">Cancel</button></div>`,
  (el) => {
    const serSel = $('#aSer', el), newBox = $('#newSer', el);
    if (!seriesId) serSel.value = '__new';
    const sync = () => newBox.classList.toggle('hidden', serSel.value !== '__new');
    serSel.onchange = sync; sync();
    $('#aCancel', el).onclick = closeSheet;
    $('#aSave', el).onclick = async () => {
      let sid = serSel.value;
      const fmt = $('#aFmt', el).value;
      const num = $('#aNum', el).value.trim();
      const stamp = Date.now().toString(36);
      if (sid === '__new') {
        const title = $('#aTitle', el).value.trim();
        if (!title) { toast('Give the series a title'); return; }
        sid = `custom-${slug(title)}-${stamp}`;
        S.custom.series.push({ id: sid, title, line: $('#aLine', el).value.trim() || 'Related', custom: true });
        const count = parseInt($('#aCount', el).value, 10);
        if (count > 0 && count <= 200) for (let n = 1; n <= count; n++) {
          if (String(n) === num && fmt !== 'tpb' && fmt !== 'hc') continue;
          S.custom.items.push({ id: `${sid}-${n}`, series_id: sid, format: 'single', number: String(n), custom: true });
        }
      }
      const code = $('#aCode', el).value.replace(/\D/g, '');
      const isBook = /^97[89]\d{10}$/.test(code);
      const it = { id: `custom-${slug(sid.replace(/^custom-/, ''))}-${slug(num || fmt)}-${stamp}`, series_id: sid, format: fmt,
        number: num || null, title: $('#aItTitle', el).value.trim() || null, upc: !isBook && code.length >= 12 ? code : null, isbn: isBook ? code : null, custom: true };
      if (num && serSel.value === '__new' && (fmt === 'single' || fmt === 'oneshot')) it.id = `${sid}-${slug(num)}`;
      S.custom.items = S.custom.items.filter((x) => x.id !== it.id);
      S.custom.items.push(it);
      await saveCustom();
      if (code) learn({ code, main: isBook ? code : code.slice(0, 12), isBook }, it);
      const added = S.idx.itemsById.get(it.id);
      const own = $('#aOwn', el).checked;
      closeSheet();
      if (!own) { toast(`Added ${label(added)} to the list`); rerender(); return; }
      if (onDone) onDone(added); else { setOwned(added.id, 1, 'manual'); toast(`Added ${label(added)}`); rerender(); }
    };
  });
}

// ---------- scanning ----------
function logScan(entry) { S.log.unshift(entry); S.log = S.log.slice(0, 30); renderLog(); }
function renderLog() {
  const el = $('#log'); if (!el) return;
  el.innerHTML = S.log.length ? S.log.map((e, i) => `<div class="it" data-i="${i}">${esc(e.text)}</div>`).join('') : '<div class="muted small">Scanned comics show up here.</div>';
  el.querySelectorAll('.it').forEach((r) => (r.onclick = () => { const e = S.log[+r.dataset.i]; if (e.item) itemSheet(e.item); }));
}
function beep(ok = true) {
  try { navigator.vibrate?.(ok ? 60 : [40, 60, 40]); } catch {}
}

function learn(r, it) {
  if (!r || !r.code) return;
  S.learned.codes[r.code] = it.id;
  if (!r.isBook && r.main && r.main.length === 12) S.learned.bases[r.main] = it.series_id;
  save.learned();
}

function handleItemFound(it, how, r) {
  if (S.lastPhoto && Date.now() - S.lastPhoto.at < 180000) {
    const f = S.lastPhoto.file; S.lastPhoto = null;
    if (!S.covers[it.id]) saveCoverPhoto(it, f).then(rerender).catch(() => {});
  }
  const o = S.owned[it.id];
  if (o) {
    beep(false);
    if (S.settings.batch) toast(`Already have ${label(it)} (${o.copies})`, () => { setOwned(it.id, o.copies + 1); logScan({ text: `+1 copy: ${label(it)}`, item: it }); }, 'Add copy');
    else itemSheet(it, `<div class="card small">Already in your collection. Add another copy with +.</div>`);
    logScan({ text: `Already owned: ${label(it)}`, item: it });
    return;
  }
  if (S.settings.batch) {
    const undo = setOwned(it.id, 1, how);
    beep(true);
    toast(`Added ${label(it)}`, () => { undo(); logScan({ text: `Undone: ${label(it)}` }); });
    logScan({ text: `✓ ${label(it)}${how === 'series+addon' && r?.alternatives?.length > 1 ? ' (tap to check cover)' : ''}`, item: it });
  } else {
    itemSheet(it, `<div class="card small">Found by ${esc(how)}.</div>`);
  }
}

function onBarcode(code) {
  const r = resolveBarcode(S.idx, code.main, code.addon, S.learned);
  if (r.kind === 'item') return handleItemFound(r.item, r.how, r);
  beep(false);
  const raw = r.addon ? `${r.main} ${r.addon}` : r.main;
  const pick = (it) => { learn(r, it); closeSheet(); handleItemFound(it, 'learned', r); };
  if (r.kind === 'multi') {
    return pickerSheet({ title: 'Which one is it?', note: `This barcode belongs to ${r.candidates.length} catalog entries (different printings or covers). Your choice is remembered.`, candidates: r.candidates, onPick: pick });
  }
  if (r.kind === 'series') {
    return pickerSheet({
      title: series(r.seriesId).title,
      note: r.issueNo != null ? `Barcode says issue #${r.issueNo}, which is not in the catalog for this series yet. Pick the right one.` : `Barcode ${esc(raw)} has no issue add-on. Pick the issue.`,
      seriesId: r.seriesId, issueNo: r.issueNo, onPick: pick, onAddNew: { upc: r.code },
    });
  }
  pickerSheet({
    title: 'Barcode not in the catalog',
    note: `Code ${esc(raw)}${r.issueNo != null ? ` (issue #${r.issueNo})` : ''}. Search for it once and the app remembers this barcode${r.isBook ? '' : ' and its series'}.`,
    issueNo: r.issueNo, onPick: pick, onAddNew: { upc: r.isBook ? '' : r.code, isbn: r.isBook ? r.code : '' },
  });
}

let tesseractP;
function loadTesseract() {
  if (!tesseractP) tesseractP = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/tess/tesseract.min.js';
    s.onload = () => res(window.Tesseract); s.onerror = () => rej(new Error('Could not load the text reader.'));
    document.head.appendChild(s);
  });
  return tesseractP;
}

async function onPhoto(file) {
  S.lastPhoto = { file, at: Date.now() }; // becomes the cover of whichever comic this photo is matched to
  const url = URL.createObjectURL(file);
  openSheet(`<img class="cover" src="${url}" alt=""><h1>Reading the cover…</h1><div class="muted small" id="ocrp">Looking for a barcode first.</div><div style="clear:both"></div>`);
  try {
    const code = await decodeFile(file);
    if (code) { closeSheet(); return onBarcode(code); }
    $('#ocrp').textContent = 'No barcode found. Reading the cover text…';
    const T = await loadTesseract();
    const base = new URL('vendor/tess/', location.href).href;
    const { data } = await T.recognize(file, 'eng', { workerPath: base + 'worker.min.js', corePath: base + 'core', langPath: base + 'lang', logger: (m) => { const p = $('#ocrp'); if (p && m.progress) p.textContent = `${m.status} ${Math.round(m.progress * 100)}%`; } });
    const text = (data.text || '').replace(/\s+/g, ' ').trim();
    const ranked = rankByText(S.idx, text, 12).map((r) => r.item);
    pickerSheet({
      title: ranked.length ? 'Is it one of these?' : 'Could not read the cover',
      note: text ? `Read: “${esc(text.slice(0, 140))}”` : 'Try the search box.',
      candidates: ranked, photoUrl: url, onPick: (it) => { closeSheet(); handleItemFound(it, 'photo'); },
    });
  } catch (e) {
    pickerSheet({ title: 'Find it by name', note: esc(e.message), photoUrl: url, onPick: (it) => { closeSheet(); handleItemFound(it, 'manual'); } });
  }
}

function renderScan() {
  const secure = window.isSecureContext && navigator.mediaDevices?.getUserMedia;
  view.innerHTML = `
    ${secure ? `<div class="camWrap"><video id="vid" muted playsinline></video><div class="aim"></div><div class="hint">Point at the barcode on the cover</div></div>` :
      `<div class="card">The live camera needs the app to be opened from its https address. You can still take a photo below.</div>`}
    <div class="btns">
      <label class="btn">📷 Photo of cover<input type="file" accept="image/*" capture="environment" id="photo" hidden></label>
      <button class="btn" id="search">Search by name</button>
      <button class="btn hidden" id="torch">Light</button>
    </div>
    <div class="sw"><span>Quick mode: add each scan straight away (with Undo)</span><input type="checkbox" id="batch" ${S.settings.batch ? 'checked' : ''}></div>
    <h2>This session</h2><div class="log" id="log"></div>`;
  renderLog();
  $('#photo').onchange = (e) => { const f = e.target.files[0]; if (f) onPhoto(f); e.target.value = ''; };
  $('#search').onclick = () => pickerSheet({ title: 'Find a comic', onPick: (it) => { closeSheet(); handleItemFound(it, 'manual'); } });
  $('#batch').onchange = (e) => { S.settings.batch = e.target.checked; save.settings(); };
  if (secure) {
    if (S.live) S.live.stop();
    S.live = startLive($('#vid'), (code) => { if ($('#sheet').classList.contains('hidden')) { S.lastPhoto = null; onBarcode(code); } },
      (err) => { $('.camWrap').outerHTML = `<div class="card">Camera unavailable: ${esc(err.message || err.name)}. Allow camera access for this site, or use “Photo of cover”.</div>`; });
    let on = false;
    setTimeout(() => { const t = $('#torch'); if (t && S.live?.hasTorch()) { t.classList.remove('hidden'); t.onclick = () => { on = !on; S.live.torch(on); }; } }, 1500);
  }
}

// ---------- missing ----------
function renderMissing() {
  const { perSeries } = st();
  const scope = S.settings.scope;
  const groups = [];
  for (const [sid, s] of perSeries) {
    if (!s.missing.length) continue;
    if (scope === 'started' && !(s.issuesOwned + s.issuesVia + s.tradesOwned)) continue;
    groups.push({ ser: series(sid), s });
  }
  groups.sort((a, b) => (a.ser.line || '').localeCompare(b.ser.line || '') || (a.ser.start_year || 0) - (b.ser.start_year || 0) || a.ser.title.localeCompare(b.ser.title));
  const total = groups.reduce((n, g) => n + g.s.missing.length, 0);
  const asText = () => groups.map((g) => `${g.ser.title}: ` + g.s.missing.map((m) => '#' + (m.number ?? '?') + (m.title && m.title !== g.ser.title ? ' ' + m.title : '')).join(', ')).join('\n');
  view.innerHTML = `
    <h1>Missing issues</h1>
    <div class="chips">
      <button class="chip ${scope === 'started' ? 'on' : ''}" data-s="started">Series I collect</button>
      <button class="chip ${scope === 'all' ? 'on' : ''}" data-s="all">Everything</button>
    </div>
    <div class="row"><div class="grow muted small">${total} issues missing in ${groups.length} series</div>
      <button class="btn small" id="share">Share list</button></div>
    ${groups.map((g) => `<h2><a href="#/series/${encodeURIComponent(g.ser.id)}" style="text-decoration:none">${esc(g.ser.title)}</a></h2>
      <div class="list">${g.s.missing.map((m) => `<div class="it" data-id="${esc(m.id)}">${coverSrc(m) ? `<img loading="lazy" referrerpolicy="no-referrer" src="${esc(coverSrc(m))}" alt="">` : ''}<div class="grow">${esc(label(m, false))}<div class="muted small">${esc(m.release_date || '')}</div></div></div>`).join('')}</div>`).join('')
      || `<div class="empty">${scope === 'started' ? 'Nothing missing in the series you collect. Scan some comics, or switch to Everything.' : 'Nothing missing.'}</div>`}`;
  view.querySelectorAll('.chip').forEach((c) => (c.onclick = () => { S.settings.scope = c.dataset.s; save.settings(); renderMissing(); }));
  view.querySelectorAll('.list .it').forEach((r) => (r.onclick = () => itemSheet(S.idx.itemsById.get(r.dataset.id))));
  $('#share').onclick = async () => {
    const text = 'Mignolaverse issues I am missing\n\n' + asText();
    try { if (navigator.share) await navigator.share({ title: 'Missing issues', text }); else { await navigator.clipboard.writeText(text); toast('List copied'); } }
    catch { /* cancelled */ }
  };
}

// ---------- settings ----------
function download(name, obj) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function renderSettings() {
  const c = S.idx?.cat;
  const nOwned = Object.keys(S.owned).length;
  view.innerHTML = `
    <h1>Settings</h1>
    <h2>Catalog</h2>
    <div class="card small">${c ? `Version ${esc(c.version || 'unknown')} · ${S.idx.seriesById.size} series · ${S.idx.itemsById.size} items. The app checks for a newer catalog each time it opens.` : 'No catalog loaded.'}</div>
    <div class="btns">
      <button class="btn" id="reload">Check for catalog update</button>
      <label class="btn">Load catalog file<input type="file" accept=".json,application/json" id="catFile" hidden></label>
    </div>
    <h2>Related titles</h2>
    <div class="muted small">${S.custom.series.length} series and ${S.custom.items.length} issues added by you.</div>
    <div class="btns"><button class="btn" id="addSer">Add a related series</button></div>
    <h2>Counting</h2>
    <div class="sw"><span>A trade I own counts as owning the issues inside it</span><input type="checkbox" id="tc" ${S.settings.tradesCover ? 'checked' : ''}></div>
    <div class="sw"><span>Variant covers count as separate issues to collect</span><input type="checkbox" id="cv" ${S.settings.countVariants ? 'checked' : ''}></div>
    <h2>Your collection (${nOwned} items)</h2>
    <div class="muted small">Stored on this phone. Last backup: ${S.bk.lastAt ? new Date(S.bk.lastAt).toLocaleString() : 'never'}.</div>
    <h2>Google Drive backup</h2>
    ${drive.configured() ? `
    <div class="sw"><span>Back up automatically to my Google Drive after every change</span><input type="checkbox" id="auto" ${S.bk.auto ? 'checked' : ''}></div>
    <div class="muted small">Saved in the folder “Mignola Shelf Backups” in your Google Drive, with a dated copy per day for the last 14 days. The app can only see files it created there, nothing else in your Drive. ${S.bk.driveAt ? 'Last Drive backup: ' + new Date(S.bk.driveAt).toLocaleString() + '.' : ''}</div>
    <div class="btns"><button class="btn" id="dNow">Back up to Drive now</button><button class="btn" id="dRestore">Restore from Drive</button></div>`
    : `<div class="muted small">Not set up in this copy of the app yet.</div>`}
    <h2>Backup file</h2>
    <div class="btns">
      <button class="btn" id="exp">Save backup</button>
      <label class="btn">Restore backup<input type="file" accept=".json,application/json" id="impFile" hidden></label>
      <button class="btn" id="csv">Export as spreadsheet (CSV)</button>
      <button class="btn" id="dec">Export title decisions</button>
    </div>
    <div class="btns"><button class="btn" id="wipe">Clear my collection</button></div>
    <div class="muted small" style="margin-top:16px">Barcodes are read with ZBar. Cover text is read with Tesseract when there is no barcode.</div>`;
  $('#addSer').onclick = () => addItemSheet({ onDone: (it) => { setOwned(it.id, 1, 'manual'); location.hash = '#/series/' + encodeURIComponent(it.series_id); } });
  $('#tc').onchange = (e) => { S.settings.tradesCover = e.target.checked; save.settings(); updateTop(); };
  $('#cv').onchange = (e) => { S.settings.countVariants = e.target.checked; save.settings(); updateTop(); };
  $('#reload').onclick = async () => {
    try { const cat = await loadBundledCatalog(true); await noteNewItems(S.base, cat); setCatalog(cat); await store.set('catalog', cat); await loadReadingOrder(true); toast('Catalog loaded: ' + (cat.version || '')); renderSettings(); }
    catch (e) { toast(e.message); }
  };
  $('#catFile').onchange = async (e) => {
    try { const cat = JSON.parse(await e.target.files[0].text()); setCatalog(cat); await store.set('catalog', cat); toast('Catalog loaded'); renderSettings(); }
    catch (err) { toast(err.message); }
  };
  $('#exp').onclick = async () => { download(`mignola-collection-${new Date().toISOString().slice(0, 10)}.json`, backupObj()); S.bk = { ...S.bk, lastAt: Date.now() }; await saveBk(); };
  $('#auto')?.addEventListener('change', async (e) => {
    if (e.target.checked) {
      S.bk.auto = true; await saveBk();
      if (await autoBackup(true)) toast('Google Drive backup is on'); else { S.bk.auto = false; await saveBk(); }
    } else { S.bk.auto = false; S.bk.needsSignIn = false; await saveBk(); drive.signOut(); toast('Google Drive backup is off'); }
    renderSettings();
  });
  $('#dNow')?.addEventListener('click', async () => { if (await autoBackup(true)) toast('Backed up to Google Drive'); });
  $('#dRestore')?.addEventListener('click', async () => {
    try {
      const r = await drive.download(true);
      if (!r) { toast('No backup found in your Drive yet'); return; }
      const n = Object.keys(r.data.owned || {}).length;
      if (!confirm(`Replace this phone's collection with the Drive backup from ${new Date(r.modifiedTime).toLocaleString()} (${n} comics)?`)) return;
      await restoreFrom(r.data); toast('Restored from Google Drive'); renderSettings();
    } catch (err) { toast(err.message); }
  });
  $('#impFile').onchange = async (e) => {
    try {
      const b = JSON.parse(await e.target.files[0].text());
      await restoreFrom(b); toast('Backup restored'); renderSettings();
    } catch (err) { toast(err.message); }
  };
  $('#dec').onclick = () => {
    const ids = (m) => Object.keys(m).filter((k) => /^\d+$/.test(k)).map(Number);
    download('decisions.json', { approved: ids(S.review.approved), rejected: ids(S.review.hidden) });
  };
  $('#csv').onclick = () => {
    if (!S.idx) return;
    const rows = [['series', 'number', 'title', 'variant', 'format', 'release_date', 'owned_copies', 'upc', 'isbn']];
    for (const [sid, list] of S.idx.itemsBySeries) for (const it of list) rows.push([series(sid).title, it.number ?? '', it.title ?? '', it.variant ?? '', it.format ?? '', it.release_date ?? '', S.owned[it.id]?.copies || 0, it.upc ?? '', it.isbn ?? '']);
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'mignola-collection.csv'; a.click();
  };
  $('#wipe').onclick = () => { if (confirm('Remove every comic from your collection on this phone?')) { S.owned = {}; save.owned(); toast('Collection cleared'); renderSettings(); } };
}

init();
