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
const cam = S.makeCamera({ pos, roi, outW: Math.min(720, roi.w), ss: +(process.env.SS || 1), fullW: FULLW, fullH: Math.round(FULLW * 9 / 16) });
const board = S.renderBoard(cam);
const H = V.computeHomography(S.calPoints(cam, 0.7), V.CAL_BOARD_POINTS);
const det = new V.DartDetector({ width: cam.W, height: cam.H, homography: H, camera: { f: cam.f, cx: (cam.fullW / 2 - roi.x) * cam.scale, cy: (cam.fullH / 2 - roi.y) * cam.scale } });
let seed = 1, gain = 1;
const events = [];
// Mains-light flicker: brightness wobbles a few percent from frame to frame.
const FLICKER = +(process.env.FLICKER || 0);
let fseed = 99;
const frnd = () => ((fseed = (fseed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
// Tone change: after the first hand pass, the camera also lifts its shadows a little.
let lift = 0, toneOn = false;
const BANDS = +(process.env.BANDS || 0);
// Camera shake (pixels of the close-up): SHAKE=0.3 jitters every frame, BUMP=2 wobbles the
// camera after each dart lands and dies away, DRIFT=3 slides the picture slowly over the
// whole test, BREATHE=0.004 changes the picture's scale a little (focus) after each hand
// pass, ROLL=0.05 turns it randomly by up to that many degrees.
const SHAKE = +(process.env.SHAKE || 0), BUMP = +(process.env.BUMP || 0), DRIFT = +(process.env.DRIFT || 0);
const BREATHE = +(process.env.BREATHE || 0), ROLL = +(process.env.ROLL || 0);
let sseed = 7, frameNo = 0, sinceLand = 1e9, zoom = 1;
const srnd = () => ((sseed = (sseed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const gauss = () => Math.sqrt(-2 * Math.log(srnd() + 1e-9)) * Math.cos(2 * Math.PI * srnd());
const shake = () => {
  frameNo++;
  sinceLand++;
  let dx = SHAKE * gauss(), dy = SHAKE * gauss();
  if (BUMP && sinceLand < 40) { const a = BUMP * Math.exp(-sinceLand / 5) * Math.sin(sinceLand * 2.1); dx += a * 0.6; dy += a; }
  dx += DRIFT * frameNo / 110; dy += DRIFT * 0.5 * frameNo / 110;
  return { dx, dy, rot: ROLL * (srnd() * 2 - 1), scale: zoom };
};
const frame = (darts, hand) => {
  // FLICKER_MODE=alt: brightness alternates up and down every frame (beating with mains light).
  const fl = process.env.FLICKER_MODE === 'alt' ? (seed % 2 ? 1 : -1) * FLICKER : (frnd() - 0.5) * 2 * FLICKER;
  const warp = shake();
  if (hand != null && BREATHE && hand > cam.W * 0.5) zoom = 1 + BREATHE * (srnd() * 2 - 1);
  const g = S.renderFrame(cam, board, darts, { seed: seed++, noiseStd, gain: gain * (1 + fl), warp });
  if (lift) for (let i = 0; i < g.length; i++) g[i] = Math.min(255, g[i] + lift * (1 - g[i] / 255));
  if (toneOn) {
    // After the first hand pass the camera settles on a different tone curve / exposure:
    // GAMMA=0.8 bends it, CLIP=1.3 overexposes so bright parts clip, FIELD=0.08 brightens
    // one side of the picture more than the other.
    const gam = +(process.env.GAMMA || 1), clipGain = +(process.env.CLIP || 1), field = +(process.env.FIELD || 0);
    for (let y = 0, i = 0; y < cam.H; y++) for (let x = 0; x < cam.W; x++, i++) {
      let v = g[i] / 255;
      if (gam !== 1) v = Math.pow(v, gam);
      v *= clipGain * (1 + field * ((x / cam.W) * 2 - 1) * 0.7 + field * ((y / cam.H) - 0.5) * 0.6);
      g[i] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
  }
  if (process.env.SPOT) {
    // A spot that never stops flickering (a reflection, a screen) on the board's edge.
    const v = 60 + Math.round(frnd() * 150), sx = Math.round(cam.W * 0.12), sy = Math.round(cam.H * 0.45);
    for (let y = sy; y < sy + 28; y++) for (let x = sx; x < sx + 28; x++) g[y * cam.W + x] = v;
  }
  if (BANDS) {
    // Light flicker caught by the rolling shutter: soft bands that drift down the picture.
    const ph = seed * 0.9;
    for (let y = 0, i = 0; y < cam.H; y++) { const k = 1 + BANDS * Math.sin((y / cam.H) * Math.PI * 2 * 1.6 + ph); for (let x = 0; x < cam.W; x++, i++) g[i] = Math.min(255, Math.round(g[i] * k)); }
  }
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
  if (process.env.BOUNCE) {
    // BOUNCE=1: first a throw that bounces out (movement, then nothing new on the board).
    for (let k = 0; k < 5; k++) { gain = 1 + 0.06 * Math.sin((k / 4) * Math.PI); frame(thrown, Math.round(cam.W * (0.1 + 0.12 * k))); }
    gain = 1.02;
    for (let k = 0; k < 12; k++) frame(thrown);
  }
  // A hand comes into view and the camera brightens a little (auto exposure), then settles back.
  for (let k = 0; k < 5; k++) { gain = 1 + 0.06 * Math.sin((k / 4) * Math.PI); frame(thrown, Math.round(cam.W * (0.1 + 0.12 * k))); }
  thrown.push(d);
  sinceLand = 0;
  gain = 1.02;
  if (process.env.LIFT) lift = +process.env.LIFT; // exposure doesn't always come back exactly
  toneOn = !!(process.env.GAMMA || process.env.CLIP || process.env.FIELD);
  for (let k = 0; k < 12; k++) frame(thrown);
}
for (let k = 0; k < 5; k++) frame(k < 3 ? thrown : [], Math.round(cam.W * (0.1 + 0.12 * k)));
gain = 1;
for (let k = 0; k < 12; k++) frame([]);
const got = events.filter((e) => e.type === 'dart').map((e) => e.score.label);
if (process.env.MM) events.filter((e) => e.type === 'dart').forEach((e, i) => { const d = darts[i]; if (d) console.log('dart', i, 'off by', Math.hypot(e.board[0] - d.x, e.board[1] - d.y).toFixed(1), 'mm', 'got', e.board[0].toFixed(1), e.board[1].toFixed(1), 'want', d.x, d.y); });
console.log('noise std', noiseStd, 'flicker', FLICKER, 'shake', [SHAKE, BUMP, DRIFT, BREATHE, ROLL].join('/'), 'lift', process.env.LIFT || 0, 'tone', [process.env.GAMMA, process.env.CLIP, process.env.FIELD, BANDS].map((v) => v || '-').join('/'), 'size', cam.W + 'x' + cam.H, 'events:', events.map((e) => e.type + (e.score ? ':' + e.score.label : '')).join(' '));
const ok = JSON.stringify(got) === JSON.stringify(want) && events.some((e) => e.type === 'cleared');
console.log(ok ? 'ALL PASS' : `FAIL: wanted ${want.join(' ')} then cleared`);
process.exitCode = ok ? 0 : 1;
module.exports = { cam, darts, det };
