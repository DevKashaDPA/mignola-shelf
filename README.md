# Mignola Shelf

Phone app (installable web app) that tracks a Hellboy / Mignolaverse comic collection.

- Scan: point the camera at the barcode on the cover. Dark Horse barcodes carry the issue
  number in the small 5-digit add-on, so the app knows the exact issue. Trades are matched by ISBN.
- No barcode, or an old one: take a photo of the cover. The app reads the cover text and offers matches.
- Unknown barcode: pick the comic once, and the app remembers that barcode and its series.
- Collection tab: progress per series. Missing tab: what is left, shareable as text.
- Settings: whether a trade counts for the issues inside it, whether variant covers count,
  backup / restore, CSV export, load a new catalog.

All data stays on the phone (IndexedDB). The catalog is `catalog.json` next to `index.html`.

## Run locally
    python3 -m http.server 8000   # then open http://localhost:8000

The live camera needs https (or localhost). Hosting the folder on any static https host works.

## Monthly catalog refresh
`.github/workflows/catalog.yml` runs on the 1st of every month (and on demand from the Actions tab).
It rebuilds `catalog.json` from the Grand Comics Database with `catalog/builder/update_catalog.py`
and commits it; the app picks up the new catalog the next time it opens.
Put `decisions.json` (Settings > "Export title decisions") in the repo root to teach the builder
which suggested titles you accepted or rejected.
