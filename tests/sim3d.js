// A small 3D renderer for testing: a dartboard seen by a phone camera, with darts that have a thin
// steel point, a barrel, a shaft and flights, droop like real darts and cast shadows.
// Output is a grey image at the app's processing size.
const V = require('../vision.js');

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => mul(a, 1 / Math.hypot(...a));

// Camera at `pos` (board mm, board in z=0 plane, thrower side z>0) looking at `target`.
// The phone films fullW x fullH; the app processes `roi` of it (full frame by default) scaled
// to outW pixels wide. ss = supersampling for smooth edges.
function makeCamera({ pos, target = [0, 0, 0], fullW = 1920, fullH = 1080, fRatio = 0.75, roi = null, outW = 480, ss = 2 }) {
  roi = roi || { x: 0, y: 0, w: fullW, h: fullH };
  const scale = outW / roi.w;
  const W = outW, H = Math.round(roi.h * scale);
  const w = W * ss, h = H * ss;
  const fFull = fRatio * fullW;
  const f = fFull * scale * ss;
  const pcx = (fullW / 2 - roi.x) * scale * ss, pcy = (fullH / 2 - roi.y) * scale * ss;
  const fwd = norm(sub(target, pos));
  // Image y points down, so "down" in the camera is roughly board -y.
  const right = norm(cross(fwd, [0, 1, 0]));
  const down = cross(fwd, right);
  const R = [right, down, fwd]; // rows: camera axes in board coords
  const project = (P) => {
    const d = sub(P, pos);
    const x = dot(R[0], d), y = dot(R[1], d), z = dot(R[2], d);
    return [f * x / z + pcx, f * y / z + pcy, z];
  };
  // Where a board point lands in the full video frame (pixels).
  const projectFull = (P) => {
    const d = sub(P, pos);
    const x = dot(R[0], d), y = dot(R[1], d), z = dot(R[2], d);
    return [fFull * x / z + fullW / 2, fFull * y / z + fullH / 2];
  };
  // Homography board (X, Y) -> hi-res image, from 4 projected points.
  const src = [[0, 170], [170, 0], [0, -170], [-170, 0]];
  const Hb2i = V.computeHomography(src, src.map(([X, Y]) => project([X, Y, 0]).slice(0, 2)));
  const Hi2b = V.invert3(Hb2i);
  return { W, H, ss, w, h, f, pos, project, projectFull, Hb2i, Hi2b, fullW, fullH, roi, scale };
}

// How things look. look.dark = true: black darts (barrel, shaft and flights) with a silver
// point, a wide black surround around the board and a cream wall, like a real home setup.
// look.darts = 'silver': silver barrels with a dark point, black shafts and flights.
const look = { dark: false, darts: null };

// Grey level of the board surface at board point (X, Y).
function boardShade(X, Y) {
  const r = Math.hypot(X, Y);
  if (look.dark && r > 225) return r > 330 ? 200 : 24; // surround, then the wall
  if (r > 225) return 125; // wall
  if (r > 170) return 35; // number ring
  const R = V.RING;
  const wire = 0.6;
  const nearRing = [R.bullInner, R.bullOuter, R.trebleInner, R.trebleOuter, R.doubleInner, R.doubleOuter].some((q) => Math.abs(r - q) < wire);
  const deg = (Math.atan2(Y, X) * 180) / Math.PI;
  const fromTop = (((90 - deg) % 360) + 360) % 360;
  const seg = Math.floor((fromTop + 9) / 18) % 20;
  const edgeDist = Math.abs(((fromTop + 9) % 18) - 9) - 9; // 0 at the boundary (deg)
  const nearRadial = r > R.bullOuter && Math.abs(edgeDist) * (Math.PI / 180) * r < wire;
  if (nearRing || nearRadial) return 165;
  if (r <= R.bullInner) return 75; // red bull
  if (r <= R.bullOuter) return 95; // green outer bull
  const dark = seg % 2 === 0;
  if ((r >= R.trebleInner && r <= R.trebleOuter) || r >= R.doubleInner) return dark ? 75 : 95; // red / green
  return dark ? 28 : 205;
}

// Render the board once (it doesn't change between frames).
function renderBoard(cam) {
  const img = new Float32Array(cam.w * cam.h);
  for (let y = 0; y < cam.h; y++) {
    for (let x = 0; x < cam.w; x++) {
      const [X, Y] = V.applyHomography(cam.Hi2b, x + 0.5, y + 0.5);
      img[y * cam.w + x] = boardShade(X, Y);
    }
  }
  return img;
}

// Dart model: list of [from mm, to mm, radius mm, grey] along its axis from the tip.
const DART = [
  [0, 30, 1.0, 172], // steel point
  [30, 78, 3.4, 105], // tungsten barrel
  [78, 112, 1.9, 225], // shaft
];
const FLIGHT = { from: 104, to: 150, half: 17, grey: 235 };

function dartDir(d) {
  // Real darts lean: the back drops (droop) and can swing sideways a little.
  const droop = (d.droop ?? 12) * Math.PI / 180, yaw = (d.yaw ?? 0) * Math.PI / 180;
  return norm([Math.sin(yaw), -Math.sin(droop), Math.cos(droop) * Math.cos(yaw)]);
}

// Sample points of a dart in 3D, each with a radius and grey level.
function dartSamples(d) {
  const T = [d.x, d.y, 0];
  const dir = dartDir(d);
  const out = [];
  const darkGrey = look.darts === 'silver' ? [45, 150, 35] : [165, 30, 38];
  DART.forEach(([a, b, r, g], k) => {
    for (let s = a; s <= b; s += 0.4) out.push({ P: add(T, mul(dir, s)), r, g: look.dark || look.darts ? darkGrey[k] : g });
  });
  // Two crossed flights, rotated by d.spin.
  const spin = d.spin ?? 0.4;
  const u0 = norm(cross(dir, [0, 0, 1]).some((v) => Math.abs(v) > 1e-6) ? cross(dir, [0, 0, 1]) : [1, 0, 0]);
  const v0 = cross(dir, u0);
  for (const k of [0, 1]) {
    const ang = spin + (k * Math.PI) / 2;
    const u = add(mul(u0, Math.cos(ang)), mul(v0, Math.sin(ang)));
    for (let s = FLIGHT.from; s <= FLIGHT.to; s += 0.8) {
      const width = FLIGHT.half * Math.min(1, (s - FLIGHT.from) / 18);
      for (let q = -width; q <= width; q += 0.8) {
        out.push({ P: add(add(T, mul(dir, s)), mul(u, q)), r: 0.5, g: look.dark || look.darts ? 28 : FLIGHT.grey });
      }
    }
  }
  return out;
}

function splat(img, cam, cx, cy, rad, fn) {
  const r = Math.max(0.6, rad);
  const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(cam.w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(cam.h - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r * r) fn(y * cam.w + x);
    }
  }
}

// Full frame: board + shadows + darts (+ optional hand blob), downsampled to processing size.
function renderFrame(cam, boardImg, darts, opts = {}) {
  const img = Float32Array.from(boardImg);
  const light = norm(opts.light || [0.25, 0.6, 1]); // direction towards the light
  const shadowMark = new Uint8Array(cam.w * cam.h);
  const samples = darts.map(dartSamples);
  // Shadows first: drop each sample onto the board along the light direction.
  if (opts.shadows !== false) {
    for (const list of samples) {
      for (const { P, r } of list) {
        const S = sub(P, mul(light, P[2] / light[2]));
        const [x, y, z] = cam.project(S);
        splat(img, cam, x, y, (cam.f * r) / z, (i) => (shadowMark[i] = 1));
      }
    }
    const sf = opts.shadowFactor ?? 0.55;
    for (let i = 0; i < img.length; i++) if (shadowMark[i]) img[i] *= sf;
  }
  // Darts, far parts first so nearer parts paint over them.
  for (const list of samples) {
    const proj = list.map((s) => ({ s, p: cam.project(s.P) })).sort((a, b) => b.p[2] - a.p[2]);
    for (const { s, p } of proj) splat(img, cam, p[0], p[1], (cam.f * s.r) / p[2], (i) => (img[i] = s.g));
  }
  // Down-sample and add sensor noise.
  const out = new Uint8Array(cam.W * cam.H);
  const ss = cam.ss, gain = opts.gain ?? 1;
  let seed = opts.seed ?? 1;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  // opts.warp = {dx, dy, rot, scale}: the camera shook, so the picture moved by (dx, dy)
  // output pixels, turned by rot degrees and grew by `scale` around its centre.
  const wp = opts.warp;
  let sample = (hx, hy) => img[hy * cam.w + hx];
  let at = null;
  if (wp && (wp.dx || wp.dy || wp.rot || (wp.scale && wp.scale !== 1))) {
    const cx = cam.W / 2, cy = cam.H / 2, sc = wp.scale || 1;
    const r = ((wp.rot || 0) * Math.PI) / 180, co = Math.cos(r) / sc, si = Math.sin(r) / sc;
    // Output point -> where it was in the unshaken picture (output pixels).
    at = (px, py) => {
      const ux = px - cx - (wp.dx || 0), uy = py - cy - (wp.dy || 0);
      return [cx + co * ux + si * uy, cy - si * ux + co * uy];
    };
    sample = (hx, hy, fx, fy) => {
      const [qx, qy] = at(fx, fy);
      const X = qx * ss - 0.5, Y = qy * ss - 0.5;
      const x0 = Math.max(0, Math.min(cam.w - 2, Math.floor(X))), y0 = Math.max(0, Math.min(cam.h - 2, Math.floor(Y)));
      const ax = Math.max(0, Math.min(1, X - x0)), ay = Math.max(0, Math.min(1, Y - y0));
      const i = y0 * cam.w + x0;
      return (img[i] * (1 - ax) + img[i + 1] * ax) * (1 - ay) + (img[i + cam.w] * (1 - ax) + img[i + cam.w + 1] * ax) * ay;
    };
  }
  for (let y = 0; y < cam.H; y++) {
    for (let x = 0; x < cam.W; x++) {
      let s = 0;
      for (let dy = 0; dy < ss; dy++) for (let dx = 0; dx < ss; dx++) s += sample(x * ss + dx, y * ss + dy, x + (dx + 0.5) / ss, y + (dy + 0.5) / ss);
      // Sensor noise: uniform by default, or Gaussian with opts.noiseStd (closer to a real phone).
      const nz = opts.noiseStd ? opts.noiseStd * Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd()) : (rnd() - 0.5) * (opts.noise ?? 6);
      out[y * cam.W + x] = Math.max(0, Math.min(255, (s / (ss * ss)) * gain + nz));
    }
  }
  return out;
}

// Calibration points as the app would get them (processing pixels), with optional tap error.
function calPoints(cam, jitter = 0, seed = 3) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff - 0.5) * 2 * jitter;
  return V.CAL_BOARD_POINTS.map(([X, Y]) => {
    const [x, y] = cam.project([X, Y, 0]);
    return [x / cam.ss + rnd(), y / cam.ss + rnd()];
  });
}

module.exports = { makeCamera, renderBoard, renderFrame, calPoints, dartSamples, look };
