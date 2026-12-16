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
const emit = (list, n, hand) => {
  for (let i = 0; i < n; i++) {
    const g = S.renderFrame(cam, board, list, { seed: seed++ });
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
