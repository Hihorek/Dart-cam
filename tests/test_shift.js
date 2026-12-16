const V = require('../vision.js');
const W = 480, H = 270;
const pts = [[240, 25], [390, 135], [238, 250], [92, 132]];
const Hc = V.computeHomography(pts, V.CAL_BOARD_POINTS);
function render(ox, oy, gain) {
  const g = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [X, Y] = V.applyHomography(Hc, x - ox + 0.5, y - oy + 0.5);
    const sc = V.scoreAt(X, Y); let v = 90;
    if (sc.number) { const idx = V.SEGMENTS.indexOf(sc.number); v = idx % 2 ? 200 : 30; if (sc.multiplier > 1) v = idx % 2 ? 120 : 60; }
    if (sc.number === 25) v = 140;
    g[y * W + x] = Math.min(255, Math.max(0, v * gain + (Math.random() - 0.5) * 8));
  }
  return g;
}
const { mask } = V.buildBoardMask(Hc, W, H, 200);
const ref = render(0, 0, 1);
let fails = 0;
for (const [ox, oy, gain] of [[13, -7, 1], [0, 0, 1], [-30, 18, 0.85], [5, 3, 1.1]]) {
  const t = Date.now();
  const r = V.estimateShift(ref, render(ox, oy, gain), mask, W, H, 40);
  const ok = r.dx === ox && r.dy === oy;
  if (!ok) fails++;
  console.log(ok ? 'ok' : 'FAIL', [ox, oy], r, (Date.now() - t) + 'ms');
}
// A person blocking: should not produce a good match.
const blocked = render(0, 0, 1); for (let y = 30; y < 260; y++) for (let x = 150; x < 330; x++) blocked[y * W + x] = 170;
console.log('blocked', V.estimateShift(ref, blocked, mask, W, H, 40));
console.log(fails ? 'FAILURES' : 'ALL PASS');
