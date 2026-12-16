const V = require('../vision.js');
const fs = require('fs');
const W = 640, H = 360, FPS = 30;
const norm = [[0.5, 0.08], [0.80, 0.50], [0.49, 0.93], [0.19, 0.49]];
const imgPts = norm.map(([x, y]) => [x * W, y * H]);
const Hb2i = V.computeHomography(V.CAL_BOARD_POINTS, imgPts);
const Hcal = V.computeHomography(imgPts, V.CAL_BOARD_POINTS);
function makeBase(ox, oy) {
const base = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const [X, Y] = V.applyHomography(Hcal, x - ox + 0.5, y - oy + 0.5);
  const sc = V.scoreAt(X, Y); let v = 90;
  if (sc.number) { const idx = V.SEGMENTS.indexOf(sc.number); v = idx % 2 ? 200 : 30; if (sc.multiplier > 1) v = idx % 2 ? 120 : 60; }
  if (sc.number === 25) v = 140;
  base[y * W + x] = v;
}
return base;
}
const BUMP = JSON.parse(process.argv[4] || '[0,0]');
const base0 = makeBase(0, 0), base1 = makeBase(BUMP[0], BUMP[1]);
let base = base0;
let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
function frame(darts, hand) {
  const g = Uint8Array.from(base, (v) => Math.max(0, Math.min(255, v + (rnd() - 0.5) * 6)));
  for (const d of darts) {
    let [tx, ty] = V.applyHomography(Hb2i, d[0], d[1]); if (base === base1) { tx += BUMP[0]; ty += BUMP[1]; }
    const L = 80, fl = 35;
    for (let t = 0; t <= L + fl; t += 0.5) {
      const cx = tx + t * 0.5, cy = ty - t * 0.85, half = t <= L ? 1.5 : 1.5 + (t - L) * 0.5;
      for (let p = -half; p <= half; p += 0.5) {
        const px = Math.round(cx + p * 0.85), py = Math.round(cy + p * 0.5);
        if (px >= 0 && px < W && py >= 0 && py < H) g[py * W + px] = 250;
      }
    }
  }
  if (hand) for (let y = 100; y < 260; y++) for (let x = hand; x < hand + 120; x++) g[y * W + x] = 180;
  return g;
}
const targets = JSON.parse(process.argv[3]);
const out = fs.openSync(process.argv[2], 'w');
fs.writeSync(out, `YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1 C420jpeg\n`);
const chroma = Buffer.alloc(W * H / 2, 128);
const emit = (g, n) => { for (let i = 0; i < n; i++) { fs.writeSync(out, 'FRAME\n'); fs.writeSync(out, i ? frame(g.darts, g.hand) : frame(g.darts, g.hand)); fs.writeSync(out, chroma); } };
const thrown = [];
emit({ darts: [] }, process.argv[4] ? 180 : 60);
if (process.argv[4]) { for (let k = 0; k < 6; k++) emit({ darts: [], hand: 200 + k * 40 }, 1); base = base1; emit({ darts: [] }, 45); }
for (const t of targets) {
  for (let k = 0; k < 10; k++) emit({ darts: thrown, hand: 100 + k * 30 }, 1);
  thrown.push(t);
  emit({ darts: thrown }, 45);
}
for (let k = 0; k < 15; k++) emit({ darts: k < 8 ? thrown : [], hand: 100 + k * 25 }, 1);
emit({ darts: [] }, 75);
fs.closeSync(out);
console.log(JSON.stringify(norm));
