// Mobile (390×844) photo zoom, pan, tap mapping, and the on-phone training set.
// Drives headless Chrome the same way as the rest of this suite (puppeteer-core).
// Run: NODE_PATH=... node tests/zoom-training.test.js [baseUrl] [shotDir]
const puppeteer = require('puppeteer-core');
const fs = require('fs'), path = require('path'), assert = require('assert');
const BASE = process.argv[2] || 'http://localhost:8231/';
const SHOTS = process.argv[3] || '/tmp/ndm-zoom-shots';
const ARTIFACTS = '/opt/cursor/artifacts';
fs.mkdirSync(SHOTS, { recursive: true });
try { fs.mkdirSync(ARTIFACTS, { recursive: true }); } catch (e) {}
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;
const ok = name => { passed++; console.log('ok -', name); };

function u16(buf, o) { return buf[o] | (buf[o + 1] << 8); }
function u32(buf, o) { return (buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24)) >>> 0; }
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && u32(buf, e) !== 0x06054b50) e--;
  assert.ok(e >= 0, 'zip EOCD');
  const count = u16(buf, e + 8);
  let p = u32(buf, e + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    const nameLen = u16(buf, p + 28), extra = u16(buf, p + 30), comment = u16(buf, p + 32);
    const localOff = u32(buf, p + 42);
    const name = Buffer.from(buf.subarray(p + 46, p + 46 + nameLen)).toString('utf8');
    assert.equal(u16(buf, localOff + 8), 0, name + ' stored uncompressed');
    const size = u32(buf, localOff + 22);
    const start = localOff + 30 + u16(buf, localOff + 26) + u16(buf, localOff + 28);
    files[name] = Buffer.from(buf.subarray(start, start + size));
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|ERR_FILE_NOT_FOUND|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.setRequestInterception(true);
  page.on('request', r => {
    if (/\/config\.js(\?|$)/.test(r.url())) return r.respond({ status: 200, contentType: 'application/javascript',
      body: "window.YM_CONFIG={INGEST_URL:'',INGEST_KEY:'',AI_COUNT_URL:'',FARM:'',APP_VERSION:'ndm-v1'};" });
    r.continue();
  });
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.evaluate(() => { try { localStorage.removeItem('ndm-calib-v1'); } catch (e) {} });

  const loaded = await page.evaluate(async () => {
    App.setView('photo');
    const c = document.createElement('canvas'); c.width = 360; c.height = 260;
    const x = c.getContext('2d');
    const imd = x.createImageData(360, 260);
    const DIRT = [110, 90, 70], FRESH = [80, 120, 30], PALE = [180, 175, 170];
    for (let i = 0; i < 360 * 260; i++) { imd.data[i * 4] = DIRT[0]; imd.data[i * 4 + 1] = DIRT[1]; imd.data[i * 4 + 2] = DIRT[2]; imd.data[i * 4 + 3] = 255; }
    function disk(cx, cy, rad, col) {
      for (let y = cy - rad; y <= cy + rad; y++) for (let xx = cx - rad; xx <= cx + rad; xx++) {
        if ((xx - cx) ** 2 + (y - cy) ** 2 <= rad * rad) { const p = (y * 360 + xx) * 4; imd.data[p] = col[0]; imd.data[p + 1] = col[1]; imd.data[p + 2] = col[2]; imd.data[p + 3] = 255; }
      }
    }
    disk(70, 70, 16, FRESH); disk(180, 80, 16, FRESH); disk(280, 64, 16, FRESH);
    disk(90, 190, 14, PALE); disk(220, 200, 14, PALE);
    x.putImageData(imd, 0, 0);
    const im = new Image(); im.src = c.toDataURL('image/png'); await im.decode();
    Photo.setImage(im, { ts: 1, pos: null, row: '4', tree: '12', block: 'Block 7', variety: 'A16' });
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const bar = document.getElementById('phZoom');
    const reset = document.getElementById('phZoomReset');
    return {
      n: Photo.count(), kinds: Photo.auto().map(a => a.kind).sort(),
      z: Photo.zoom(), label: reset.textContent, hidden: bar.hidden, zoomAttr: bar.getAttribute('data-zoom'),
      W: Photo.state().W, H: Photo.state().H
    };
  });
  assert.equal(loaded.kinds.filter(k => k === 'fresh').length, 3, loaded.kinds.join(','));
  assert.equal(loaded.kinds.filter(k => k === 'old').length, 2, loaded.kinds.join(','));
  assert.equal(loaded.n, 3, 'Fresh green is the class on screen, so the live count is the three husks');
  assert.equal(loaded.z.z, 1);
  assert.equal(loaded.z.x, 0);
  assert.equal(loaded.label, '1×');
  assert.equal(loaded.hidden, false, 'zoom controls show once a photo is loaded');
  assert.equal(loaded.zoomAttr, '1');
  ok('photo opens at 1× with the − / 1× / + controls');

  const buttons = await page.evaluate(async () => {
    const click = id => document.getElementById(id).click();
    const baseLw = Photo.zoom().lw;
    click('phZoomIn');
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const a = { z: Photo.zoom().z, label: document.getElementById('phZoomReset').textContent, lw: Photo.zoom().lw };
    click('phZoomIn'); click('phZoomIn'); click('phZoomIn');
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const b = { z: Photo.zoom().z, label: document.getElementById('phZoomReset').textContent, lw: Photo.zoom().lw, x: Photo.zoom().x, y: Photo.zoom().y };
    click('phZoomOut');
    const c = Photo.zoom().z;
    for (let i = 0; i < 8; i++) click('phZoomIn');
    const top = { z: Photo.zoom().z, label: document.getElementById('phZoomReset').textContent };
    click('phZoomReset');
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const back = Photo.zoom();
    const dims = [...document.querySelectorAll('#phZoom button')].map(el => { const r = el.getBoundingClientRect(); return { id: el.id, w: r.width, h: r.height, x: r.left }; });
    return { baseLw, a, b, c, top, back, dims, W: Photo.state().W };
  });
  assert.equal(buttons.a.z, 1.5);
  assert.equal(buttons.a.label, '1.5×');
  assert.ok(Math.abs(buttons.a.lw - buttons.baseLw / 1.5) < 0.02, 'stroke shrinks with zoom so rings stay crisp: ' + buttons.a.lw + ' vs ' + buttons.baseLw);
  assert.equal(buttons.b.z, 3);
  assert.equal(buttons.b.label, '3×');
  assert.ok(buttons.b.x > 0 && buttons.b.y > 0, 'zooming on the centre pans so the middle stays in frame');
  assert.equal(buttons.c, 2.5);
  assert.equal(buttons.top.z, 5);
  assert.equal(buttons.top.label, '5×');
  assert.equal(buttons.back.z, 1);
  assert.equal(buttons.back.x, 0);
  assert.equal(buttons.back.y, 0);
  buttons.dims.forEach(d => { assert.ok(d.h >= 40 && d.w >= 44, d.id + ' ' + d.w + 'x' + d.h); });
  ok('− / + steps 1×→1.5×→3×→2.5×→5×, Reset returns to 1×, strokes scale as 1/zoom, buttons are 44px');

  // Wheel zoom keeps the image point under the cursor, then a click there removes that nut.
  const wheel = await page.evaluate(async () => {
    Photo.resetZoom();
    const c = document.getElementById('phCanvas');
    const b = c.getBoundingClientRect();
    const nuts = Photo.auto();
    const S = Photo.state();
    let nut = nuts[0];
    nuts.forEach(n => { if (Math.hypot(n.x - S.W / 2, n.y - S.H / 2) < Math.hypot(nut.x - S.W / 2, nut.y - S.H / 2)) nut = n; });
    const sx = b.left + nut.x / S.W * b.width, sy = b.top + nut.y / S.H * b.height;
    for (let i = 0; i < 4; i++) {
      c.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: sx, clientY: sy, bubbles: true, cancelable: true }));
    }
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const z = Photo.zoom();
    const mapped = Photo.screenToImage(sx, sy);
    const before = Photo.count();
    c.dispatchEvent(new MouseEvent('click', { clientX: sx, clientY: sy, bubbles: true }));
    return { z: z.z, dx: Math.abs(mapped.x - nut.x), dy: Math.abs(mapped.y - nut.y), before, after: Photo.count(), lw: Photo.zoom().lw, base: Math.max(1.4, S.W / 320) };
  });
  assert.ok(wheel.z > 2 && wheel.z <= 5, 'wheel zoom ' + wheel.z);
  assert.ok(wheel.dx < 1.5 && wheel.dy < 1.5, 'the nut stays under the cursor (' + wheel.dx.toFixed(2) + ',' + wheel.dy.toFixed(2) + ')');
  assert.equal(wheel.after, wheel.before - 1, 'tapping that screen point removes the nut in image space');
  assert.ok(Math.abs(wheel.lw - wheel.base / wheel.z) < 0.05, 'stroke at ' + wheel.z + '× is ' + wheel.lw);
  ok('mouse-wheel zoom is centred on the cursor and a tap there removes the right nut');

  const added = await page.evaluate(() => {
    const c = document.getElementById('phCanvas'), b = c.getBoundingClientRect(), S = Photo.state();
    const nuts = Photo.auto().concat(Photo.added());
    let spot = null;
    for (let gy = 0.12; gy <= 0.9 && !spot; gy += 0.08) for (let gx = 0.08; gx <= 0.92 && !spot; gx += 0.08) {
      const clientX = b.left + gx * b.width, clientY = b.top + gy * b.height;
      const p = Photo.screenToImage(clientX, clientY);
      if (p.x < 4 || p.y < 4 || p.x > S.W - 4 || p.y > S.H - 4) continue;
      if (nuts.some(n => Math.hypot(n.x - p.x, n.y - p.y) < Math.max(n.r, 8) * 1.8)) continue;
      spot = { clientX, clientY, p };
    }
    const before = Photo.count();
    c.dispatchEvent(new MouseEvent('click', { clientX: spot.clientX, clientY: spot.clientY, bubbles: true }));
    const nut = Photo.added().slice(-1)[0];
    return { before, after: Photo.count(), dx: Math.abs(nut.x - spot.p.x), dy: Math.abs(nut.y - spot.p.y), kind: nut.kind, z: Photo.zoom().z };
  });
  assert.equal(added.after, added.before + 1);
  assert.ok(added.dx < 1.5 && added.dy < 1.5, 'added nut lands on the image point under the finger (' + added.dx.toFixed(2) + ',' + added.dy.toFixed(2) + ') at ' + added.z + '×');
  assert.equal(added.kind, 'fresh');
  ok('tap-to-add while zoomed writes image coordinates, not screen coordinates');

  const pan = await page.evaluate(() => {
    const c = document.getElementById('phCanvas'), b = c.getBoundingClientRect();
    const before = Photo.count(), z0 = Photo.zoom();
    const x = b.left + b.width * 0.5, y = b.top + b.height * 0.55;
    const ptr = (type, cx, cy) => c.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', clientX: cx, clientY: cy, isPrimary: true
    }));
    ptr('pointerdown', x, y);
    ptr('pointermove', x + 48, y + 26);
    ptr('pointerup', x + 48, y + 26);
    const afterDrag = { n: Photo.count(), z: Photo.zoom() };
    c.dispatchEvent(new MouseEvent('click', { clientX: x + 48, clientY: y + 26, bubbles: true }));
    const z = Photo.zoom();
    const expectX = z0.x - 48 / b.width * Photo.state().W / z0.z;
    return { before, afterDrag: afterDrag.n, afterClick: Photo.count(), moved: Math.hypot(z.x - z0.x, z.y - z0.y), dx: z.x - expectX, z: z.z };
  });
  assert.equal(pan.afterDrag, pan.before, 'a pan drag does not add or remove a nut');
  assert.equal(pan.afterClick, pan.before, 'the click that follows a drag does not add or remove a nut');
  assert.ok(pan.moved > 8, 'the photo actually panned (' + pan.moved.toFixed(1) + ' px)');
  assert.ok(Math.abs(pan.dx) < 1.5, 'pan maps screen pixels back to image pixels (' + pan.dx.toFixed(2) + ')');
  ok('one-finger pan while zoomed moves the photo and never edits the count');

  const pinch = await page.evaluate(() => {
    Photo.resetZoom();
    const c = document.getElementById('phCanvas'), b = c.getBoundingClientRect();
    const ptr = (type, id, fx) => c.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: id === 1,
      clientX: b.left + fx * b.width, clientY: b.top + b.height * 0.5
    }));
    ptr('pointerdown', 1, 0.35);
    ptr('pointerdown', 2, 0.65);
    ptr('pointermove', 1, 0.20);
    ptr('pointermove', 2, 0.80);
    const mid = Photo.zoom();
    ptr('pointerup', 1, 0.20);
    ptr('pointerup', 2, 0.80);
    const z = Photo.zoom(), S = Photo.state();
    const n = Photo.count();
    return { z: z.z, x: z.x, y: z.y, expectX: S.W / 4, expectY: S.H / 4, n, W: S.W, H: S.H };
  });
  assert.ok(Math.abs(pinch.z - 2) < 0.08, 'pinch doubles the zoom: ' + pinch.z);
  assert.ok(Math.abs(pinch.x - pinch.expectX) < 2, 'pinch stays centred, pan x ' + pinch.x.toFixed(1) + ' vs ' + pinch.expectX.toFixed(1));
  assert.ok(Math.abs(pinch.y - pinch.expectY) < 2, 'pinch stays centred, pan y ' + pinch.y.toFixed(1) + ' vs ' + pinch.expectY.toFixed(1));
  assert.equal(pinch.n, pan.before, 'a pinch is not a tap');
  ok('two-finger pinch zooms about the midpoint and does not edit the count');

  // Frame a real nut at about 2.5× so the shot shows the rings, not empty dirt.
  await page.evaluate(async () => {
    Photo.resetZoom();
    const c = document.getElementById('phCanvas'), b = c.getBoundingClientRect(), S = Photo.state();
    const nut = Photo.auto().find(n => n.kind === 'fresh') || Photo.auto()[0];
    const sx = b.left + nut.x / S.W * b.width, sy = b.top + nut.y / S.H * b.height;
    for (let i = 0; i < 4; i++) c.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: sx, clientY: sy, bubbles: true, cancelable: true }));
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    document.querySelector('#viewPhoto .scroll').scrollTop = 0;
  });
  await sleep(120);
  const shotZoom = path.join(SHOTS, 'zoom-mobile.png');
  await page.screenshot({ path: shotZoom });
  fs.copyFileSync(shotZoom, path.join(ARTIFACTS, 'zoom-mobile.png'));

  const resetPhoto = await page.evaluate(async () => {
    const zoomed = Photo.zoom().z;
    const c = document.createElement('canvas'); c.width = 200; c.height = 120;
    c.getContext('2d').fillStyle = '#654'; c.getContext('2d').fillRect(0, 0, 200, 120);
    const im = new Image(); im.src = c.toDataURL('image/png'); await im.decode();
    Photo.setImage(im, { ts: 2, pos: null, row: '4', tree: '12', block: 'Block 7', variety: 'A16' });
    return { was: zoomed, z: Photo.zoom().z, x: Photo.zoom().x, y: Photo.zoom().y };
  });
  assert.ok(resetPhoto.was > 1);
  assert.equal(resetPhoto.z, 1);
  assert.equal(resetPhoto.x, 0);
  assert.equal(resetPhoto.y, 0);
  ok('loading a new photo resets zoom to 1×');

  // Back to the counted photo for training capture. Reload the five-nut frame and correct one circle.
  const trained = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 360; c.height = 260;
    const x = c.getContext('2d'), imd = x.createImageData(360, 260);
    const DIRT = [110, 90, 70], FRESH = [80, 120, 30], PALE = [180, 175, 170];
    for (let i = 0; i < 360 * 260; i++) { imd.data[i * 4] = DIRT[0]; imd.data[i * 4 + 1] = DIRT[1]; imd.data[i * 4 + 2] = DIRT[2]; imd.data[i * 4 + 3] = 255; }
    function disk(cx, cy, rad, col) {
      for (let y = cy - rad; y <= cy + rad; y++) for (let xx = cx - rad; xx <= cx + rad; xx++) {
        if ((xx - cx) ** 2 + (y - cy) ** 2 <= rad * rad && y >= 0 && xx >= 0 && y < 260 && xx < 360) {
          const p = (y * 360 + xx) * 4; imd.data[p] = col[0]; imd.data[p + 1] = col[1]; imd.data[p + 2] = col[2]; imd.data[p + 3] = 255;
        }
      }
    }
    disk(70, 70, 16, FRESH); disk(180, 80, 16, FRESH); disk(280, 64, 16, FRESH);
    disk(90, 190, 14, PALE); disk(220, 200, 14, PALE);
    x.putImageData(imd, 0, 0);
    const im = new Image(); im.src = c.toDataURL('image/png'); await im.decode();
    Training.resetCalib();
    PhotoCount.setGroundCalib(null);
    Photo.setImage(im, { ts: 3, pos: null, row: '4', tree: '12', block: 'Block 7', variety: 'A16' });
    const cv = document.getElementById('phCanvas'), bb = cv.getBoundingClientRect(), S = Photo.state();
    const nut = Photo.auto().find(n => n.kind === 'fresh');
    const before = Photo.count();
    cv.dispatchEvent(new MouseEvent('click', { clientX: bb.left + nut.x / S.W * bb.width, clientY: bb.top + nut.y / S.H * bb.height, bubbles: true }));
    const taps = Training.taps();
    const calibText = document.getElementById('phCalib').textContent;
    const raw = localStorage.getItem('ndm-calib-v1');
    document.getElementById('phTrainSave').click();
    for (let i = 0; i < 30; i++) { if (await Training.count()) break; await new Promise(r => setTimeout(r, 50)); }
    const rows = await Training.all();
    const again = document.getElementById('phTrainN').textContent;
    document.getElementById('phTrainSave').click();
    await new Promise(r => setTimeout(r, 200));
    const still = await Training.count();
    const blob = rows[0] && rows[0].jpeg;
    const head = blob ? new Uint8Array(await blob.slice(0, 3).arrayBuffer()) : [];
    return {
      taps, calibText, stored: !!raw, count: still, badge: again,
      rec: rows[0] && { w: rows[0].width, h: rows[0].height, block: rows[0].block, variety: rows[0].variety, row: rows[0].row, tree: rows[0].tree,
        labels: rows[0].labels, rejected: rows[0].rejected, stats: rows[0].stats, jpeg: blob && blob.size, head: Array.from(head) }
    };
  });
  assert.ok(trained.taps >= 1, 'a remove tap is learned');
  assert.match(trained.calibText, /Tuned from \d+ taps?/);
  assert.ok(trained.stored, 'ndm-calib-v1 is in localStorage');
  assert.equal(trained.count, 1, 'a second Save for training of the same check is not a second record');
  assert.equal(trained.badge, 'Training set: 1 checked photo');
  assert.ok(trained.rec.w <= 2000 && trained.rec.h <= 2000 && Math.max(trained.rec.w, trained.rec.h) <= 2000);
  assert.equal(trained.rec.block, 'Block 7');
  assert.equal(trained.rec.variety, 'A16');
  assert.equal(trained.rec.row, '4');
  assert.equal(trained.rec.jpeg > 500, true, 'jpeg bytes ' + trained.rec.jpeg);
  assert.deepEqual(trained.rec.head, [0xFF, 0xD8, 0xFF]);
  assert.equal(trained.rec.stats.removedCount, 1);
  assert.equal(trained.rec.stats.finalCount, trained.rec.labels.length);
  assert.equal(trained.rec.rejected.length, 1);
  assert.ok(trained.rec.labels.every(l => l.x >= 0 && l.x <= 1 && l.y >= 0 && l.y <= 1 && l.r >= 0 && l.r <= 1 && (l.kind === 'fresh' || l.kind === 'old') && (l.source === 'auto' || l.source === 'added')));
  assert.ok(!trained.rec.rejected[0].source);
  ok('IndexedDB keeps one checked photo (JPEG, normalised labels, rejected false positive) and the tune counter updates');

  const zip = await page.evaluate(async () => {
    window.__dl = [];
    document.addEventListener('click', function (e) {
      const a = e.target.closest && e.target.closest('a');
      if (a && a.download) window.__dl.push(a.download);
    }, true);
    document.getElementById('phTrainExport').click();
    let out = null;
    for (let i = 0; i < 30; i++) { out = await Training.exportZip(); if (out) break; await new Promise(r => setTimeout(r, 50)); }
    const bytes = out ? Array.from(new Uint8Array(await out.blob.arrayBuffer())) : [];
    return { name: out && out.name, bytes, dl: window.__dl.slice(), badge: document.getElementById('phTrainN').textContent };
  });
  assert.equal(zip.name, 'ndm-training.zip');
  assert.ok(zip.dl.indexOf('ndm-training.zip') >= 0, 'Export training set downloads ' + zip.dl.join(','));
  const files = unzip(Buffer.from(zip.bytes));
  assert.ok(files['images/0001.jpg'] && files['images/0001.jpg'][0] === 0xFF);
  assert.ok(files['labels/0001.txt']);
  assert.match(files['data.yaml'].toString('utf8'), /0: fresh_green/);
  assert.match(files['data.yaml'].toString('utf8'), /1: old_shell/);
  assert.equal(files['classes.txt'].toString('utf8'), 'fresh_green\nold_shell\n');
  const lines = files['labels/0001.txt'].toString('utf8').trim().split('\n').filter(Boolean);
  assert.ok(lines.length >= 1);
  assert.ok(lines.every(line => /^[01] \d+\.\d{6} \d+\.\d{6} \d+\.\d{6} \d+\.\d{6}$/.test(line)), lines.join(' | '));
  const ann = JSON.parse(files['annotations.json'].toString('utf8'));
  assert.equal(ann[0].block, 'Block 7');
  assert.equal(ann[0].rejected.length, 1);
  assert.equal(lines.length, ann[0].labels.length, 'YOLO lines are the kept labels, not the rejected ones');
  ok('Export training set is an uncompressed zip with YOLO txt, data.yaml, classes.txt and annotations.json');

  await page.evaluate(() => {
    const stage = document.getElementById('phStage');
    stage.style.position = 'static';
    const sc = document.querySelector('#viewPhoto .scroll');
    const card = document.getElementById('phTrain');
    sc.scrollTop = Math.max(0, card.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 12);
  });
  await sleep(150);
  const shotTrain = path.join(SHOTS, 'training-mobile.png');
  await page.screenshot({ path: shotTrain });
  fs.copyFileSync(shotTrain, path.join(ARTIFACTS, 'training-mobile.png'));
  const trainBox = await page.$('#phTrain');
  if (trainBox) await trainBox.screenshot({ path: path.join(ARTIFACTS, 'training-card-mobile.png') });

  const cleared = await page.evaluate(async () => {
    document.getElementById('phTrainClear').click();
    for (let i = 0; i < 20; i++) { if ((await Training.count()) === 0) break; await new Promise(r => setTimeout(r, 40)); }
    const n = await Training.count();
    const badge = document.getElementById('phTrainN').textContent;
    const tapsBefore = Training.taps();
    document.getElementById('phCalibReset').click();
    return { n, badge, tapsBefore, taps: Training.taps(), key: localStorage.getItem('ndm-calib-v1'), limits: PhotoCount.groundLimits(), calibText: document.getElementById('phCalib').textContent };
  });
  assert.equal(cleared.n, 0);
  assert.equal(cleared.badge, 'Training set: 0 checked photos');
  assert.ok(cleared.tapsBefore >= 1);
  assert.equal(cleared.taps, 0);
  assert.equal(cleared.key, null);
  assert.equal(cleared.calibText, '');
  assert.equal(cleared.limits.fresh.hLo, 28);
  assert.equal(cleared.limits.old.th, 28);
  ok('Clear empties IndexedDB and Reset learned tuning drops ndm-calib-v1');

  assert.deepEqual(errors, [], errors.join('\n'));
  ok('no page or console errors');
  console.log('\n' + passed + ' zoom/training checks passed');
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
