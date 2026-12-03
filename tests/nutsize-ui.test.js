// UI: Nut size calculator + size-to-weight graph inside the Photo / nut drop estimate flow.
// Phone viewport 390×844. Run: NODE_PATH=... node tests/nutsize-ui.test.js [baseUrl] [shotDir]
const puppeteer = require('puppeteer-core');
const fs = require('fs'), path = require('path'), assert = require('assert');
const BASE = process.argv[2] || 'http://127.0.0.1:8231/';
const SHOTS = process.argv[3] || '/opt/cursor/artifacts';
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0; const ok = (name) => { passed++; console.log('ok -', name); };

(async () => {
  const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !/favicon|ERR_FILE_NOT_FOUND/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.setRequestInterception(true);
  page.on('request', r => {
    if (/\/config\.js(\?|$)/.test(r.url())) return r.respond({ status: 200, contentType: 'application/javascript',
      body: "window.YM_CONFIG={INGEST_URL:'',INGEST_KEY:'',AI_COUNT_URL:'',FARM:'',APP_VERSION:'ndm-v1'};" });
    r.continue();
  });
  const ctx = browser.defaultBrowserContext();
  await ctx.overridePermissions(new URL(BASE).origin, ['geolocation']);
  await page.setGeolocation({ latitude: -24.98, longitude: 152.38, accuracy: 3 });
  await page.goto(BASE, { waitUntil: 'networkidle0' });
  await page.click('#startStop');
  await page.waitForFunction(() => document.querySelector('#status b').textContent === 'GPS OK', { timeout: 8000 });
  await page.click('#tabPhoto');
  await sleep(250);

  const prominent = await page.evaluate(() => {
    const b = document.getElementById('phSizeBtn');
    const r = b.getBoundingClientRect();
    const nis = document.getElementById('phNis').getBoundingClientRect();
    return {
      text: b.textContent.trim(), title: b.getAttribute('title') || '',
      w: r.width, h: r.height, belowNis: r.top >= nis.bottom - 1,
      area: document.getElementById('phArea').value,
      drop: document.getElementById('phDropW').value,
      dropLabel: document.getElementById('phDropW').closest('label').childNodes[0].textContent.trim(),
      row: document.getElementById('phRowSp').value,
      tree: document.getElementById('phTreeSp').value,
      out: document.getElementById('phOut').innerText,
      hidden: document.getElementById('phSize').hidden
    };
  });
  assert.equal(prominent.text, 'Agronica size calculator');
  assert.equal(prominent.hidden, true, 'calculator stays collapsed until the button is pressed');
  assert.ok(prominent.h >= 48, 'button height ' + prominent.h);
  assert.ok(prominent.w >= 280, 'button width ' + prominent.w);
  assert.ok(prominent.belowNis, 'button sits under the NIS grams field');
  assert.equal(prominent.area, '2');
  assert.equal(prominent.drop, '3');
  assert.equal(prominent.dropLabel, 'Canopy drop width (m)');
  assert.equal(prominent.row, '8');
  assert.equal(prominent.tree, '3');
  assert.ok(prominent.out.includes('Drop strip'), prominent.out);
  assert.ok(prominent.out.includes('3 m of 8 m row (38%)'), prominent.out);
  ok('Agronica size calculator is a full-width button under NIS weight; sample is 2 m² and the drop strip is 3 m of 8 m (38%)');

  const fifteen = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 240;
    const x = c.getContext('2d'); x.fillStyle = '#6b5344'; x.fillRect(0, 0, 320, 240);
    const im = new Image(); im.src = c.toDataURL('image/png'); await im.decode();
    Photo.setImage(im, { ts: Date.now(), pos: App.lastPos(), row: '1', tree: '1' });
    const t0 = Date.now();
    while ((Photo.state().busy || Photo.state().preview) && Date.now() - t0 < 8000) await new Promise(r => setTimeout(r, 40));
    const cv = document.getElementById('phCanvas'), b = cv.getBoundingClientRect();
    const before = Photo.activeCount();
    for (let i = 0; i < 15; i++) {
      const col = i % 5, row = Math.floor(i / 5);
      cv.dispatchEvent(new MouseEvent('click', { clientX: b.left + (col + 0.5) * b.width / 5, clientY: b.top + (row + 0.5) * b.height / 3, bubbles: true }));
    }
    const est = Photo.calc();
    return { before, n: Photo.activeCount(), out: document.getElementById('phOut').innerText, e: est.e };
  });
  assert.equal(fifteen.before, 0, 'a flat frame is not a nut: ' + fifteen.before);
  assert.equal(fifteen.n, 15);
  assert.equal(fifteen.e.nutsPerM2, 7.5);
  assert.equal(fifteen.e.nutsPerTree, 68);
  assert.equal(fifteen.e.kgPerTree, 0.51);
  assert.equal(fifteen.e.kgHa, 211);
  assert.equal(fifteen.e.tHa, 0.21);
  assert.ok(fifteen.out.includes('211 kg/ha'), fifteen.out);
  assert.ok(fifteen.out.includes('0.21 t/ha'), fifteen.out);
  assert.ok(fifteen.out.includes('3 m of 8 m row (38%)'), fifteen.out);
  ok('15 nuts on 2 m² reads 7.5 nuts/m², 68 nuts/tree, 0.51 kg/tree, 211 kg/ha (0.21 t/ha)');

  await page.evaluate(() => {
    document.querySelector('.ph-stage').style.position = 'relative';
    const sc = document.querySelector('#viewPhoto .scroll');
    const btn = document.getElementById('phSizeBtn');
    const paneTop = sc.getBoundingClientRect().top;
    sc.scrollTop += btn.getBoundingClientRect().top - paneTop - 6;
  });
  await sleep(200);
  const shotEstimate = path.join(SHOTS, 'photo-tab-drop-estimate.png');
  await page.screenshot({ path: shotEstimate });
  ok('photo tab screenshot shows the drop-strip readout and the Agronica size calculator button');

  await page.click('#phSizeBtn');
  await sleep(200);
  const opened = await page.evaluate(() => ({
    open: !document.getElementById('phSize').hidden,
    expanded: document.getElementById('phSizeBtn').getAttribute('aria-expanded'),
    title: document.querySelector('.ph-size-head b').textContent,
    graph: document.querySelector('.ph-size-graph-title').textContent,
    idx: window.NutSize.ready()
  }));
  assert.equal(opened.open, true);
  assert.equal(opened.expanded, 'true');
  assert.equal(opened.title, 'Nut size calculator');
  assert.equal(opened.graph, 'Nut size-to-weight graph');
  assert.equal(opened.idx, true, 'published index loaded');
  ok('Size button opens the calculator and the published index is loaded');

  await page.evaluate(() => { document.getElementById('phDiam').value = '24'; document.getElementById('phDiam').dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(100);
  const d24 = await page.evaluate(() => {
    const out = document.getElementById('phSizeOut').innerText;
    const svg = document.querySelector('#phSizeChart svg');
    const paths = svg.querySelectorAll('path').length;
    const poly = svg.querySelectorAll('polygon').length;
    return { out, dia: svg.getAttribute('data-diameter'), w: svg.getAttribute('data-weight'), paths, poly, label: svg.getAttribute('aria-label'),
      curves: { ten: !!svg.querySelector('path[stroke="#ffb400"]'), low: !!svg.querySelector('path[stroke="#f3d2a4"]'), fresh: !!svg.querySelector('path[stroke="#b6d81c"]'), points: svg.querySelectorAll('circle').length } };
  });
  assert.ok(d24.out.includes('24.0 mm'), d24.out);
  assert.ok(d24.out.includes('6.89 g'), d24.out);
  assert.ok(d24.out.includes('6.28') && d24.out.includes('8.23'), d24.out);
  assert.ok(d24.out.includes('145'), d24.out);
  assert.ok(d24.out.includes('2.85 g'), d24.out);
  assert.ok(/Within the 20–28 mm/.test(d24.out), d24.out);
  assert.equal(d24.dia, '24');
  assert.equal(d24.w, '6.89');
  assert.ok(d24.poly >= 1 && d24.paths >= 3, 'band + curves');
  assert.ok(d24.curves.ten && d24.curves.low && d24.curves.fresh && d24.curves.points > 10, JSON.stringify(d24.curves));
  assert.ok(/6\.89 g at 10% moisture/.test(d24.label), d24.label);
  ok('24 mm reads 6.89 g at 10% moisture, shell 6.28–8.23 g, and the graph highlights it');

  const shotCalc = path.join(SHOTS, 'nut-size-calculator.png');
  await page.evaluate(() => {
    const stage = document.querySelector('.ph-stage');
    stage.dataset.pos = stage.style.position;
    stage.style.position = 'relative';
    document.getElementById('phSize').scrollIntoView({ block: 'start' });
  });
  await sleep(200);
  await page.screenshot({ path: shotCalc });
  await page.evaluate(() => {
    const stage = document.querySelector('.ph-stage');
    stage.style.position = stage.dataset.pos || '';
  });
  const chart = await page.$('#phSizeChart');
  const shotGraph = path.join(SHOTS, 'nut-size-graph.png');
  await chart.screenshot({ path: shotGraph });
  ok('screenshots saved');

  await page.evaluate(() => { document.getElementById('phDiam').value = '18'; document.getElementById('phDiam').dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(80);
  const ex = await page.$eval('#phSizeExtrap', e => e.textContent);
  assert.ok(/Extrapolated/.test(ex), ex);
  ok('18 mm is marked extrapolated');

  await page.click('.ph-size-mode [data-mode="band"]');
  await page.click('#phSizeBands [data-band="22-24"]');
  await sleep(80);
  const band = await page.$eval('#phSizeOut', e => e.innerText);
  assert.ok(band.includes('23.0 mm'), band);
  assert.ok(band.includes('6.07 g'), band);
  assert.ok(/Within the 20–28 mm/.test(band), band);
  ok('22–24 mm band uses the 23 mm mid-point, 6.07 g');

  await page.click('.ph-size-mode [data-mode="mix"]');
  await page.type('#phMix22', '30');
  await page.type('#phMix24', '10');
  await sleep(80);
  const mix = await page.evaluate(() => {
    const est = NutSize.fromDistribution([{ band: '22-24', n: 30 }, { band: '24-26', n: 10 }]);
    return { out: document.getElementById('phSizeOut').innerText, dia: est.diameterMm, g: est.nisG2.toFixed(2) };
  });
  assert.equal(mix.dia, 23.5);
  assert.ok(mix.out.includes('23.5 mm'), mix.out);
  assert.ok(mix.out.includes(mix.g + ' g'), mix.out);
  ok('mix of 30 × 22–24 and 10 × 24–26 gives a 23.5 mm count-weighted mean');

  const before = await page.$eval('#phNis', e => e.value);
  assert.equal(before, '7.5');
  await page.click('#phSizeUse');
  await sleep(80);
  const used = await page.evaluate(() => ({
    nis: document.getElementById('phNis').value,
    src: document.getElementById('phNisSrc').textContent,
    out: document.getElementById('phOut').innerText,
    calc: Photo.calc()
  }));
  assert.equal(used.nis, mix.g);
  assert.equal(mix.g, '6.50');
  assert.ok(/From Nut size/.test(used.src) && /size mix/.test(used.src), used.src);
  assert.ok(used.out.includes(String(+mix.g) + ' g'), used.out);
  assert.equal(used.calc.e.nisG, +mix.g);
  const maths = await page.evaluate((g) => {
    const a = PhotoCount.dropEstimate(40, { areaM2: 2, dropWidthM: 3, rowSp: 8, treeSp: 3, nisG: 7.5 });
    const b = PhotoCount.dropEstimate(40, { areaM2: 2, dropWidthM: 3, rowSp: 8, treeSp: 3, nisG: +g });
    return { a: a.kgHa, b: b.kgHa, t: b.tHa, tree: b.kgPerTree, loss: Math.round(b.tHa / 4 * 1000) / 10 };
  }, mix.g);
  assert.ok(maths.b < maths.a && maths.b > 0, JSON.stringify(maths));
  ok('Use weight writes ' + mix.g + ' g into NIS weight and the drop maths moves (' + maths.a + ' → ' + maths.b + ' kg/ha for 40 nuts)');

  await page.click('#phExpected');
  await page.evaluate(() => { const el = document.getElementById('phExpected'); el.value = '4'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  // A real ground count so the on-screen kg/ha, t/ha and yield-loss line update with the new grams.
  await page.evaluate(async () => {
    Photo.applyPreset('Green husk sunny');
    const im = new Image(); im.src = 'tests/photos/p4.jpg'; await im.decode();
    Photo.setImage(im, { ts: Date.now(), pos: App.lastPos(), row: '3', tree: '4' });
    await new Promise(r => setTimeout(r, 1200));
  });
  const weighed = await page.evaluate((g) => {
    const heavy = document.getElementById('phOut').innerText;
    document.getElementById('phNis').value = '8.4';
    document.getElementById('phNis').dispatchEvent(new Event('input', { bubbles: true }));
    const typed = document.getElementById('phOut').innerText;
    return { heavy, typed, nis: document.getElementById('phNis').value, src: Photo.opts.nisSource, n: Photo.count() };
  }, mix.g);
  assert.ok(weighed.n > 0, 'photo counted some nuts');
  assert.ok(weighed.heavy.includes(String(+mix.g) + ' g'), weighed.heavy);
  assert.ok(/kg\/ha/.test(weighed.heavy), weighed.heavy);
  assert.ok(weighed.typed.includes('8.4 g'), weighed.typed);
  assert.ok(!weighed.typed.includes(mix.g + ' g'), 'manual grams replaced the calculator weight:\n' + weighed.typed);
  assert.equal(weighed.src, 'manual');
  assert.notEqual(weighed.heavy, weighed.typed);
  ok('typed grams (8.4 g) override the calculator and the on-screen drop estimate follows (' + weighed.n + ' nuts)');

  await page.evaluate(() => document.querySelector('.ph-size-mode [data-mode="diameter"]').click());
  await page.evaluate(() => { document.getElementById('phDiam').value = '25'; document.getElementById('phDiam').dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(50);
  const stayed = await page.$eval('#phNis', e => e.value);
  assert.equal(stayed, '8.4', 'moving the slider must not clobber a typed weight');
  await page.evaluate(() => document.getElementById('phSizeUse').click());
  const relinked = await page.$eval('#phNis', e => e.value);
  assert.equal(relinked, '7.79');
  const live = await page.evaluate(() => {
    document.getElementById('phDiam').value = '26';
    document.getElementById('phDiam').dispatchEvent(new Event('input', { bubbles: true }));
    return { nis: document.getElementById('phNis').value, out: document.getElementById('phOut').innerText, src: document.getElementById('phNisSrc').textContent };
  });
  assert.equal(live.nis, '8.76');
  assert.ok(live.out.includes('8.76 g'), live.out);
  assert.ok(/26\.0 mm/.test(live.src), live.src);
  ok('after Use weight, the diameter slider stays linked (25 mm → 7.79 g, 26 mm → 8.76 g)');

  const saved = await page.evaluate(() => {
    document.getElementById('phSave').click();
    const m = App.state().marks.slice(-1)[0];
    const up = window.Upload.markPayload(m);
    return { m: { nisG: m.nisG, nisDiameterMm: m.nisDiameterMm, nisSource: m.nisSource, nisLowG: m.nisLowG, nisHighG: m.nisHighG, estKgHa: m.estKgHa, photoCount: m.photoCount, rating: m.rating },
      upKeys: Object.keys(up), out: document.getElementById('phOut').innerText };
  });
  assert.equal(saved.m.nisG, 8.76);
  assert.equal(saved.m.nisDiameterMm, 26);
  assert.equal(saved.m.nisSource, 'diameter');
  assert.equal(saved.m.nisLowG, 7.99);
  assert.equal(saved.m.nisHighG, 10.47);
  assert.ok(saved.m.photoCount > 0 && saved.m.estKgHa > 0 && saved.m.rating, JSON.stringify(saved.m));
  assert.ok(!saved.upKeys.includes('nisG') && !saved.upKeys.includes('nisSource'), saved.upKeys.join(','));
  assert.ok(/Yield loss/.test(saved.out), saved.out);
  ok('saved mark keeps diameter, shell range and source; upload payload does not grow new fields');

  await page.evaluate(() => {
    document.querySelector('.ph-stage').style.position = 'relative';
    document.getElementById('phOut').scrollIntoView({ block: 'center' });
  });
  await sleep(150);
  await page.screenshot({ path: path.join(SHOTS, 'nut-size-estimate.png') });

  const lay = await page.evaluate(() => {
    const els = [...document.querySelectorAll('#phSize button, #phSize input, #phNis, #phSizeBtn')].filter(e => e.offsetParent);
    const R = els.map(e => { const b = e.getBoundingClientRect(); return { id: e.id || e.getAttribute('data-band') || e.getAttribute('data-mode') || e.type, type: e.type, x: b.left, y: b.top, w: b.width, h: b.height }; });
    const bad = [];
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
      const a = R[i], b = R[j];
      if (a.w < 1 || b.w < 1) continue;
      if (a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1) bad.push(a.id + ' x ' + b.id);
    }
    const off = R.filter(a => a.w > 1 && (a.x < -1 || a.x + a.w > innerWidth + 1)).map(a => a.id);
    const taps = R.filter(a => a.type !== 'checkbox' && a.h > 0);
    const minTouch = Math.min(...taps.map(a => a.h));
    const short = taps.filter(a => a.h < 32).map(a => a.id + ':' + Math.round(a.h));
    return { n: R.length, bad, off, minTouch, short };
  });
  assert.deepEqual(lay.bad, [], 'overlaps: ' + lay.bad.join(', '));
  assert.deepEqual(lay.off, [], 'off-screen: ' + lay.off.join(', '));
  assert.deepEqual(lay.short, [], 'short controls: ' + lay.short.join(', '));
  ok('390×844: calculator controls do not overlap (min height ' + Math.round(lay.minTouch) + ' px)');

  assert.deepEqual(errors, [], errors.join('\n'));
  ok('no console or page errors');
  console.log('\n' + passed + ' nut-size UI checks passed');
  console.log('shots', shotCalc, shotGraph);
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
