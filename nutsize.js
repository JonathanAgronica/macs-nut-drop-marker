/* Agronica macadamia nut-in-shell size-to-weight index.
   weight_g = a * diameter_mm^3. The 10% moisture series is the Australian industry payment basis.
   Works offline: the coefficients live in this file, and the published lookup table plus measured
   cultivar points ship in data/nut_size_weight_index.json (precached by sw.js). */
(function (root) {
  'use strict';
  var A_10 = 0.0004985444565137446;
  var A_1P5 = 0.0004555228536673809;
  var A_THIN_1P5 = 0.00041531098174838306;
  var A_THICK_1P5 = 0.0005441074576347872;
  var A_KERNEL_10 = 0.00020627816006792976;
  var A_KERNEL_1P5 = 0.0001884775066610526;
  var A_FRESH = 0.0005400578716488754;
  var A_FRESH_KERNEL = 0.0001800280662246065;
  var MC_SCALE = (1 - 0.015) / (1 - 0.10);   // 1.5% -> 10% moisture, uniform whole-nut assumption
  var A_LOW_10 = A_THIN_1P5 * MC_SCALE;      // thin shell (A4 / A16)
  var A_HIGH_10 = A_THICK_1P5 * MC_SCALE;    // thicker shell (Ikaika)
  var D_MIN = 14, D_MAX = 32, CAL_MIN = 20, CAL_MAX = 28;

  var BANDS = [
    { id: '18-20', label: '18–20 mm', lo: 18, hi: 20, mid: 19 },
    { id: '20-22', label: '20–22 mm', lo: 20, hi: 22, mid: 21 },
    { id: '22-24', label: '22–24 mm', lo: 22, hi: 24, mid: 23 },
    { id: '24-26', label: '24–26 mm', lo: 24, hi: 26, mid: 25 },
    { id: '26+', label: '26+ mm', lo: 26, hi: null, mid: 27 }
  ];

  var indexRows = null;
  var measured = [];
  var indexMeta = null;
  var listeners = [];
  var ready = false;

  function cube(a, d) { return a * d * d * d; }
  function roundTo(x, dp) {
    var f = Math.pow(10, dp);
    return Math.round((x + Number.EPSILON) * f) / f;
  }
  function round2(x) { return roundTo(x, 2); }
  function round3(x) { return roundTo(x, 3); }
  function extrapolated(d) { return !(d >= CAL_MIN && d <= CAL_MAX); }

  function bandById(id) {
    id = String(id == null ? '' : id).replace(/\s*mm\s*$/i, '').replace(/\s+/g, '').replace('–', '-');
    if (id === '26' || id === '26mm+' || id === '26+') id = '26+';
    for (var i = 0; i < BANDS.length; i++) if (BANDS[i].id === id) return BANDS[i];
    return null;
  }

  function fromDiameter(d) {
    d = +d;
    if (!isFinite(d)) return { ok: false, reason: 'Enter a nut diameter in millimetres.' };
    if (d < D_MIN || d > D_MAX) return { ok: false, reason: 'Diameter must be between 14 and 32 mm.' };
    var nis = cube(A_10, d), low = cube(A_LOW_10, d), high = cube(A_HIGH_10, d), kernel = cube(A_KERNEL_10, d);
    return pack({
      ok: true, mode: 'diameter', diameterMm: d, band: '', bandLabel: '',
      nisG: nis, lowG: low, highG: high, kernelG: kernel,
      g15: cube(A_1P5, d), freshG: cube(A_FRESH, d),
      kernel15: cube(A_KERNEL_1P5, d), freshKernel: cube(A_FRESH_KERNEL, d),
      parts: []
    });
  }

  function fromBand(id) {
    var b = bandById(id);
    if (!b) return { ok: false, reason: 'Pick a processor size band.' };
    var est = fromDiameter(b.mid);
    est.mode = 'band';
    est.band = b.id;
    est.bandLabel = b.label;
    return est;
  }

  // Counts or percentages: both are weights. Average NIS weight is the count-weighted mean of the
  // band weights (each band at its mid diameter), not the weight of the mean diameter — mass is cubic.
  function fromDistribution(rows) {
    rows = rows || [];
    var parts = [], nSum = 0, dSum = 0, wSum = 0, loSum = 0, hiSum = 0, kSum = 0, g15Sum = 0, frSum = 0;
    var partEx = false;
    for (var i = 0; i < rows.length; i++) {
      var n = +rows[i].n;
      if (!(n > 0)) continue;
      var b = bandById(rows[i].band);
      if (!b) continue;
      var one = fromDiameter(b.mid);
      nSum += n; dSum += n * b.mid; wSum += n * one.nisG; loSum += n * one.lowG; hiSum += n * one.highG;
      kSum += n * one.kernelG; g15Sum += n * one.g15; frSum += n * one.freshG;
      if (one.extrapolated) partEx = true;
      parts.push({ band: b.id, label: b.label, n: n, mid: b.mid, nisG: one.nisG });
    }
    if (!(nSum > 0)) return { ok: false, reason: 'Enter a count or a percent in at least one size band.' };
    var d = dSum / nSum;
    return pack({
      ok: true, mode: 'distribution', diameterMm: d, band: '', bandLabel: '',
      nisG: wSum / nSum, lowG: loSum / nSum, highG: hiSum / nSum, kernelG: kSum / nSum,
      g15: g15Sum / nSum, freshG: frSum / nSum, kernel15: null, freshKernel: null,
      parts: parts, partExtrapolated: partEx,
      curveG: cube(A_10, d)
    });
  }

  function pack(o) {
    o.nisG2 = round2(o.nisG);
    o.lowG2 = round2(o.lowG);
    o.highG2 = round2(o.highG);
    o.kernelG2 = round2(o.kernelG);
    o.g15_2 = round2(o.g15);
    o.freshG2 = round2(o.freshG);
    o.nutsPerKg = 1000 / o.nisG;
    o.nutsPerKgR = Math.round(o.nutsPerKg);
    o.extrapolated = !!(o.partExtrapolated || extrapolated(o.diameterMm));
    o.basis = '10% moisture (Australian industry payment basis)';
    return o;
  }

  function lookup(series, diameterMm) {
    if (!indexRows) return null;
    var hit = null;
    for (var i = 0; i < indexRows.length; i++) {
      var r = indexRows[i];
      if (r.series === series && r.diameter_mm === diameterMm) { hit = r; break; }
    }
    return hit;
  }

  function attachIndex(data) {
    if (!data || !data.model) return false;
    indexMeta = data;
    indexRows = data.index || [];
    measured = (data.measured_points || []).filter(function (p) {
      return isFinite(+p.diameter_mm) && isFinite(+p.nis_weight_g);
    });
    ready = true;
    listeners.forEach(function (fn) { try { fn(data); } catch (e) {} });
    return true;
  }

  function onIndex(fn) {
    listeners.push(fn);
    if (ready) { try { fn(indexMeta); } catch (e) {} }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function curvePath(a, X, Y, step) {
    var d = [], mm;
    for (mm = D_MIN; mm <= D_MAX + 1e-9; mm += step) {
      var x = X(mm), y = Y(cube(a, mm));
      d.push((d.length ? 'L' : 'M') + x.toFixed(2) + ',' + y.toFixed(2));
    }
    return d.join('');
  }

  function chartSvg(opts) {
    opts = opts || {};
    var W = 360, H = 236, L = 36, R = 12, T = 22, B = 28;
    var x0 = 13.5, x1 = 32.4, y0 = 0, y1 = 20;
    function X(d) { return L + (d - x0) / (x1 - x0) * (W - L - R); }
    function Y(g) { return T + (1 - (g - y0) / (y1 - y0)) * (H - T - B); }
    var step = 0.5;
    var band = [];
    var mm;
    for (mm = D_MIN; mm <= D_MAX + 1e-9; mm += step) band.push(X(mm).toFixed(2) + ',' + Y(cube(A_LOW_10, mm)).toFixed(2));
    for (mm = D_MAX; mm >= D_MIN - 1e-9; mm -= step) band.push(X(mm).toFixed(2) + ',' + Y(cube(A_HIGH_10, mm)).toFixed(2));
    var parts = [];
    parts.push('<rect width="' + W + '" height="' + H + '" fill="#141414"/>');
    parts.push('<clipPath id="nsPlotClip"><rect x="' + L + '" y="' + T + '" width="' + (W - L - R) + '" height="' + (H - T - B) + '"/></clipPath>');
    var grid = '';
    [0, 5, 10, 15, 20].forEach(function (g) {
      var y = Y(g);
      grid += '<line x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y.toFixed(1) + '" stroke="#ffffff22"/>';
      grid += '<text x="' + (L - 4) + '" y="' + (y + 3).toFixed(1) + '" text-anchor="end" fill="#fbf6f0" font-size="10">' + g + '</text>';
    });
    [14, 18, 22, 26, 30].forEach(function (d) {
      var x = X(d);
      grid += '<line x1="' + x.toFixed(1) + '" y1="' + T + '" x2="' + x.toFixed(1) + '" y2="' + (H - B) + '" stroke="#ffffff14"/>';
      grid += '<text x="' + x.toFixed(1) + '" y="' + (H - B + 14) + '" text-anchor="middle" fill="#fbf6f0" font-size="10">' + d + '</text>';
    });
    parts.push(grid);
    parts.push('<g clip-path="url(#nsPlotClip)">');
    parts.push('<polygon points="' + band.join(' ') + '" fill="#ffb40038" stroke="none"/>');
    if (opts.showFresh !== false) parts.push('<path d="' + curvePath(A_FRESH, X, Y, step) + '" fill="none" stroke="#b6d81c" stroke-width="1.6" stroke-dasharray="1.6 3.2" stroke-linejoin="round"/>');
    if (opts.show15 !== false) parts.push('<path d="' + curvePath(A_1P5, X, Y, step) + '" fill="none" stroke="#f3d2a4" stroke-width="1.6" stroke-dasharray="5 4" stroke-linejoin="round"/>');
    parts.push('<path d="' + curvePath(A_10, X, Y, step) + '" fill="none" stroke="#ffb400" stroke-width="2.5" stroke-linejoin="round"/>');
    measured.forEach(function (p) {
      var col = p.series === 'measured_fresh_commercial' ? '#d2ec7a' : (String(p.series).indexOf('wild') >= 0 ? '#d4a0ff' : '#8ec5ff');
      var cx = X(+p.diameter_mm), cy = Y(+p.nis_weight_g);
      parts.push('<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="2.3" fill="' + col + '" stroke="#141414" stroke-width="0.6"><title>' + esc(p.variety || 'Published') + ' ' + (+p.diameter_mm) + ' mm, ' + (+p.nis_weight_g) + ' g</title></circle>');
    });
    var dSel = opts.diameterMm, wSel = opts.weightG;
    if (isFinite(+dSel) && isFinite(+wSel)) {
      var x = X(+dSel), y = Y(+wSel);
      var yLo = isFinite(+opts.lowG) ? Y(+opts.lowG) : null, yHi = isFinite(+opts.highG) ? Y(+opts.highG) : null;
      parts.push('<line x1="' + x.toFixed(1) + '" y1="' + T + '" x2="' + x.toFixed(1) + '" y2="' + (H - B) + '" stroke="#ffffff66" stroke-width="1"/>');
      parts.push('<line x1="' + L + '" y1="' + y.toFixed(1) + '" x2="' + (W - R) + '" y2="' + y.toFixed(1) + '" stroke="#ffffff66" stroke-width="1"/>');
      if (yLo != null && yHi != null) parts.push('<line x1="' + x.toFixed(1) + '" y1="' + yHi.toFixed(1) + '" x2="' + x.toFixed(1) + '" y2="' + yLo.toFixed(1) + '" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>');
      parts.push('<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="5.5" fill="#fff" stroke="#ffb400" stroke-width="2.5"/>');
    }
    parts.push('</g>');
    parts.push('<text x="' + L + '" y="13" fill="#fbf6f0" font-size="11" font-weight="700">Weight (g)</text>');
    parts.push('<text x="' + (W - R) + '" y="' + (H - 3) + '" text-anchor="end" fill="#fbf6f0" font-size="11">Diameter (mm)</text>');
    var label = 'Macadamia NIS size-to-weight. ';
    if (isFinite(+dSel) && isFinite(+wSel)) label += (+dSel).toFixed(1) + ' mm, ' + round2(+wSel).toFixed(2) + ' g at 10% moisture.';
    else label += '10% moisture curve with thin-to-thick shell band.';
    if (opts.extrapolated || (isFinite(+dSel) && extrapolated(+dSel))) label += ' Extrapolated outside 20–28 mm.';
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" font-family="system-ui,sans-serif" aria-label="' + esc(label) + '" data-diameter="' + (isFinite(+dSel) ? (+dSel) : '') + '" data-weight="' + (isFinite(+wSel) ? round2(+wSel) : '') + '">' +
      '<title>' + esc(label) + '</title>' + parts.join('') + '</svg>';
  }

  var api = {
    A_10: A_10, A_1P5: A_1P5, A_FRESH: A_FRESH, A_KERNEL_10: A_KERNEL_10, A_LOW_10: A_LOW_10, A_HIGH_10: A_HIGH_10,
    A_THIN_1P5: A_THIN_1P5, A_THICK_1P5: A_THICK_1P5, MC_SCALE: MC_SCALE,
    D_MIN: D_MIN, D_MAX: D_MAX, CAL_MIN: CAL_MIN, CAL_MAX: CAL_MAX,
    BANDS: BANDS, bandById: bandById, fromDiameter: fromDiameter, fromBand: fromBand, fromDistribution: fromDistribution,
    extrapolated: extrapolated, lookup: lookup, attachIndex: attachIndex, onIndex: onIndex, chartSvg: chartSvg,
    round2: round2, round3: round3, cube: cube,
    measured: function () { return measured.slice(); },
    ready: function () { return ready; }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    try { api.attachIndex(require('./data/nut_size_weight_index.json')); } catch (e) {}
  } else {
    root.NutSize = api;
    if (typeof fetch === 'function') {
      fetch('data/nut_size_weight_index.json').then(function (r) {
        if (!r.ok) throw new Error('nut size index ' + r.status);
        return r.json();
      }).then(api.attachIndex).catch(function () {});
    }
  }
})(typeof self !== 'undefined' ? self : this);
