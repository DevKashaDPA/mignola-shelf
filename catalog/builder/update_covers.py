#!/usr/bin/env python3
"""Stock covers only: look up Comic Vine covers for the catalog already in the cache, rebuild
catalog.json and print how many items still have no stock cover. Does not call GCD.

  CV_API_KEY=... python3 update_covers.py [--out DIR]
"""
import json, os, sys, subprocess, datetime
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import comicvine

CACHE = os.path.join(HERE, 'cache')


def main():
    out = sys.argv[sys.argv.index('--out') + 1] if '--out' in sys.argv else os.path.dirname(HERE)
    sel = json.load(open(os.path.join(CACHE, 'selected.json')))
    report = comicvine.run(sel, CACHE, log=lambda m: print(m, flush=True))
    subprocess.run([sys.executable, os.path.join(HERE, 'build.py'), out], check=True)
    items = [i for i in json.load(open(os.path.join(out, 'catalog.json')))['items'] if not i.get('suggested')]
    missing = Counter(i['format'] for i in items if not i.get('cover_url_cv'))
    report.update(date=str(datetime.date.today()), items=len(items),
                  with_stock_cover=sum(1 for i in items if i.get('cover_url_cv')),
                  missing_by_format=dict(missing))
    lu = os.path.join(out, 'last_update.json')
    last = json.load(open(lu)) if os.path.exists(lu) else {}
    last['covers'] = report
    json.dump(last, open(lu, 'w'), indent=1)
    print(json.dumps(report, indent=1))
    print(f"::notice::{report['with_stock_cover']} of {len(items)} items have a stock cover; "
          f"{sum(missing.values())} still missing")


if __name__ == '__main__':
    main()
