# Mac's Nut Drop Marker (Agronica)

Mobile web app (PWA) for rating macadamia **nut drop** and the drop in yield, block by block. Part of the
**AgronicaWorld** toolbox by Agronica Pty Ltd (Bundaberg / Alloway QLD). Australian English.

This is a standalone copy of Mac's Yield Marker. The name, export slug (`ndm_` / `macs-nut-drop-marker`) and
storage prefixes (`ndm-` in localStorage, `ndm-` / `macs-nut-drop-marker` in the Cache API) are all different, so
both apps can be installed on the same phone without sharing marks, queues or map tiles. GitHub Pages is one
origin, so the prefix is what keeps them apart. This app does not use IndexedDB.

Built for **driving down the rows**: huge one-tap nut-drop buttons with beep / vibration / colour-flash confirmation,
a GPS tree counter that prompts for a 1–5 drop rating every 10 trees, and a heat map of each block (green = minimal
drop, red = severe). Ground photos count fallen nuts and convert to nuts/m², dropped kg/ha and kg/tree. Data is
exported as KML / CSV, and uploads to AgronicaWorld tagged `appVersion: ndm-v1` (queued offline).

The Photo tab's **AI count** is the same AgronicaWorld vision endpoint as the yield marker, with metadata
`mode=ground-nuts` and `context=nut-drop` so the server can tell a ground count from a canopy count. See
[AI count](#ai-count).

## Features

- **Session start/stop** with GPS (`watchPosition`, track point every 2 s), block name, variety
  (A4, A16, A38, 741, 344, 246, 816, 842, 660, A203, MCT1, P, G, J, R, 47, Other), screen wake lock.
- **Primary screen = nut drop rating.** Five full-width buttons, worst at the top: SEVERE / HEAVY / MODERATE / LIGHT / MINIMAL
  (ratings 5..1). 1 = trace nuts on the floor, 5 = a severe drop with a lot of yield on the ground. Green is little drop,
  red is severe. One tap saves a mark at the current GPS point with row, tree, heading, and an indicative dropped t/ha.
- **Rows:** big - / + row control; *Auto row* (Menu) adds 1 when GPS sees a U-turn at the row end. Changing row resets the tree count.
- **Tree counting + 10-tree prompts:** trees = distance travelled along the row / tree spacing (default **3 m**, row spacing
  **8 m**, set per block in Menu). Every N trees (default 10, Menu, 0 = off) the phone beeps + vibrates and shows five huge 1-5 nut-drop buttons.
  One tap saves a mark with `treeFrom`, `treeTo`, `row`, `estimate`. **SKIP** (or ignore it: it closes after 25 s). GPS never stops.
  **TREE +1** is the manual override.
- **Skipped / missed segments** are saved with `interpolated: true`; their value is the inverse-distance-weighted
  average of real marks within ~80 m and is recomputed as new marks arrive, so the heat map has no gaps. Shown faded/dashed.
- **Count / bin weight** (secondary screen, built to grow): nut count or bin/bag weight in kg on a big one-hand keypad, saved at the GPS point.
- **Photo Count** (Photo tab, v3 filter bench): take/choose a photo (tagged with GPS, row, tree), shoot it live, or tap a
  thumbnail on the camera roll. Everything runs on-device in a canvas pipeline. The screen is a *filter bench*: **nine
  filter modes**, **ten live sliders**, **named presets**, and **three view tabs** (Original / Highlight / Compare with a
  swipe divider) with a live count badge on the photo.

  | Filter | How it decides a pixel is a nut |
  |---|---|
  | **Green husk** | hue window (soft-edged) x saturation x brightness x excess-green `(2g-r-b)`: yellow-green husk, not blue-green leaf |
  | **Brown** | orange-brown hue with moderate saturation, excluding near-black and blown-out highlights (mature/fallen nuts) |
  | **Shape** | brightness minus a wide local mean (top-hat): bright round blobs on a darker canopy, colour-blind |
  | **Sat + value** | requires *both* high saturation and high brightness (waxy husk) inside the husk hue window, so matte/dusty leaf and deep shade drop out |
  | **Hue band** | your own hue window from the Hue min/max sliders - the one to reach for when a block has a colour cast |
  | **LAB a/b** | CIE L\*a\*b\*: high b\* (yellow) and high L\* (light) pick the husk; a\* keeps green leaf and brown nut apart |
  | **ExG / blue** | excess-green `(2g-r-b)` and `(g-b)` ratios, so shiny leaves reflecting sky are rejected |
  | **Otsu auto** | Otsu threshold finds the nut/leaf break from this photo's own histogram; the threshold slider biases it either way |
  | **Edge / circle** | top-hat **plus a fast radial symmetry transform** (FRST votes along gradient directions per candidate radius), so a partly hidden nut that only shows an arc still scores |

  Sliders (all live): **Threshold, Hue min, Hue max, Saturation, Brightness, Min nut size, Max nut size, Roundness/fill,
  Smoothing, Only show best N**. Presets save the whole set per block/variety: four built in (**Green husk sunny**,
  **Green husk overcast**, **Brown fallen**, **Dense canopy**) plus any you save with a name (e.g. "Block 7 A16 sunny").
  Touching nuts are separated with a distance transform + non-maximum suppression; a centre-vs-ring contrast test rejects
  patches of self-similar leaf texture. Tap a circle to remove it, tap a nut to add one.

  **Ground sample** (under the canopy, not the whole orchard floor): nuts in the photo ÷ the framed area in m²
  (default **2.0 m²**) = **nuts/m²** where nuts actually fall. A canopy drop strip (default **3.0 m**, never wider than
  the row) is the only part of the row that receives nuts. On an 8 m row that is 3 / 8 = **37.5%** of the floor
  (**3,750 m²/ha**). The readout shows `Drop strip: 3 m of 8 m row (38%)`. Dropped kg/ha NIS = nuts/m² × 10,000 ×
  (drop width / row spacing) × grams / 1000, which equals kg/tree × trees/ha. kg/tree uses the strip × tree spacing
  (default 3 m × 3 m = 9 m²/tree), not the whole bay. Worked example: **15 nuts**, 2.0 m², 3 m strip, 8 m × 3 m,
  7.5 g → **7.5 nuts/m²**, **68 nuts/tree**, **0.51 kg/tree**, **211 kg/ha (0.21 t/ha NIS)**. A phone that still has
  the old untouched default of 1 m² (saved before drop width existed) is moved to 2.0 m² and 3.0 m the first time it
  opens. NIS weight defaults to 7.5 g — weigh 100 nuts from the block, or press **Agronica size calculator** under the grams
  box. The Agronica nut size calculator (offline, `nutsize.js` + `data/nut_size_weight_index.json`, precached) estimates
  NIS grams from a mean diameter (14–32 mm), a WMO/AMS processor band (18–20, 20–22, 22–24, 24–26, 26+), or a
  count/% mix of those bands. The model is `weight_g = a * d^3` at 10% moisture (`a = 0.0004985444565137446`), with a
  thin-to-thick shell envelope, optional 1.5% moisture and fresh curves, nuts/kg and a modelled kernel weight. Diameters
  outside 20–28 mm are flagged as extrapolated. **Use weight** writes the grams into the NIS field and the drop estimate
  updates immediately; typing grams yourself switches back to a manual weight. The chosen grams, diameter, band and
  source are stored on the mark and round-trip through KML and CSV (`nis_g`, `nis_diameter_mm`, `nis_size_band`,
  `nis_source`). They are not added to the AgronicaWorld upload, which keeps the existing mark contract. Saved as a mark with `photoCount`,
  `nutsPerM2`, `estNutsPerTree`, `kgPerTree`, `estKgHa`, `dropTHa`, `areaM2`, `dropWidthM`, `photoFilter`, `photoPreset` and a 1–5
  drop rating from the measured t/ha (under 0.25 = 1 Minimal, 0.25–0.8 = 2 Light, 0.8–1.6 = 3 Moderate, 1.6–3 = 4 Heavy,
  3 and over = 5 Severe). The default filter preset is **Ground nuts** (brown / husked nuts on soil, mulch or grass).

- **AI count (v4) - a second opinion next to the on-phone filters.** The **AI count** button sends the photo to the
  AgronicaWorld vision endpoint (`AI_COUNT_URL`, server-side OpenAI model - **no API key ever lives in this app**) and
  draws what the model found as violet circles on the same photo. See "AI count" below for the contract, cost and limits.

  **Performance:** the photo is decoded once, EXIF-corrected, and kept as a working copy of at most 1280 px on the long
  edge. While a slider moves, detection runs on a ~480 px preview copy, coalesced to **one pass per animation frame**
  with a generation counter so only the newest result is painted; ~200 ms after the last change one full-resolution pass
  replaces it. Taps are ignored while a pass is queued, so a tap can never land twice or race the detector.

  **Glitch fixes in v3** (the "a bit more glitchy" report): the camera stream is stopped on tab change, on
  `visibilitychange`, on `pagehide` and when the file picker opens (`track.stop()` + `srcObject = null`, no leaked
  tracks, auto-restart on return); permission denial and re-entry are handled with a clear message; EXIF orientation is
  applied via `createImageBitmap({imageOrientation:'from-image'})` so portrait phone photos are never sideways; the canvas
  backing store follows `devicePixelRatio`; double/rapid taps are de-duplicated by a per-point lockout and the
  one-tap-one-nut rule; stale async results are dropped by a generation counter; retakes release the previous
  `ImageBitmap`; the results panel and preset `<select>` are only rewritten when their content actually changes (no
  re-render loop, no layout shift); the photo/tabs/count block is sticky so sliders and the result are visible together.

- **Undo** last mark; **edit / delete** any mark (Summary list, or tap a dot on the map -> Edit).
- **Drop map:** Esri World Imagery satellite tiles (vendored Leaflet), smooth IDW heat layer on a canvas + dots.
  Views: *Rating* (green minimal → amber → red severe), *t/ha* (dropped NIS), *kg*, *Estimate*, *Count*. More drop is red.
  Follow me, Fit, and *Save area offline*; viewed tiles are cached by the service worker.
- **Export** KML (per-placemark aabbggrr colours + full ExtendedData round-trip + GPS track) and CSV; Web Share API
  where available, otherwise a download. **Import / merge** KML or CSV from another person with de-duplication (by id,
  or same time/place/value).
- **Summary:** counts per rating, average rating, estimates (+ interpolated), counts, total and average weight; per session or all.
- **Nut drop in yield** (Summary, the line on the Mark screen, map popups, CSV): each 1–5 rating stands for an indicative
  dropped t/ha NIS (0.10 / 0.50 / 1.20 / 2.20 / 4.00). A ground count replaces that with the measured t/ha. The block
  average is the dropped yield. Set **block area (ha)** for total tonnes, and **expected yield (t/ha NIS)** for % yield loss
  (`dropped ÷ expected`). Both are optional and stored per block.
- About Agronica page, **Macca the Nut Drop Helper** (offline FAQ), discreet cycling ad strip (`ads.json`, no pop-ups).
- Offline PWA: versioned cache, network-first app shell, auto-reload on update (deferred while GPS is running).

## CSV columns

`time, lat, lon, accuracy_m, block, variety, row, tree, tree_from, tree_to, rating, rating_1to5, estimate, count,
weight_kg, heading, interpolated, photo_count, est_nuts_per_tree, est_kg_ha, dropped_t_ha, nuts_per_m2, kg_per_tree,
area_m2, drop_width_m, yield_loss_pct, nis_g, nis_diameter_mm, nis_low_g, nis_high_g, nis_size_band, nis_source, nis_mix, session, id, app`

`app` is `macs-nut-drop-marker`. Filenames are `ndm_<block>_<stamp>.csv` / `.kml`. Rating labels are Minimal, Light,
Moderate, Heavy, Severe (1–5). `est_kg_ha` is **dropped** kg/ha NIS from a ground count. `yield_loss_pct` is filled when
the block's expected yield is set.

## AgronicaWorld upload payload

`upload.js` keeps a localStorage queue (survives offline/reloads), retries with exponential backoff (30 s doubling to
30 min, honouring `Retry-After`), and uses a random UUID `deviceId`. Upload is switched on by setting `INGEST_URL` and
`INGEST_KEY` in `config.js` (live: `https://170-64-148-102.sslip.io/api/yield/submit`).

`POST {INGEST_URL}` with header `X-Ingest-Key: <key>`, `Content-Type: application/json`. The body is **flat** - one
session per request, no nested `session` object:

```json
{
  "deviceId": "6f1c...-uuid", "appVersion": "ndm-v1", "sessionId": "s-lzx3k2", "submittedAt": "2026-11-04T00:30:00.000Z",
  "farm": "optional", "block": "optional", "variety": "optional", "contact": { "name": "optional", "email": "optional" },
  "marks": [
    { "id": "y...", "t": "2026-11-04T00:12:03.000Z", "lat": -24.98, "lon": 152.38, "acc": 3.2, "row": "12",
      "rating": 4, "binWeightKg": 412.5, "heading": 91,
      "treeFrom": 11, "treeTo": 20, "estimate": 4, "interpolated": true,
      "photoCount": 37, "estNutsPerTree": 370, "estKgHa": 868 }
  ],
  "track": [ { "lat": -24.98, "lon": 152.38, "t": "2026-11-04T00:12:00.000Z" } ]
}
```

- `sessionId` is sanitised to `[A-Za-z0-9._:-]`, max 64 chars (`s lzx3k2` -> `s-lzx3k2`). `appVersion` max 32.
- `appVersion` is `ndm-v1`, which is how a submission is tagged as nut-drop data without adding fields the ingest does not list.
- `t` is ISO 8601 UTC. `rating` is an integer 1-5 (1 Minimal, 2 Light, 3 Moderate, 4 Heavy, 5 Severe). A 10-tree rating is
  itself 1-5, so `rating = estimate`; interpolated values are rounded to the nearest rating and `estimate` keeps the decimal.
- Required: `id, t, lat, lon, rating`. Optional: `acc, row (string), binWeightKg, heading, treeFrom, treeTo, estimate,
  interpolated, photoCount, estNutsPerTree, estKgHa`, plus the session `track` (lat/lon/t, max 20 000 points; sent once
  per new stretch of GPS track and downsample-capped).
- The app's internal `tree` and `count` fields are **not** sent (the server does not list them); they stay on the phone
  and in the KML / CSV export.
- Marks are re-sent with the same `id` when edited or when an interpolated value is filled in, so the server **upserts
  by `id`**. A no-op resend answers `received: 0`, which counts as success.
- Marks with no rating (count/weight only, or interpolated with no neighbours yet) stay in the app and in CSV/KML but are
  not sent as rating marks; they upload separately as bin weights (`/api/yield/bins`) and are re-queued if you later give
  them a rating. If you want a rating for a count-only mark, edit it and pick one.
- Batches respect the server caps: **5000 marks and 1 MB per request** (`upload.js` splits larger queues, keeping the
  JSON body under ~950 kB). Up to 20 bins per flush (server: 300 bins/hour per device).
- Response: `{ ok, received, matched: {"<block>": count}, unmatched: k }`. The Summary tab and the Menu sheet show the
  last response: received count, matched block counts and how many marks fell outside a block (`unmatched`).
- Errors: 400 names the offending field (shown in the status line, queue kept), 401 = wrong `X-Ingest-Key`, 429 and 5xx
  back off (honouring `Retry-After`) without dropping anything. Rate limits: 120 requests / 10 min per IP, 60 submits /
  hour per device.

Bin weights go to `POST /api/yield/bins` (derived from `INGEST_URL`, or `BINS_URL`):
`{ deviceId, sessionId?, block?, binId?, weightKg, t, lat?, lon? }` (lat and lon together). The app has no bin UI yet;
the queue code is in place for when it does.

CORS on the ingest allows only `Origin: https://jonathanagronica.github.io`, so a real fetch test has to run from the
live site (`tests/e2e-live.test.js`), not localhost.

## AI count (v4)

A second opinion alongside the on-phone filters. Press **AI count** on the Photo tab; the phone shows a spinner and
"Asking AI...", uploads a downscaled copy of the photo to AgronicaWorld, then draws the model's detections as **violet
dashed circles** over the photo. The **on-phone filters never stop working**: both counts are shown side by side
(`On-phone 38` / `AI 9`) and you pick which one the mark saves. Tap a violet circle to remove it or tap a nut to add one -
the *corrected* AI count is what goes into the mark and the upload.

**Endpoint** `POST https://170-64-148-102.sslip.io/api/yield/ai-count` (set in `config.js` as `AI_COUNT_URL`; blank
disables the button and leaves the rest of the app untouched).

| | |
|---|---|
| Headers | `X-Ingest-Key: <INGEST_KEY from config.js>`, `Origin: https://jonathanagronica.github.io` |
| Body | `multipart/form-data`: `image` = JPEG/PNG/WebP, the capture downscaled on the phone to **1600 px long edge, quality 0.85** (<= 6 MB image, <= 8 MB body) |
| Optional fields | `deviceId` (UUID), `sessionId`, `block`, `variety`, `row`, `treeFrom` + `treeTo` (together, `treeTo >= treeFrom`), `coverPct` (0-100, **not sent** by this app — that is a canopy fraction), `rowSp`, `treeSp` (0.5-50 m), `nisG`, plus `areaM2` (ground sample, m²), `dropWidthM` (canopy drop strip, m), `mode` (`ground-nuts`) and `context` (`nut-drop`). Unknown extras are only sent when set; blank optionals are omitted. |
| Response | `{ ok, count, confidence, detections: [{x,y,r}] (0..1; r is a fraction of width, omitted above 500 nuts), nutsPerTree (null without tree numbers), kgHa (null unless coverPct + rowSp + treeSp), model, note }` |
| Errors | 400 names the bad field, 413 too big, 415 wrong content type, 429 + `Retry-After`, 502 OpenAI failure, 503 no key |
| Limits | 30 calls / device / hour, 60 / IP / hour |

**Cost:** about **3.1 US cents per photo** on the default model (~9c at around 500 detected nuts); cheaper models about
**0.3c**. It is charged to **Agronica's OpenAI account**, not to the phone. Because of that the app:

- shows a one-off plain-language line before the first call - *"About 3c per photo, charged to Agronica's OpenAI
  account"* - with **don't show again** (remembered on the phone), and asks for a second tap the first time;
- keeps a **running counter of AI counts from this phone** and the running cents, under the button and in storage
  (`ndm-ai-stats-v1`), so nobody is surprised by spend. The cost notice flag is `ndm-ai-notice-v1`.

**Behaviour, including when things go wrong:**

- **503** (no OpenAI key on the server yet, the current live state) - *"AI counting is not switched on yet - add the
  OpenAI key in AgronicaWorld"*. The on-phone count stays exactly where it was.
- **429** - *"Too many AI counts - wait N s, or carry on with the on-phone count"* (`Retry-After` when the server
  exposes it, otherwise the seconds named in the error text, otherwise 60 s).
- **413** - the photo is retried **once**, smaller (1200 px, quality 0.8).
- **502 / network / timeout** - *"...the on-phone count is still here"*; nothing is lost and the busy state clears.
- The AI result is dropped if a different photo is loaded while the model is thinking (generation counter), and a
  second tap while it is busy is ignored.

**Mark + upload:** the mark's `photoCount` is the count you selected (corrected AI count when AI is selected), and the
mark also records `photoCountSrc` (`phone` | `ai`), `aiCount` (raw model count), `aiPhotoCount` (corrected), and, when
available, `aiKgHa`, `aiNutsPerTree`, `aiConfidence`, `aiModel` and `phoneCount`. Those AI fields are optional and
additive: uploads from v3 marks are unchanged. Estimate on the card: the AI card shows the server's own
`nutsPerTree`/`kgHa` when the server sends them (it will not, unless `coverPct` was posted). The nut-drop panel below
recomputes from the count you selected with the ground sample area, the canopy drop strip, the 8 m × 3 m spacing and the NIS weight, so a tap
correction moves the saved kg/ha immediately.

`aicount.js` holds the downscale, the POST, the error wording, and the spend bookkeeping; `photo.js` owns the UI state
(overlay, side-by-side selector, save). Tests stub the endpoint - `tests/ai.test.js` never touches the real one.

**Live status (2026-11-05):** the endpoint answers `503 {"ok":false,"error":"AI nut counting is not configured (no
OpenAI key set)"}` until Jonathan sets the OpenAI key server-side; the app shows the "not switched on yet" message and
the Photo tab behaves exactly as in v3. A live check from the deployed site (button -> cost notice -> call -> 503
message, on-phone count of 30 kept, no page errors) is in the v4 report. The AI ingest also accepts the new optional
mark fields (`photoCountSrc`, `aiCount`, `aiPhotoCount`, `aiKgHa`, `aiNutsPerTree`, `aiConfidence`, `aiModel`):
verified with one `TEST-agent-check-yield` / `TEST` block probe, which the server stored as `unmatched` (no block named
TEST) - no real farm data was touched.

## Files

`index.html`, `style.css` (shared Agronica style) + `yield.css`, `yield.js` (nut-drop ratings, colours, KML/CSV, merge, interpolation, summary, dropped t/ha),
`ymap.js` (Leaflet map + IDW heat layer), `app.js` (session, GPS, rows/trees, prompts, pad, export/import), `photocount.js`
(the nine-filter detector, Otsu, FRST circle finder and yield maths - pure, no canvas, so Node tests run it directly),
`nutsize.js` (Agronica NIS size-to-weight model, processor bands and the graph; data in `data/nut_size_weight_index.json`),
`photo.js` (Photo tab: decode/EXIF, preview + full passes, mask painting, taps, presets, camera lifecycle, AI overlay, size calculator),
`aicount.js` (AI count: 1600 px downscale, multipart POST, error wording, spend counter), `upload.js`,
`config.js`, `extras.js` (About, Macca, ads), `sw.js`, `manifest.json`, `ads.json`; `tests/synth.js` is the synthetic
canopy generator used by the pure-logic tests.

`tools/build-icons.py` rebuilds `icons/` from the CC0 photo (`tools/macadamia-nut-912598.jpg`) and the Agronica mark
(`tools/mark.png`), the same treatment as the mistletoe app's icon; `tools/icon-preview.png` shows the result.

## Tests

```
python3 -m http.server 8231 &
NODE_PATH=/path/to/node_modules(puppeteer-core, @xmldom/xmldom) node tests/logic.test.js
NODE_PATH=... node tests/nutsize.test.js
NODE_PATH=... node tests/nutsize-ui.test.js [baseUrl] [screenshotDir]
NODE_PATH=... node tests/ui.test.js [baseUrl] [screenshotDir]
NODE_PATH=... node tests/upload.test.js [baseUrl]      # stub AgronicaWorld endpoint: flat schema, 1 MB/5000 caps, 400/401/429/503, bins, matched/unmatched
NODE_PATH=... node tests/ai.test.js [baseUrl] [shotDir] # stub AI endpoint: 1600 px downscale (asserts the posted bytes),
                                                       # detections overlay, 503/429/413-retry/502/network, tap correction,
                                                       # saved mark + upload payload, both counts, cost notice + counter
NODE_PATH=... node tests/e2e-live.test.js [liveUrl] [--reuse]
                                                       # LIVE end-to-end: ONE test mark through the real queue against the real
                                                       # ingest (saved in tests/.e2e-last.json; --reuse resends it, received:0)
NODE_PATH=... node tests/shots-map.js [baseUrl] [outDir]  # map screenshots over real Esri imagery (needs internet)
NODE_PATH=... node tests/offline.test.js [baseUrl]     # service worker serves the shell with the network off
```

`tests/ui.test.js` drives a 390 x 844 headless Chrome with simulated GPS along a row: layout overlap check, ratings,
10-tree prompts (tap / skip / interpolation), Tree +1, rows, keypad, undo/edit/delete, map colours + heat layer,
KML/CSV export and re-import de-dup, upload-off status, About/Macca, ads, then the v3 photo bench on four CC photos
(`tests/photos/CREDITS.md`): all nine filters, all ten sliders dragged one by one with the count and preview checked
after each, `best N`, one-tap-one-nut and double-tap protection, taps during a queued pass being ignored, a photo
swapped mid-pass, presets (built-in + a saved one), the saved mark and its upload payload, the camera lifecycle
(start / tab-out stop / re-entry / background stop / permission denial), EXIF orientation and retake bitmap release,
plus a no-overlap / no-off-screen layout pass on the photo screen at 390 x 844 and 360 x 640.
`tests/logic.test.js` additionally runs the pure detector over a synthetic canopy suite (`tests/synth.js`): green nuts,
brown nuts, a touching cluster, half-hidden nuts and three nut-free leaf-clutter frames, asserting sane counts, no absurd
counts, slider effects, preset behaviour and a per-pass time budget.
`tests/ui.test.js`, `tests/upload.test.js` and `tests/ai.test.js` stub `config.js` so a test run never posts to the live
ingest or the live AI endpoint.
Satellite tiles are stubbed locally (`tests/tile-stub.js`).

## Photo Count accuracy (test photos, v3; the on-phone numbers below are unchanged in v4)

Four CC photos of nuts on the tree (`tests/photos/`, credits there), run through the app at its real working size
(1280 px long edge) with default slider positions. p1 is one sparse cluster, p2 hanging racemes on dark foliage, p3 a
dense canopy, p4 a close-up of one big cluster (~15-20 nuts actually visible).

| photo | Green husk | Shape | Otsu auto | Edge / circle | Dense canopy preset (best 40) | read |
|---|---|---|---|---|---|---|
| p1 sparse cluster, bright bokeh | 30 | 39 | 5 | 24 | 3 | **under**-counts with Otsu, over-counts on bokeh |
| p2 hanging racemes, dark foliage | 99 | 41 | 40 | 34 | 14 | over-counts on green husk, shape/Otsu closest |
| p3 dense canopy, nuts among bright leaves | 95 | 107 | 44 | 73 | 11 | hard scene: every filter over-counts or misses |
| p4 close-up of one cluster | 38 | 89 | 33 | 56 | 17 | **Dense canopy preset is closest** (~17 vs ~15-20) |

What the synthetic suite asserts (and the numbers above confirm):

- **Clean clusters are exact.** Green husk finds 12/12 green nuts, Brown finds 8/8 mature nuts, and a tightly touching
  cluster of 7 is split into 6-7 circles rather than merged. A half-hidden nut (arc only) is found by Shape and
  Edge/circle.
- **No filter invents a crowd.** On leaf-only frames built from overlapping leaves, veins and shiny tips (no nuts at
  all), the well-behaved filters stay in the low teens and nothing approaches one "nut" per 30x30 px. `Brown` reports
  zero false positives on green foliage, which makes it the safest filter for mature/fallen counts.
- **Honest limits.** On a busy canopy (p2/p3) the colour filters still over-count two to five times. Bokeh, sunlit leaf
  faces and overlapping husks all look like nuts to a per-pixel colour test. `Dense canopy` (Otsu + best-40) is the
  most conservative and is what we would reach for on a hard scene, at the cost of missing real nuts. Calibrate each
  block against a few counted clusters, and treat every saved kg/ha as **indicative only** - it is scaled up by the
  sample area and the NIS weight, so a 2× count error is a 2× drop error. Treat every saved t/ha as indicative.

**Performance (headless Chrome, 6x CPU throttle):** a 480 px preview pass takes ~150-270 ms per filter, and slider
input is coalesced to one pass per animation frame with the last result winning; a 1280 px full pass takes ~1.1-2.0 s
and runs ~200 ms after the last change, never on every input event. The photo stays interactive throughout because
detection is synchronous per frame and taps are gated while a pass is pending.

## Credits

- **App icon photo:** "Macadamia-nut-912598.jpg" (macadamia nuts on drying racks) by **Joseph Hill**, Wikimedia Commons,
  **CC0 1.0** - https://commons.wikimedia.org/wiki/File:Macadamia-nut-912598.jpg - cropped, recoloured and overlaid with the Agronica mark.
- Satellite imagery © Esri and partners. Leaflet (BSD-2). Test photos: see `tests/photos/CREDITS.md`.

© Agronica Pty Ltd · 4468 Goodwood Road, Alloway QLD 4670 · (+61) 475 570 872 · jonathan@agronicaag.com
