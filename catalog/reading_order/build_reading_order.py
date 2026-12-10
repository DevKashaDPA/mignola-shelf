"""Build reading_order.json for the app from order_spec.py and catalog.json.

Usage: python3 catalog/reading_order/build_reading_order.py [catalog.json] [reading_order.json]
Re-run after a catalog update. New issues that order_spec.py does not place yet are
listed at the end; the app shows them under "Not in the reading order" until they are added.
"""
import json, re, sys, os, importlib.util
here = os.path.dirname(os.path.abspath(__file__))
cat_path = sys.argv[1] if len(sys.argv) > 1 else 'catalog.json'
out_path = sys.argv[2] if len(sys.argv) > 2 else 'reading_order.json'
spec = importlib.util.spec_from_file_location('order_spec', os.path.join(here, 'order_spec.py'))
S = importlib.util.module_from_spec(spec); spec.loader.exec_module(S)
d = json.load(open(cat_path))
items = {i['id']: i for i in d['items']}
def num(i):
    m = re.match(r'\d+', str(i['number'] or '0')); return int(m.group()) if m else 0
main = [i for i in d['items'] if i['format'] in ('single', 'oneshot') and not i['variant_of']]
by_series = {}
for i in main: by_series.setdefault(i['series_id'], []).append(i)
for v in by_series.values(): v.sort(key=lambda i: (num(i), i['release_date'] or ''))
errors = []
def resolve(sel):
    if isinstance(sel, tuple):
        sid, nums = sel
        got = [i for i in by_series.get(sid, []) if num(i) in nums]
        if len(got) != len(nums): errors.append(f'{sid}: wanted {nums}, found {[num(i) for i in got]}')
        return [i['id'] for i in sorted(got, key=lambda i: nums.index(num(i)))]
    if sel.startswith('='):
        if sel[1:] not in items: errors.append('unknown item ' + sel[1:]); return []
        return [sel[1:]]
    if sel not in by_series: errors.append('unknown series ' + sel); return []
    return [i['id'] for i in by_series[sel]]
steps, where, era = [], {}, None
for n, b in enumerate(S.BLOCKS, 1):
    era = b.get('era', era)
    ids = [x for sel in b['sel'] + b.get('reprints', []) for x in resolve(sel)]
    for x in ids:
        if x in where: errors.append(f'{x} placed twice (steps {where[x]} and {n})')
        where[x] = n
    steps.append(dict(n=n, era=era, title=b['tpb'], conf=b['conf'], note=b.get('note'), missing=b.get('missing', False), collections=[], items=ids))
# collected editions
left_out = set(S.LEFT_OUT)
for i in d['items']:
    if i['format'] not in ('tpb', 'hc', 'omnibus') or i['variant_of'] or i['id'] in left_out: continue
    n = S.COLLECTION_STEPS.get(i['id'])
    if n is None:
        linked = [where[c] for c in (i.get('collects') or []) if c in where]
        n = min(linked) if linked else None
    if n is None: errors.append('collection with no step: ' + i['id']); continue
    steps[n - 1]['collections'].append(i['id'])
for s in steps: s['collections'].sort(key=lambda x: items[x]['release_date'] or '')
unplaced = [i['id'] for i in main if i['id'] not in where]
out = dict(version=d['version'], base='The Beat: Hellboy Universe Reading Order 2025 (TPB column), with Comic Book Treasury for later books',
           steps=steps, unplaced=unplaced)
with open(out_path, 'w') as f: json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
print(f'{len(steps)} steps, {len(where)} issues placed, {len(unplaced)} not placed yet')
for e in errors: print('  !', e)
for x in unplaced: print('  unplaced:', x)
