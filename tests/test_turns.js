// Whole turns through the detector: darts pulled out after a missed dart, a change wrongly
// taken for a dart, darts pulled out in two goes, a dart dropping out.
// Usage: node tests/test_turns.js [noiseStd]
const V = require('../vision.js');
const S = require('./sim3d.js');
const noiseStd = +(process.argv[2] || 3);
const pos = JSON.parse(process.env.POS || '[250, -450, 1100]');
const full = S.makeCamera({ pos });
let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
for (let k = 0; k < 48; k++) { const a = (k / 48) * Math.PI * 2; const [x, y] = full.projectFull([250 * Math.cos(a), 250 * Math.sin(a), 0]); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
const roi = { x: Math.floor(x0), y: Math.floor(y0), w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0) };
const cam = S.makeCamera({ pos, roi, outW: Math.min(720, roi.w) });
const board = S.renderBoard(cam);
const H = V.computeHomography(S.calPoints(cam, 0.7), V.CAL_BOARD_POINTS);
const D = [{ x: 0, y: 103, droop: 12 }, { x: -60, y: -40, droop: 8 }, { x: 5, y: -166, droop: 15 }, { x: 90, y: 30, droop: 10 }, { x: -20, y: 140, droop: 14 }, { x: 40, y: -60, droop: 9 }];
let failed = 0;

function run(name, steps, want) {
  const det = new V.DartDetector({ width: cam.W, height: cam.H, homography: H, camera: { f: cam.f, cx: (cam.fullW / 2 - roi.x) * cam.scale, cy: (cam.fullH / 2 - roi.y) * cam.scale } });
  let seed = 1;
  const events = [];
  const frame = (darts, hand) => {
    const g = S.renderFrame(cam, board, darts, { seed: seed++, noiseStd });
    if (hand != null) for (let y = Math.round(cam.H * 0.2); y < cam.H * 0.9; y++) for (let x = hand; x < hand + cam.W * 0.3 && x < cam.W; x++) g[y * cam.W + x] = 190;
    const rgba = new Uint8ClampedArray(g.length * 4);
    for (let j = 0; j < g.length; j++) rgba[j * 4] = rgba[j * 4 + 1] = rgba[j * 4 + 2] = g[j];
    const e = det.processFrame(V.toGray(rgba, cam.W, cam.H));
    if (e && e.type !== 'moving') events.push(e.type === 'dart' ? (e.newTurn ? 'next turn ' : e.extra ? 'extra ' : '') + e.score.label : e.type);
  };
  let on = [];
  for (let i = 0; i < 15; i++) frame(on);
  for (const st of steps) {
    if (st.throw != null) {
      // Arm and dart come through for a moment, then the dart sits in the board.
      for (let k = 0; k < 2; k++) frame(on, Math.round(cam.W * (0.1 + 0.3 * k)));
      on = on.concat([D[st.throw]]);
    } else if (st.pull) {
      // Someone reaches in and takes darts out.
      const keep = on.filter((d) => !st.pull.includes(D.indexOf(d)));
      for (let k = 0; k < 8; k++) frame(k < 4 ? on : keep, Math.round(cam.W * (0.1 + 0.08 * k)));
      on = keep;
    } else if (st.drop != null) {
      // A dart drops out on its own (no hand).
      on = on.filter((d) => d !== D[st.drop]);
    } else if (st.set != null) det.dartsThisTurn = st.set;
    if (st.set == null) for (let k = 0; k < 12; k++) frame(on);
  }
  const ok = JSON.stringify(events) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${events.join(' ')}${ok ? '' : `   (wanted ${want.join(' ')})`}`);
}
const lab = (i) => V.scoreAt(D[i].x, D[i].y).label;
const all = [0, 1, 2];
run('normal turn', [{ throw: 0 }, { throw: 1 }, { throw: 2 }, { pull: all }, { throw: 3 }], [lab(0), lab(1), lab(2), 'cleared', lab(3)]);
// One dart missed (as if never seen): pulling the darts still ends the turn, and the next
// player's first dart counts as theirs.
run('missed dart', [{ throw: 0 }, { set: 0 }, { throw: 1 }, { throw: 2 }, { pull: all }, { throw: 3 }], [lab(0), lab(1), lab(2), 'cleared', lab(3)]);
// A change taken for a dart: the third dart is still seen as a dart, not as darts pulled.
run('extra dart', [{ throw: 0 }, { set: 2 }, { throw: 1 }, { throw: 2 }, { pull: all }, { throw: 3 }], [lab(0), lab(1), 'extra ' + lab(2), 'cleared', lab(3)]);
run('pulled in two goes', [{ throw: 0 }, { throw: 1 }, { throw: 2 }, { pull: [0, 1] }, { pull: [2] }, { throw: 3 }], [lab(0), lab(1), lab(2), 'cleared', lab(3)]);
run('dart drops out', [{ throw: 0 }, { throw: 1 }, { drop: 1 }, { throw: 2 }, { pull: [0, 2] }, { throw: 3 }], [lab(0), lab(1), lab(2), 'cleared', lab(3)]);
run('two turns', [{ throw: 0 }, { throw: 1 }, { throw: 2 }, { pull: all }, { throw: 3 }, { throw: 4 }, { throw: 5 }, { pull: [3, 4, 5] }], [lab(0), lab(1), lab(2), 'cleared', lab(3), lab(4), lab(5), 'cleared']);
// The darts were pulled while the scoreboard still had the turn open (say, a score was being
// fixed by hand): the next dart on the empty board starts the next turn.
run('pulled unnoticed', [{ throw: 0 }, { throw: 1 }, { throw: 2 }, { set: 0 }, { pull: all }, { set: 3 }, { throw: 3 }, { throw: 4 }], [lab(0), lab(1), lab(2), 'next turn ' + lab(3), lab(4)]);
console.log(failed ? `FAIL: ${failed} scenario(s)` : 'ALL PASS');
