/* Field-correction capture for Mac's Nut Drop Marker.
   Everything stays on the phone, under the ndm- namespace (never Mac's Yield Marker):
     - IndexedDB ndm-training-v1: one record per checked photo (JPEG + verified labels + rejected false positives)
     - localStorage ndm-calib-v1: a bounded orchard profile learned from add/remove taps
     - a dependency-free STORE zip (images, YOLO txt, classes.txt, data.yaml, annotations.json)
   The detector reads the profile through PhotoCount.setGroundCalib. A handful of stray taps
   can only nudge the fresh/old gates inside a hard clamp, so detection cannot fall over. */
(function (root) {
  'use strict';
  var DB_NAME = 'ndm-training-v1', STORE = 'photos', CALIB_KEY = 'ndm-calib-v1', MAX_SAMPLES = 64;
  // OpenCV 8-bit HSV gates used by detectGround when nothing has been learned. Kept in lockstep with photocount.js.
  var DEFAULTS = {
    fresh: { hLo: 28, hHi: 50, sMin: 85, vLo: 60, vHi: 215 },
    old: { sMax: 60, vMin: 110, th: 28 }
  };
  var CLASSES = ['fresh_green', 'old_shell'];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function clamp01(v) { v = +v; if (!isFinite(v)) return 0; return v < 0 ? 0 : v > 1 ? 1 : v; }
  function round6(v) { return Math.round(v * 1e6) / 1e6; }
  function median(a) {
    if (!a.length) return 0;
    var s = a.slice().sort(function (x, y) { return x - y; });
    var m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function pad4(n) { n = String(n); while (n.length < 4) n = '0' + n; return n; }
  function utf8(s) {
    s = String(s);
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
    var raw = unescape(encodeURIComponent(s)), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i) & 255;
    return out;
  }
  function emptyCalib() { return { v: 1, taps: 0, samples: [] }; }
  var memCalib = null;
  function lsGet() {
    try { return (typeof localStorage !== 'undefined' && localStorage) ? localStorage.getItem(CALIB_KEY) : null; } catch (e) { return null; }
  }
  function lsSet(json) {
    try { if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem(CALIB_KEY, json); } catch (e) {}
  }
  function lsDel() {
    try { if (typeof localStorage !== 'undefined' && localStorage) localStorage.removeItem(CALIB_KEY); } catch (e) {}
  }
  function parseCalib(raw) {
    var a; try { a = JSON.parse(raw); } catch (e) { a = null; }
    if (!a || !Array.isArray(a.samples)) return emptyCalib();
    var samples = [];
    for (var i = 0; i < a.samples.length && samples.length < MAX_SAMPLES; i++) {
      var s = a.samples[i];
      if (!s) continue;
      samples.push({
        a: s.a === 'remove' ? 'remove' : 'add',
        k: s.k === 'old' ? 'old' : 'fresh',
        h: clamp(Math.round(+s.h || 0), 0, 179),
        s: clamp(Math.round(+s.s || 0), 0, 255),
        v: clamp(Math.round(+s.v || 0), 0, 255),
        c: clamp(Math.round(+s.c || 0), 0, 255)
      });
    }
    return { v: 1, taps: a.taps | 0, samples: samples };
  }
  function loadCalib() {
    var raw = lsGet();
    if (raw) { memCalib = parseCalib(raw); return parseCalib(raw); }
    return memCalib ? parseCalib(JSON.stringify(memCalib)) : emptyCalib();
  }
  function saveCalib(p) {
    var out = { v: 1, taps: p.taps | 0, samples: (p.samples || []).slice(-MAX_SAMPLES) };
    memCalib = out;
    lsSet(JSON.stringify(out));
    return out;
  }

  // OpenCV-scale HSV (H 0–179, S/V 0–255) from an 8-bit RGB triple.
  function opencvHsv(r8, g8, b8) {
    r8 = clamp(Math.round(+r8 || 0), 0, 255); g8 = clamp(Math.round(+g8 || 0), 0, 255); b8 = clamp(Math.round(+b8 || 0), 0, 255);
    var v = Math.max(r8, g8, b8), mn = Math.min(r8, g8, b8), d = v - mn, h = 0;
    if (d) {
      if (v === r8) h = ((g8 - b8) / d) % 6;
      else if (v === g8) h = (b8 - r8) / d + 2;
      else h = (r8 - g8) / d + 4;
      h *= 60; if (h < 0) h += 360;
    }
    var H = d ? Math.round(h / 2) : 0;
    if (H >= 180) H = 0;
    return { h: H, s: v ? Math.round(d / v * 255) : 0, v: v };
  }
  function hsvToRgb(H, S, V) {
    var h = ((H % 180) + 180) % 180 * 2, s = clamp(+S || 0, 0, 255) / 255, v = clamp(+V || 0, 0, 255) / 255;
    var c = v * s, hp = h / 60, x = c * (1 - Math.abs(hp % 2 - 1)), m = v - c, r = 0, g = 0, b = 0;
    if (hp < 1) { r = c; g = x; }
    else if (hp < 2) { r = x; g = c; }
    else if (hp < 3) { g = c; b = x; }
    else if (hp < 4) { g = x; b = c; }
    else if (hp < 5) { r = x; b = c; }
    else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }
  // Mean colour inside the circle, plus how much brighter the disc is than the ring around it (a stand-in for the top-hat).
  function sampleDisc(px, w, h, x, y, r) {
    if (!px || w < 2 || h < 2) return null;
    r = Math.max(1, +r || 1); x = +x || 0; y = +y || 0;
    var reach = r * 1.8, x0 = Math.max(0, Math.floor(x - reach)), x1 = Math.min(w - 1, Math.ceil(x + reach));
    var y0 = Math.max(0, Math.floor(y - reach)), y1 = Math.min(h - 1, Math.ceil(y + reach));
    var r2 = r * r, r2o = reach * reach, inner = 0, inN = 0, outer = 0, outN = 0, rS = 0, gS = 0, bS = 0;
    for (var yy = y0; yy <= y1; yy++) for (var xx = x0; xx <= x1; xx++) {
      var d2 = (xx - x) * (xx - x) + (yy - y) * (yy - y);
      var p = (yy * w + xx) * 4;
      if (p < 0 || p + 2 >= px.length) continue;
      var lum = (px[p] * 9798 + px[p + 1] * 19235 + px[p + 2] * 3735 + 16384) >> 15;
      if (d2 <= r2) { inner += lum; inN++; rS += px[p]; gS += px[p + 1]; bS += px[p + 2]; }
      else if (d2 <= r2o) { outer += lum; outN++; }
    }
    if (!inN) return null;
    var hsv = opencvHsv(rS / inN, gS / inN, bS / inN);
    hsv.c = Math.round(outN ? Math.max(0, inner / inN - outer / outN) : inner / inN);
    return hsv;
  }

  // Pull an edge toward samples that sit outside it. influence reaches 1 after 6 taps of that kind, and the
  // result is capped so one odd tap moves the gate by a couple of units at most.
  function pullOutside(list, key, edge, dir, limit) {
    if (!list.length) return 0;
    var vals = [];
    for (var i = 0; i < list.length; i++) {
      var v = +list[i][key];
      if (dir < 0 && v < edge) vals.push(v);
      if (dir > 0 && v > edge) vals.push(v);
    }
    if (!vals.length) return 0;
    var gap = dir < 0 ? edge - median(vals) : median(vals) - edge;
    if (!(gap > 0)) return 0;
    return Math.min(limit, gap * 0.45 * Math.min(1, list.length / 6));
  }
  function boundsOf(profile) {
    var p = profile || loadCalib();
    var samples = p.samples || [];
    var addF = [], remF = [], addO = [], remO = [], i;
    for (i = 0; i < samples.length; i++) {
      var s = samples[i];
      if (s.k === 'old' && s.a === 'remove') remO.push(s);
      else if (s.k === 'old') addO.push(s);
      else if (s.a === 'remove') remF.push(s);
      else addF.push(s);
    }
    var f = {
      hLo: DEFAULTS.fresh.hLo - pullOutside(addF, 'h', DEFAULTS.fresh.hLo, -1, 6),
      hHi: DEFAULTS.fresh.hHi + pullOutside(addF, 'h', DEFAULTS.fresh.hHi, 1, 6),
      sMin: DEFAULTS.fresh.sMin - pullOutside(addF, 's', DEFAULTS.fresh.sMin, -1, 20),
      vLo: DEFAULTS.fresh.vLo - pullOutside(addF, 'v', DEFAULTS.fresh.vLo, -1, 20),
      vHi: DEFAULTS.fresh.vHi + pullOutside(addF, 'v', DEFAULTS.fresh.vHi, 1, 20)
    };
    if (remF.length) {
      var med = median(remF.map(function (s) { return s.h; }));
      var inf = Math.min(1, remF.length / 6), mid = (f.hLo + f.hHi) / 2;
      if (med < mid) f.hLo += Math.min(4, Math.max(0, med - f.hLo) * 0.35 * inf);
      else f.hHi -= Math.min(4, Math.max(0, f.hHi - med) * 0.35 * inf);
      var sm = median(remF.map(function (s) { return s.s; }));
      if (sm > f.sMin) f.sMin += Math.min(12, (sm - f.sMin) * 0.25 * inf);
    }
    var o = {
      sMax: DEFAULTS.old.sMax + pullOutside(addO, 's', DEFAULTS.old.sMax, 1, 20),
      vMin: DEFAULTS.old.vMin - pullOutside(addO, 'v', DEFAULTS.old.vMin, -1, 20),
      th: DEFAULTS.old.th - pullOutside(addO, 'c', DEFAULTS.old.th, -1, 8)
    };
    if (remO.length) {
      var infO = Math.min(1, remO.length / 6);
      var sMed = median(remO.map(function (s) { return s.s; }));
      if (sMed < o.sMax) o.sMax -= Math.min(12, (o.sMax - sMed) * 0.35 * infO);
      var vMed = median(remO.map(function (s) { return s.v; }));
      if (vMed > o.vMin) o.vMin += Math.min(12, (vMed - o.vMin) * 0.25 * infO);
      var cMed = median(remO.map(function (s) { return s.c; }));
      if (cMed > o.th) o.th += Math.min(6, (cMed - o.th) * 0.35 * infO);
    }
    f.hLo = clamp(f.hLo, 22, 40); f.hHi = clamp(f.hHi, 40, 56);
    if (f.hHi < f.hLo + 8) f.hHi = f.hLo + 8;
    f.sMin = clamp(f.sMin, 65, 120);
    f.vLo = clamp(f.vLo, 40, 100); f.vHi = clamp(f.vHi, 180, 240);
    if (f.vHi < f.vLo + 40) f.vHi = f.vLo + 40;
    o.sMax = clamp(o.sMax, 40, 90); o.vMin = clamp(o.vMin, 80, 150); o.th = clamp(o.th, 18, 40);
    return {
      fresh: { hLo: Math.round(f.hLo), hHi: Math.round(f.hHi), sMin: Math.round(f.sMin), vLo: Math.round(f.vLo), vHi: Math.round(f.vHi) },
      old: { sMax: Math.round(o.sMax), vMin: Math.round(o.vMin), th: Math.round(o.th) },
      taps: p.taps | 0
    };
  }
  function learn(sample) {
    var p = loadCalib();
    p.samples.push({
      a: sample && sample.a === 'remove' ? 'remove' : 'add',
      k: sample && sample.k === 'old' ? 'old' : 'fresh',
      h: clamp(Math.round(+sample.h || 0), 0, 179),
      s: clamp(Math.round(+sample.s || 0), 0, 255),
      v: clamp(Math.round(+sample.v || 0), 0, 255),
      c: clamp(Math.round(+sample.c || 0), 0, 255)
    });
    if (p.samples.length > MAX_SAMPLES) p.samples = p.samples.slice(-MAX_SAMPLES);
    p.taps = (p.taps | 0) + 1;
    saveCalib(p);
    return boundsOf(p);
  }
  function resetCalib() {
    memCalib = null; lsDel();
    return boundsOf(emptyCalib());
  }
  function taps() { return loadCalib().taps | 0; }

  function normLab(n, withSource) {
    var o = {
      x: round6(clamp01(n && n.x)),
      y: round6(clamp01(n && n.y)),
      r: round6(clamp01(n && n.r)),
      kind: n && n.kind === 'old' ? 'old' : 'fresh'
    };
    if (withSource) o.source = n && n.source === 'added' ? 'added' : 'auto';
    return o;
  }
  function buildRecord(input) {
    input = input || {};
    var labels = (input.labels || []).map(function (n) { return normLab(n, true); });
    var rejected = (input.rejected || []).map(function (n) { return normLab(n, false); });
    var stats = input.stats || {};
    return {
      ts: input.ts || Date.now(),
      block: String(input.block || '').slice(0, 80),
      variety: String(input.variety || '').slice(0, 80),
      row: String(input.row || '').slice(0, 40),
      tree: String(input.tree || '').slice(0, 40),
      width: Math.max(1, input.width | 0),
      height: Math.max(1, input.height | 0),
      jpeg: input.jpeg,
      labels: labels,
      rejected: rejected,
      stats: {
        autoCount: stats.autoCount | 0,
        addedCount: stats.addedCount | 0,
        removedCount: stats.removedCount | 0,
        finalCount: stats.finalCount != null ? (stats.finalCount | 0) : labels.length
      }
    };
  }

  // Circle (x, y, r) with r a fraction of WIDTH -> YOLO class cx cy w h, clipped to the frame.
  function yoloBox(lab, w, h) {
    var cls = lab && lab.kind === 'old' ? 1 : 0;
    var cx = clamp01(lab && lab.x), cy = clamp01(lab && lab.y);
    var bw = Math.max(0, 2 * (+lab.r || 0)), bh = Math.max(0, 2 * (+lab.r || 0) * ((w > 0 && h > 0) ? w / h : 1));
    var x0 = Math.max(0, cx - bw / 2), x1 = Math.min(1, cx + bw / 2);
    var y0 = Math.max(0, cy - bh / 2), y1 = Math.min(1, cy + bh / 2);
    return [cls, (x0 + x1) / 2, (y0 + y1) / 2, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
  }
  function yoloText(labels, w, h) {
    var lines = [];
    (labels || []).forEach(function (lab) {
      var b = yoloBox(lab, w, h);
      if (b[3] <= 0 || b[4] <= 0) return;
      lines.push(b[0] + ' ' + b[1].toFixed(6) + ' ' + b[2].toFixed(6) + ' ' + b[3].toFixed(6) + ' ' + b[4].toFixed(6));
    });
    return lines.length ? lines.join('\n') + '\n' : '';
  }
  function classesTxt() { return CLASSES.join('\n') + '\n'; }
  function dataYaml() {
    return 'path: .\ntrain: images\nval: images\nnc: 2\nnames:\n  0: fresh_green\n  1: old_shell\n';
  }
  function annotationDoc(records) {
    return (records || []).map(function (rec, i) {
      var id = pad4(i + 1);
      return {
        file: 'images/' + id + '.jpg', labelFile: 'labels/' + id + '.txt',
        ts: rec.ts, block: rec.block || '', variety: rec.variety || '', row: rec.row || '', tree: rec.tree || '',
        width: rec.width, height: rec.height, labels: rec.labels || [], rejected: rec.rejected || [], stats: rec.stats || {}
      };
    });
  }
  function asBytes(jpeg) {
    if (jpeg instanceof Uint8Array) return jpeg;
    if (jpeg && typeof jpeg.length === 'number' && !(typeof Blob !== 'undefined' && jpeg instanceof Blob)) return new Uint8Array(jpeg);
    return new Uint8Array(0);
  }
  function bundle(records) {
    var files = [], ann = annotationDoc(records);
    (records || []).forEach(function (rec, i) {
      var id = pad4(i + 1);
      files.push({ name: 'images/' + id + '.jpg', data: asBytes(rec.jpeg) });
      files.push({ name: 'labels/' + id + '.txt', data: utf8(yoloText(rec.labels, rec.width, rec.height)) });
    });
    files.push({ name: 'classes.txt', data: utf8(classesTxt()) });
    files.push({ name: 'data.yaml', data: utf8(dataYaml()) });
    files.push({ name: 'annotations.json', data: utf8(JSON.stringify(ann, null, 2) + '\n') });
    return files;
  }

  // ---- uncompressed ZIP (method 0). ~40 lines, no library. UTF-8 names (flag bit 11). ----
  var CRC_TAB = null;
  function crcTable() {
    if (CRC_TAB) return CRC_TAB;
    CRC_TAB = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      CRC_TAB[n] = c >>> 0;
    }
    return CRC_TAB;
  }
  function crc32(bytes) {
    var tab = crcTable(), c = 0xFFFFFFFF, i;
    bytes = bytes || new Uint8Array(0);
    for (i = 0; i < bytes.length; i++) c = tab[(c ^ bytes[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function u16(n) { return Uint8Array.of(n & 255, (n >> 8) & 255); }
  function u32(n) { n >>>= 0; return Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255); }
  function concat(parts) {
    var n = 0, i, o = 0;
    for (i = 0; i < parts.length; i++) n += parts[i].length;
    var out = new Uint8Array(n);
    for (i = 0; i < parts.length; i++) { out.set(parts[i], o); o += parts[i].length; }
    return out;
  }
  function dosTime(d) {
    d = d || new Date();
    return {
      time: ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31),
      date: (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31)
    };
  }
  function buildZip(files, date) {
    var dos = dosTime(date), locals = [], centrals = [], offset = 0, i;
    for (i = 0; i < files.length; i++) {
      var name = utf8(files[i].name), data = files[i].data || new Uint8Array(0), crc = crc32(data);
      var local = concat([u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(dos.time), u16(dos.date), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), name, data]);
      locals.push(local);
      centrals.push(concat([u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(dos.time), u16(dos.date), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name]));
      offset += local.length;
    }
    var cd = concat(centrals);
    return concat(locals.concat([cd, concat([u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cd.length), u32(offset), u16(0)])]));
  }

  function openDb() {
    return new Promise(function (res, rej) {
      if (typeof indexedDB === 'undefined') { rej(new Error('IndexedDB is not available')); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
      };
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error || new Error('IndexedDB open failed')); };
    });
  }
  function idbReq(mode, run) {
    return openDb().then(function (db) {
      return new Promise(function (res, rej) {
        var tx = db.transaction(STORE, mode);
        var req;
        try { req = run(tx.objectStore(STORE)); } catch (e) { rej(e); return; }
        req.onsuccess = function () { res(req.result); };
        req.onerror = function () { rej(req.error || tx.error || new Error('IndexedDB request failed')); };
      });
    });
  }
  function put(rec) {
    var row = buildRecord(rec);
    return idbReq('readwrite', function (store) { return store.add(row); });
  }
  function all() { return idbReq('readonly', function (store) { return store.getAll(); }).then(function (rows) { return rows || []; }); }
  function count() { return idbReq('readonly', function (store) { return store.count(); }).then(function (n) { return n | 0; }); }
  function clear() { return idbReq('readwrite', function (store) { return store.clear(); }).then(function () { return 0; }); }
  function toBytes(jpeg) {
    if (jpeg instanceof Uint8Array) return Promise.resolve(jpeg);
    if (typeof Blob !== 'undefined' && jpeg instanceof Blob) return jpeg.arrayBuffer().then(function (b) { return new Uint8Array(b); });
    if (jpeg && jpeg.buffer) return Promise.resolve(new Uint8Array(jpeg.buffer, jpeg.byteOffset || 0, jpeg.byteLength || jpeg.length));
    return Promise.resolve(new Uint8Array(0));
  }
  function exportZip() {
    return all().then(function (rows) {
      if (!rows.length) return null;
      return Promise.all(rows.map(function (r) { return toBytes(r.jpeg).then(function (bytes) { r.jpeg = bytes; return r; }); }));
    }).then(function (rows) {
      if (!rows) return null;
      var bytes = buildZip(bundle(rows));
      var blob = (typeof Blob !== 'undefined') ? new Blob([bytes], { type: 'application/zip' }) : null;
      return { blob: blob, bytes: bytes, name: 'ndm-training.zip', count: rows.length };
    });
  }

  var api = {
    DB: DB_NAME, CALIB_KEY: CALIB_KEY, DEFAULTS: DEFAULTS, CLASSES: CLASSES,
    opencvHsv: opencvHsv, hsvToRgb: hsvToRgb, sampleDisc: sampleDisc,
    learn: learn, bounds: boundsOf, resetCalib: resetCalib, taps: taps, loadCalib: loadCalib,
    buildRecord: buildRecord, yoloBox: yoloBox, yoloText: yoloText, classesTxt: classesTxt, dataYaml: dataYaml,
    annotationDoc: annotationDoc, bundle: bundle, buildZip: buildZip, crc32: crc32,
    put: put, all: all, count: count, clear: clear, exportZip: exportZip
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Training = api;
})(typeof self !== 'undefined' ? self : this);
