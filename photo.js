/* Ground nut count: capture / choose a photo of fallen nuts (or live camera), tune the filters, tap to correct,
   convert the count into nuts/m² under the canopy, dropped kg/ha and kg/tree, and save as a nut-drop mark.
   "AI count" sends a downscaled JPEG to YM_CONFIG.AI_COUNT_URL (AgronicaWorld, off while blank) for a second
   opinion, draws the returned detections on top, and lets the user correct them by tapping. Both counts are shown
   side by side and the selected one (on-phone or AI, corrected) is what the saved mark and the upload carry.

   Performance model (this is what keeps slider drags smooth on a phone):
     - the photo is decoded once, EXIF-corrected, then kept as a downscaled working copy (<= 2000 px long edge);
     - a detection pass runs on a *preview* copy (<= 480 px long edge) while a slider moves, coalesced to one
       pass per animation frame, and only the latest request may write its result (generation counter);
     - when the user lets go, one full-resolution pass replaces the preview; taps are ignored while a pass is running
       so a tap can never land twice or race a detection.
     The default count is the two-class ground detector (fresh green husk / old bleached shell). The filter bench
     is still there for a manual pass. Switching Fresh / Old / Both only changes which circles are drawn.
     The canvas zooms 1×–5× (pinch, wheel, or − / +). Taps are mapped back through that transform, and a drag is
     never a tap. Checked photos go to IndexedDB (training.js) and each add/remove gently retunes the ground gates. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); }, PC = window.PhotoCount, Y = window.YM, App = window.App;
  var SKEY = 'ndm-photo-settings-v1', PKEY = 'ndm-photo-presets-v1', PREVIEW = 480;
  var WORK = (PC && PC.WORK) || 2000;   // long edge of the working copy (detection + saved mark maths)
  var FILTER_LABEL = { green: 'Green husk', brown: 'Brown nut', shape: 'Shape / blob', satval: 'Saturation + value', hueband: 'Hue band',
    lab: 'LAB a/b', exg: 'ExG vs blue', otsu: 'Otsu auto', edge: 'Edge / circle' };
  var FILTER_NOTE = {
    green: 'Yellow-green husk still on the tree. Not the usual choice for nuts already on the ground.',
    brown: 'Fallen macadamia nuts on soil, mulch or grass: orange-brown husk or shell, moderate saturation, neither black nor blown out. The default for ground counts.',
    shape: 'Round blobs that stand out from the orchard floor (top-hat: brightness minus a wide local mean). Ignores colour, so it still sees pale kernels on dark mulch.',
    satval: 'Bright waxy husk vs matte leaf: needs BOTH high saturation and high brightness, so dusty leaves and dark shade drop out.',
    hueband: 'Your own hue window (Hue min / Hue max sliders) - the one to reach for when a block has a colour cast.',
    lab: 'CIE LAB separation: high b* (yellow) and high L* (light) pick the husk, with a* keeping green leaf and brown nut apart.',
    exg: 'Excess-green minus blue: (2g-r-b) and (g-b) ratios, so shiny leaves reflecting sky (blue) are rejected.',
    otsu: 'Otsu auto-threshold: finds the cut between nut and leaf from this photo\'s own histogram. Threshold slider biases it.',
    edge: 'Edge / circle: bright top-hat plus radial symmetry (FRST) so partly hidden nuts that only show an arc still count.'
  };
  var PRESETS0 = [
    { name: 'Ground nuts', o: { filter: 'brown', thr: 22, minR: 8, maxR: 70, round: 28, smooth: 28, topN: 0, sat: 18, bri: 16 } },
    { name: 'Brown on mulch', o: { filter: 'brown', thr: 32, minR: 10, maxR: 60, round: 40, smooth: 35, topN: 0, sat: 24, bri: 18 } },
    { name: 'Brown fallen', o: { filter: 'brown', thr: 25, minR: 10, maxR: 70, round: 30, smooth: 30, topN: 0 } },
    { name: 'Green husk sunny', o: { filter: 'hueband', thr: 48, hMin: 46, hMax: 104, sat: 24, bri: 26, minR: 14, maxR: 80, round: 45, smooth: 25, topN: 0 } },
    { name: 'Green husk overcast', o: { filter: 'satval', thr: 35, sat: 30, bri: 22, minR: 12, maxR: 80, round: 35, smooth: 40, topN: 0 } },
    { name: 'Dense canopy', o: { filter: 'otsu', thr: 55, minR: 10, maxR: 46, round: 60, smooth: 35, topN: 40 } }
  ];

  var st = {
    W: 0, H: 0, px: null,          // working copy (<= 2000 px long edge), RGBA
    pw: 0, ph: 0, ppx: null,       // preview copy (<= 480 px long edge), RGBA
    auto: [], added: [], removed: {},
    view: 'highlight', swipe: 50, busy: 0,
    gen: 0,                    // photo identity: bumps on every new photo, so stale async results are dropped
    runGen: 0,                 // detection identity: bumps on every pass, so only the newest result is painted
    mask: null, maskW: 0, maskH: 0, maskVersion: 0,   // mask from the pass that produced the current count
    lastPhoto: null,           // the decoded, EXIF-corrected full photo (for export / AI count)
    stream: null, live: false, tag: null, saving: false, editingName: false,
    // AI second opinion (aicount.js does the downscale + POST): dets are in working-copy pixels like st.auto
    ai: null, aiDets: [], aiRemoved: {}, aiAdded: [], aiSeq: 0, aiBusy: false, aiNote: '', aiWarned: false, costDismissed: false,
    saveSrc: 'phone',          // which count the mark saves: 'phone' | 'ai'
    mode: 'ground',            // 'ground' two-class detector, or 'bench' for the manual filter
    klass: 'fresh',            // which class the count, the circles and a tap-to-add use: fresh | old | both
    passes: 0,                 // how many detection passes have run (the class toggle must not bump this)
    sizeLinked: false,         // after "Use weight", diameter changes keep writing the NIS field until the user types grams
    sizeApplying: false
  };
  var o = load();
  var view = { z: 1, x: 0, y: 0 };   // zoom 1..5 and pan, both in working-copy pixels (x,y = image point at the top-left)
  var trainSnap = '';
  st.klass = (o.klass === 'old' || o.klass === 'both') ? o.klass : 'fresh';
  function defaults() {
    return { filter: 'brown', enhance: false, thr: 22, minR: 8, maxR: 70, round: 28, smooth: 28, topN: 0,
      hMin: 10, hMax: 50, sat: 18, bri: 16, areaM2: 2, dropWidthM: 3, nisG: 7.5, rowSp: 8, view: 'highlight', preset: 'Ground nuts', klass: 'fresh',
      nisMode: 'diameter', nisDiameterMm: 24, nisBand: '22-24', nisShowRef: true, nisMix: {}, nisSource: 'manual' };
  }
  function load() {
    var raw = null, a = {};
    try { raw = localStorage.getItem(SKEY); if (raw) a = JSON.parse(raw) || {}; } catch (e) { a = {}; }
    if (!a || typeof a !== 'object' || Array.isArray(a)) a = {};
    // dropWidthM was added with the under-canopy strip. A stored blob that predates it still
    // has the old untouched 1 m² default; migratePhotoSettings moves that phone to 2 m² and 3 m.
    var legacy = !!(raw && a.dropWidthM == null);
    if (PC && PC.migratePhotoSettings) PC.migratePhotoSettings(a);
    else if (a.dropWidthM == null) { if (+a.areaM2 === 1) a.areaM2 = 2; a.dropWidthM = 3; }
    var d = defaults(); for (var k in d) if (a[k] == null) a[k] = d[k];
    if (PC && PC.FILTERS.indexOf(a.filter) < 0) a.filter = 'brown';
    if (a.nisMode !== 'band' && a.nisMode !== 'mix') a.nisMode = 'diameter';
    if (!(+a.nisDiameterMm >= 14 && +a.nisDiameterMm <= 32)) a.nisDiameterMm = 24;
    if (!a.nisMix || typeof a.nisMix !== 'object' || Array.isArray(a.nisMix)) a.nisMix = {};
    if (a.nisSource !== 'diameter' && a.nisSource !== 'band' && a.nisSource !== 'distribution') a.nisSource = 'manual';
    if (window.NutSize && !NutSize.bandById(a.nisBand)) a.nisBand = '22-24';
    if (!(+a.areaM2 > 0)) a.areaM2 = 2;
    if (!(+a.dropWidthM > 0)) a.dropWidthM = 3;
    if (legacy) { try { localStorage.setItem(SKEY, JSON.stringify(a)); } catch (e) {} }
    return a;
  }
  function saveSet() { try { localStorage.setItem(SKEY, JSON.stringify(o)); } catch (e) {} }
  function presets() {
    var a = []; try { a = JSON.parse(localStorage.getItem(PKEY)) || []; } catch (e) {}
    return (Array.isArray(a) ? a : []).concat([]).map(function (p) { return { name: String(p.name || '').slice(0, 40), o: p.o || {} }; }).filter(function (p) { return p.name; });
  }
  function savePresets(list) { try { localStorage.setItem(PKEY, JSON.stringify(list.slice(0, 40))); } catch (e) {} }
  function allPresets() { return PRESETS0.concat(presets()); }
  // user presets shadow a built-in of the same name, so "Save" over a built-in edits your copy from then on
  function findPreset(name) {
    var mine = presets(); for (var i = mine.length - 1; i >= 0; i--) if (mine[i].name === name) return mine[i];
    for (var j = 0; j < PRESETS0.length; j++) if (PRESETS0[j].name === name) return PRESETS0[j];
    return null;
  }

  // ---------- decode: EXIF orientation + downscale ----------
  // createImageBitmap with imageOrientation:'from-image' applies the EXIF rotation in Chrome/Safari 16+; the <img>
  // fallback relies on the browser's own EXIF handling (all current mobile browsers honour it), so a portrait
  // phone photo is never laid out sideways.
  function decode(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return decodeViaImg(file); });
    }
    return decodeViaImg(file);
  }
  function decodeViaImg(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), im = new Image();
      im.onload = function () { URL.revokeObjectURL(url); res(im); };
      im.onerror = function () { URL.revokeObjectURL(url); rej(new Error('Could not read that image')); };
      im.src = url;
    });
  }
  function drawTo(src, longEdge) {
    var sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height, s = Math.min(1, longEdge / Math.max(sw, sh));
    var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(sw * s)); c.height = Math.max(1, Math.round(sh * s));
    var ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(src, 0, 0, c.width, c.height);
    return { px: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
  }

  function setPhoto(src) {
    stopLive();
    var gen = ++st.gen, prev = st.lastPhoto;
    st.lastPhoto = src;
    var work;
    try { work = drawTo(src, WORK); } catch (e) { App.toast('Could not read that image'); return; }
    if (gen !== st.gen) return;
    st.W = work.w; st.H = work.h; st.px = work.px;
    var pv = drawTo(src, PREVIEW); st.pw = pv.w; st.ph = pv.h; st.ppx = pv.px;
    st.auto = []; st.added = []; st.removed = {}; st.mask = null;
    view.z = 1; view.x = 0; view.y = 0; trainSnap = '';
    clearAi();
    // a retaken photo must not leave the previous ImageBitmap (a full-size camera frame) alive
    if (prev && prev !== src && prev.close) { try { prev.close(); } catch (e) {} }
    var t = st.tag || {};
    $('phWrap').classList.remove('empty');
    $('phTag').textContent = (t.pos ? 'GPS ' + t.pos.lat.toFixed(5) + ', ' + t.pos.lon.toFixed(5) + ' (±' + Math.round(t.pos.acc) + ' m)' : 'No GPS fix - press START on the Mark tab to tag photos') + ' · row ' + (t.row || '-') + ' · tree ' + (t.tree || '-');
    renderZoom();
    draw();               // paint the original straight away so the screen never sits blank
    analyse(true);        // then detect at full working size
  }

  // ---------- AI second opinion (server-side model) ----------
  // The on-phone pipeline above is never touched by this: the AI result is a second, independent list of circles the
  // user can correct, and either list can be the one that gets saved. The photo is downscaled to 1600 px / q0.85 in
  // aicount.js before it leaves the phone; no API key is involved here beyond the public X-Ingest-Key.
  function aiCfg() { return window.YM_CONFIG || {}; }
  function aiEnabled() { return !!aiCfg().AI_COUNT_URL; }
  function aiReady() { return !!(st.ai && st.ai.status === 'ok'); }
  function srcIsAi() { return st.saveSrc === 'ai' && aiReady(); }
  function aiNuts() {
    var r = st.aiRemoved || {};
    return (st.aiDets || []).filter(function (n, i) { return !r[i]; }).concat(Array.isArray(st.aiAdded) ? st.aiAdded : []);
  }
  function activeCount() { return srcIsAi() ? aiNuts().length : nuts().length; }
  function clearAi() {
    st.ai = null; st.aiDets = []; st.aiRemoved = {}; st.aiAdded = []; st.saveSrc = 'phone'; st.aiSeq++;
    var b = $('phAiBusy'); if (b) b.classList.add('hidden');
    var bg = $('phAiBadge'); if (bg) bg.classList.add('hidden');
    var r = $('phAiRes'); if (r) { r.classList.add('hidden'); r.innerHTML = ''; }
    aiNote(''); renderSrc();
  }
  function aiNote(t) { st.aiNote = t || ''; var e = $('phAiNote'); if (e) e.textContent = st.aiNote; }
  function setAiBusy(on) {
    st.aiBusy = !!on;
    var b = $('phAiBusy'); if (b) b.classList.toggle('hidden', !on);
    var btn = $('phAi');
    if (btn) {
      btn.classList.toggle('busy', !!on);
      btn.disabled = !!on || !aiEnabled();     // enabled as soon as config has a URL: a tap without a photo explains itself
      var t = btn.querySelector && btn.querySelector('span'); if (t) t.textContent = on ? 'Asking AI...' : 'AI count';
      btn.setAttribute('aria-busy', on ? 'true' : 'false');
    }
  }
  // normalised detections (x,y 0..1 of the frame; r a fraction of the WIDTH) -> working-copy pixels
  function mapDets(list) {
    return (list || []).map(function (d) {
      return { x: clamp01(d.x) * st.W, y: clamp01(d.y) * st.H, r: Math.max(2, clamp01(d.r) * st.W) };
    });
  }
  function clamp01(v) { v = +v; return isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0; }
  function aiMeta() {
    var t = st.tag || {}, s = window.App ? App.state() : {}, tf = +t.tree || 0;
    return { deviceId: window.Upload && window.Upload.deviceId ? window.Upload.deviceId() : null,
      sessionId: (s.cur || 'manual'), block: t.block || s.block || '', variety: t.variety || s.variety || '',
      row: t.row != null ? String(t.row) : String(s.row || ''), treeFrom: tf > 0 ? tf : null, treeTo: tf > 0 ? tf : null,
      rowSp: +o.rowSp, treeSp: treeSp(), nisG: +o.nisG, areaM2: +o.areaM2 > 0 ? +o.areaM2 : 2,
      dropWidthM: +o.dropWidthM > 0 ? +o.dropWidthM : 3,
      mode: 'ground-nuts', context: 'nut-drop' };
  }
  function renderSrc() {
    var bar = $('phSrc'); if (!bar) return;
    var show = aiReady();
    bar.classList.toggle('hidden', !show);
    $('phSrcPhone').textContent = nuts().length;
    $('phSrcAi').textContent = aiReady() ? aiNuts().length : 0;
    [].forEach.call(bar.querySelectorAll('[data-src]'), function (b) {
      var on = b.getAttribute('data-src') === (srcIsAi() ? 'ai' : 'phone');
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
    });
    var lab = $('phSaving'); if (lab) lab.textContent = srcIsAi() ? 'Saving the AI count' : 'Saving the on-phone count';
  }
  // compact badge on the photo itself, so the AI count + confidence sit next to the circles they describe
  function renderAiBadge() {
    var b = $('phAiBadge'); if (!b) return;
    var on = aiReady();
    b.classList.toggle('hidden', !on);
    if (!on) return;
    $('phAiBadgeN').textContent = aiNuts().length;
    $('phAiBadgeC').textContent = st.aiBusy ? 'updating...' : (st.ai.confidence != null ? Math.round(st.ai.confidence * 100) + '%' : '');
    b.classList.toggle('off', !srcIsAi());
  }
  function editLine() {
    if (!st.ai) return '';
    var a = st.ai, live = aiNuts().length, d = live - a.count;
    if (!d) return '';
    return ' · AI found ' + a.count + ', you corrected ' + (d > 0 ? '+' : '') + d;
  }
  function renderAiResult() {
    var box = $('phAiRes'); if (!box) return;
    if (!aiReady()) { box.classList.add('hidden'); box.innerHTML = ''; renderAiBadge(); return; }
    renderAiBadge();
    var a = st.ai, conf = a.confidence == null ? '' : Math.round(a.confidence * 100) + '% confidence';
    var meta = [a.model ? esc(a.model) : '', conf, a.sent ? a.sent.w + 'x' + a.sent.h + ' (sent)' : ''].filter(Boolean).join(' · ');
    var est = [], live = aiNuts().length;
    if (a.nutsPerTree != null) est.push(a.nutsPerTree.toLocaleString() + ' nuts/tree');
    if (a.kgHa != null) est.push(a.kgHa.toLocaleString() + ' kg/ha');
    box.innerHTML = '<div class="ai-head"><b id="phAiN">' + live + '</b><span>nuts</span>' + (conf ? '<em>' + conf + '</em>' : '') +
      (est.length ? '<em>' + esc(est.join(' · ')) + '</em>' : '') + '</div>' +
      '<div class="ai-sub">' + esc(meta) + '<span id="phAiEdits">' + editLine() + '</span></div>' +
      (a.note ? '<p class="ai-note">' + esc(a.note) + '</p>' : '') +
      '<div class="ai-hint">Tap a circle to remove it, tap a nut to add one - the corrected AI count is what gets saved when "AI" is selected above.</div>';
    box.classList.remove('hidden');
  }
  function applyAi(r) {
    st.ai = { status: 'ok', count: r.count, confidence: r.confidence, model: r.model, note: r.note, nutsPerTree: r.nutsPerTree,
      kgHa: r.kgHa, sent: r.sent, retried: r.retried, at: r.at };
    st.aiDets = mapDets(r.detections); st.aiRemoved = {}; st.aiAdded = [];
    st.saveSrc = 'ai';
    aiNote(r.retried ? 'Photo was too big for the AI server - a smaller copy went through.' : '');
    renderAiResult(); renderSrc(); draw();
    try { App.beep(1200, 70); App.vib(20); } catch (e) {}
  }
  function failAi(e) {
    st.ai = { status: 'err', error: e, at: Date.now() };
    st.aiDets = []; st.aiRemoved = {}; st.aiAdded = []; st.saveSrc = 'phone';
    var msg = window.AICount ? window.AICount.describe(e) : String((e && e.message) || e);
    aiNote(msg); renderSrc(); draw();
    if (App.toast) App.toast(msg, 5200);
  }
  function runAi() {
    var c = aiCfg(), url = c.AI_COUNT_URL, AC = window.AICount;
    if (!aiEnabled()) { App.toast('AI counting is not switched on yet - add the OpenAI key in AgronicaWorld', 4200); return; }
    if (!st.lastPhoto) { App.toast('Take a photo first'); return; }
    if (st.aiBusy) return;
    if (!AC) { App.toast('AI count is not available in this version'); return; }
    // first-time spend notice: show the cost line and ask for one more tap, no modal dialog
    if (!AC.noticeSeen() && !st.aiWarned) { st.aiWarned = true; st.costDismissed = false; showCost(true); aiNote('About 3c per photo, charged to Agronica\'s OpenAI account. Tap AI count again to go ahead.'); return; }
    var seq = ++st.aiSeq, gen = st.gen, photo = st.lastPhoto;
    st.aiDets = []; st.aiRemoved = {}; st.aiAdded = []; st.saveSrc = 'phone';
    st.ai = { status: 'busy' };
    setAiBusy(true); aiNote('Asking the AI model - the on-phone count below still works.'); renderSrc(); draw();
    AC.count({ url: url, key: c.INGEST_KEY, photo: photo, meta: aiMeta(), onStage: function (stage) {
      if (seq !== st.aiSeq) return;
      if (stage === 'retry') aiNote('Too big - shrinking the photo and trying once more...');
    } }).then(function (res) {
      if (seq !== st.aiSeq || gen !== st.gen) return;      // a different photo (or a new AI call) landed meanwhile
      applyAi(res);
    }, function (err) {
      if (seq !== st.aiSeq || gen !== st.gen) return;
      failAi(err);
    }).then(function () {
      if (seq === st.aiSeq) { setAiBusy(false); syncAi(true); }
    });
  }
  // cost line + device counter: shown before the first AI call until "don't show again" is ticked
  function showCost(on) {
    var box = $('phAiCost'); if (!box) return;
    var seen = window.AICount ? window.AICount.noticeSeen() : true;
    box.classList.toggle('hidden', !(on && !seen && !st.costDismissed));
  }
  function syncAi(keepNote) {
    if (!keepNote) aiNote(st.aiNote);
    setAiBusy(st.aiBusy);
    var st8 = window.AICount, s = st8 ? st8.stats() : { calls: 0, cents: 0 };
    var cnt = $('phAiCount');
    if (cnt) {
      cnt.textContent = s.calls ? 'AI counts from this phone: ' + s.calls + ' (about ' + s.cents + 'c)' : 'No AI counts from this phone yet';
      cnt.classList.toggle('hidden', !aiEnabled());
    }
    showCost(aiEnabled());
    renderSrc();
    if (!aiEnabled()) aiNote('AI count (server-side model on AgronicaWorld) is off - set AI_COUNT_URL in config.js. The on-phone filters work as normal.');
  }

  // ---------- the detection pass ----------
  // Every pass is synchronous inside one animation frame, so a tap can never land "during" a detection;
  // what can go stale is a *scheduled* pass (pending) or a result from an older settings generation (runGen).
  var rafId = 0, pending = null, idleTimer = 0;
  function passKlass(n) {
    if (st.mode !== 'ground') return true;
    var k = n && n.kind === 'old' ? 'old' : 'fresh';
    if (st.klass === 'both') return true;
    return k === st.klass;
  }
  function nuts() { return st.auto.filter(function (n, i) { return !st.removed[i] && passKlass(n); }).concat(st.added.filter(passKlass)); }
  function tally() {
    var f = 0, o = 0;
    st.auto.forEach(function (n, i) { if (st.removed[i]) return; if (n.kind === 'old') o++; else f++; });
    st.added.forEach(function (n) { if (n.kind === 'old') o++; else f++; });
    return { f: f, o: o };
  }
  function nutCol(n, manual) {
    if (n && n.kind === 'old') return '#3ec6ff';
    if (n && n.kind === 'fresh') return '#b6ff00';
    return manual ? '#00e5ff' : '#22ff88';
  }
  function analyse(full) {
    if (!st.px) return;
    var gen = ++st.runGen;
    st.passes++;
    if (st.mode === 'ground' && PC.detectGround) {
      var useFull = !!full || !st.ppx;
      var src = useFull ? st.px : st.ppx, w = useFull ? st.W : st.pw, h = useFull ? st.H : st.ph;
      var scale = Math.max(w, h) / Math.max(1, Math.max(st.W, st.H));
      var res = PC.detectGround(src, w, h, { thr: o.thr, round: o.round, minR: o.minR, maxR: o.maxR, topN: o.topN, scale: useFull ? 1 : scale });
      if (gen !== st.runGen) return;
      var kx = st.W / w, ky = st.H / h;
      st.auto = res.nuts.map(function (n) { return { x: n.x * kx, y: n.y * ky, r: Math.max(2, n.r * ((kx + ky) / 2)), fill: n.fill, score: n.score, kind: n.kind }; });
      st.mask = res.mask; st.maskW = w; st.maskH = h; st.maskVersion = (st.maskVersion || 0) + 1; st.preview = !useFull;
      st.removed = {};
      draw();
      if (!useFull) scheduleFull();
      return;
    }
    if (!full && st.ppx) {
      // fast preview pass on the 480 px copy while a slider is moving: decimated scoring, ~4x cheaper, same count
      // to within a nut or two - the point is to show what the filter grabs as the slider moves, not to be exact
      var po = scaleOpts(o, st.pw, st.W), res = (PC.detectFast || PC.detect)(st.ppx, st.pw, st.ph, po);
      if (gen !== st.runGen) return;
      var kx = st.W / st.pw, ky = st.H / st.ph;
      st.auto = res.nuts.map(function (n) { return { x: n.x * kx, y: n.y * ky, r: n.r * kx, fill: n.fill, score: n.score }; });
      st.mask = res.mask; st.maskW = st.pw; st.maskH = st.ph; st.maskVersion = (st.maskVersion || 0) + 1; st.preview = true;
      st.removed = {};
      draw();
      scheduleFull();
      return;
    }
    var res2 = PC.detect(st.px, st.W, st.H, o);
    if (gen !== st.runGen) return;
    st.auto = res2.nuts; st.mask = res2.mask; st.maskW = st.W; st.maskH = st.H; st.maskVersion = (st.maskVersion || 0) + 1; st.preview = false;
    st.removed = {};
    draw();
  }
  // options scaled for a smaller working copy so the px-radius sliders mean the same on both passes
  function scaleOpts(opts, w, refW) {
    var k = refW / w, c = {}; for (var q in opts) c[q] = opts[q];
    c.minR = Math.max(2, opts.minR / k); c.maxR = Math.max(3, opts.maxR / k);
    return c;
  }
  function scheduleFull() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { if (st.px) analyse(true); }, 200);
  }
  // coalesce every settings change into one preview pass per animation frame
  function request(full) {
    if (pending) return;
    pending = { full: !!full };
    function tick() {
      if (!pending) return;
      pending = null; rafId = 0;
      showBusy(true);
      try { analyse(false); } catch (e) { console.warn('photo detect failed', e); }
      showBusy(false);
    }
    if (window.requestAnimationFrame) rafId = requestAnimationFrame(tick); else setTimeout(tick, 16);
  }
  function showBusy(on) { st.busy = !!on; var b = $('phBusy'); if (b) b.classList.toggle('hidden', !on); }

  // ---------- painting ----------
  function circ(ctx, n, col, lw, fill) {
    ctx.beginPath(); ctx.arc(n.x, n.y, Math.max(3, n.r), 0, Math.PI * 2);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.lineWidth = lw * 2.2; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke();
    ctx.lineWidth = lw; ctx.strokeStyle = col; ctx.stroke();
  }
  function paintImage(ctx, w, h) {
    var src = st.lastPhoto;
    ctx.save(); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(src, 0, 0, w, h); ctx.restore();
  }
  // mask overlay: pink translucent where the detector sees nut-like pixels, so the user can see exactly what it
  // picks up. Painted from the mask of the pass that produced the count on screen (never a second detection).
  var maskCanvas = document.createElement('canvas'), maskCtx = maskCanvas.getContext('2d'), maskKey = '';
  function paintMask(ctx, w, h) {
    if (!st.mask) return;
    var m = st.mask, mw = st.maskW, mh = st.maskH;
    // rebuild the tinted bitmap only when the mask actually changed (painting happens on every draw, including
    // tap feedback, and re-tinting a megapixel mask each time is pure waste on a phone)
    var key = mw + 'x' + mh + ':' + (st.maskVersion || 0) + ':' + st.mode + ':' + st.klass;
    if (key !== maskKey) {
      maskKey = key;
      if (maskCanvas.width !== mw || maskCanvas.height !== mh) { maskCanvas.width = mw; maskCanvas.height = mh; }
      var im = maskCtx.createImageData(mw, mh), d = im.data, ground = st.mode === 'ground';
      var showF = st.klass !== 'old', showO = st.klass !== 'fresh';
      for (var i = 0, n = m.length; i < n; i++) if (m[i]) {
        var v = m[i], p = i * 4;
        if (ground && (v === 1 || v === 3) && showF) { d[p] = 182; d[p + 1] = 255; d[p + 2] = 0; d[p + 3] = 120; }
        else if (ground && (v === 2 || v === 3) && showO) { d[p] = 40; d[p + 1] = 210; d[p + 2] = 255; d[p + 3] = 130; }
        else if (!ground) { d[p] = 255; d[p + 1] = 45; d[p + 2] = 190; d[p + 3] = 130; }
      }
      maskCtx.putImageData(im, 0, 0);
    }
    ctx.save(); ctx.imageSmoothingEnabled = true; ctx.drawImage(maskCanvas, 0, 0, w, h); ctx.restore();
  }
  function drawMarkup(ctx, lw, sx, sy) {
    sx = sx || 1; sy = sy || 1;
    st.auto.forEach(function (n, i) { if (st.removed[i] || !passKlass(n)) return; circ(ctx, { x: n.x * sx, y: n.y * sy, r: n.r * sx }, nutCol(n, false), lw); });
    st.added.forEach(function (n) { if (!passKlass(n)) return; circ(ctx, { x: n.x * sx, y: n.y * sy, r: n.r * sx }, nutCol(n, true), lw); });
    // AI detections in violet (dashed = the model's, solid = yours), so the two opinions never look like one list
    if (aiReady()) {
      var dim = !srcIsAi() && aiNuts().length > 0;
      ctx.save();
      if (dim) ctx.globalAlpha = 0.55;
      st.aiDets.forEach(function (n, i) {
        if (st.aiRemoved[i]) return;
        var zDash = view.z > 0 ? view.z : 1;
        ctx.setLineDash([6 / zDash, 5 / zDash]); circ(ctx, { x: n.x * sx, y: n.y * sy, r: n.r * sx }, '#c77dff', lw);
      });
      ctx.setLineDash([]);
      st.aiAdded.forEach(function (n) { circ(ctx, { x: n.x * sx, y: n.y * sy, r: n.r * sx }, '#e0aaff', lw); });
      ctx.restore();
    }
  }
  var drawQueued = false;
  function draw() {
    if (drawQueued) return; drawQueued = true;
    var go = function () { drawQueued = false; paintNow(); };
    if (window.requestAnimationFrame) requestAnimationFrame(go); else setTimeout(go, 16);
  }
  function paintNow() {
    var c = $('phCanvas'); if (!c || !st.lastPhoto) return;
    var ctx = c.getContext('2d');
    // Backing store follows devicePixelRatio so a 390 px phone with dpr 3 gets a sharp photo, but the drawing
    // coordinate system stays st.W x st.H (so taps, circles and the mask all share one space).
    var cssW = c.clientWidth || c.parentNode.clientWidth || 360;
    var dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    var q = Math.max(1, Math.min(2.5, (cssW * dpr) / Math.max(1, st.W)));
    var bw = Math.round(st.W * q), bh = Math.round(st.H * q);
    if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh; }
    else ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, bw, bh);
    // Zoom/pan in working-copy pixels. Stroke widths are divided by zoom so a 4× view stays a crisp ring, not a blob.
    var z = view.z > 0 ? view.z : 1;
    var qz = q * z;
    ctx.setTransform(qz, 0, 0, qz, -view.x * qz, -view.y * qz);
    var lw = Math.max(1.4, st.W / 320) / z, N = activeCount();
    st.lw = lw;
    if (st.view === 'original') {
      paintImage(ctx, st.W, st.H);
      drawMarkup(ctx, lw);
    } else if (st.view === 'compare') {
      paintImage(ctx, st.W, st.H); drawMarkup(ctx, lw);               // left of the handle: highlighted
      var cut = Math.round(st.W * st.swipe / 100), cw = st.W - cut;
      if (cw > 0) {
        ctx.save(); ctx.beginPath(); ctx.rect(cut, 0, cw, st.H); ctx.clip();
        paintImage(ctx, st.W, st.H); drawMarkup(ctx, lw);             // right of the handle: original
        ctx.restore();
        ctx.save(); ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fillRect(cut - 1, 0, 2, st.H);
        var zLab = view.z > 0 ? view.z : 1;
        ctx.font = 'bold ' + Math.max(8, Math.round(st.W / 28 / zLab)) + 'px system-ui,sans-serif'; ctx.textBaseline = 'top';
        ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(8, 8, Math.round(st.W / 7.2 / zLab), Math.round(st.W / 24 / zLab));
        ctx.fillStyle = '#fff'; ctx.fillText('HIGHLIGHT', 14, 11);
        var tw = ctx.measureText('ORIGINAL').width;
        ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(Math.min(st.W - tw - 20, cut + 8), 8, tw + 12, Math.round(st.W / 24 / zLab));
        ctx.fillStyle = '#fff'; ctx.fillText('ORIGINAL', Math.min(st.W - tw - 14, cut + 14), 11);
        ctx.restore();
      }
    } else {
      paintImage(ctx, st.W, st.H);
      paintMask(ctx, st.W, st.H);
      drawMarkup(ctx, lw);
    }
    // big number = the count that will be saved; the photo badge (left) = on-phone, the AI badge (right) = AI
    $('phN').textContent = N;
    var groundLbl = st.klass === 'old' ? 'old shells' : (st.klass === 'both' ? 'nuts' : 'fresh');
    var lbl = $('phNLbl'); if (lbl) { lbl.textContent = srcIsAi() ? 'nuts · AI' : (st.mode === 'ground' && !aiReady() ? groundLbl : (aiReady() ? 'nuts · on-phone' : 'nuts')); lbl.classList.toggle('ai', srcIsAi()); }
    $('phNBadge').textContent = nuts().length;
    var bl = $('phBadgeLbl'); if (bl) bl.textContent = aiReady() ? 'on-phone' : (st.mode === 'ground' ? groundLbl : 'nuts');
    if (st.mode === 'ground') {
      var tc = tally(), edits = (st.added.length ? '+' + st.added.length : '') + (Object.keys(st.removed).length ? ' −' + Object.keys(st.removed).length : '');
      $('phNsub').textContent = tc.f + ' fresh · ' + tc.o + ' old' + (edits ? ' (' + edits + ')' : '') + (st.preview ? ' · preview' : '');
    } else {
      $('phNsub').textContent = '(' + (st.preview ? 'fast preview' : 'auto') + ' ' + st.auto.length + (st.added.length ? ', +' + st.added.length : '') +
        (Object.keys(st.removed).length ? ', −' + Object.keys(st.removed).length : '') + (o.topN ? ', best ' + o.topN : '') + ')';
    }
    renderSrc();
    var an = $('phAiN'); if (an && aiReady()) an.textContent = aiNuts().length;
    var ed = $('phAiEdits'); if (ed && aiReady()) ed.textContent = editLine();
    renderAiBadge();
    calc();
  }
  var calcCache = '';
  function calc() {
    var n = activeCount();
    var e = PC.dropEstimate(n, { areaM2: o.areaM2, dropWidthM: o.dropWidthM, rowSp: o.rowSp, treeSp: treeSp(), nisG: o.nisG }), r = PC.ratingFromTHa(e.tHa), rt = Y.RATINGS[r - 1];
    var src = srcIsAi() ? 'AI count' : 'on-phone count';
    var exp = App.expectedTHa ? App.expectedTHa() : null;
    var loss = exp ? Math.round(e.tHa / exp * 1000) / 10 : null;
    var html = '<div class="sr"><span>Count used (' + src + ')</span><b>' + n + '</b></div>' +
      '<div class="sr"><span>NIS weight</span><b>' + e.nisG + ' g</b></div>' +
      '<div class="sr"><span>Nuts / m²</span><b>' + e.nutsPerM2 + '</b></div>' +
      '<div class="sr"><span>Drop strip</span><b>' + e.strip + '</b></div>' +
      '<div class="sr"><span>kg / tree dropped</span><b>' + e.kgPerTree + ' kg</b></div>' +
      '<div class="sr"><span>Nuts on one tree\'s ground</span><b>' + e.nutsPerTree + '</b></div>' +
      '<div class="sr"><span>Trees / ha (' + e.rowSp + ' × ' + e.treeSp + ' m)</span><b>' + e.treesHa + '</b></div>' +
      '<div class="sr big"><span>Dropped yield</span><b>' + e.kgHa.toLocaleString() + ' kg/ha · ' + e.tHa + ' t/ha NIS</b></div>' +
      (loss != null ? '<div class="sr"><span>Yield loss</span><b>' + loss + '% of ' + exp + ' t/ha</b></div>' : '') +
      '<div class="sr"><span>Drop rating</span><b><i class="dot" style="background:' + rt.color + '"></i>' + r + ' ' + rt.label + '</b></div>';
    if (html !== calcCache) { calcCache = html; $('phOut').innerHTML = html; }   // no DOM churn (and no flicker) when nothing changed
    return { e: e, r: r };
  }
  function treeSp() { var v = +$('phTreeSp').value; return v > 0 ? v : App.spacing(); }

  // ---------- zoom & pan (1×–5×). Screen taps go back through this to working-copy pixels. ----------
  var ZSTEPS = [1, 1.5, 2, 2.5, 3, 4, 5];
  function clampZoom(z) { if (!(z > 0) || !isFinite(z)) return 1; if (z < 1) return 1; if (z > 5) return 5; return z; }
  function clampPan() {
    if (!(view.z > 1)) { view.z = 1; view.x = 0; view.y = 0; return; }
    var maxX = st.W * (1 - 1 / view.z), maxY = st.H * (1 - 1 / view.z);
    if (!(view.x > 0)) view.x = 0; if (view.x > maxX) view.x = maxX;
    if (!(view.y > 0)) view.y = 0; if (view.y > maxY) view.y = maxY;
  }
  function fmtZoom(z) {
    var r = Math.round((z || 1) * 10) / 10;
    return (Math.abs(r - Math.round(r)) < 0.001 ? String(Math.round(r)) : r.toFixed(1)) + '×';
  }
  function renderZoom() {
    var bar = $('phZoom'); if (!bar) return;
    var on = !!(st.lastPhoto && !st.live);
    bar.hidden = !on;
    var lab = $('phZoomReset'); if (lab) lab.textContent = fmtZoom(view.z || 1);
    if (on) bar.setAttribute('data-zoom', String(Math.round((view.z || 1) * 1000) / 1000));
  }
  function zoomAt(newZ, ox, oy) {
    var c = $('phCanvas'); if (!c || !st.W || !st.H) return;
    var b = c.getBoundingClientRect();
    var fw = b.width || c.clientWidth || 1, fh = b.height || c.clientHeight || 1;
    var fx = ox / fw, fy = oy / fh;
    if (fx < 0) fx = 0; if (fx > 1) fx = 1; if (fy < 0) fy = 0; if (fy > 1) fy = 1;
    var z0 = view.z > 0 ? view.z : 1;
    var ix = view.x + fx * st.W / z0, iy = view.y + fy * st.H / z0;
    view.z = clampZoom(newZ);
    view.x = ix - fx * st.W / view.z;
    view.y = iy - fy * st.H / view.z;
    clampPan(); renderZoom(); draw();
  }
  function bumpZoom(dir) {
    var z = view.z || 1, next = dir > 0 ? 5 : 1, i;
    if (dir > 0) { for (i = 0; i < ZSTEPS.length; i++) if (ZSTEPS[i] > z + 0.049) { next = ZSTEPS[i]; break; } }
    else { for (i = ZSTEPS.length - 1; i >= 0; i--) if (ZSTEPS[i] < z - 0.049) { next = ZSTEPS[i]; break; } }
    var c = $('phCanvas'), b = c.getBoundingClientRect();
    zoomAt(next, (b.width || c.clientWidth || 1) / 2, (b.height || c.clientHeight || 1) / 2);
  }
  function screenToImage(clientX, clientY) {
    var c = $('phCanvas'); if (!c || !st.W || !st.H) return null;
    var b = c.getBoundingClientRect(); if (!b.width || !b.height) return null;
    var z = view.z > 0 ? view.z : 1;
    return { x: view.x + (clientX - b.left) / b.width * st.W / z, y: view.y + (clientY - b.top) / b.height * st.H / z };
  }
  function paintCalib(n) {
    var el = $('phCalib'); if (!el) return;
    n = n | 0;
    el.textContent = n ? ('Tuned from ' + n + (n === 1 ? ' tap' : ' taps')) : '';
  }
  function paintTrainCount(n) {
    var el = $('phTrainN'); if (!el) return;
    n = n | 0;
    el.textContent = 'Training set: ' + n + ' checked photo' + (n === 1 ? '' : 's');
  }
  function applyStoredCalib() {
    var T = window.Training; if (!T || !PC || !PC.setGroundCalib) return;
    try {
      var b = T.bounds();
      PC.setGroundCalib(b && b.taps > 0 ? b : null);
      paintCalib(b ? b.taps : 0);
    } catch (e) {}
  }
  // Sample the circle the user just confirmed or rejected and nudge the bounded orchard profile. The next detection
  // pass picks it up; a tap itself does not re-run detection.
  function noteTap(nut, action) {
    var T = window.Training;
    if (!T || !st.px || !nut || !(nut.r > 0)) return;
    try {
      var s = T.sampleDisc(st.px, st.W, st.H, nut.x, nut.y, nut.r);
      if (!s) return;
      var kind = nut.kind === 'old' ? 'old' : (nut.kind === 'fresh' ? 'fresh' : (st.klass === 'old' ? 'old' : 'fresh'));
      var b = T.learn({ a: action, k: kind, h: s.h, s: s.s, v: s.v, c: s.c });
      if (PC && PC.setGroundCalib) PC.setGroundCalib(b && b.taps > 0 ? b : null);
      paintCalib(b ? b.taps : 0);
    } catch (e) { console.warn('calib', e); }
  }
  function labNorm(n, source) {
    return { x: n.x / st.W, y: n.y / st.H, r: n.r / Math.max(1, st.W), kind: n.kind === 'old' ? 'old' : 'fresh', source: source };
  }
  function collectLabels() {
    var labels = [], rejected = [], autoN = 0, addedN = 0, removedN = 0;
    if (srcIsAi()) {
      autoN = (st.aiDets || []).length; addedN = (st.aiAdded || []).length;
      (st.aiDets || []).forEach(function (n, i) {
        if (st.aiRemoved[i]) { removedN++; var L = labNorm(n, 'auto'); rejected.push({ x: L.x, y: L.y, r: L.r, kind: L.kind }); }
        else labels.push(labNorm(n, 'auto'));
      });
      (st.aiAdded || []).forEach(function (n) { labels.push(labNorm(n, 'added')); });
    } else {
      // The Fresh / Old toggle only changes what is drawn. Every circle the user left in place is a label,
      // including the class that is hidden right now, so a YOLO export does not teach those nuts as background.
      autoN = st.auto.length; addedN = st.added.length;
      st.auto.forEach(function (n, i) {
        if (st.removed[i]) { removedN++; var L = labNorm(n, 'auto'); rejected.push({ x: L.x, y: L.y, r: L.r, kind: L.kind }); }
        else labels.push(labNorm(n, 'auto'));
      });
      st.added.forEach(function (n) { labels.push(labNorm(n, 'added')); });
    }
    return { labels: labels, rejected: rejected, stats: { autoCount: autoN, addedCount: addedN, removedCount: removedN, finalCount: labels.length } };
  }
  function trainMeta() {
    var t = st.tag || {}, s = window.App ? App.state() : {};
    return {
      ts: Date.now(),
      block: t.block || s.block || '', variety: t.variety || s.variety || '',
      row: t.row != null ? String(t.row) : String(s.row || ''),
      tree: t.tree != null ? String(t.tree) : ''
    };
  }
  function renderJpeg() {
    return new Promise(function (res, rej) {
      try {
        var longEdge = Math.max(st.W, st.H), s = Math.min(1, 2000 / Math.max(1, longEdge));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(st.W * s)); c.height = Math.max(1, Math.round(st.H * s));
        c.getContext('2d').drawImage(st.lastPhoto, 0, 0, c.width, c.height);
        c.toBlob(function (blob) { if (!blob) rej(new Error('jpeg')); else res({ blob: blob, w: c.width, h: c.height }); }, 'image/jpeg', 0.85);
      } catch (e) { rej(e); }
    });
  }
  // manual = the Save for training button. A successful mark save also calls this (the photo was checked).
  // The same label snapshot is stored once, so the button and Save as mark do not duplicate each other.
  function saveTraining(manual) {
    var T = window.Training;
    if (!st.lastPhoto) { if (manual && App.toast) App.toast('Take a photo first'); return Promise.resolve(false); }
    if (!T) return Promise.resolve(false);
    var packed = collectLabels();
    var snap = st.gen + ':' + JSON.stringify(packed);
    if (snap === trainSnap) { if (manual && App.toast) App.toast('This check is already in the training set'); return Promise.resolve(false); }
    return renderJpeg().then(function (img) {
      return T.put(Object.assign(trainMeta(), { width: img.w, height: img.h, jpeg: img.blob, labels: packed.labels, rejected: packed.rejected, stats: packed.stats }));
    }).then(function () { trainSnap = snap; return T.count(); }).then(function (n) {
      paintTrainCount(n);
      if (manual && App.toast) App.toast('Saved for training (' + n + ' checked photo' + (n === 1 ? '' : 's') + ')');
      return true;
    }).catch(function (e) {
      console.warn('training save', e);
      if (manual && App.toast) App.toast('Could not save the training photo');
      return false;
    });
  }
  function exportTraining() {
    var T = window.Training; if (!T) return;
    T.exportZip().then(function (out) {
      if (!out) { if (App.toast) App.toast('No checked photos yet'); return; }
      var a = document.createElement('a'), url = URL.createObjectURL(out.blob);
      a.href = url; a.download = out.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 4000);
      if (App.toast) App.toast('Training set exported (' + out.count + ' photo' + (out.count === 1 ? '' : 's') + ')');
    }).catch(function (e) { console.warn('training export', e); if (App.toast) App.toast('Could not export the training set'); });
  }
  function clearTraining() {
    var T = window.Training; if (!T) return;
    T.clear().then(function () { trainSnap = ''; paintTrainCount(0); if (App.toast) App.toast('Training set cleared'); })
      .catch(function (e) { console.warn('training clear', e); if (App.toast) App.toast('Could not clear the training set'); });
  }
  function resetLearned() {
    if (window.Training) window.Training.resetCalib();
    if (PC && PC.setGroundCalib) PC.setGroundCalib(null);
    paintCalib(0);
    if (App.toast) App.toast('Learned tuning reset');
  }

  // ---------- taps ----------
  // One tap = one nut. A pointer-up with almost no movement is a tap; a drag (or the click that follows a drag)
  // is not, so panning never adds or removes a nut. Synthetic clicks (tests) still go straight to tapCanvas.
  // Taps are ignored while a detection pass is running, and a short per-point lockout swallows a double tap.
  // A tap always edits the count that would be saved: the AI list when AI is selected, else the on-phone list.
  // Editing the AI list does not stop the filters: the on-phone pass keeps running underneath, and switching back to
  // "on-phone" keeps whatever that pass last found.
  var lastTap = { t: 0, x: 0, y: 0 };
  function medianR(list, fallback) {
    var rs = list.map(function (n) { return n.r; }).sort(function (a, b) { return a - b; });
    return rs.length ? rs[rs.length >> 1] : fallback;
  }
  function tapCanvas(ev) {
    if (!st.lastPhoto || st.aiBusy) return;
    var pt = screenToImage(ev.clientX, ev.clientY); if (!pt) return;
    if (srcIsAi()) return tapAiAt(pt.x, pt.y);
    if (st.preview || pending || st.busy) return;
    var x = pt.x, y = pt.y;
    var now = Date.now();
    if (now - lastTap.t < 90 && Math.hypot(x - lastTap.x, y - lastTap.y) < Math.max(6, st.W / 60)) return;
    lastTap = { t: now, x: x, y: y };
    var best = -1, bd = 1e9, src = null;
    st.auto.forEach(function (n, i) { if (st.removed[i] || !passKlass(n)) return; var d = Math.hypot(n.x - x, n.y - y); if (d < Math.max(n.r, 8) * 1.3 && d < bd) { bd = d; best = i; src = 'a'; } });
    st.added.forEach(function (n, i) { if (!passKlass(n)) return; var d = Math.hypot(n.x - x, n.y - y); if (d < Math.max(n.r, 8) * 1.3 && d < bd) { bd = d; best = i; src = 'm'; } });
    if (src === 'a') { noteTap(st.auto[best], 'remove'); st.removed[best] = true; }
    else if (src === 'm') { var gone = st.added[best]; st.added.splice(best, 1); noteTap(gone, 'remove'); }
    else {
      var pool = st.auto.filter(function (n, i) { return !st.removed[i] && passKlass(n); });
      var rs = pool.map(function (n) { return n.r; }).sort(function (a, b) { return a - b; });
      var nut = { x: x, y: y, r: rs.length ? rs[rs.length >> 1] : (o.minR + o.maxR) / 2 };
      if (st.mode === 'ground') nut.kind = st.klass === 'old' ? 'old' : 'fresh';
      st.added.push(nut);
      noteTap(nut, 'add');
    }
    draw();
    renderSrc();
  }
  function tapAi(ev) {
    var pt = screenToImage(ev.clientX, ev.clientY); if (!pt) return;
    tapAiAt(pt.x, pt.y);
  }
  function tapAiAt(x, y) {
    var now = Date.now();
    if (now - lastTap.t < 90 && Math.hypot(x - lastTap.x, y - lastTap.y) < Math.max(6, st.W / 60)) return;
    lastTap = { t: now, x: x, y: y };
    var best = -1, bd = 1e9, src = null;
    st.aiDets.forEach(function (n, i) { if (st.aiRemoved[i]) return; var d = Math.hypot(n.x - x, n.y - y); if (d < Math.max(n.r, 8) * 1.3 && d < bd) { bd = d; best = i; src = 'a'; } });
    st.aiAdded.forEach(function (n, i) { var d = Math.hypot(n.x - x, n.y - y); if (d < Math.max(n.r, 8) * 1.3 && d < bd) { bd = d; best = i; src = 'm'; } });
    if (src === 'a') { noteTap(st.aiDets[best], 'remove'); st.aiRemoved[best] = true; }
    else if (src === 'm') { var gone = st.aiAdded[best]; st.aiAdded.splice(best, 1); noteTap(gone, 'remove'); }
    else {
      var nut = { x: x, y: y, r: medianR(st.aiDets, Math.max(6, st.W / 40)), kind: st.klass === 'old' ? 'old' : 'fresh' };
      st.aiAdded.push(nut);
      noteTap(nut, 'add');
    }
    draw();
    renderAiResult();       // the card is a live readout of the corrected count, not a snapshot of the reply
    calc();
  }
  function setSrc(src) {
    if (src === 'ai' && !aiReady()) return;
    st.saveSrc = src === 'ai' ? 'ai' : 'phone';
    renderSrc(); draw();
  }

  // ---------- presets ----------
  function applyPreset(name) {
    var p = findPreset(name); if (!p) return;
    for (var k in p.o) if (k in o) o[k] = p.o[k];
    st.mode = 'bench';
    o.preset = name; saveSet(); syncUi(); st.removed = {}; request(false);
    App.toast('Preset: ' + name);
  }
  var presetSig = '';
  function fillPresetSelect() {
    var sel = $('phPreset'), list = allPresets(), sig = JSON.stringify(list.map(function (p) { return p.name; }));
    if (sig !== presetSig) {   // rebuilding this <select> on every slider tick is what makes a phone stutter
      presetSig = sig;
      sel.innerHTML = '<option value="">Custom / no preset</option>' + list.map(function (p, i) {
        return '<option value="' + esc(p.name) + '">' + esc(p.name) + (i >= PRESETS0.length ? ' (mine)' : '') + '</option>';
      }).join('');
    }
    sel.value = o.preset && findPreset(o.preset) ? o.preset : '';
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function presetPayload() {
    var p = {}; ['filter', 'thr', 'hMin', 'hMax', 'sat', 'bri', 'minR', 'maxR', 'round', 'smooth', 'topN', 'enhance'].forEach(function (k) { p[k] = o[k]; }); return p;
  }

  // ---------- live camera ----------
  function startLive() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { App.toast('Live camera not available - use Take photo'); $('phCam').click(); return; }
    stopLive();
    var gen = ++st.gen;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 } }, audio: false }).then(function (s) {
      if (gen !== st.gen || document.body.getAttribute('data-view') !== 'photo') { s.getTracks().forEach(function (t) { t.stop(); }); return; }   // left the screen while the permission prompt was up
      st.stream = s; st.live = true;
      var v = $('phVideo'); v.srcObject = s; v.hidden = false; $('phWrap').classList.remove('empty');
      $('phShutterRow').hidden = false; $('phLive').classList.add('on');
      var t = s.getVideoTracks()[0]; if (t) t.addEventListener('ended', function () { if (st.stream === s) stopLive(); });
      var p = v.play(); if (p && p.catch) p.catch(function () {});
      renderZoom();
    }).catch(function (e) {
      st.live = false; $('phShutterRow').hidden = true; $('phLive').classList.remove('on');
      var m = e && (e.name || '') ;
      App.toast(m === 'NotAllowedError' ? 'Camera permission denied - use Take photo or Choose' : m === 'NotFoundError' ? 'No camera found - use Choose photo' : 'Camera unavailable - use Take photo', 4000);
    });
  }
  function captureLive() {
    var v = $('phVideo'); if (!st.live || !v || !v.videoWidth) return;
    var c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    var im = new Image(); im.onload = function () { stopLive(); st.tag = st.tag || tagNow('camera'); setPhoto(im); }; im.src = c.toDataURL('image/jpeg', 0.92);
  }
  function stopLive() {
    if (st.stream) { st.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); st.stream = null; }
    var v = $('phVideo'); if (v) { try { v.pause(); } catch (e) {} v.srcObject = null; v.hidden = true; }
    st.live = false; $('phShutterRow').hidden = true; var lb = $('phLive'); if (lb) lb.classList.remove('on');
    renderZoom();
  }

  // ---------- screen lifecycle ----------
  function tagNow(name) {
    var p = App.lastPos(), s = App.state();
    return { ts: Date.now(), pos: p ? { lat: p.lat, lon: p.lon, acc: p.acc } : null, row: String(s.row), tree: String(Math.floor(s.trees) + 1),
      block: s.block || '', variety: s.variety || '', name: name || '' };
  }
  function loadFile(file) {
    if (!file) return;
    st.tag = tagNow(file.name);
    decode(file).then(function (bmp) { setPhoto(bmp); }).catch(function () { App.toast('Could not read that image'); });
  }
  // called when the Photo tab is shown / hidden, and on visibilitychange: the camera never keeps a track alive off-screen
  function shown() { syncUi(); }
  function hidden() { stopLive(); }
  var wasLive = false;
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') { wasLive = st.live; stopLive(); }        // never hold a camera track in the background
    else if (wasLive && document.body.getAttribute('data-view') === 'photo') { wasLive = false; startLive(); }
  });

  // ---------- save ----------
  function saveMark() {
    if (!st.lastPhoto) { App.toast('Take a photo first'); return; }
    if (st.saving) return;
    st.saving = true;
    var res = calc(), t = st.tag || {}, s = App.state(), usingAi = srcIsAi();
    var exp = App.expectedTHa ? App.expectedTHa() : null;
    var f = { rating: Y.RATINGS[res.r - 1].id, photoCount: activeCount(), estNutsPerTree: res.e.nutsPerTree, estKgHa: res.e.kgHa,
      dropTHa: res.e.tHa, nutsPerM2: res.e.nutsPerM2, kgPerTree: res.e.kgPerTree, areaM2: res.e.areaM2, dropWidthM: res.e.dropWidthM,
      yieldLossPct: exp ? Math.round(res.e.tHa / exp * 1000) / 10 : null,
      row: t.row || String(s.row), tree: t.tree || '', photoFilter: st.mode === 'ground' ? ('ground-' + st.klass) : o.filter, photoPreset: o.preset || '',
      nisG: res.e.nisG, nisSource: o.nisSource || 'manual' };
    if (f.nisSource !== 'manual') {
      var sz = currentSizeEst();
      if (sz && sz.ok) {
        f.nisDiameterMm = Math.round(sz.diameterMm * 100) / 100;
        f.nisLowG = sz.lowG2; f.nisHighG = sz.highG2;
        if (sz.band) f.nisSizeBand = sz.band;
        if (sz.mode === 'distribution' && sz.parts && sz.parts.length) f.nisMix = sz.parts.map(function (p) { return p.band + ':' + p.n; }).join(';');
      }
    }
    // which count the mark holds, plus what the AI said (so a block can be recalibrated against both later)
    f.photoCountSrc = usingAi ? 'ai' : 'phone';
    if (aiReady()) {
      f.aiCount = st.ai.count; f.aiModel = st.ai.model || '';
      if (st.ai.confidence != null) f.aiConfidence = Math.round(st.ai.confidence * 100) / 100;
      f.aiPhotoCount = aiNuts().length;
      if (usingAi) { if (st.ai.nutsPerTree != null) f.aiNutsPerTree = st.ai.nutsPerTree; if (st.ai.kgHa != null) f.aiKgHa = st.ai.kgHa; }
      f.phoneCount = nuts().length;
    }
    var m = App.addMark(f, { pos: t.pos || App.lastPos() });
    st.saving = false;
    if (m) {
      App.toast('Saved ' + (usingAi ? 'AI' : 'on-phone') + ' ground count: ' + activeCount() + ' nuts, ' + res.e.tHa + ' t/ha dropped (' + Y.RATINGS[res.r - 1].label + ')', 4200);
      App.beep(900, 90); App.vib(40);
      saveTraining(false);   // saving the mark is a check: keep the photo for YOLO training
    }
    else App.toast('No GPS fix - start GPS on the Mark tab, then save');
  }

  // ---------- UI sync ----------
  var SLIDERS = [['phThr', 'thr', ''], ['phHueMin', 'hMin', '°'], ['phHueMax', 'hMax', '°'], ['phSat', 'sat', '%'], ['phBri', 'bri', '%'],
    ['phMin', 'minR', ' px'], ['phMax', 'maxR', ' px'], ['phRnd', 'round', '%'], ['phSm', 'smooth', '%'], ['phTopN', 'topN', '']];
  function syncUi() {
    [].forEach.call(document.querySelectorAll('.ph-filters [data-f]'), function (b) { var on = st.mode === 'bench' && b.getAttribute('data-f') === o.filter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    [].forEach.call(document.querySelectorAll('#phClass [data-k]'), function (b) { var on = b.getAttribute('data-k') === st.klass; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
    [].forEach.call(document.querySelectorAll('.ph-view [data-v]'), function (b) { var on = b.getAttribute('data-v') === st.view; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    $('phSwipeRow').hidden = st.view !== 'compare'; $('phSwipe').value = st.swipe; $('phSwipeV').textContent = st.swipe + '%';
    $('phEnh').checked = !!o.enhance;
    SLIDERS.forEach(function (s) {
      var e = $(s[0]); if (!e) return;
      if (String(e.value) !== String(o[s[1]])) e.value = o[s[1]];
      var v = $(s[0] + 'V'); if (v) v.textContent = (s[1] === 'topN' ? (o.topN > 0 ? o.topN : 'off') : o[s[1]] + s[2]);
    });
    $('phFilterNote').textContent = FILTER_NOTE[o.filter] || '';
    var hueOn = o.filter === 'green' || o.filter === 'hueband';
    $('phHueMin').disabled = $('phHueMax').disabled = !hueOn;
    $('phHueMin').closest('.field').style.opacity = $('phHueMax').closest('.field').style.opacity = hueOn ? 1 : 0.45;
    if ($('phArea')) $('phArea').value = o.areaM2;
    if ($('phDropW')) $('phDropW').value = o.dropWidthM;
    if ($('phNis') && document.activeElement !== $('phNis')) $('phNis').value = o.nisG;
    renderNisSrc();
    if (!$('phRowSp').dataset.touched) { o.rowSp = App.rowSpacing ? App.rowSpacing() : o.rowSp; }
    $('phRowSp').value = o.rowSp; if (!$('phTreeSp').dataset.touched) $('phTreeSp').value = App.spacing();
    if ($('phExpected') && App.expectedTHa) { var ex = App.expectedTHa(); $('phExpected').value = ex || ''; }
    calc();
    syncAi(true);
    fillPresetSelect();
    renderZoom();
  }

  // ---------- nut size calculator (Agronica size-to-weight index) ----------
  function currentSizeEst() {
    var NS = window.NutSize; if (!NS) return null;
    if (o.nisMode === 'mix') {
      var rows = NS.BANDS.map(function (b) { return { band: b.id, n: o.nisMix ? o.nisMix[b.id] : 0 }; });
      return NS.fromDistribution(rows);
    }
    if (o.nisMode === 'band') return NS.fromBand(o.nisBand || '22-24');
    return NS.fromDiameter(o.nisDiameterMm);
  }
  function renderNisSrc() {
    var el = $('phNisSrc'); if (!el) return;
    if (!o.nisSource || o.nisSource === 'manual') { el.textContent = 'Typed grams. Open the Agronica size calculator to estimate from diameter instead.'; return; }
    var sz = currentSizeEst();
    if (!sz || !sz.ok) { el.textContent = 'Using the grams from the size calculator.'; return; }
    var how = sz.mode === 'band' ? sz.bandLabel : (sz.mode === 'distribution' ? 'size mix, mean ' + sz.diameterMm.toFixed(1) + ' mm' : sz.diameterMm.toFixed(1) + ' mm');
    el.textContent = 'From Nut size · ' + how + ' · ' + sz.nisG2.toFixed(2) + ' g at 10% moisture' + (sz.extrapolated ? ' · extrapolated' : '');
  }
  function renderSize() {
    var NS = window.NutSize, est = currentSizeEst();
    var chart = $('phSizeChart');
    if (chart && NS) {
      chart.innerHTML = NS.chartSvg({
        diameterMm: est && est.ok ? est.diameterMm : +o.nisDiameterMm,
        weightG: est && est.ok ? est.nisG : null,
        lowG: est && est.ok ? est.lowG : null,
        highG: est && est.ok ? est.highG : null,
        show15: o.nisShowRef !== false, showFresh: o.nisShowRef !== false,
        extrapolated: !!(est && est.ok && est.extrapolated)
      });
    }
    var leg = document.querySelectorAll('.ph-size-legend .lg-opt');
    [].forEach.call(leg, function (n) { n.classList.toggle('off', o.nisShowRef === false); });
    var out = $('phSizeOut');
    if (out) {
      if (!est || !est.ok) out.innerHTML = '<p class="dim small-txt">' + esc((est && est.reason) || 'Enter a diameter.') + '</p>';
      else {
        var curveNote = '';
        if (est.mode === 'distribution' && est.curveG != null && Math.abs(est.curveG - est.nisG) >= 0.05) {
          curveNote = '<p class="dim small-txt">Count-weighted mean nut is ' + est.nisG2.toFixed(2) + ' g. The curve at the mean diameter (' + est.diameterMm.toFixed(1) + ' mm) is ' + NS.round2(est.curveG).toFixed(2) + ' g. The average nut is what gets used.</p>';
        }
        out.innerHTML = '<div class="sr"><span>Mean diameter</span><b>' + est.diameterMm.toFixed(1) + ' mm</b></div>' +
          '<div class="sr"><span>NIS weight, 10% moisture</span><b>' + est.nisG2.toFixed(2) + ' g</b></div>' +
          '<div class="sr"><span>Thin–thick shell</span><b>' + est.lowG2.toFixed(2) + ' – ' + est.highG2.toFixed(2) + ' g</b></div>' +
          '<div class="sr"><span>Nuts / kg</span><b>' + est.nutsPerKgR + '</b></div>' +
          '<div class="sr"><span>Kernel (model)</span><b>' + est.kernelG2.toFixed(2) + ' g</b></div>' +
          '<p class="ph-size-ex' + (est.extrapolated ? '' : ' ok') + '" id="phSizeExtrap">' +
          (est.extrapolated ? 'Extrapolated — outside the 20–28 mm commercial calibration range.' : 'Within the 20–28 mm calibration range.') + '</p>' + curveNote;
      }
    }
    var btn = $('phSizeUse');
    if (btn) {
      var span = btn.querySelector('span');
      btn.disabled = !(est && est.ok);
      if (span) span.textContent = est && est.ok ? 'Use weight · ' + est.nisG2.toFixed(2) + ' g' : 'Use weight';
    }
    var dv = $('phDiamV'); if (dv) dv.textContent = (Math.round(+o.nisDiameterMm * 10) / 10).toFixed(1);
  }
  function syncSizeControls() {
    [].forEach.call(document.querySelectorAll('.ph-size-mode [data-mode]'), function (b) {
      var on = b.getAttribute('data-mode') === o.nisMode;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    var diam = $('phSizeDiam'), bands = $('phSizeBands'), mix = $('phSizeMix');
    if (diam) diam.hidden = o.nisMode !== 'diameter';
    if (bands) bands.hidden = o.nisMode !== 'band';
    if (mix) mix.hidden = o.nisMode !== 'mix';
    [].forEach.call(document.querySelectorAll('#phSizeBands [data-band]'), function (b) {
      var on = b.getAttribute('data-band') === o.nisBand;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var sl = $('phDiam'), num = $('phDiamN');
    var shown = (Math.round(+o.nisDiameterMm * 10) / 10).toFixed(1);
    if (sl && document.activeElement !== sl) sl.value = shown;
    if (num && document.activeElement !== num) num.value = shown;
    if ($('phSizeRef')) $('phSizeRef').checked = o.nisShowRef !== false;
    [].forEach.call(document.querySelectorAll('#phSizeMix input[data-band]'), function (inp) {
      if (document.activeElement === inp) return;
      var v = o.nisMix && o.nisMix[inp.getAttribute('data-band')];
      inp.value = v > 0 ? v : '';
    });
  }
  function setDiameter(v) {
    var n = Math.round(+v * 10) / 10;
    if (!(n >= 14 && n <= 32)) return;
    o.nisDiameterMm = n; o.nisMode = 'diameter';
    if ($('phDiam') && document.activeElement !== $('phDiam')) $('phDiam').value = n.toFixed(1);
    if ($('phDiamN') && document.activeElement !== $('phDiamN')) $('phDiamN').value = n.toFixed(1);
    saveSet(); syncSizeControls(); renderSize();
    if (st.sizeLinked) applySizeWeight(true);
  }
  function applySizeWeight(quiet) {
    var est = currentSizeEst();
    if (!est || !est.ok) { if (!quiet && window.App) App.toast(est && est.reason ? est.reason : 'Enter a nut size first'); return; }
    st.sizeLinked = true;
    st.sizeApplying = true;
    o.nisG = est.nisG2;
    o.nisSource = est.mode === 'distribution' ? 'distribution' : est.mode;
    if ($('phNis')) $('phNis').value = est.nisG2.toFixed(2);
    st.sizeApplying = false;
    saveSet(); renderNisSrc(); calc();
  }
  function toggleSize(force) {
    var panel = $('phSize'); if (!panel) return;
    var open = force != null ? !!force : panel.hidden;
    panel.hidden = !open;
    var b = $('phSizeBtn');
    if (b) { b.setAttribute('aria-expanded', open ? 'true' : 'false'); b.classList.toggle('on', open); }
    if (open) { syncSizeControls(); renderSize(); try { panel.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
  }

  // ---------- wiring ----------
  $('phTake').onclick = function () { stopLive(); $('phCam').click(); };
  $('phPick').onclick = function () { stopLive(); $('phFile').click(); };
  $('phLive').onclick = function () { if (st.live) stopLive(); else startLive(); };
  $('phShutter').onclick = captureLive;
  $('phCam').onchange = $('phFile').onchange = function () { var f = this.files[0]; this.value = ''; loadFile(f); };
  var ptrs = {}, gest = null, swallowClick = false, swallowTimer = 0;
  function armSwallow() { swallowClick = true; clearTimeout(swallowTimer); swallowTimer = setTimeout(function () { swallowClick = false; }, 450); }
  function applyPinch() {
    var ids = Object.keys(ptrs);
    if (ids.length < 2 || !gest) return;
    var a = ptrs[ids[0]], b = ptrs[ids[1]];
    var dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    var cv = $('phCanvas'), rect = cv.getBoundingClientRect();
    if (!rect.width || !rect.height || !st.W || !st.H) return;
    var z = clampZoom(gest.z0 * dist / gest.dist0);
    var fx0 = (gest.mid0.x - rect.left) / rect.width, fy0 = (gest.mid0.y - rect.top) / rect.height;
    var fx1 = (mx - rect.left) / rect.width, fy1 = (my - rect.top) / rect.height;
    var ix = gest.x0 + fx0 * st.W / gest.z0, iy = gest.y0 + fy0 * st.H / gest.z0;
    view.z = z; view.x = ix - fx1 * st.W / z; view.y = iy - fy1 * st.H / z;
    clampPan(); renderZoom(); draw();
  }
  function onPtrDown(ev) {
    if (!st.lastPhoto) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    ptrs[ev.pointerId] = { x: ev.clientX, y: ev.clientY };
    try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (e) {}
    var ids = Object.keys(ptrs);
    if (ids.length === 1) {
      gest = { t: Date.now(), sx: ev.clientX, sy: ev.clientY, lx: ev.clientX, ly: ev.clientY, moved: false, pinch: false, z0: view.z || 1, x0: view.x, y0: view.y };
    } else if (gest) {
      var a = ptrs[ids[0]], b = ptrs[ids[1]];
      gest.pinch = true; gest.moved = true;
      gest.dist0 = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      gest.mid0 = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      gest.z0 = view.z || 1; gest.x0 = view.x; gest.y0 = view.y;
    }
    if (ev.pointerType !== 'mouse') ev.preventDefault();
  }
  function onPtrMove(ev) {
    if (!ptrs[ev.pointerId] || !gest) return;
    ptrs[ev.pointerId].x = ev.clientX; ptrs[ev.pointerId].y = ev.clientY;
    var ids = Object.keys(ptrs);
    if (gest.pinch && ids.length >= 2) { applyPinch(); ev.preventDefault(); return; }
    if (Math.hypot(ev.clientX - gest.sx, ev.clientY - gest.sy) >= 9) gest.moved = true;
    if (gest.moved && !gest.pinch && (view.z || 1) > 1 && ids.length === 1) {
      var rect = ev.currentTarget.getBoundingClientRect();
      if (rect.width && rect.height && st.W && st.H) {
        view.x -= (ev.clientX - gest.lx) / rect.width * st.W / view.z;
        view.y -= (ev.clientY - gest.ly) / rect.height * st.H / view.z;
        clampPan(); draw();
      }
      ev.preventDefault();
    }
    gest.lx = ev.clientX; gest.ly = ev.clientY;
  }
  function onPtrUp(ev) {
    var had = !!ptrs[ev.pointerId];
    delete ptrs[ev.pointerId];
    if (!had || !gest) return;
    var ids = Object.keys(ptrs);
    if (ids.length === 1 && gest.pinch) {
      gest.pinch = false; gest.moved = true;
      gest.lx = ptrs[ids[0]].x; gest.ly = ptrs[ids[0]].y;
      return;
    }
    if (ids.length > 0) return;
    var dist = Math.hypot(ev.clientX - gest.sx, ev.clientY - gest.sy);
    var tap = !gest.pinch && !gest.moved && dist < 9 && (Date.now() - gest.t) <= 500;
    armSwallow(); gest = null;
    if (tap) tapCanvas(ev);
  }
  function onWheel(ev) {
    if (!st.lastPhoto) return;
    ev.preventDefault();
    var dy = ev.deltaY || 0;
    if (ev.deltaMode === 1) dy *= 16; else if (ev.deltaMode === 2) dy *= (ev.currentTarget.clientHeight || 400);
    var factor = Math.exp(-dy * 0.002);
    if (factor < 0.8) factor = 0.8; if (factor > 1.25) factor = 1.25;
    var b = ev.currentTarget.getBoundingClientRect();
    zoomAt((view.z || 1) * factor, ev.clientX - b.left, ev.clientY - b.top);
  }
  var cv = $('phCanvas');
  cv.addEventListener('pointerdown', onPtrDown);
  cv.addEventListener('pointermove', onPtrMove);
  cv.addEventListener('pointerup', onPtrUp);
  cv.addEventListener('pointercancel', onPtrUp);
  cv.addEventListener('wheel', onWheel, { passive: false });
  cv.addEventListener('click', function (ev) {
    if (swallowClick) { swallowClick = false; clearTimeout(swallowTimer); return; }
    tapCanvas(ev);
  });
  if ($('phZoomIn')) $('phZoomIn').onclick = function () { bumpZoom(1); };
  if ($('phZoomOut')) $('phZoomOut').onclick = function () { bumpZoom(-1); };
  if ($('phZoomReset')) $('phZoomReset').onclick = function () { view.z = 1; view.x = 0; view.y = 0; renderZoom(); draw(); };
  if ($('phTrainSave')) $('phTrainSave').onclick = function () { saveTraining(true); };
  if ($('phTrainExport')) $('phTrainExport').onclick = function () { exportTraining(); };
  if ($('phTrainClear')) $('phTrainClear').onclick = function () { clearTraining(); };
  if ($('phCalibReset')) $('phCalibReset').onclick = function () { resetLearned(); };
  [].forEach.call(document.querySelectorAll('.ph-filters [data-f]'), function (b) {
    b.onclick = function () { st.mode = 'bench'; o.filter = b.getAttribute('data-f'); o.preset = ''; saveSet(); syncUi(); st.removed = {}; request(false); };
  });
  [].forEach.call(document.querySelectorAll('.ph-view [data-v]'), function (b) {
    b.onclick = function () { st.view = b.getAttribute('data-v'); o.view = st.view; saveSet(); syncUi(); draw(); };
  });
  $('phSwipe').oninput = function () { st.swipe = +this.value; $('phSwipeV').textContent = this.value + '%'; if (st.view === 'compare') draw(); };
  $('phEnh').onchange = function () { o.enhance = this.checked; saveSet(); st.removed = {}; request(false); };
  SLIDERS.forEach(function (s) {
    $(s[0]).oninput = function () {
      o[s[1]] = +this.value;
      if (s[1] === 'minR' && o.minR >= o.maxR) o.maxR = o.minR + 2;
      if (s[1] === 'maxR' && o.maxR <= o.minR) o.minR = Math.max(3, o.maxR - 2);
      o.preset = ''; saveSet();
      var v = $(s[0] + 'V'); if (v) v.textContent = (s[1] === 'topN' ? (o.topN > 0 ? o.topN : 'off') : o[s[1]] + s[2]);
      st.removed = {};
      request(false);
    };
    $(s[0]).onchange = function () { if (st.px) { clearTimeout(idleTimer); analyse(true); } };
  });
  [['phArea', 'areaM2'], ['phDropW', 'dropWidthM'], ['phRowSp', 'rowSp']].forEach(function (s) { $(s[0]).oninput = function () { if (+this.value > 0) { o[s[1]] = +this.value; if (s[1] === 'rowSp') this.dataset.touched = 1; saveSet(); calc(); } }; });
  $('phNis').oninput = function () {
    if (st.sizeApplying) return;
    if (!(+this.value > 0)) return;
    st.sizeLinked = false;
    o.nisSource = 'manual';
    o.nisG = +this.value;
    saveSet(); renderNisSrc(); calc();
  };
  $('phTreeSp').oninput = function () { this.dataset.touched = 1; calc(); };
  if ($('phExpected')) $('phExpected').oninput = function () { if (App.setExpected) App.setExpected(this.value === '' ? 0 : +this.value); calc(); };
  $('phPreset').onchange = function () { if (this.value) applyPreset(this.value); else { o.preset = ''; saveSet(); } };
  $('phPresetSave').onclick = function () {
    var row = $('phPresetNameRow'); row.hidden = false; var i = $('phPresetName');
    i.value = o.preset && presets().every(function (p) { return p.name !== o.preset; }) ? o.preset + ' copy' : (o.preset || '');
    i.focus();
  };
  $('phPresetOk').onclick = function () {
    var name = $('phPresetName').value.trim().slice(0, 40); if (!name) { App.toast('Give the preset a name'); return; }
    var list = presets().filter(function (p) { return p.name !== name; });
    list.push({ name: name, o: presetPayload() }); savePresets(list);
    o.preset = name; saveSet(); $('phPresetNameRow').hidden = true; syncUi(); App.toast('Preset saved: ' + name);
  };
  $('phPresetDel').onclick = function () {
    var name = $('phPreset').value; if (!name) { App.toast('Pick one of your presets first'); return; }
    var builtin = PRESETS0.some(function (p) { return p.name === name; });
    var list = presets().filter(function (p) { return p.name !== name; }); savePresets(list);
    if (builtin) { App.toast('Built-in preset reset'); }
    o.preset = ''; saveSet(); syncUi();
  };
  $('phReset').onclick = function () { st.added = []; st.removed = {}; draw(); };
  $('phSave').onclick = saveMark;
  if ($('phSizeBtn')) $('phSizeBtn').onclick = function () { toggleSize(); };
  [].forEach.call(document.querySelectorAll('.ph-size-mode [data-mode]'), function (b) {
    b.onclick = function () { o.nisMode = b.getAttribute('data-mode'); saveSet(); syncSizeControls(); renderSize(); if (st.sizeLinked) applySizeWeight(true); };
  });
  if ($('phDiam')) $('phDiam').oninput = function () { setDiameter(this.value); };
  if ($('phDiamN')) $('phDiamN').oninput = function () { if (+this.value >= 14 && +this.value <= 32) setDiameter(this.value); };
  [].forEach.call(document.querySelectorAll('#phSizeBands [data-band]'), function (b) {
    b.onclick = function () {
      o.nisMode = 'band'; o.nisBand = b.getAttribute('data-band');
      var band = window.NutSize && NutSize.bandById(o.nisBand);
      if (band) o.nisDiameterMm = band.mid;
      saveSet(); syncSizeControls(); renderSize(); if (st.sizeLinked) applySizeWeight(true);
    };
  });
  [].forEach.call(document.querySelectorAll('#phSizeMix input[data-band]'), function (inp) {
    inp.oninput = function () {
      o.nisMode = 'mix';
      if (!o.nisMix) o.nisMix = {};
      var n = +this.value;
      o.nisMix[this.getAttribute('data-band')] = n > 0 ? n : 0;
      saveSet(); syncSizeControls(); renderSize(); if (st.sizeLinked) applySizeWeight(true);
    };
  });
  if ($('phSizeRef')) $('phSizeRef').onchange = function () { o.nisShowRef = this.checked; saveSet(); renderSize(); };
  if ($('phSizeUse')) $('phSizeUse').onclick = applySizeWeight;
  if (window.NutSize) NutSize.onIndex(function () { if ($('phSize') && !$('phSize').hidden) renderSize(); });
  $('phAi').onclick = runAi;
  $('phAiDismiss').onclick = function () {
    var c = $('phAiDontShow');
    if (c && c.checked && window.AICount) window.AICount.setNoticeSeen(true);
    st.costDismissed = true; showCost(false);
    if (!(window.AICount && window.AICount.noticeSeen())) aiNote('About 3c per photo, charged to Agronica\'s OpenAI account.');
  };
  (function () { var c = $('phAiDontShow'); if (c) c.onchange = function () { if (this.checked && window.AICount) window.AICount.setNoticeSeen(true); }; })();
  [].forEach.call(document.querySelectorAll('#phSrc [data-src]'), function (b) { b.onclick = function () { setSrc(b.getAttribute('data-src')); }; });
  function setKlass(k) {
    if (k !== 'fresh' && k !== 'old' && k !== 'both') return;
    var was = st.mode;
    st.klass = k; o.klass = k; saveSet();
    if (was !== 'ground') { st.mode = 'ground'; syncUi(); st.removed = {}; if (st.px) request(false); else draw(); return; }
    syncUi(); draw();
  }
  [].forEach.call(document.querySelectorAll('#phClass [data-k]'), function (b) { b.onclick = function () { setKlass(b.getAttribute('data-k')); }; });
  window.Photo = {
    shown: shown, hidden: hidden,
    setImage: function (im, t) { if (t) st.tag = t; setPhoto(im); },
    count: function () { return nuts().length; },
    activeCount: activeCount,
    auto: function () { return st.auto.slice(); },
    ai: function () { return st.ai ? { status: st.ai.status, count: st.ai.count, confidence: st.ai.confidence, model: st.ai.model, note: st.ai.note,
      detections: st.aiDets.slice(), nutsPerTree: st.ai.nutsPerTree, kgHa: st.ai.kgHa, sent: st.ai.sent, retried: !!st.ai.retried } : null; },
    aiCount: function () { return aiNuts().length; },
    aiNuts: function () { return aiNuts(); },
    src: function (v) { if (v) setSrc(v); return st.saveSrc; },
    runAi: runAi, aiBusy: function () { return !!st.aiBusy; },
    opts: o, run: function () { request(false); }, calc: calc,
    // test/debug hooks (also handy for a future calibration screen)
    presets: allPresets, applyPreset: applyPreset, savePreset: function (name) { var l = presets().filter(function (p) { return p.name !== name; }); l.push({ name: name, o: presetPayload() }); savePresets(l); o.preset = name; saveSet(); syncUi(); },
    view: function (v) { if (v) { st.view = v; o.view = v; syncUi(); draw(); } return st.view; },
    state: function () { return { W: st.W, H: st.H, pw: st.pw, ph: st.ph, preview: !!st.preview, busy: !!st.busy, live: st.live, gen: st.gen, filter: o.filter, topN: o.topN, mode: st.mode, klass: st.klass, passes: st.passes, work: WORK }; },
    klass: function (v) { if (v) setKlass(v); return st.klass; },
    stopLive: stopLive, tap: tapCanvas,
    zoom: function () { return { z: view.z, x: view.x, y: view.y, lw: st.lw || 0 }; },
    resetZoom: function () { view.z = 1; view.x = 0; view.y = 0; renderZoom(); draw(); },
    screenToImage: screenToImage,
    added: function () { return st.added.slice(); },
    sizeEstimate: currentSizeEst, openSize: function () { toggleSize(true); }, applySize: applySizeWeight
  };
  // hidden camera controls that a UI test (or a keyboard) can drive
  window.addEventListener('pagehide', stopLive);
  applyStoredCalib();
  if (window.Training) window.Training.count().then(paintTrainCount).catch(function () {});
  syncUi();
  if (location.hash === '#photo-live') setTimeout(startLive, 300);
})();
