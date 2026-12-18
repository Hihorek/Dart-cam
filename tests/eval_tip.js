// Measures how close detected tips are to where darts really enter the board.
// Usage: node tests/eval_tip.js [dartsPerCamera] [roi|full]
// Env: SHADOW=off|soft (default hard), APP=1 (blur + Gaussian NOISE like the app), SHOW=<n> CAMI=<camera> writes /tmp/show.ppm, WORST=1, BYE=1,
// LOOK=dark, DARTS=silver, PORTRAIT=1, TARGET (see below). Igor's side-on setup with black darts:
// LOOK=dark PORTRAIT=1 TARGET='[0,-200,0]' CAMS='[[-560,-150,450],[-700,-200,560],[-450,-500,700]]' APP=1 NOISE=1 DROOP=-25,15
const V = require('../vision.js');
const S = require('./sim3d.js');
const N = +(process.argv[2] || 40);
// CAMS='[[x,y,z],...]' tries other camera positions; FRONT=1 adds phones straight in front.
const cams = process.env.CAMS ? JSON.parse(process.env.CAMS).map((pos) => ({ name: pos.join(','), pos })) : [
  { name: 'below right', pos: [300, -500, 1300] },
  { name: 'below centre', pos: [0, -700, 1200] },
  { name: 'left side', pos: [-700, -150, 1100] },
  { name: 'near front', pos: [80, -120, 1500] },
].concat(process.env.FRONT ? [{ name: 'front low', pos: [0, -150, 1000] }, { name: 'front level', pos: [40, 20, 1200] }] : []);
// LOOK=dark: black darts, black surround, cream wall. PORTRAIT=1: the phone stands upright.
// TARGET='[x,y,z]': where the phone points (board mm), so the board can sit off-centre.
if (process.env.LOOK === 'dark') S.look.dark = true;
// DARTS=silver: silver barrels with a dark point, black shafts and flights (like Igor's).
if (process.env.DARTS) S.look.darts = process.env.DARTS;
const FRAME = process.env.PORTRAIT ? { fullW: 1080, fullH: 1920, fRatio: 1.3 } : { fullW: 1920, fullH: 1080 };
const TARGET = process.env.TARGET ? JSON.parse(process.env.TARGET) : [0, 0, 0];
// DROOP=lo,hi: how far the back of the dart drops (negative: flights higher than the point).
const [DLO, DHI] = (process.env.DROOP || '4,22').split(',').map(Number);
let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const randDart = () => {
  const r = 170 * Math.sqrt(rnd()), a = rnd() * Math.PI * 2;
  return { x: r * Math.cos(a), y: r * Math.sin(a), droop: DLO + rnd() * (DHI - DLO), yaw: (rnd() - 0.5) * 12, spin: rnd() * 3 };
};
let all = [], allOk = 0, allN = 0, k0 = 0;
const MODE = process.argv[3] || 'roi';
const SH = process.env.SHADOW === 'off' ? { shadows: false } : process.env.SHADOW === 'soft' ? { shadowFactor: 0.8 } : {};
// APP=1: like the app, frames go through toGray's 3x3 blur and have Gaussian noise of an
// average of a few phone frames (NOISE, default 3).
const BLUR = !!process.env.APP;
const NZ = process.env.APP ? { noiseStd: +(process.env.NOISE || 3) } : {};
const blur = (g, W, H) => { const rgba = new Uint8ClampedArray(g.length * 4); for (let j = 0; j < g.length; j++) rgba[j * 4] = rgba[j * 4 + 1] = rgba[j * 4 + 2] = g[j]; return V.toGray(rgba, W, H); };
// Crop to the board like the app does: bounding box of a 240 mm circle, processed at up to 720 px.
function roiFor(pos) {
  const full = S.makeCamera({ pos, target: TARGET, ...FRAME });
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < 72; k++) {
    const a = (k / 72) * Math.PI * 2;
    const [x, y] = full.projectFull([240 * Math.cos(a), 240 * Math.sin(a), 0]);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  const roi = { x: x0, y: y0, w: Math.min(full.fullW, Math.ceil(x1)) - x0, h: Math.min(full.fullH, Math.ceil(y1)) - y0 };
  return { roi, outW: Math.min(720, roi.w) };
}
for (const c of cams) {
  const cam = MODE === 'roi' ? S.makeCamera({ pos: c.pos, target: TARGET, ...FRAME, ...roiFor(c.pos) }) : S.makeCamera({ pos: c.pos, target: TARGET, ...FRAME });
  const board = S.renderBoard(cam);
  const H = V.computeHomography(S.calPoints(cam, 0.7), V.CAL_BOARD_POINTS);
  const errs = []; let ok = 0, missed = 0; const byEarlier = {};
  for (let k = 0; k < N; k++) {
    const earlier = Array.from({ length: k % 3 }, randDart);
    const d = randDart();
    let before = S.renderFrame(cam, board, earlier, { seed: 2 * k + 1, ...SH, ...NZ });
    let after = S.renderFrame(cam, board, earlier.concat([d]), { seed: 2 * k + 2, ...SH, ...NZ });
    if (BLUR) { before = blur(before, cam.W, cam.H); after = blur(after, cam.W, cam.H); }
    const camModel = { f: cam.f / cam.ss, cx: (cam.fullW / 2 - cam.roi.x) * cam.scale, cy: (cam.fullH / 2 - cam.roi.y) * cam.scale };
    const det = new V.DartDetector({ width: cam.W, height: cam.H, homography: H, camera: MODE === 'roi' ? camModel : undefined });
    det.ref = before; det.prev = after;
    const ev = det.evaluate(after);
    if (process.env.SHOW && +process.env.SHOW === k && k0 === +(process.env.CAMI || 0) && ev && ev.tipPx) {
      const rgb = Buffer.alloc(cam.W * cam.H * 3);
      for (let i = 0; i < after.length; i++) { const g = after[i], r = before[i]; const ch = Math.abs(g - r) > 14; const sh = ch && g < r && (r <= 45 || (g >= r * 0.2 && g <= r * 0.78));
        rgb[i * 3] = ch && !sh ? 255 : g; rgb[i * 3 + 1] = sh ? 200 : (ch ? 60 : g); rgb[i * 3 + 2] = sh ? 255 : (ch ? 60 : g); }
      const t = cam.project([d.x, d.y, 0]).map((v) => v / cam.ss);
      const mark = (x, y, c) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const i = (Math.round(y) + dy) * cam.W + Math.round(x) + dx; rgb.set(c, i * 3); } };
      mark(t[0], t[1], [0, 255, 0]); mark(ev.tipPx.x - 0.5, ev.tipPx.y - 0.5, [0, 100, 255]);
      require('fs').writeFileSync('/tmp/show.ppm', Buffer.concat([Buffer.from(`P6 ${cam.W} ${cam.H} 255\n`), rgb]));
      console.log('SHOW', JSON.stringify(d), 'earlier', earlier.length, 'truth', t.slice(0, 2), 'got', ev.tipPx);
    }
    if (!ev || ev.type !== 'dart') { missed++; continue; }
    const err = Math.hypot(ev.board[0] - d.x, ev.board[1] - d.y);
    errs.push(err);
    (byEarlier[earlier.length] = byEarlier[earlier.length] || []).push(err);
    if (process.env.WORST && err > 25) console.log('  bad', JSON.stringify({ d: { x: +d.x.toFixed(1), y: +d.y.toFixed(1), droop: +d.droop.toFixed(1), yaw: +d.yaw.toFixed(1), spin: +d.spin.toFixed(2) }, earlier: earlier.length, err: +err.toFixed(1), blob: ev.blobSize, got: ev.score.label, want: V.scoreAt(d.x, d.y).label }));
    if (ev.score.label === V.scoreAt(d.x, d.y).label) ok++;
  }
  errs.sort((a, b) => a - b);
  if (process.env.BYE) console.log('  by earlier darts', Object.entries(byEarlier).map(([k, v]) => k + ': median ' + v.sort((a, b) => a - b)[v.length >> 1].toFixed(1)).join(', '));
  const med = errs[errs.length >> 1] || NaN, p90 = errs[Math.floor(errs.length * 0.9)] || NaN;
  if (k0++ === 0) console.log('processing size', cam.W, 'x', cam.H);
  console.log(`${c.name.padEnd(13)} right score ${ok}/${N}  median error ${med.toFixed(1)} mm  90% within ${p90.toFixed(1)} mm  missed ${missed}`);
  all = all.concat(errs); allOk += ok; allN += N;
}
all.sort((a, b) => a - b);
console.log(`ALL           right score ${allOk}/${allN} (${(100 * allOk / allN).toFixed(0)}%)  median ${all[all.length >> 1].toFixed(1)} mm  90% within ${all[Math.floor(all.length * 0.9)].toFixed(1)} mm`);
