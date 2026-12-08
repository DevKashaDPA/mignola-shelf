"""Stock cover art from Comic Vine (comicvine.gamespot.com/api).

Needs Udi's free personal API key in the environment variable CV_API_KEY (GitHub: repository secret).
Without the key this step is skipped and the catalog builds as before.

Comic Vine allows about 200 requests per hour per resource, so every request waits CV_DELAY seconds
(default 19 s). Results are cached in cache/comicvine.json, so a run that stops early resumes next time
and later months only look up new series and issues.

For each catalog series: find the Comic Vine volume (Dark Horse, same name, start year +/- 1),
then list its issues and store each issue's cover image URLs by issue number.
"""
import json, os, re, time, unicodedata, urllib.request, urllib.parse, datetime

API = 'https://comicvine.gamespot.com/api/'
DARK_HORSE_CV = 364
UA = {'User-Agent': 'MignolaShelf-catalog/1.1 (personal comic collection catalog; monthly refresh)',
      'Accept': 'application/json'}


def _norm(s):
    s = re.sub(r'[\u2010-\u2015\u2212/]', ' ', s or '')  # dashes would vanish in the ASCII fold ('1953—Beyond')
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    s = s.replace('b.p.r.d.', 'bprd').replace('b.p.r.d', 'bprd').replace('&', 'and')
    s = re.sub(r'^the\s+', '', s)
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def _num(n):
    n = (n or '').strip().lstrip('#')
    return n.lstrip('0') or ('0' if n else '')


OVERRIDES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cv_overrides.json')


def load_overrides():
    o = json.load(open(OVERRIDES_PATH)) if os.path.exists(OVERRIDES_PATH) else {}
    series = {k: (v, 'manual') for k, v in o.get('series', {}).items()}
    series.update({k: (v, 'reprint') for k, v in o.get('reprints', {}).items()})
    return series, {k: v for k, v in o.get('issues', {}).items()}


class CV:
    def __init__(self, key, cache_path, delay, budget, log):
        self.key, self.path, self.delay, self.budget, self.log = key, cache_path, delay, budget, log
        self.over_series, self.over_issues = load_overrides()
        self.cache = json.load(open(cache_path)) if os.path.exists(cache_path) else {}
        self.calls, self.skipped, self.fails = 0, [], 0

    def save(self):
        json.dump(self.cache, open(self.path, 'w'), indent=0)

    def get(self, resource, **params):
        if self.calls >= self.budget or self.fails >= 5:
            return None
        params.update(api_key=self.key, format='json')
        url = API + resource + '/?' + urllib.parse.urlencode(params)
        shown = url.replace(self.key, '***')
        for attempt in range(3):
            time.sleep(self.delay)
            self.calls += 1
            if self.calls % 50 == 0:
                self.save()  # keep progress if the job hits its time limit
            try:
                j = json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60))
                if j.get('status_code') == 1:
                    self.fails = 0
                    return j
                err = f"status {j.get('status_code')} {j.get('error')}"
                if j.get('status_code') in (100, 101):  # bad key / object not found: retrying won't help
                    self.log(f'  comicvine: {err}')
                    if j.get('status_code') == 100:
                        self.fails = 99
                    return None
            except urllib.error.HTTPError as e:
                err = f'HTTP {e.code}'
            except Exception as e:
                err = str(e)[:100]
            self.log(f'  comicvine warning: {err} on {shown}')
            time.sleep(60 * (attempt + 1))
        self.fails += 1
        self.skipped.append({'url': shown, 'reason': err})
        return None

    def _vol_candidates(self, j, seen):
        for v in (j or {}).get('results', []):
            if v.get('id') in seen or (v.get('publisher') or {}).get('id') != DARK_HORSE_CV:
                continue
            seen.add(v['id'])
            yield v

    def find_volume(self, name, year, expected=0, max_count=None):
        """Best Dark Horse volume for a GCD series name. Tries several spellings, because GCD writes
        'B.P.R.D., Plague of Frogs' or 'Sir Edward Grey, Witchfinder: ...' where Comic Vine has
        'B.P.R.D.: Plague of Frogs' and 'Witchfinder: ...'; falls back to Comic Vine's full-text search."""
        target = _norm(name)
        cands, seen = [], set()

        def consider(v):
            try:
                vy = int(v.get('start_year') or 0)
            except ValueError:
                vy = 0
            sim = _sim(v.get('name'), name)
            dy = abs(vy - year) if vy and year else 9
            if sim < 0.8 or dy > (3 if sim == 1 else 1):
                return
            n = v.get('count_of_issues') or 0
            if max_count and n > max_count:
                return  # e.g. a trade must not take the cover of the mini-series it collects
            count_ok = bool(expected) and abs(n - expected) <= max(1, expected * 0.3)
            score = sim * 4 + (2 if dy == 0 else 1 if dy == 1 else 0) + (1 if count_ok else 0)
            cands.append((score, sim, dy, count_ok, v))

        for q in _query_variants(name):
            j = self.get('volumes', filter='name:' + q, field_list=VOL_FIELDS, limit=100)
            for v in self._vol_candidates(j, seen):
                consider(v)
            # stop early only on a clear winner; 'B.P.R.D.: The Devil You Know' (the 2018 trade)
            # must not stop the search for 'B.P.R.D. The Devil You Know' (the 2017 series)
            if any(c[1] == 1 and c[2] <= 1 and (c[3] or expected <= 1) for c in cands):
                break
        if not cands:
            j = self.get('search', query=target, resources='volume', field_list=VOL_FIELDS, limit=20)
            for v in self._vol_candidates(j, seen):
                consider(v)
        if not cands:
            return None, None
        cands.sort(key=lambda c: -c[0])
        score, sim, dy, count_ok, v = cands[0]
        tied = [c for c in cands[1:] if c[0] == score]
        high = sim == 1 and dy <= 1 and (count_ok or not expected) and not tied
        return v, ('high' if high else 'low')

    def volume_issues(self, vid, keep=True):
        """Issue number -> cover for one Comic Vine volume (kept under 'vol:<id>' when keep)."""
        key = f'vol:{vid}'
        if keep and key in self.cache:
            return self.cache[key]
        offset, issues = 0, {}
        while True:
            j = self.get('issues', filter=f'volume:{vid}', offset=offset, limit=100,
                         field_list='id,issue_number,image,site_detail_url')
            if not j:
                return None
            for i in j['results']:
                img = i.get('image') or {}
                issues[_num(i.get('issue_number'))] = {
                    'id': i['id'], 'url': i.get('site_detail_url'),
                    'cover': img.get('medium_url') or img.get('original_url'),
                    'thumb': img.get('thumb_url') or img.get('small_url')}
            offset += 100
            if offset >= j.get('number_of_total_results', 0):
                break
        if keep:
            self.cache[key] = issues
        return issues

    def fill_series(self, sid, entry, n_expected):
        c = self.cache.get(sid)
        today = str(datetime.date.today())
        recent = (entry.get('last_issue_year') or entry.get('year') or 0) >= datetime.date.today().year - 1
        # matcher v2: retry series v1 could not place, or placed on a volume that is clearly too small
        stale = c is not None and c.get('v', 1) < MATCHER and (
            not c.get('volume_id') or (n_expected >= 3 and len(c.get('issues') or {}) * 2 < n_expected))
        forced = self.over_series.get(sid)
        if forced and (not c or c.get('volume_id') != forced[0]):
            c = {'volume_id': forced[0], 'volume_name': None, 'match': forced[1], 'issues': {}, 'v': MATCHER}
            self.cache[sid] = c
        elif c and c.get('checked') and not stale and (not recent or c['checked'] == today):
            return
        if not c or 'volume_id' not in c or (stale and not forced):
            v, conf = self.find_volume(entry['name'], entry.get('year') or 0, n_expected)
            if v is None and self.calls >= self.budget:
                return
            c = {'volume_id': v and v['id'], 'volume_name': v and v['name'], 'match': conf, 'issues': {}, 'v': MATCHER}
            self.cache[sid] = c
        if c['volume_id']:
            issues = self.volume_issues(c['volume_id'], keep=False)
            if issues is None:
                return
            c['issues'] = issues
        c['checked'] = today
        self.save()

    def fill_issue(self, gid, d, series_name):
        """Per-issue fallback for an issue the series volume does not cover: mostly trades, which
        GCD groups in one series ('Hellboy' TPB #1-12) and Comic Vine files as one volume per book."""
        key = f'issue:{gid}'
        forced = self.over_issues.get(str(gid))
        if forced:
            if self.cache.get(key, {}).get('cv_volume') == forced:
                return
            issues = self.volume_issues(forced)
            if issues is None:
                return
            num, _ = gcd_number(d)
            hit = series_hit(issues, num) or issues.get('1') or next(iter(issues.values()), None)
            self.cache[key] = dict(hit, match='manual', cv_volume=forced) if hit else {'v': MATCHER, 'cv_volume': forced}
            self.save()
            return
        if key in self.cache and (self.cache[key].get('cover') or self.cache[key].get('v', 2) >= MATCHER):
            return
        title = (d.get('title') or '').strip()
        y = (d.get('key_date') or '')[:4]
        year = int(y) if y.isdigit() else 0
        num, _ = gcd_number(d)
        names = []
        if title:
            names += [f'{_base_name(series_name)}: {title}', title]
        elif year:
            names.append(f'{series_name} {year}')  # 'Hellboy Winter Special' -> 'Hellboy Winter Special 2017'
        hit, conf = None, None
        for nm in dict.fromkeys(names):
            v, conf = self.find_volume(nm, year, 1 if title else 0, max_count=3)
            if v is None:
                if self.calls >= self.budget:
                    return
                continue
            issues = self.volume_issues(v['id'])
            if issues is None:
                return
            hit = series_hit(issues, num) or (list(issues.values())[0] if len(issues) == 1 else None)
            if hit:
                hit = dict(hit, match='low' if nm == title else conf, volume_name=v['name'])
                break
        self.cache[key] = hit or {'v': MATCHER}
        self.save()


def gcd_number(d):
    """(number, legacy number) of a GCD issue record, parsed the same way as build.py."""
    num = (d.get('number') or '').strip().strip('[]')
    legacy = None
    m = re.match(r'^(.*?)\s*[\(\[](\d+)[\)\]]?$', num)
    if m:
        num, legacy = m.group(1).strip('[] '), m.group(2)
    if num.lower() == 'nn':
        num = ''
    return _num(num), legacy and _num(legacy)


def series_hit(issues, num, legacy=None, only_issue=False):
    """Cover for an issue number in a Comic Vine volume's issue list, or None.
    only_issue: the catalog series has a single issue, so a one-issue volume is it whatever the
    number (GCD numbers Dark Horse one-shots by their place in a line, '[12]', Comic Vine says '1')."""
    issues = issues or {}
    return (issues.get(num or '1') or (legacy and issues.get(legacy))
            or (list(issues.values())[0] if (not num or only_issue) and len(issues) == 1 else None))


VOL_FIELDS = 'id,name,start_year,publisher,count_of_issues'
MATCHER = 3


def _tokens(s):
    t = set(_norm(s).split()) - {'the', 'and', 'of', 'a', 'sir', 'edward', 'grey'}
    return t


def _sim(a, b):
    if _norm(a) == _norm(b):
        return 1
    ta, tb = _tokens(a), _tokens(b)
    return len(ta & tb) / len(ta | tb) if ta and tb else 0


def _base_name(name):
    return re.split(r'\s*[:,]\s*|\s+[-\u2013\u2014]\s+', re.sub(r'\s*[\[(].*?[\])]', '', name))[0]


def _query_variants(name):
    """Spellings to try in Comic Vine's name filter (commas separate filters there, so none may stay)."""
    n = re.sub(r'\s*\((second|2nd|third|\d+(st|nd|rd|th))? ?edition\)', '', name, flags=re.I)
    plain = re.sub(r'\s*\[.*?\]', '', n)
    out = [plain, re.sub(r'^.*\[(.*?)\].*$', r'\1', n) if '[' in n else None]
    colon = re.sub(r'\s*,\s*', ': ', plain, count=1)
    colon = re.sub(r'\s+[-\u2013\u2014]\s+', ': ', colon)
    out += [colon, re.sub(r'^Sir Edward Grey\s*,?\s*', '', plain)]
    out.append(re.sub(r'\.:', '.', plain))  # Comic Vine often drops the colon after an abbreviation: 'B.P.R.D. The Devil You Know'
    parts = re.split(r'\s*[:,]\s*|\s+[-\u2013\u2014]\s+', plain)
    if len(parts) > 1 and len(parts[-1]) >= 8:
        out.append(parts[-1])  # subtitle alone; the scoring still compares the full name
    out = [re.sub(r'\s+', ' ', q.replace(',', ' ')).strip() for q in out if q]
    return list(dict.fromkeys(q for q in out if q))


def _issue_records(cache_dir, entry):
    for u in entry.get('issues', []):
        gid = u.rstrip('/').split('/issue/')[1].split('/')[0]
        p = os.path.join(cache_dir, 'issues', gid + '.json')
        if os.path.exists(p):
            yield gid, json.load(open(p))


def _is_variant(d):
    return d.get('variant_of') not in (None, '', 'None')


def run(sel, cache_dir, log=print):
    key = os.environ.get('CV_API_KEY', '').strip()
    if not key:
        log('comicvine: CV_API_KEY not set, skipping stock covers')
        return {'comicvine': 'skipped (no CV_API_KEY)'}
    cv = CV(key, os.path.join(cache_dir, 'comicvine.json'), float(os.environ.get('CV_DELAY', '19')),
            int(os.environ.get('CV_MAX_REQUESTS', '600')), log)
    log('comicvine: looking up stock covers...')
    todo = [(sid, e) for sid, e in sel.items() if not e.get('suggested')]
    recs = {sid: list(_issue_records(cache_dir, e)) for sid, e in todo}
    stopped = False
    for sid, e in todo:
        main = sum(1 for _, d in recs[sid] if not _is_variant(d)) or len(e.get('issues', []))
        cv.fill_series(sid, e, main)
        if cv.calls >= cv.budget or cv.fails >= 5:
            stopped = True
            break
    # second pass: issues the series volume does not cover (variants use their main issue's cover)
    misses = 0
    if not stopped:
        for sid, e in todo:
            c = cv.cache.get(sid) or {}
            if not c.get('checked'):
                continue
            for gid, d in recs[sid]:
                single = sum(1 for _, x in recs[sid] if not _is_variant(x)) == 1
                if _is_variant(d) or (str(gid) not in cv.over_issues
                                      and series_hit(c.get('issues'), *gcd_number(d), only_issue=single)):
                    continue
                cv.fill_issue(gid, d, e['name'])
                if not cv.cache.get(f'issue:{gid}'):
                    misses += 1
                if cv.calls >= cv.budget or cv.fails >= 5:
                    stopped = True
                    break
            if stopped:
                break
    if stopped:
        log('comicvine: request budget used or service unavailable; will resume next run')
    cv.save()
    done = sum(1 for s in sel if s in cv.cache and cv.cache[s].get('checked'))
    return {'comicvine_requests': cv.calls, 'comicvine_series_done': done, 'comicvine_series_total': len(sel),
            'comicvine_complete': not stopped, 'comicvine_issues_not_found': misses,
            'comicvine_skipped': cv.skipped[:50]}
