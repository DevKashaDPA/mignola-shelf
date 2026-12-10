# Catalog builder

Monthly refresh, unattended, no API key, Python 3 standard library only:

    python3 update_catalog.py            # writes ../catalog.json, ../catalog_*.csv, ../last_update.json
    python3 update_catalog.py --full     # also re-reads every series, not just recently active ones
    python3 update_catalog.py --out DIR  # write output somewhere else

- cache/issues/ holds every GCD issue record already downloaded, cache/selected.json the series list. Commit both after a run so the next run stays incremental.
- If GCD keeps refusing (HTTP 429, timeouts), each request is retried 3 times and then skipped; after 5 skips in a row the run stops calling GCD, still writes the catalog from the cache, exits 0, prints a GitHub warning and lists skipped URLs in last_update.json ("complete": false). Skipped series are retried next run.
- A normal run makes about 90-150 requests (about 10 minutes). GCD allows roughly 15 requests a minute, so the script waits 3.5 s between requests and backs off on HTTP 429. Give CI a 60-minute timeout.
- config.json holds Udi's decisions as GCD series ids:
  - related: always include, line "Related", user_added true (The Foundry, Amazing Screw-On Head)
  - approved: accept a suggested series
  - rejected: drop and never suggest again
- rules.py: search terms, exclusions, which names are added automatically (CORE) and which become suggested.
- New series found by search: CORE name -> added; anything else (not excluded) -> suggested=true + suggested_reason.
- Limitation: GCD's API cannot search by creator, so a new Mignola series is only found if its title matches a search term.

Example GitHub Actions workflow (.github/workflows/catalog.yml):

    on:
      schedule: [{cron: '0 6 1 * *'}]
      workflow_dispatch:
    permissions: {contents: write}
    jobs:
      refresh:
        runs-on: ubuntu-latest
        timeout-minutes: 90
        steps:
          - uses: actions/checkout@v4
          - uses: actions/setup-python@v5
            with: {python-version: '3.12'}
          - run: python3 catalog/builder/update_catalog.py
          - run: |
              git config user.name "catalog-bot"; git config user.email "catalog-bot@users.noreply.github.com"
              git add catalog && git commit -m "Monthly catalog refresh" || echo "no changes"
              git push

## Stock covers (Comic Vine)
- Set the repository secret CV_API_KEY (Udi's free key from https://comicvine.gamespot.com/api/). Without it the step is skipped.
- Workflow step needs: `env: {CV_API_KEY: ${{ secrets.CV_API_KEY }}}`
- Comic Vine allows ~200 requests/hour, so each request waits 19 s (CV_DELAY) and a run makes at most 600 (CV_MAX_REQUESTS), about 3 hours. The first fill needs roughly 620 requests, so it may finish on a second run; progress is kept in cache/comicvine.json (commit it). Give the job timeout-minutes: 240.
- Items get cover_url_cv (medium image), cover_thumb_cv, comicvine_issue_id, comicvine_url, cover_cv_match (high/low volume match) and cover_cv_is_main_cover (true on variants, which show the main cover).

### Filling gaps (matcher v2, 2026-12)
- Most missing covers were matching failures, not missing art: GCD writes "B.P.R.D., Plague of Frogs" or "Sir Edward Grey, Witchfinder: ..." where Comic Vine has "B.P.R.D.: Plague of Frogs" / "Witchfinder: ...". The matcher tries several spellings, then Comic Vine search, and prefers the volume whose issue count fits.
- Series the old matcher missed are retried once automatically (cache entries without "v": 2).
- Trades that GCD groups in one series (Hellboy TPB 1-12, B.P.R.D. TPB 1-15...) are looked up one by one by title; a volume with more than 3 issues is never used for a trade, so a trade never shows the cover of the mini-series it collects. Results: cache keys "issue:<gcd issue id>"; fetched volumes: "vol:<cv volume id>".
- Variants show their main issue's cover (cover_cv_is_main_cover true) until you add your own photo.
- Covers only, without touching GCD: `CV_API_KEY=... python3 update_covers.py --out ../..`, or GitHub > Actions > "Fill missing covers" > Run workflow.
- cv_overrides.json: hand-checked Comic Vine volumes from the 2026-12-07 audit of every title still without a cover ("series", "issues", and "reprints" = later editions shown with the first edition's cover, cover_cv_match "reprint"). Add a line there when a new title is matched wrongly.
- One-shots: GCD numbers Dark Horse one-shots by their place in a line ("[12]"); Comic Vine calls them #1. A one-issue catalog series takes the one-issue volume whatever the number.

## Reading order

`reading_order.json` (repo root) drives the Collection tab's "Reading order" view. After a catalog
refresh, rebuild it with:

    python3 catalog/reading_order/build_reading_order.py catalog.json reading_order.json

New issues that `catalog/reading_order/order_spec.py` does not place yet are printed as "unplaced" and
show in the app under "Not in the reading order" until a line is added for them in order_spec.py.
