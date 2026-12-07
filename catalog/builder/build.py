import json, glob, re, csv, unicodedata, os, sys
from collections import defaultdict, Counter

BASE = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(BASE, 'out')
os.makedirs(OUT, exist_ok=True)
sel = json.load(open(os.path.join(BASE, 'cache/selected.json')))
issues = {}
for p in glob.glob(os.path.join(BASE, 'cache/issues/*.json')):
    d = json.load(open(p))
    issues[int(d['api_url'].split('/')[-2])] = d

def slug(s):
    s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode()
    s = s.lower().replace('b.p.r.d.', 'bprd').replace('b.p.r.d', 'bprd').replace('&', 'and')
    return re.sub(r'[^a-z0-9]+', '-', s).strip('-')

def norm(s):
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    s = s.replace('b.p.r.d.', 'bprd').replace('&', 'and')
    s = re.sub(r'\[.*?\]', ' ', s).strip()
    s = re.sub(r'^(part|chapter|book|episode)\s+([0-9ivx]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b\s*[:.\-–—]?\s*', '', s)
    s = re.sub(r'\b(part|chapter|book|episode|no\.?)\s+([0-9ivx]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen)\b.*$', ' ', s)
    s = re.sub(r'^the\s+', '', s)
    s = re.sub(r'[^a-z0-9]+', ' ', s).strip()
    return s

def clean_people(v):
    if not v or v.strip() in ('None', '?', ''):
        return []
    out = []
    for part in re.split(r';', v):
        part = re.sub(r'\(.*?\)|\[.*?\]', '', part).replace('?', '').strip()
        if part and part.lower() not in ('none', 'typeset', 'various'):
            out.append(part)
    return out

def fmt_of(s, d):
    name, f, b = s['name'].lower(), (s['fmt'] or '').lower(), (s['binding'] or '').lower()
    if 'omnibus' in name:
        return 'omnibus'
    if 'library edition' in name or 'hardcover' in b or 'smythe' in b:
        return 'hc'
    if any(k in b for k in ('softcover', 'trade paper', 'squarebound', 'perfect', 'bookshelf')) or 'collect' in f or 'graphic novel' in f:
        return 'tpb'
    if 'one-shot' in f or 'one shot' in f or 'giveaway' in f:
        return 'oneshot'
    if d.get('isbn'):
        return 'tpb'
    return 'single'

def date_of(d):
    for k in ('on_sale_date', 'key_date'):
        v = (d.get(k) or '').strip()
        if re.match(r'^\d{4}-\d{2}-\d{2}$', v) and not v.endswith('-00'):
            return v, False
    v = (d.get('key_date') or '').strip()
    if re.match(r'^\d{4}', v):
        v = re.sub(r'(-00)+$', '', v)
        return v, True
    return None, True

def isbn13(x):
    x = re.sub(r'[^0-9Xx]', '', x or '')
    if len(x) == 13:
        return x
    if len(x) == 10:
        core = '978' + x[:9]
        s = sum((1 if i % 2 == 0 else 3) * int(c) for i, c in enumerate(core))
        return core + str((10 - s % 10) % 10)
    return x or None

PREFIX = re.compile(r'^(Hellboy and the B\.P\.R\.D\.|Hellboy Universe|Hellboy|B\.P\.R\.D\.?|BPRD|Abe Sapien|Lobster Johnson|Witchfinder|Sir Edward Grey,? Witchfinder|Sir Edward Grey|Baltimore|Lady Baltimore|Joe Golem)\s*[:,\-–—]?\s*', re.I)
def strip_prefix(n):
    n = PREFIX.sub('', n or '').strip()
    n = re.sub(r'^Hell on Earth\s*[:\-–—]?\s*', '', n, flags=re.I).strip()
    return n

def series_line(s):
    return s['line']

# ---------- series ----------
series_out, sid_map = [], {}
used_ids = set()
for k, s in sel.items():
    nm = re.search(r'\[(.*?)\]', s['name']).group(1) if '[' in s['name'] and not s['name'].startswith('[') else s['name']
    sid = slug(nm) + '-' + str(s['year'])
    if sid in used_ids:
        sid += '-' + k
    used_ids.add(sid)
    sid_map[k] = sid

# ---------- items ----------
items, by_gcd = [], {}
used = set()
for k, s in sel.items():
    for u in s['issues']:
        gid = int(u.split('/')[-2])
        d = issues.get(gid)
        if not d:
            continue
        fmt = fmt_of(s, d)
        num = (d.get('number') or '').strip().strip('[]')
        legacy = None
        m = re.match(r'^(.*?)\s*[\(\[](\d+)[\)\]]?$', num)
        if m:
            num, legacy = m.group(1).strip('[] '), m.group(2)
        if num.lower() in ('nn', '[nn]'):
            num = ''
        variant = d.get('variant_name') or None
        is_var = bool(d.get('variant_of'))
        base = sid_map[k] + ('-' + slug(num) if num else '')
        iid = base + ('-' + slug(variant) if is_var and variant else ('-var' if is_var else ''))
        if iid in used:
            iid += '-' + str(gid)
        used.add(iid)
        rd, approx = date_of(d)
        bc = re.sub(r'\D', '', d.get('barcode') or '')
        isbn = isbn13(d.get('isbn'))
        upc = None
        if bc:
            if bc[:3] in ('978', '979') and len(bc) >= 13:
                isbn = isbn or bc[:13]
            else:
                upc = bc
        writers, artists, colorists, letterers, stories, cover_artists = [], [], [], [], [], []
        cover_reprints = []
        for st in d['story_set']:
            t = st['type']
            if t == 'cover':
                cover_artists += clean_people(st['pencils'])
            elif t.startswith('cover reprint'):
                cover_reprints.append(st['title'])
            elif t in ('comic story', 'text story', 'illustration'):
                if t == 'comic story':
                    writers += clean_people(st['script'])
                    artists += clean_people(st['pencils']) + clean_people(st['inks'])
                    colorists += clean_people(st['colors'])
                    letterers += clean_people(st['letters'])
                if st['title']:
                    stories.append(st['title'])
        dedup = lambda L: list(dict.fromkeys(L))
        uncertain = []
        if approx:
            uncertain.append('release_date_approximate' if rd else 'release_date_missing')
        if fmt in ('single', 'oneshot') and not upc:
            uncertain.append('upc_missing')
        if upc and len(upc) not in (12, 17):
            uncertain.append('upc_unusual_length')
        if fmt in ('tpb', 'hc', 'omnibus') and not isbn:
            uncertain.append('isbn_missing')
        if not d.get('cover'):
            uncertain.append('cover_missing')
        if not d['story_set'] or not (writers or fmt in ('tpb', 'hc', 'omnibus')):
            uncertain.append('credits_missing')
        title = d.get('title') or ''
        arc = None
        if fmt in ('single', 'oneshot'):
            if (s['fmt'] or '').lower().find('ongoing') >= 0 and stories:
                arc = re.sub(r'(,|:)?\s*(part|chapter)\s+\w+.*$', '', stories[0], flags=re.I).strip() or None
            else:
                nm = re.search(r'\[(.*?)\]', s['name']).group(1) if '[' in s['name'] else s['name']
                arc = strip_prefix(nm) or nm
        it = dict(
            id=iid, series_id=sid_map[k], line=s['line'], user_added=bool(s.get('user_added')), suggested=bool(s.get('suggested')), suggested_reason=s.get('suggested_reason'), format=fmt, number=num or None, legacy_number=legacy,
            title=title or (s['name'] if fmt not in ('single',) else None), arc=arc,
            stories=dedup(stories)[:40], release_date=rd,
            cover_url=d.get('cover') or None, upc=upc, isbn=isbn,
            variant=(variant or 'variant') if is_var else None,
            variant_of=None, gcd_variant_of=int(d['variant_of'].split('/')[-2]) if is_var else None,
            writers=dedup(writers), artists=dedup(artists), colorists=dedup(colorists), letterers=dedup(letterers),
            cover_artists=dedup(cover_artists), price=d.get('price') or None,
            page_count=d.get('page_count') or None, collects=[] if fmt in ('tpb', 'hc', 'omnibus') else None,
            collects_confidence=None, collected_in=[] if fmt in ('single', 'oneshot') else None,
            gcd_issue_id=gid, source_url=f'https://www.comics.org/issue/{gid}/',
            uncertain=uncertain, _cover_reprints=cover_reprints,
        )
        items.append(it)
        by_gcd[gid] = it

for it in items:
    if it['gcd_variant_of'] and it['gcd_variant_of'] in by_gcd:
        it['variant_of'] = by_gcd[it['gcd_variant_of']]['id']
        # reprint/printing variants of collections inherit nothing else
    elif it['gcd_variant_of']:
        it['uncertain'].append('variant_parent_not_in_catalog')

# ---------- collects linking ----------
singles = [i for i in items if i['format'] in ('single', 'oneshot') and not i['variant_of']]
series_name = {sid_map[k]: s['name'] for k, s in sel.items()}
num_idx = {}
for i in singles:
    num_idx[(norm(series_name[i['series_id']]), (i['number'] or '1').lstrip('0') or '0')] = i
title_idx = defaultdict(set)
GENERIC = {'hellboy', 'untitled', 'bprd', 'cover', 'introduction', 'letters', 'pin up', 'pinup', 'sketchbook', 'afterword', 'foreword', 'abe sapien', 'lobster johnson', 'baltimore', 'witchfinder', 'prologue', 'epilogue', 'preview', 'frontispiece', 'gallery'}
JUNK = re.compile(r'sketchbook|gallery|pin.?up|cover|frontispiece|preview|introduction|afterword|foreword|notes$|letters|design', re.I)
# earliest single carrying a story title = where it first appeared; later reprint one-shots are ignored
first_seen = {}
for i in sorted(singles, key=lambda x: (x['release_date'] or '9999')):
    for t in i['stories']:
        n = norm(t)
        if len(n) < 5 or n in GENERIC or JUNK.search(t):
            continue
        d0 = first_seen.setdefault(n, (i['release_date'] or '9999')[:7])
        if (i['release_date'] or '9999')[:7] <= d0 or (i['release_date'] or '')[:4] == d0[:4]:
            title_idx[n].add(i['id'])
# arc index: whole limited series / one-shot by its arc name
arc_idx = defaultdict(set)
for i in singles:
    if i['arc']:
        arc_idx[norm(i['arc'])].add(i['id'])
        seg = re.split(r'\s[\-–—]\s|:\s', i['arc'])[-1]
        if norm(seg) != norm(i['arc']) and len(norm(seg)) >= 5:
            arc_idx[norm(seg)].add(i['id'])
by_id = {i['id']: i for i in items}
cover_re = re.compile(r'^(.*?)\s*#\s*([0-9]+)\b', re.I)
OVERRIDES = {
    # GCD has no story data for Hellboy in Hell #1; the TPB title collides with B.P.R.D. arcs
    'hellboy-in-hell-2014-1': [f'hellboy-in-hell-2012-{n}' for n in range(1, 6)],
}
title_count = Counter(norm(c['title'] or '') for c in items if c['format'] in ('tpb', 'hc', 'omnibus') and not c['variant_of'])
for c in items:
    if c['format'] not in ('tpb', 'hc', 'omnibus') or c['variant_of']:
        continue
    via_cover, via_title = set(), set()
    for cr in c['_cover_reprints']:
        m = cover_re.match(cr)
        if m:
            key = (norm(m.group(1)), m.group(2).lstrip('0') or '0')
            if key in num_idx:
                via_cover.add(num_idx[key]['id'])
    via_arc = set()
    multi_vol = title_count[norm(c['title'] or '')] > 1 and not c['stories']
    names = [c['title'] or '']
    names += re.split(r'\s+(?:and|&)\s+(?!the b\.?p\.?r\.?d)', re.sub(r'\s+(and|&)\s+others?$|\s+and other stories$', '', c['title'] or '', flags=re.I), flags=re.I)
    names += [re.sub(r'\s+(and|&)\s+others?$', '', c['title'] or '', flags=re.I)]
    base_t = strip_prefix(re.sub(r'\s+(and|&)\s+others?$|\s+and other stories$', '', c['title'] or '', flags=re.I))
    names += [base_t] + re.split(r'\s+(?:and|&)\s+', base_t)
    m = re.match(r'^(\d{4})\s*[-–]\s*(\d{4})$', base_t)
    if m:
        names += [str(y) for y in range(int(m.group(1)), int(m.group(2)) + 1)]
    for t in (c['stories'] if multi_vol else names + c['stories']):
        n = norm(t)
        if len(n) >= 4 and n not in GENERIC and n in arc_idx and len(arc_idx[n]) <= 15:
            via_arc |= arc_idx[n]
    for t in c['stories']:
        if JUNK.search(t):
            continue
        n = norm(t)
        if n in title_idx and len(title_idx[n]) <= 12:
            via_title |= title_idx[n]
    same = lambda S: {x for x in S if by_id[x]['line'] == c['line']}
    cross_only = False
    if same(via_cover | via_title | via_arc):
        via_cover, via_title, via_arc = same(via_cover), same(via_title), same(via_arc)
    elif via_cover | via_title | via_arc:
        cross_only = True
    if cross_only:
        via_cover, via_title, via_arc = set(), set(), set()
    got = via_cover | via_title | via_arc
    if c['id'] in OVERRIDES:
        got = {x for x in OVERRIDES[c['id']] if x in by_id}
        via_cover = set(got)
    if not got:
        c['uncertain'].append('collects_unknown')
        continue
    c['collects'] = sorted(got, key=lambda x: (by_id[x]['release_date'] or '', x))
    strong = via_cover | via_arc
    c['collects_confidence'] = 'high' if strong and len(strong) >= len(got) * 0.6 and not cross_only else 'low'
    if c['collects_confidence'] == 'low':
        c['uncertain'].append('collects_low_confidence')
# later printings of a collection share the first printing's contents
for c in items:
    if c['format'] in ('tpb', 'hc', 'omnibus') and c['variant_of'] and c['variant_of'] in by_id:
        p = by_id[c['variant_of']]
        c['collects'], c['collects_confidence'] = list(p['collects'] or []), p['collects_confidence']
for c in items:
    if c['collects'] and not c['variant_of']:
        for x in c['collects']:
            by_id[x]['collected_in'].append(c['id'])

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import comicvine
cv_path = os.path.join(BASE, 'cache/comicvine.json')
cv_cache = json.load(open(cv_path)) if os.path.exists(cv_path) else {}
gcd_sid = {sid_map[k]: k for k in sel}
over_issues = comicvine.load_overrides()[1]
main_count = Counter(i['series_id'] for i in items if not i['variant_of'])


def cv_hit(i):
    """Comic Vine cover: a hand-checked per-issue volume, the series volume, then the per-issue fallback."""
    if str(i['gcd_issue_id']) in over_issues:
        hit = cv_cache.get(f"issue:{i['gcd_issue_id']}") or {}
        if hit.get('cover'):
            return hit, hit.get('match')
    c = cv_cache.get(gcd_sid[i['series_id']]) or {}
    n = (i['number'] or '').lstrip('#').lstrip('0') or ('0' if i['number'] else '')
    hit = comicvine.series_hit(c.get('issues'), n, i['legacy_number'] and (i['legacy_number'].lstrip('0') or '0'),
                               only_issue=main_count[i['series_id']] == 1)
    if hit:
        return hit, c.get('match')
    hit = cv_cache.get(f"issue:{i['gcd_issue_id']}") or {}
    return (hit, hit.get('match')) if hit.get('cover') else (None, None)


for i in items:
    hit, match = cv_hit(i)
    if not hit and i['variant_of'] in by_id:  # a variant shows its main issue's cover until we find its own
        hit, match = cv_hit(by_id[i['variant_of']])
    i['cover_url_cv'] = hit and hit.get('cover')
    i['cover_thumb_cv'] = hit and hit.get('thumb')
    i['comicvine_issue_id'] = hit and hit.get('id')
    i['comicvine_url'] = hit and hit.get('url')
    i['cover_cv_is_main_cover'] = bool(hit and i['variant'])
    i['cover_cv_match'] = match if hit else None
upc_count = Counter(i['upc'] for i in items if i['upc'])
for i in items:
    if i['upc'] and upc_count[i['upc']] > 1:
        i['uncertain'].append('upc_shared_with_other_item')
for it in items:
    it.pop('_cover_reprints', None)
    it.pop('gcd_variant_of', None)

# ---------- series records ----------
cnt = Counter(i['series_id'] for i in items)
for k, s in sel.items():
    sid = sid_map[k]
    fm = Counter(i['format'] for i in items if i['series_id'] == sid)
    series_out.append(dict(id=sid, title=s['name'], line=s['line'], start_year=s['year'], user_added=bool(s.get('user_added')), suggested=bool(s.get('suggested')), suggested_reason=s.get('suggested_reason'),
                           kind=(fm.most_common(1)[0][0] if fm else None), item_count=cnt[sid],
                           gcd_series_id=s['gcd_series_id'], source_url=f"https://www.comics.org/series/{s['gcd_series_id']}/"))
series_out.sort(key=lambda s: (s['line'], s['start_year'], s['title']))
items.sort(key=lambda i: (i['line'], i['series_id'], i['release_date'] or '9999', i['number'] or '', i['variant'] or ''))

import datetime
cat = dict(version=str(datetime.date.today()), generated_from='Grand Comics Database API (comics.org), Dark Horse publisher 512',
           notes=['upc is the full barcode as recorded by GCD, usually 17 digits (12-digit UPC + 5-digit add-on).',
                  'variant != null means an alternate cover or later printing; variant_of points at the main item.',
                  'collects lists single-issue ids a collection reprints; collects_confidence high/low; collected_in is the reverse link.',
                  'uncertain lists reasons an entry may be incomplete or wrong.'],
           series=series_out, items=items)
json.dump(cat, open(os.path.join(OUT, 'catalog.json'), 'w'), ensure_ascii=False, indent=1)
cols = ['id', 'series_id', 'line', 'format', 'number', 'title', 'arc', 'release_date', 'variant', 'variant_of', 'upc', 'isbn', 'cover_url', 'cover_url_cv', 'writers', 'artists', 'cover_artists', 'collects', 'collects_confidence', 'collected_in', 'uncertain', 'source_url']
with open(os.path.join(OUT, 'catalog_items.csv'), 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f)
    w.writerow(cols)
    for i in items:
        w.writerow([('; '.join(i[c]) if isinstance(i[c], list) else ('' if i[c] is None else i[c])) for c in cols])
with open(os.path.join(OUT, 'catalog_series.csv'), 'w', newline='', encoding='utf-8') as f:
    w = csv.DictWriter(f, fieldnames=list(series_out[0].keys()))
    w.writeheader(); w.writerows(series_out)
fc = Counter(i['format'] for i in items)
print('series', len(series_out), 'items', len(items), dict(fc))
print('variants', sum(1 for i in items if i['variant']))
print('singles w/o upc', sum(1 for i in items if i['format'] in ('single', 'oneshot') and not i['upc']))
print('collections main', sum(1 for i in items if i['format'] in ('tpb', 'hc', 'omnibus') and not i['variant_of']),
      'with collects', sum(1 for i in items if i['collects'] and not i['variant_of']),
      'high', sum(1 for i in items if i['collects_confidence'] == 'high' and not i['variant_of']))
print('uncertain', Counter(u for i in items for u in i['uncertain']))
