// Agronica NIS size-to-weight model: cubic fit, shell envelope, bands, mix, extrapolation, KML/CSV.
// Run: NODE_PATH=... node tests/nutsize.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { DOMParser } = require('@xmldom/xmldom');
const NS = require('../nutsize.js');
const Y = require('../yield.js');
const PC = require('../photocount.js');
const idx = require('../data/nut_size_weight_index.json');
global.self = global;
global.YM = Y;
global.YM_CONFIG = { INGEST_URL: 'http://example.test/api/yield/submit', INGEST_KEY: 'k', APP_VERSION: 'ndm-v1' };
global.localStorage = { _s: {}, getItem(k) { return this._s[k] || null; }, setItem(k, v) { this._s[k] = String(v); } };
require('../upload.js');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

t('coefficients match the published index', () => {
  const fit = idx.model.dry_commercial_fit;
  assert.equal(NS.A_10, fit.a_at_10_moisture);
  assert.equal(NS.A_10, 0.0004985444565137446);
  assert.equal(NS.A_1P5, fit.a_at_approx_1p5_moisture);
  assert.equal(NS.A_FRESH, idx.model.fresh_penoni_fit.a);
  assert.equal(NS.A_KERNEL_10, idx.model.kernel_dry_fit.a_at_10_moisture);
  assert.equal(NS.MC_SCALE, idx.model.moisture_conversion.from_1p5_to_10_scale);
  assert.ok(Math.abs(NS.A_LOW_10 - fit.thin_shell_a_1p5_A4_A16 * NS.MC_SCALE) < 1e-18);
  assert.ok(Math.abs(NS.A_HIGH_10 - fit.thick_shell_a_1p5_Ikaika * NS.MC_SCALE) < 1e-18);
  assert.equal(idx.index.length, 57);
  assert.equal(idx.measured_points.length, 34);
  assert.equal(NS.measured().length, 34);
});

t('10% moisture cubic matches every published millimetre, including the shell envelope and kernel', () => {
  idx.index.forEach(row => {
    const est = NS.fromDiameter(row.diameter_mm);
    if (row.series === 'index_10pct_industry') {
      assert.equal(NS.round3(est.nisG), row.nis_weight_g, '10% ' + row.diameter_mm);
      assert.equal(NS.round3(est.lowG), row.nis_weight_low_g, 'low ' + row.diameter_mm);
      assert.equal(NS.round3(est.highG), row.nis_weight_high_g, 'high ' + row.diameter_mm);
      assert.equal(NS.round3(est.kernelG), row.kernel_weight_g, 'kernel ' + row.diameter_mm);
    } else if (row.series === 'index_1p5pct') {
      assert.equal(NS.round3(est.g15), row.nis_weight_g, '1.5% ' + row.diameter_mm);
      assert.equal(NS.round3(NS.cube(NS.A_THIN_1P5, row.diameter_mm)), row.nis_weight_low_g, '1.5% low ' + row.diameter_mm);
      assert.equal(NS.round3(NS.cube(NS.A_THICK_1P5, row.diameter_mm)), row.nis_weight_high_g, '1.5% high ' + row.diameter_mm);
    } else if (row.series === 'index_fresh_penoni') {
      assert.equal(NS.round3(est.freshG), row.nis_weight_g, 'fresh ' + row.diameter_mm);
    } else assert.fail('unexpected series ' + row.series);
  });
});

t('24 mm is 6.89 g at 10% moisture, inside the calibration range', () => {
  const e = NS.fromDiameter(24);
  assert.equal(e.ok, true);
  assert.equal(e.nisG2, 6.89);
  assert.equal(e.lowG2, 6.28);
  assert.equal(e.highG2, 8.23);
  assert.equal(e.kernelG2, 2.85);
  assert.equal(e.nutsPerKgR, 145);
  assert.equal(e.extrapolated, false);
  assert.ok(e.lowG < e.nisG && e.nisG < e.highG);
});

t('diameters outside 20–28 mm are flagged as extrapolated; 20 and 28 are not', () => {
  [14, 18, 19.9, 28.1, 29, 32].forEach(d => assert.equal(NS.fromDiameter(d).extrapolated, true, String(d)));
  [20, 24, 28].forEach(d => assert.equal(NS.fromDiameter(d).extrapolated, false, String(d)));
  assert.equal(NS.fromDiameter(13).ok, false);
  assert.equal(NS.fromDiameter(33).ok, false);
  const note = idx.index.find(r => r.series === 'index_10pct_industry' && r.diameter_mm === 14);
  assert.ok(/Extrapolated/.test(note.notes));
  const inside = idx.index.find(r => r.series === 'index_10pct_industry' && r.diameter_mm === 24);
  assert.ok(/Interpolated within/.test(inside.notes));
});

t('WMO/AMS size bands use the mid diameter and match the published band table', () => {
  const map = { '18-20 mm': '18-20', '20-22 mm': '20-22', '22-24 mm': '22-24', '24-26 mm': '24-26', '26 mm+': '26+' };
  assert.equal(idx.processor_size_bands.bands.length, 5);
  idx.processor_size_bands.bands.forEach(b => {
    const est = NS.fromBand(map[b.band]);
    assert.equal(est.ok, true, b.band);
    assert.equal(est.diameterMm, b.mid_diameter_mm, b.band);
    assert.equal(est.nisG2, b.modelled_nis_g_10pct, b.band);
    assert.equal(est.lowG2, b.modelled_nis_g_10pct_low, b.band + ' low');
    assert.equal(est.highG2, b.modelled_nis_g_10pct_high, b.band + ' high');
    assert.equal(est.g15_2, b.modelled_nis_g_1p5pct, b.band + ' 1.5%');
    assert.equal(est.freshG2, b.modelled_nis_g_fresh, b.band + ' fresh');
    assert.equal(est.kernelG2, b.modelled_kernel_g_10pct, b.band + ' kernel');
  });
  assert.equal(NS.fromBand('22-24').nisG2, 6.07);
  assert.equal(NS.fromBand('18-20').extrapolated, true, '18–20 mm mid-point is 19 mm');
  assert.equal(NS.fromBand('26+').extrapolated, false, '26+ uses 27 mm');
  assert.equal(NS.fromBand('nope').ok, false);
});

t('a size mix is the count-weighted mean diameter and the average nut weight', () => {
  const rows = [{ band: '22-24', n: 30 }, { band: '24-26', n: 10 }, { band: '18-20', n: 0 }];
  const est = NS.fromDistribution(rows);
  assert.equal(est.ok, true);
  assert.equal(est.mode, 'distribution');
  assert.equal(est.diameterMm, 23.5);
  const w23 = NS.fromDiameter(23).nisG, w25 = NS.fromDiameter(25).nisG;
  assert.ok(Math.abs(est.nisG - (30 * w23 + 10 * w25) / 40) < 1e-9);
  assert.ok(Math.abs(est.nisG - NS.fromDiameter(23.5).nisG) > 0.01, 'average nut is not the weight of the mean diameter');
  assert.equal(est.extrapolated, false);
  const withSmall = NS.fromDistribution([{ band: '18-20', n: 5 }, { band: '22-24', n: 5 }]);
  assert.equal(withSmall.diameterMm, 21);
  assert.equal(withSmall.extrapolated, true, 'a band whose mid-point is outside 20–28 mm flags the mix');
  assert.equal(NS.fromDistribution([]).ok, false);
  assert.equal(NS.fromDistribution([{ band: '22-24', n: 0 }]).ok, false);
  const pct = NS.fromDistribution([{ band: '20-22', n: 25 }, { band: '22-24', n: 50 }, { band: '24-26', n: 25 }]);
  assert.equal(pct.diameterMm, 23);
  assert.ok(Math.abs(pct.nisG - NS.fromDiameter(23).nisG) > 0);
});

t('the graph draws the 10% curve, the shell band, optional reference curves and the highlight', () => {
  const svg = NS.chartSvg({ diameterMm: 24, weightG: NS.fromDiameter(24).nisG, lowG: NS.fromDiameter(24).lowG, highG: NS.fromDiameter(24).highG, show15: true, showFresh: true, extrapolated: false });
  assert.ok(svg.includes('<polygon'), 'shell band');
  assert.ok(svg.includes('#ffb400'), '10% curve');
  assert.ok(svg.includes('#f3d2a4'), '1.5% curve');
  assert.ok(svg.includes('#b6d81c'), 'fresh curve');
  assert.ok(svg.includes('data-diameter="24"'));
  assert.ok(svg.includes('data-weight="6.89"'));
  assert.ok(/24\.0 mm/.test(svg));
  assert.ok(NS.measured().length > 0 && (svg.match(/<circle /g) || []).length > 10, 'published points are drawn');
  const bare = NS.chartSvg({ diameterMm: 18, weightG: 3, show15: false, showFresh: false });
  assert.ok(!bare.includes('#f3d2a4') && !bare.includes('#b6d81c'));
  assert.ok(bare.includes('Extrapolated'));
});

t('using the modelled grams changes the nut drop estimate, and the upload stays on the old contract', () => {
  const g = NS.fromDiameter(24).nisG2;
  const before = PC.dropEstimate(50, { areaM2: 1, dropWidthM: 3, rowSp: 8, treeSp: 3, nisG: 7.5 });
  const after = PC.dropEstimate(50, { areaM2: 1, dropWidthM: 3, rowSp: 8, treeSp: 3, nisG: g });
  const frac = 3 / 8;
  assert.equal(before.canopyFrac, frac);
  assert.equal(before.kgHa, Math.round(50 * 10000 * frac * 7.5 / 1000));
  assert.equal(after.kgHa, Math.round(50 * 10000 * frac * g / 1000));
  assert.notEqual(after.kgHa, before.kgHa);
  assert.notEqual(after.tHa, before.tHa);
  assert.notEqual(after.kgPerTree, before.kgPerTree);
  assert.ok(after.kgHa < before.kgHa);
  const mark = { id: 'ndsize', ts: 1730000000000, lat: -24.9, lon: 152.3, rating: 'high', session: 's1', block: 'B7', variety: 'A16',
    photoCount: 50, estKgHa: after.kgHa, nisG: g, nisDiameterMm: 24, nisLowG: 6.28, nisHighG: 8.23, nisSource: 'diameter' };
  const up = global.Upload.markPayload(mark);
  assert.ok(!('nisG' in up) && !('nisDiameterMm' in up) && !('nisSource' in up), 'upload payload is unchanged: ' + Object.keys(up));
  const kml = Y.buildKml({ marks: [mark] });
  const back = Y.parseKml(kml, DOMParser).marks[0];
  assert.equal(back.nisG, 6.89);
  assert.equal(back.nisDiameterMm, 24);
  assert.equal(back.nisLowG, 6.28);
  assert.equal(back.nisHighG, 8.23);
  assert.equal(back.nisSource, 'diameter');
  const csv = Y.buildCsv({ marks: [mark] });
  assert.ok(csv.split('\r\n')[0].includes('nis_g') && csv.includes('nis_diameter_mm') && csv.includes('nis_source'));
  const crow = Y.parseCsv(csv).marks[0];
  assert.equal(crow.nisG, 6.89);
  assert.equal(crow.nisDiameterMm, 24);
  assert.equal(crow.nisSource, 'diameter');
  const mix = Object.assign({}, mark, { nisSource: 'distribution', nisSizeBand: '', nisMix: '22-24:30;24-26:10', nisDiameterMm: 23.5 });
  const mixBack = Y.parseCsv(Y.buildCsv({ marks: [mix] })).marks[0];
  assert.equal(mixBack.nisMix, '22-24:30;24-26:10');
  assert.equal(mixBack.nisDiameterMm, 23.5);
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  assert.ok(sw.includes('./nutsize.js') && sw.includes('./data/nut_size_weight_index.json'), 'precache lists the index');
  assert.ok(sw.includes("const CACHE = 'macs-nut-drop-marker-v4'"), 'cache version is v4');
});

console.log('\n' + n + ' size-to-weight checks passed');
