// Feeds whole frame sequences through the detector (movement, settling, scoring), with
// phone-like noise and exposure changes. Usage: node tests/test_pipeline.js [noiseStd]
const V = require('../vision.js');
const S = require('./sim3d.js');
const noiseStd = +(process.argv[2] || 7);
const pos = JSON.parse(process.env.POS || '[250, -450, 1100]');
// Close-up like the app: board fills most of a ~600 px wide crop.
const FULLW = +(process.env.FULLW || 1920);
const full = S.makeCamera({ pos, fullW: FULLW, fullH: Math.round(FULLW * 9 / 16) });
let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
for (let k = 0; k < 48; k++) { const a = (k / 48) * Math.PI * 2; const [x, y] = full.projectFull([250 * Math.cos(a), 250 * Math.sin(a), 0]); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
const roi = { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0) };
const cam = S.makeCamera({ pos, roi, outW: Math.min(720, roi.w), ss: 1, fullW: FULLW, fullH: Math.round(FULLW * 9 / 16) });
const board = S.renderBoard(cam);
const H = V.computeHomography(S.calPoints(cam, 0.7), V.CAL_BOARD_POINTS);
const det = new V.DartDetector({ width: cam.W, height: cam.H, homography: H, camera: { f: cam.f, cx: (cam.fullW / 2 - roi.x) * cam.scale, cy: (cam.fullH / 2 - roi.y) * cam.scale } });
let seed = 1, gain = 1;
const events = [];
const frame = (darts, hand) => {
  const g = S.renderFrame(cam, board, darts, { seed: seed++, noiseStd, gain });
  if (hand != null) for (let y = Math.round(cam.H * 0.2); y < cam.H * 0.9; y++) for (let x = hand; x < hand + cam.W * 0.3 && x < cam.W; x++) g[y * cam.W + x] = 190;
  // Same path as the app: RGBA -> grey with its 3x3 blur.
  const rgba = new Uint8ClampedArray(g.length * 4);
  for (let j = 0; j < g.length; j++) rgba[j * 4] = rgba[j * 4 + 1] = rgba[j * 4 + 2] = g[j];
  const e = det.processFrame(V.toGray(rgba, cam.W, cam.H));
  if (e) events.push(e);
};
const darts = [{ x: 0, y: 103, droop: 12 }, { x: -60, y: -40, droop: 8 }, { x: 5, y: -166, droop: 15 }];
const want = darts.map((d) => V.scoreAt(d.x, d.y).label);
const thrown = [];
for (let i = 0; i < 15; i++) frame([]);
for (const d of darts) {
  // A hand comes into view and the camera brightens a little (auto exposure), then settles back.
  for (let k = 0; k < 5; k++) { gain = 1 + 0.06 * Math.sin((k / 4) * Math.PI); frame(thrown, Math.round(cam.W * (0.1 + 0.12 * k))); }
  thrown.push(d);
  gain = 1.02; // exposure doesn't always come back exactly
  for (let k = 0; k < 12; k++) frame(thrown);
}
for (let k = 0; k < 5; k++) frame(k < 3 ? thrown : [], Math.round(cam.W * (0.1 + 0.12 * k)));
gain = 1;
for (let k = 0; k < 12; k++) frame([]);
const got = events.filter((e) => e.type === 'dart').map((e) => e.score.label);
console.log('noise std', noiseStd, 'size', cam.W + 'x' + cam.H, 'events:', events.map((e) => e.type + (e.score ? ':' + e.score.label : '')).join(' '));
const ok = JSON.stringify(got) === JSON.stringify(want) && events.some((e) => e.type === 'cleared');
console.log(ok ? 'ALL PASS' : `FAIL: wanted ${want.join(' ')} then cleared`);
process.exitCode = ok ? 0 : 1;
