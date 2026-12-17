// Fake camera video from the 3D simulator: empty board, then three darts thrown one by one
// (a hand passes in front before each), then the darts are pulled out.
// Usage: node tests/gen_sim_y4m.js out.y4m '[[x,y,droop],...]'   Prints the setup points.
const S = require('./sim3d.js');
const fs = require('fs');
const W = 960, H = 540, FPS = 30;
const cam = S.makeCamera({ pos: [250, -450, 1000], fullW: W, fullH: H, outW: W, ss: 1 });
const board = S.renderBoard(cam);
const darts = JSON.parse(process.argv[3]).map(([x, y, droop]) => ({ x, y, droop, yaw: 2, spin: 0.5 }));
const out = fs.openSync(process.argv[2], 'w');
fs.writeSync(out, `YUV4MPEG2 W${W} H${H} F${FPS}:1 Ip A1:1 C420jpeg\n`);
const chroma = Buffer.alloc((W * H) / 2, 128);
let seed = 1;
const noiseStd = +(process.env.NOISE || 7);
const FLICKER = +(process.env.FLICKER || 0), BANDS = +(process.env.BANDS || 0);
let gain = 1;
const emit = (list, n, hand) => {
  for (let i = 0; i < n; i++) {
    // Phone-like noise, and exposure that lifts a little while a hand is in view.
    gain = hand != null ? 1.05 : 1 + (gain - 1) * 0.8;
    // FLICKER=0.03: brightness jumps up and down every frame; BANDS=0.04: light bands
    // rolling down the picture (both from mains-powered lights).
    const fl = FLICKER ? (seed % 2 ? 1 : -1) * FLICKER : 0;
    const g = S.renderFrame(cam, board, list, { seed: seed++, noiseStd, gain: gain * (1 + fl) });
    if (BANDS) for (let y = 0, j = 0; y < H; y++) { const k = 1 + BANDS * Math.sin((y / H) * Math.PI * 3 + seed * 0.9); for (let x = 0; x < W; x++, j++) g[j] = Math.min(255, Math.round(g[j] * k)); }
    if (hand != null) for (let y = 150; y < 420; y++) for (let x = hand; x < hand + 160 && x < W; x++) g[y * W + x] = 185;
    fs.writeSync(out, 'FRAME\n'); fs.writeSync(out, g); fs.writeSync(out, chroma);
  }
};
const thrown = [];
emit([], 75);
for (const d of darts) {
  for (let k = 0; k < 8; k++) emit(thrown, 1, 150 + k * 60);
  thrown.push(d);
  emit(thrown, 50);
}
for (let k = 0; k < 12; k++) emit(k < 6 ? thrown : [], 1, 150 + k * 45);
emit([], 90);
fs.closeSync(out);
const pts = [[0, 170], [170, 0], [0, -170], [-170, 0]].map(([X, Y]) => { const [x, y] = cam.project([X, Y, 0]); return [x / W, y / H]; });
console.log(JSON.stringify(pts));
