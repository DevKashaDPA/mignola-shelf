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
    s = unicodedata.normalize('NFKD', s or '').encode('ascii', 'ignore').decode().lower()
    s = s.replace('b.p.r.d.', 'bprd').replace('b.p.r.d', 'bprd').replace('&', 'and')
    s = re.sub(r'^the\s+', '', s)
    return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def _num(n):
    n = (n or '').strip().lstrip('#')
    return n.lstrip('0') or ('0' if n else '')


class CV:
    def __init__(self, key, cache_path, delay, budget, log):
        self.key, self.path, self.delay, self.budget, self.log = key, cache_path, delay, budget, log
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

    def find_volume(self, name, year):
        cands = []
        for q in dict.fromkeys([name, re.sub(r'\s*\[.*?\]', '', name), re.sub(r'^.*\[(.*?)\].*$', r'\1', name)]):
            j = self.get('volumes', filter='name:' + q.replace(',', ' '),
                         field_list='id,name,start_year,publisher,count_of_issues', limit=100)
            if not j:
                continue
            for v in j['results']:
                if (v.get('publisher') or {}).get('id') != DARK_HORSE_CV:
                    continue
                try:
                    vy = int(v.get('start_year') or 0)
                except ValueError:
                    vy = 0
                score = (2 if _norm(v['name']) == _norm(q) else 0) + (2 if vy == year else 1 if abs(vy - year) <= 1 else 0)
                if score >= 3:
                    cands.append((score, v))
            if cands:
                break
        if not cands:
            return None, None
        cands.sort(key=lambda x: -x[0])
        best = cands[0]
        tied = [c for c in cands if c[0] == best[0] and c[1]['id'] != best[1]['id']]
        return best[1], ('high' if best[0] == 4 and not tied else 'low')

    def fill_series(self, sid, entry, n_expected):
        c = self.cache.get(sid)
        today = str(datetime.date.today())
        recent = (entry.get('last_issue_year') or entry.get('year') or 0) >= datetime.date.today().year - 1
        if c and c.get('checked') and (not recent or c['checked'] == today):
            return
        if not c or 'volume_id' not in c:
            v, conf = self.find_volume(entry['name'], entry.get('year') or 0)
            if v is None and self.calls >= self.budget:
                return
            c = {'volume_id': v and v['id'], 'volume_name': v and v['name'], 'match': conf, 'issues': {}}
            self.cache[sid] = c
        if c['volume_id']:
            offset, issues = 0, {}
            while True:
                j = self.get('issues', filter=f"volume:{c['volume_id']}", offset=offset, limit=100,
                             field_list='id,issue_number,image,site_detail_url')
                if not j:
                    return
                for i in j['results']:
                    img = i.get('image') or {}
                    issues[_num(i.get('issue_number'))] = {
                        'id': i['id'], 'url': i.get('site_detail_url'),
                        'cover': img.get('medium_url') or img.get('original_url'),
                        'thumb': img.get('thumb_url') or img.get('small_url')}
                offset += 100
                if offset >= j.get('number_of_total_results', 0):
                    break
            c['issues'] = issues
        c['checked'] = today
        self.save()


def run(sel, cache_dir, log=print):
    key = os.environ.get('CV_API_KEY', '').strip()
    if not key:
        log('comicvine: CV_API_KEY not set, skipping stock covers')
        return {'comicvine': 'skipped (no CV_API_KEY)'}
    cv = CV(key, os.path.join(cache_dir, 'comicvine.json'), float(os.environ.get('CV_DELAY', '19')),
            int(os.environ.get('CV_MAX_REQUESTS', '600')), log)
    log('comicvine: looking up stock covers...')
    for sid, e in sel.items():
        if e.get('suggested'):
            continue
        cv.fill_series(sid, e, len(e.get('issues', [])))
        if cv.calls >= cv.budget or cv.fails >= 5:
            log('comicvine: request budget used or service unavailable; will resume next run')
            break
    cv.save()
    done = sum(1 for s in sel if s in cv.cache and cv.cache[s].get('checked'))
    return {'comicvine_requests': cv.calls, 'comicvine_series_done': done, 'comicvine_series_total': len(sel),
            'comicvine_skipped': cv.skipped[:50]}
