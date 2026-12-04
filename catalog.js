// Catalog indexing, barcode lookup and text matching. No DOM here, so it can be tested in Node.

export const ISSUE_FORMATS = new Set(['single', 'oneshot', 'issue']);
export const TRADE_FORMATS = new Set(['tpb', 'hc', 'omnibus', 'trade', 'library', 'gn']);

export const isIssue = (it) => ISSUE_FORMATS.has((it.format || 'single').toLowerCase());
export const isTrade = (it) => TRADE_FORMATS.has((it.format || '').toLowerCase());

const digits = (s) => String(s ?? '').replace(/\D/g, '');

export function numKey(n) {
  // Sort key for issue numbers like "1", "0", "1/2", "12.1", "Annual 1"
  const s = String(n ?? '');
  const m = s.match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : 99999;
}

export function isbn10to13(isbn10) {
  const d = '978' + isbn10.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += +d[i] * (i % 2 ? 3 : 1);
  return d + ((10 - (sum % 10)) % 10);
}

export function normIsbn(s) {
  const raw = String(s ?? '').toUpperCase().replace(/[^0-9X]/g, '');
  if (raw.length === 10) return isbn10to13(raw);
  return raw.length === 13 ? raw : '';
}

// UPC-A main code (12 digits) from what a scanner reports (EAN-13 with leading 0, or UPC-A)
export function upcMain(code) {
  const d = digits(code);
  if (d.length === 13 && d[0] === '0') return d.slice(1);
  return d;
}

export function buildIndex(cat) {
  const series = cat.series || [];
  const items = cat.items || [];
  const seriesById = new Map(series.map((s) => [s.id, s]));
  const itemsById = new Map();
  const itemsBySeries = new Map();
  const byUpc17 = new Map();
  const byUpc12 = new Map(); // main 12 digits -> [items]
  const seriesByBase = new Map(); // main 12 digits -> series id
  const byIsbn = new Map();
  const collectedBy = new Map(); // issue id -> [trade ids]

  for (const it of items) {
    if (!it.id) continue;
    if (it.variant_of && !it.variant) it.variant = it.variant_name || 'Variant';
    itemsById.set(it.id, it);
    if (!seriesById.has(it.series_id)) {
      seriesById.set(it.series_id, { id: it.series_id, title: it.series_title || it.series_id });
    }
    if (!itemsBySeries.has(it.series_id)) itemsBySeries.set(it.series_id, []);
    itemsBySeries.get(it.series_id).push(it);
    const u = digits(it.upc);
    if (u.length >= 12) {
      const main = u.slice(0, 12);
      if (u.length === 17) { if (!byUpc17.has(u)) byUpc17.set(u, []); byUpc17.get(u).push(it); }
      if (!byUpc12.has(main)) byUpc12.set(main, []);
      byUpc12.get(main).push(it);
      seriesByBase.set(main, it.series_id);
    }
    const isbn = normIsbn(it.isbn);
    if (isbn) { if (!byIsbn.has(isbn)) byIsbn.set(isbn, []); byIsbn.get(isbn).push(it); }
    for (const c of it.collects || []) {
      if (!collectedBy.has(c)) collectedBy.set(c, []);
      collectedBy.get(c).push(it.id);
    }
  }
  for (const list of itemsBySeries.values()) {
    list.sort((a, b) => (isIssue(b) - isIssue(a)) || numKey(a.number) - numKey(b.number) ||
      String(a.variant || '').localeCompare(String(b.variant || '')) || String(a.title || '').localeCompare(String(b.title || '')));
  }
  return { cat, seriesById, itemsById, itemsBySeries, byUpc17, byUpc12, seriesByBase, byIsbn, collectedBy };
}

/**
 * Resolve a scanned barcode.
 * main: the EAN-13/UPC-A digits; addon: the 5-digit (or 2-digit) supplement or ''.
 * learned: { codes: {fullCode: itemId}, bases: {main12: seriesId} }
 * Returns { kind: 'item'|'series'|'unknown', item?, seriesId?, issueNo?, variantDigit?, printing?, code, main, addon, how }
 */
export function resolveBarcode(idx, main, addon, learned = { codes: {}, bases: {} }) {
  const d = digits(main);
  addon = digits(addon);
  // Books: ISBN barcodes start 978 / 979
  if (d.length === 13 && (d.startsWith('978') || d.startsWith('979'))) {
    const learnedIt = idx.itemsById.get(learned.codes?.[d]);
    if (learnedIt) return { kind: 'item', item: learnedIt, code: d, main: d, addon: '', how: 'learned' };
    const list = idx.byIsbn.get(d) || [];
    if (list.length === 1) return { kind: 'item', item: list[0], code: d, main: d, addon: '', how: 'isbn' };
    if (list.length > 1) return { kind: 'multi', candidates: list, code: d, main: d, addon: '', isBook: true };
    return { kind: 'unknown', code: d, main: d, addon: '', isBook: true };
  }
  const m12 = upcMain(d);
  const full = addon.length === 5 ? m12 + addon : m12;
  const issueNo = addon.length === 5 ? parseInt(addon.slice(0, 3), 10) : null;
  const variantDigit = addon.length === 5 ? addon[3] : null;
  const printing = addon.length === 5 ? addon[4] : null;
  const base = { code: full, main: m12, addon, issueNo, variantDigit, printing };

  const learnedIt = idx.itemsById.get(learned.codes?.[full]);
  if (learnedIt) return { ...base, kind: 'item', item: learnedIt, how: 'learned' };
  const exact = idx.byUpc17.get(full) || [];
  if (exact.length === 1) return { ...base, kind: 'item', item: exact[0], how: 'exact' };
  // Same barcode on several catalog entries (printings, editions, data slips): let the person choose
  if (exact.length > 1) return { ...base, kind: 'multi', candidates: exact };

  const seriesId = idx.seriesByBase.get(m12) || learned.bases?.[m12];
  if (seriesId && issueNo != null) {
    const cands = (idx.itemsBySeries.get(seriesId) || []).filter((it) => isIssue(it) && numKey(it.number) === issueNo);
    if (cands.length) {
      // Prefer the main cover (no variant) when the cover digit is 1, otherwise the first variant
      const main = cands.find((c) => !c.variant) || cands[0];
      const pick = variantDigit === '1' ? main : (cands.find((c) => c.variant) || main);
      return { ...base, kind: 'item', item: pick, seriesId, how: 'series+addon', alternatives: cands };
    }
  }
  // Old-style UPC with no add-on, but exactly one item has it
  const onBase = idx.byUpc12.get(m12);
  if (!addon && onBase && onBase.length === 1) return { ...base, kind: 'item', item: onBase[0], how: 'main' };
  if (seriesId) return { ...base, kind: 'series', seriesId };
  return { ...base, kind: 'unknown' };
}

// ---------- text matching for OCR and search ----------
const STOP = new Set(['the', 'of', 'and', 'a', 'an', 'in', 'on', 'to', 'dark', 'horse', 'comics', 'mike', 'mignola', 'presents', 'vol', 'volume']);
export const tokens = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));

function bigrams(w) { const o = new Set(); for (let i = 0; i < w.length - 1; i++) o.add(w.slice(i, i + 2)); return o; }
function wordSim(a, b) {
  if (a === b) return 1;
  if (a.length < 3 || b.length < 3) return 0;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return (2 * inter) / (A.size + B.size);
}

/** Rank catalog items against free text (OCR output or a search box). */
export function rankByText(idx, text, limit = 12) {
  const tw = tokens(text);
  if (!tw.length) return [];
  const nums = new Set();
  for (const m of String(text).matchAll(/(?:#|no\.?|n[o°]\s?|issue\s)?\s?(\d{1,3})\b/gi)) nums.add(parseInt(m[1], 10));
  const hashNums = new Set([...String(text).matchAll(/#\s?(\d{1,3})\b/g)].map((m) => parseInt(m[1], 10)));
  const seriesScore = new Map();
  for (const [sid, s] of idx.seriesById) {
    const sw = tokens(s.title);
    if (!sw.length) continue;
    let hit = 0;
    for (const w of sw) { let best = 0; for (const t of tw) { const v = wordSim(w, t); if (v > best) best = v; } if (best >= 0.7) hit += best; }
    if (hit > 0) seriesScore.set(sid, hit / sw.length + Math.min(hit, 3) * 0.05);
  }
  const out = [];
  for (const [sid, sc] of seriesScore) {
    for (const it of idx.itemsBySeries.get(sid) || []) {
      let score = sc;
      const n = numKey(it.number);
      if (hashNums.has(n)) score += 0.6; else if (nums.has(n)) score += 0.25;
      if (it.title && it.title !== it.series_title) {
        const iw = tokens(it.title); let h = 0;
        for (const w of iw) if (tw.some((t) => wordSim(w, t) >= 0.75)) h++;
        if (iw.length) score += 0.3 * (h / iw.length);
      }
      if (isTrade(it)) score -= 0.05;
      out.push({ item: it, score });
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

// ---------- collection status ----------
const issueKey = (it) => (it.number != null && String(it.number).trim() !== '') ? it.series_id + '|' + String(it.number).trim().toLowerCase() : 'id|' + it.id;
export function status(idx, owned, opts = {}) {
  const { tradesCover = false, countVariants = false } = opts;
  const ownedTradeIds = new Set();
  for (const id of Object.keys(owned)) { const it = idx.itemsById.get(id); if (it && isTrade(it)) ownedTradeIds.add(id); }
  const viaTrade = (id) => (idx.collectedBy.get(id) || []).some((t) => ownedTradeIds.has(t));
  // Owning any cover of an issue number counts as owning that issue
  const ownedNums = new Set();
  for (const id of Object.keys(owned)) { const it = idx.itemsById.get(id); if (it && isIssue(it)) ownedNums.add(issueKey(it)); }
  const hasIssue = (it) => !!owned[it.id] || (!countVariants && ownedNums.has(issueKey(it)));
  const perSeries = new Map();
  const tot = { issues: 0, issuesOwned: 0, issuesVia: 0, trades: 0, tradesOwned: 0 };
  for (const [sid, list] of idx.itemsBySeries) {
    const s = { issues: 0, issuesOwned: 0, issuesVia: 0, trades: 0, tradesOwned: 0, missing: [] };
    for (const it of list) {
      if (isIssue(it)) {
        const has = hasIssue(it);
        if (it.variant && !countVariants) { continue; }
        s.issues++;
        if (has) s.issuesOwned++;
        else if (tradesCover && viaTrade(it.id)) s.issuesVia++;
        else s.missing.push(it);
      } else if (isTrade(it)) {
        s.trades++;
        if (owned[it.id]) s.tradesOwned++;
      }
    }
    perSeries.set(sid, s);
    for (const k of ['issues', 'issuesOwned', 'issuesVia', 'trades', 'tradesOwned']) tot[k] += s[k];
  }
  return { perSeries, tot, hasIssue, viaTrade: tradesCover ? viaTrade : () => false };
}
