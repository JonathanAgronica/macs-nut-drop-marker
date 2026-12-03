// Unit tests: YOLO labels, uncompressed training zip, and the bounded on-phone colour tune.
// Run: node tests/training.test.js
const assert = require('assert');
const PC = require('../photocount.js');
const Training = require('../training.js');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok -', name); };
function u16(buf, o) { return buf[o] | (buf[o + 1] << 8); }
function u32(buf, o) { return (buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16) | (buf[o + 3] << 24)) >>> 0; }
function unzip(buf) {
  let e = buf.length - 22;
  while (e >= 0 && u32(buf, e) !== 0x06054b50) e--;
  assert.ok(e >= 0, 'zip has an end-of-central-directory record');
  const count = u16(buf, e + 8);
  let p = u32(buf, e + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    assert.equal(u32(buf, p), 0x02014b50, 'central header');
    const method = u16(buf, p + 10);
    const nameLen = u16(buf, p + 28), extra = u16(buf, p + 30), comment = u16(buf, p + 32);
    const localOff = u32(buf, p + 42);
    const name = Buffer.from(buf.subarray(p + 46, p + 46 + nameLen)).toString('utf8');
    assert.equal(u32(buf, localOff), 0x04034b50, 'local header for ' + name);
    assert.equal(u16(buf, localOff + 8), 0, name + ' is stored, not deflated');
    assert.equal(method, 0, name + ' central method is store');
    const size = u32(buf, localOff + 22);
    const nlen = u16(buf, localOff + 26), elen = u16(buf, localOff + 28);
    const start = localOff + 30 + nlen + elen;
    const data = Buffer.from(buf.subarray(start, start + size));
    assert.equal(Training.crc32(data) >>> 0, u32(buf, localOff + 14), 'crc32 matches ' + name);
    files[name] = data;
    p += 46 + nameLen + extra + comment;
  }
  return files;
}
function disk(px, w, h, cx, cy, rad, col) {
  const r2 = rad * rad;
  for (let y = Math.max(0, cy - rad - 1); y <= Math.min(h - 1, cy + rad + 1); y++) {
    for (let x = Math.max(0, cx - rad - 1); x <= Math.min(w - 1, cx + rad + 1); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) {
        const i = (y * w + x) * 4; px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = 255;
      }
    }
  }
}
function fill(px, w, h, col) {
  for (let i = 0; i < w * h; i++) { px[i * 4] = col[0]; px[i * 4 + 1] = col[1]; px[i * 4 + 2] = col[2]; px[i * 4 + 3] = 255; }
}
const DIRT = [110, 90, 70], FRESH = [80, 120, 30], PALE = [180, 175, 170];
function scene() {
  const w = 360, h = 260, px = new Uint8ClampedArray(w * h * 4);
  fill(px, w, h, DIRT);
  disk(px, w, h, 70, 70, 16, FRESH); disk(px, w, h, 180, 80, 16, FRESH); disk(px, w, h, 280, 64, 16, FRESH);
  disk(px, w, h, 90, 190, 14, PALE); disk(px, w, h, 220, 200, 14, PALE);
  return { px, w, h };
}

t('crc32 matches the ISO HDLC check value', () => {
  assert.equal(Training.crc32(Buffer.from('123456789')), 0xCBF43926);
  assert.equal(Training.crc32(new Uint8Array(0)), 0);
});
t('no taps leaves the orchard gates exactly where detectGround starts', () => {
  Training.resetCalib();
  const b = Training.bounds();
  assert.deepEqual(b.fresh, Training.DEFAULTS.fresh);
  assert.deepEqual(b.old, Training.DEFAULTS.old);
  assert.deepEqual(Training.DEFAULTS, PC.GROUND_LIMITS);
  assert.equal(b.taps, 0);
  const s = scene();
  const r = PC.detectGround(s.px, s.w, s.h);
  assert.equal(r.fresh.length, 3);
  assert.equal(r.old.length, 2);
  assert.equal(r.stats.limits.hLo, 28);
  assert.equal(r.stats.limits.th, 28);
});
t('a missed fresh nut widens the hue gate, and the widened gate is what the detector uses', () => {
  const w = 360, h = 260;
  let found = null;
  for (let H = 27; H >= 20 && !found; H--) {
    const rgb = Training.hsvToRgb(H, 170, 150);
    const px = new Uint8ClampedArray(w * h * 4);
    fill(px, w, h, DIRT);
    disk(px, w, h, 180, 120, 16, rgb);
    const sample = Training.sampleDisc(px, w, h, 180, 120, 8);
    const off = PC.detectGround(px, w, h);
    if (off.fresh.length === 0 && sample && sample.h < 28 && sample.s >= 85 && sample.v >= 60 && sample.v <= 215) found = { px, sample, rgb, H };
  }
  assert.ok(found, 'a near-miss green the default gate rejects');
  Training.resetCalib();
  for (let i = 0; i < 8; i++) Training.learn({ a: 'add', k: 'fresh', h: 10, s: found.sample.s, v: found.sample.v, c: found.sample.c });
  const b = Training.bounds();
  assert.ok(b.fresh.hLo < 28 && b.fresh.hLo >= 22, 'hue floor moved but stayed clamped: ' + b.fresh.hLo);
  assert.ok(b.fresh.hLo <= found.sample.h, 'the learned floor now includes the missed nut (' + b.fresh.hLo + ' vs ' + found.sample.h + ')');
  PC.setGroundCalib(b);
  const on = PC.detectGround(found.px, w, h);
  assert.equal(on.fresh.length, 1, 'the same disk counts once the profile is applied: ' + on.fresh.length + ' limits ' + JSON.stringify(on.stats.limits));
  assert.equal(on.stats.limits.hLo, b.fresh.hLo);
  PC.setGroundCalib(null);
  assert.equal(PC.detectGround(found.px, w, h).fresh.length, 0, 'clearing the profile restores the original gate');
});
t('a few stray taps cannot break the tuned ground count', () => {
  Training.resetCalib();
  const one = Training.learn({ a: 'add', k: 'fresh', h: 0, s: 0, v: 0, c: 0 });
  assert.equal(one.taps, 1);
  assert.ok(one.fresh.hLo >= 22 && one.fresh.hLo <= 27, 'one tap moves the hue floor by at most a few units: ' + one.fresh.hLo);
  assert.ok(one.fresh.sMin >= 65 && one.fresh.sMin <= 85, 'saturation floor stays sane: ' + one.fresh.sMin);
  const s = scene();
  PC.setGroundCalib(one);
  let r = PC.detectGround(s.px, s.w, s.h);
  assert.equal(r.fresh.length, 3, 'one stray tap still finds the three husks');
  assert.equal(r.old.length, 2, 'one stray tap still finds the two shells');
  Training.resetCalib();
  let extreme = null;
  for (let i = 0; i < 40; i++) extreme = Training.learn({ a: 'add', k: 'fresh', h: 0, s: 0, v: 0, c: 0 });
  assert.equal(extreme.fresh.hLo, 22, 'the hue floor stops at the clamp');
  assert.equal(extreme.fresh.sMin, 65, 'the saturation floor stops at the clamp');
  assert.ok(extreme.taps >= 40);
  assert.ok(Training.loadCalib().samples.length <= 64, 'the profile keeps a bounded sample list');
  PC.setGroundCalib(extreme);
  r = PC.detectGround(s.px, s.w, s.h);
  assert.equal(r.fresh.length, 3, 'forty stray taps still find the husks');
  assert.equal(r.old.length, 2, 'forty stray taps still find the shells');
  const back = Training.resetCalib();
  assert.equal(back.taps, 0);
  assert.deepEqual(back.fresh, Training.DEFAULTS.fresh);
  assert.equal(Training.taps(), 0);
  PC.setGroundCalib(null);
});
t('removing a false old shell tightens the pale-shell gate, inside the clamp', () => {
  Training.resetCalib();
  let b = null;
  for (let i = 0; i < 8; i++) b = Training.learn({ a: 'remove', k: 'old', h: 20, s: 20, v: 200, c: 80 });
  assert.ok(b.old.sMax < 60 && b.old.sMax >= 40, 'max saturation came down: ' + b.old.sMax);
  assert.ok(b.old.th >= 28 && b.old.th <= 40, 'contrast floor did not run away: ' + b.old.th);
  Training.resetCalib();
});
t('YOLO text is class cx cy w h and rejected circles stay out of it', () => {
  const labels = [
    { x: 0.5, y: 0.5, r: 0.1, kind: 'fresh', source: 'auto' },
    { x: 0.05, y: 0.5, r: 0.1, kind: 'old', source: 'added' }
  ];
  const txt = Training.yoloText(labels, 200, 100);
  const lines = txt.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '0 0.500000 0.500000 0.200000 0.400000');
  // r is a fraction of width, so the box hangs off the left edge and is clipped
  const edge = lines[1].split(' ');
  assert.equal(edge[0], '1');
  assert.ok(Math.abs(+edge[1] - 0.075) < 1e-6, edge[1]);
  assert.ok(Math.abs(+edge[3] - 0.15) < 1e-6, edge[3]);
  assert.equal(Training.yoloText([{ x: 2, y: -1, r: 0.05, kind: 'nope' }], 100, 100).split(' ')[0], '0');
  assert.equal(Training.yoloText([], 100, 100), '');
  assert.equal(Training.dataYaml(), 'path: .\ntrain: images\nval: images\nnc: 2\nnames:\n  0: fresh_green\n  1: old_shell\n');
  assert.equal(Training.classesTxt(), 'fresh_green\nold_shell\n');
});
t('the training zip is a STORE archive Roboflow can take as-is', () => {
  const jpeg = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xD9, 1, 2, 3, 4]);
  const rec = Training.buildRecord({
    ts: 1730000000000, block: 'Block 7', variety: 'A16', row: '4', tree: '12',
    width: 200, height: 100, jpeg: jpeg,
    labels: [{ x: 0.5, y: 0.25, r: 0.05, kind: 'fresh', source: 'auto' }, { x: 0.2, y: 0.8, r: 0.04, kind: 'old', source: 'added' }],
    rejected: [{ x: 0.9, y: 0.1, r: 0.03, kind: 'fresh' }],
    stats: { autoCount: 4, addedCount: 1, removedCount: 1, finalCount: 2 }
  });
  assert.equal(rec.labels[1].source, 'added');
  assert.ok(!('source' in rec.rejected[0]), 'rejected false positives have no source field');
  assert.equal(rec.rejected[0].kind, 'fresh');
  assert.equal(rec.stats.finalCount, 2);
  const files = Training.bundle([rec]);
  const zip = Training.buildZip(files, new Date(2026, 0, 15, 8, 30, 0));
  const got = unzip(zip);
  assert.deepEqual(Object.keys(got).sort(), ['annotations.json', 'classes.txt', 'data.yaml', 'images/0001.jpg', 'labels/0001.txt']);
  assert.deepEqual(Uint8Array.from(got['images/0001.jpg']), jpeg);
  const yolo = got['labels/0001.txt'].toString('utf8').trim().split('\n');
  assert.equal(yolo.length, 2, 'rejected circle is not a YOLO label');
  assert.ok(yolo.every(line => /^[01] \d+\.\d{6} \d+\.\d{6} \d+\.\d{6} \d+\.\d{6}$/.test(line)), yolo.join('|'));
  assert.equal(yolo[0][0], '0');
  assert.equal(yolo[1][0], '1');
  const yaml = got['data.yaml'].toString('utf8');
  assert.match(yaml, /nc: 2/);
  assert.match(yaml, /0: fresh_green/);
  assert.match(yaml, /1: old_shell/);
  assert.equal(got['classes.txt'].toString('utf8'), 'fresh_green\nold_shell\n');
  const ann = JSON.parse(got['annotations.json'].toString('utf8'));
  assert.equal(ann.length, 1);
  assert.equal(ann[0].file, 'images/0001.jpg');
  assert.equal(ann[0].block, 'Block 7');
  assert.equal(ann[0].variety, 'A16');
  assert.equal(ann[0].row, '4');
  assert.equal(ann[0].width, 200);
  assert.equal(ann[0].labels.length, 2);
  assert.equal(ann[0].rejected.length, 1);
  assert.equal(ann[0].rejected[0].x, 0.9);
  assert.equal(ann[0].stats.removedCount, 1);
  assert.equal(ann[0].stats.finalCount, 2);
});
t('sampleDisc reads the nut, not the soil around it', () => {
  const w = 80, h = 80, px = new Uint8ClampedArray(w * h * 4);
  fill(px, w, h, DIRT);
  const rgb = Training.hsvToRgb(40, 160, 140);
  disk(px, w, h, 40, 40, 14, rgb);
  const s = Training.sampleDisc(px, w, h, 40, 40, 12);
  assert.ok(Math.abs(s.h - 40) <= 2, 'hue ' + s.h);
  assert.ok(s.s > 100, 'sat ' + s.s);
  assert.ok(s.c > 5, 'the disc stands off the dirt ring: ' + s.c);
});

console.log('\n' + n + ' training tests passed');
