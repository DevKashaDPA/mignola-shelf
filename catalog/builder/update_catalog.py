#!/usr/bin/env python3
"""Monthly, unattended catalog refresh. No API key needed.

  python3 update_catalog.py [--full] [--out DIR]

1. Discover: search GCD for every term in rules.SEARCH_TERMS; new Dark Horse series are
   added (name matches rules.CORE) or added as "suggested" (anything else not excluded).
2. Refresh: re-read the issue list of every series with activity in the last 24 months
   (or all series with --full), so new issues and variants are picked up.
3. Fetch: download only issue records not already in cache/issues/.
4. Build: write catalog.json + CSVs (default: the folder above this one).

Decisions live in config.json:
  approved: GCD series ids Udi accepted (suggested -> normal, line "Related" unless CORE)
  rejected: GCD series ids never to add or suggest again
  related:  extra GCD series ids to always include with line "Related" (Udi's own picks)
GCD rate-limits hard (~15 requests/min), so every request waits 3.5 s and backs off on HTTP 429.
"""
import json, os, sys, time, datetime, urllib.request, urllib.parse, subprocess
import rules

HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, 'cache')
ISS = os.path.join(CACHE, 'issues')
SEL = os.path.join(CACHE, 'selected.json')
CFG = os.path.join(HERE, 'config.json')
UA = {'User-Agent': 'MignolaShelf-catalog/1.1 (personal comic collection catalog; monthly refresh, ~15 requests/min)', 'Accept': 'application/json'}
DELAY = 3.5
calls = 0
consecutive_fail = 0
MAX_CONSECUTIVE_FAILS = 5  # after this many skipped requests in a row, stop calling GCD for this run
SKIPPED = []


def get(url):
    """Fetch JSON. Returns None (and records the URL in SKIPPED) if GCD keeps refusing; never aborts the run."""
    global calls, consecutive_fail
    if consecutive_fail >= MAX_CONSECUTIVE_FAILS:
        SKIPPED.append({'url': url, 'reason': 'skipped: GCD unavailable earlier in this run'})
        return None
    last = None
    for attempt in range(3):
        try:
            time.sleep(DELAY)
            calls += 1
            d = json.load(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60))
            consecutive_fail = 0
            return d
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            last = f'HTTP {e.code}'
        except Exception as e:
            last = str(e)[:120]
        wait = 30 * (attempt + 1)
        print(f'  warning: {last} on {url}, waiting {wait}s', flush=True)
        time.sleep(wait)
    consecutive_fail += 1
    print(f'  warning: skipping {url} after repeated {last}', flush=True)
    SKIPPED.append({'url': url, 'reason': last})
    return None


def series_entry(sid, s, **extra):
    e = dict(gcd_series_id=int(sid), name=s['name'], year=s['year_began'], year_ended=s.get('year_ended'),
             line=rules.line_of(s['name']), fmt=s['publishing_format'], binding=s['binding'],
             issues=s['active_issues'], desc=s['issue_descriptors'], notes=s['notes'])
    e.update(extra)
    return e


def main():
    full = '--full' in sys.argv
    out = sys.argv[sys.argv.index('--out') + 1] if '--out' in sys.argv else os.path.dirname(HERE)
    os.makedirs(ISS, exist_ok=True)
    cfg = json.load(open(CFG)) if os.path.exists(CFG) else {}
    # optional decisions exported from the app ({"approved": [gcd_series_id...], "rejected": [...]}), next to catalog.json
    dec_path = os.path.join(out, 'decisions.json')
    if os.path.exists(dec_path):
        dec = json.load(open(dec_path))
        for k in ('approved', 'rejected'):
            cfg[k] = list(cfg.get(k, [])) + list(dec.get(k, []))
    approved = {str(x) for x in cfg.get('approved', [])}
    rejected = {str(x) for x in cfg.get('rejected', [])}
    related = {str(x) for x in cfg.get('related', [])}
    sel = json.load(open(SEL)) if os.path.exists(SEL) else {}
    report = dict(new_series=[], new_suggested=[], new_issues=0)

    for sid in list(sel):
        if sid in rejected:
            del sel[sid]
        elif sid in approved and sel[sid].get('suggested'):
            sel[sid]['suggested'] = False
            sel[sid].pop('suggested_reason', None)

    # 1. discover
    print('discovering new series...', flush=True)
    for term in rules.SEARCH_TERMS:
        url = 'https://www.comics.org/api/series/name/' + urllib.parse.quote(term) + '/?format=json'
        while url:
            j = get(url)
            if not j:
                break
            for s in j['results']:
                sid = s['api_url'].split('/series/')[1].split('/')[0]
                if s['country'] != 'us' or rules.DARK_HORSE not in s['publisher'] or sid in sel or sid in rejected:
                    continue
                if rules.EXCLUDE.search(s['name']) and sid not in approved:
                    continue
                if rules.CORE.search(s['name']) or sid in approved:
                    sel[sid] = series_entry(sid, s, first_seen=str(datetime.date.today()))
                    report['new_series'].append(s['name'])
                else:
                    sel[sid] = series_entry(sid, s, line='Related', suggested=True, first_seen=str(datetime.date.today()),
                                            suggested_reason=f'Dark Horse series found by searching GCD for "{term}"')
                    report['new_suggested'].append(s['name'])
            url = j['next']
    for sid in related - set(sel):
        s = get(f'https://www.comics.org/api/series/{sid}/?format=json')
        if s:
            sel[sid] = series_entry(sid, s, line='Related', user_added=True)
    for sid in related & set(sel):
        sel[sid]['user_added'] = True
        sel[sid]['line'] = 'Related' if not rules.CORE.search(sel[sid]['name']) else sel[sid]['line']

    # 2. refresh issue lists of recently active series
    cutoff = datetime.date.today().year - 2
    print('refreshing active series...', flush=True)
    for sid, e in sel.items():
        recent = (e.get('year') or 0) >= cutoff or e.get('year_ended') is None and (e.get('last_issue_year') or 0) >= cutoff
        if full or recent or not e.get('checked'):
            s = get(f'https://www.comics.org/api/series/{sid}/?format=json')
            if s:
                keep = {k: e[k] for k in ('line', 'user_added', 'suggested', 'suggested_reason', 'first_seen') if k in e}
                sel[sid] = series_entry(sid, s, **keep)
                sel[sid]['checked'] = str(datetime.date.today())

    # 3. fetch new issue records
    todo = [u for e in sel.values() for u in e['issues']
            if not os.path.exists(os.path.join(ISS, u.split('/issue/')[1].split('/')[0] + '.json'))]
    print(f'fetching {len(todo)} new issue records...', flush=True)
    for u in todo:
        d = get(u)
        if d:
            iid = u.split('/issue/')[1].split('/')[0]
            json.dump(d, open(os.path.join(ISS, iid + '.json'), 'w'))
            report['new_issues'] += 1
            y = (d.get('key_date') or '')[:4]
            sid = d['series'].split('/series/')[1].split('/')[0]
            if y.isdigit() and sid in sel:
                sel[sid]['last_issue_year'] = max(int(y), sel[sid].get('last_issue_year') or 0)
    json.dump(sel, open(SEL, 'w'), indent=0)

    # 3b. stock covers from Comic Vine (only when CV_API_KEY is set)
    import comicvine
    report.update(comicvine.run(sel, CACHE, log=lambda m: print(m, flush=True)))

    # 4. build
    subprocess.run([sys.executable, os.path.join(HERE, 'build.py'), out], check=True)
    report['requests'] = calls
    report['complete'] = not SKIPPED
    report['skipped_count'] = len(SKIPPED)
    report['skipped_requests'] = SKIPPED[:100]
    if SKIPPED:
        # GitHub Actions shows this as a yellow warning on the run; the run itself still succeeds
        print(f'::warning::GCD refused or timed out on {len(SKIPPED)} requests; catalog written with what was fetched. See last_update.json.')
    report['date'] = str(datetime.date.today())
    json.dump(report, open(os.path.join(out, 'last_update.json'), 'w'), indent=1)
    print(json.dumps(report, indent=1))


if __name__ == '__main__':
    main()
