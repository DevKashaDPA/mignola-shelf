import os, sys, json
sys.path.insert(0, os.path.dirname(__file__))
import comicvine as m
cv = m.CV(os.environ['CV_API_KEY'], '/tmp/probe.json', 19, 40, print)
for q in ['Devil You Know', 'Beyond the Fences', 'Hellboy Winter Special', 'Occult Intelligence']:
    j = cv.get('volumes', filter='name:' + q, field_list=m.VOL_FIELDS, limit=100)
    for v in (j or {}).get('results', []):
        print(q, '|', v['id'], v['name'], v.get('start_year'), (v.get('publisher') or {}).get('name'), v.get('count_of_issues'))
j = cv.get('search', query='BPRD Devil You Know', resources='volume', field_list=m.VOL_FIELDS, limit=20)
for v in (j or {}).get('results', []):
    print('search |', v['id'], v['name'], v.get('start_year'), (v.get('publisher') or {}).get('name'), v.get('count_of_issues'))
j = cv.get('search', query='BPRD Devil You Know', resources='issue', field_list='id,issue_number,name,volume', limit=30)
for v in (j or {}).get('results', []):
    print('issue |', v['id'], v.get('issue_number'), v.get('name'), (v.get('volume') or {}).get('id'), (v.get('volume') or {}).get('name'))
