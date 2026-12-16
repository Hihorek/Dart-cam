const V = require('../vision.js');
let fails = 0;
const eq = (a, b, msg) => { if (a !== b) { fails++; console.log('FAIL', msg, a, '!=', b); } };

// Scoring
eq(V.scoreAt(0, 0).label, 'BULL', 'bull');
eq(V.scoreAt(0, 10).label, '25', 'outer bull');
eq(V.scoreAt(0, 103).label, 'T20', 't20');
eq(V.scoreAt(0, 166).label, 'D20', 'd20');
eq(V.scoreAt(0, 50).label, '20', 's20');
eq(V.scoreAt(103, 0).label, 'T6', 't6');
eq(V.scoreAt(0, -103).label, 'T3', 't3');
eq(V.scoreAt(-50, 0).label, '11', '11');
eq(V.scoreAt(0, 180).label, 'MISS', 'miss');
const a = (90 - 18) * Math.PI / 180; // centre of segment "1"
eq(V.scoreAt(50 * Math.cos(a), 50 * Math.sin(a)).label, '1', 'seg 1');
const b = (90 + 18) * Math.PI / 180; // segment "5"
eq(V.scoreAt(103 * Math.cos(b), 103 * Math.sin(b)).label, 'T5', 'T5');

// Synthetic camera: perspective view of a board.
const W = 320, H = 240;
const imgPts = [[160, 25], [265, 125], [158, 225], [52, 122]]; // where 20/6/3/11 outer double appear
const Hb2i = V.computeHomography(V.CAL_BOARD_POINTS, imgPts);
const Hi2b = V.invert3(Hb2i);
const Hcal = V.computeHomography(imgPts, V.CAL_BOARD_POINTS);
for (const [x, y] of imgPts) {
  const [X, Y] = V.applyHomography(Hcal, x, y);
  const [X2, Y2] = V.applyHomography(Hi2b, x, y);
  if (Math.abs(X - X2) > 1e-6 || Math.abs(Y - Y2) > 1e-6) { fails++; console.log('FAIL inverse'); }
}
function render(darts, seed) {
  const g = new Uint8Array(W * H);
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [X, Y] = V.applyHomography(Hcal, x + 0.5, y + 0.5);
    const sc = V.scoreAt(X, Y);
    let v = 90;
    if (sc.number) { const idx = V.SEGMENTS.indexOf(sc.number); v = idx % 2 ? 200 : 30; if (sc.multiplier > 1) v = idx % 2 ? 120 : 60; }
    if (sc.number === 25) v = 140;
    g[y * W + x] = Math.max(0, Math.min(255, v + (rnd() - 0.5) * 8));
  }
  for (const d of darts) {
    const [tx, ty] = V.applyHomography(Hb2i, d[0], d[1]);
    // barrel: thin line 45 px toward up-right, then flight: wide triangle
    const L = 45, fl = 22;
    for (let t = 0; t <= L + fl; t += 0.5) {
      const cx = tx + t * 0.5, cy = ty - t * 0.85;
      const half = t <= L ? 1 : 1 + (t - L) * 0.45;
      for (let p = -half; p <= half; p += 0.5) {
        const px = Math.round(cx + p * 0.85), py = Math.round(cy + p * 0.5);
        if (px >= 0 && px < W && py >= 0 && py < H) g[py * W + px] = 250;
      }
    }
  }
  return g;
}
const det = new V.DartDetector({ width: W, height: H, homography: Hcal });
const targets = [[0, 103, 'T20'], [-60, -20, '8'], [3, 3, 'BULL']];
const thrown = [];
let seed = 1, events = [];
const feed = (frame, n) => { for (let i = 0; i < n; i++) { const e = det.processFrame(frame === 'noise' ? render(thrown, seed++).map((v,i)=> (i*7919+seed)%5==0 ? 255-v : v) : render(thrown, seed++)); if (e) events.push(e); } };
feed(null, 6);
for (const t of targets) {
  feed('noise', 2);            // hand/dart motion
  thrown.push(t);
  feed(null, 6);               // settles
}
feed('noise', 2); thrown.length = 0; feed(null, 6); // pull darts
const darts = events.filter(e => e.type === 'dart');
console.log(events.map(e => e.type + (e.score ? ':' + e.score.label + ' tip=' + e.tipPx.x.toFixed(1) + ',' + e.tipPx.y.toFixed(1) + ' blob=' + e.blobSize : '')).join('\n'));
targets.forEach((t, i) => eq(darts[i] && darts[i].score.label, t[2], 'detected dart ' + i));
eq(events.some(e => e.type === 'cleared'), true, 'cleared');
console.log(fails ? fails + ' failures' : 'ALL PASS');
darts.forEach((d, i) => { const [ex, ey] = V.applyHomography(Hb2i, targets[i][0], targets[i][1]); console.log('tip error px', Math.hypot(d.tipPx.x - ex, d.tipPx.y - ey).toFixed(2)); });
