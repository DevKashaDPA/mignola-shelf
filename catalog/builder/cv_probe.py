import os, sys, json
sys.path.insert(0, os.path.dirname(__file__))
import comicvine as m
cv = m.CV(os.environ['CV_API_KEY'], '/tmp/probe.json', 19, 80, print)
for q in json.load(open(os.path.join(os.path.dirname(__file__), 'cv_audit_queries.json'))):
    j = cv.get('search', query=q, resources='volume', field_list=m.VOL_FIELDS, limit=10)
    rows = [v for v in (j or {}).get('results', []) if (v.get('publisher') or {}).get('id') == m.DARK_HORSE_CV]
    print('Q', q, flush=True)
    for v in rows:
        print('  |', v['id'], '|', v['name'], '|', v.get('start_year'), '|', v.get('count_of_issues'), flush=True)
