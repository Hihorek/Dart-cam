// Board geometry, calibration maths and dart detection.
// Pure functions with no DOM access, so they can be tested outside the browser.
(function (root) {
  'use strict';

  // Standard dartboard dimensions in millimetres (radius from centre).
  const RING = {
    bullInner: 6.35,
    bullOuter: 15.9,
    trebleInner: 99,
    trebleOuter: 107,
    doubleInner: 162,
    doubleOuter: 170,
  };

  // Numbers clockwise starting from the top.
  const SEGMENTS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];

  // Calibration points: outer edge of the double ring in the middle of 20, 6, 3 and 11.
  // Board coordinates have y pointing up.
  const CAL_NUMBERS = [20, 6, 3, 11];
  const CAL_BOARD_POINTS = [
    [0, RING.doubleOuter],
    [RING.doubleOuter, 0],
    [0, -RING.doubleOuter],
    [-RING.doubleOuter, 0],
  ];

  // ---------- Linear algebra ----------

  function solveLinear(A, b) {
    // Gaussian elimination with partial pivoting. A is n x n, b is length n.
    const n = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));
    for (let c = 0; c < n; c++) {
      let p = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-12) return null;
      [M[c], M[p]] = [M[p], M[c]];
      for (let r = 0; r < n; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
      }
    }
    return M.map((row, i) => row[n] / row[i]);
  }

  // Homography H (3x3, row-major array of 9) mapping src[i] -> dst[i] for 4 point pairs.
  function computeHomography(src, dst) {
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i];
      const [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }
    const h = solveLinear(A, b);
    if (!h) return null;
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  function applyHomography(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }

  function invert3(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (Math.abs(det) < 1e-12) return null;
    const inv = [
      A, -(b * i - c * h), b * f - c * e,
      B, a * i - c * g, -(a * f - c * d),
      C, -(a * h - b * g), a * e - b * d,
    ];
    return inv.map((v) => v / det);
  }

  // ---------- Scoring ----------

  // Score a point in board millimetres (y up). Returns {number, multiplier, points, label}.
  function scoreAt(X, Y) {
    const r = Math.hypot(X, Y);
    if (r <= RING.bullInner) return { number: 25, multiplier: 2, points: 50, label: 'BULL' };
    if (r <= RING.bullOuter) return { number: 25, multiplier: 1, points: 25, label: '25' };
    if (r > RING.doubleOuter) return { number: 0, multiplier: 0, points: 0, label: 'MISS' };
    const deg = (Math.atan2(Y, X) * 180) / Math.PI; // 0 = right, 90 = top
    const fromTop = (((90 - deg) % 360) + 360) % 360; // clockwise from top
    const number = SEGMENTS[Math.floor((fromTop + 9) / 18) % 20];
    let multiplier = 1;
    if (r >= RING.trebleInner && r <= RING.trebleOuter) multiplier = 3;
    else if (r >= RING.doubleInner) multiplier = 2;
    return { number, multiplier, points: number * multiplier, label: throwLabel(number, multiplier) };
  }

  function throwLabel(number, multiplier) {
    if (multiplier === 0 || number === 0) return 'MISS';
    if (number === 25) return multiplier === 2 ? 'BULL' : '25';
    return (multiplier === 3 ? 'T' : multiplier === 2 ? 'D' : '') + number;
  }

  // ---------- Image processing ----------

  // RGBA -> grayscale with a 3x3 box blur to reduce sensor noise.
  function toGray(rgba, w, h) {
    const g = new Uint8Array(w * h);
    for (let i = 0, j = 0; j < g.length; i += 4, j++) {
      g[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            s += g[yy * w + xx];
            n++;
          }
        }
        out[y * w + x] = (s / n) | 0;
      }
    }
    return out;
  }

  // Mask of pixels close enough to the board to watch for darts.
  function buildBoardMask(H, w, h, maxRadius) {
    const mask = new Uint8Array(w * h);
    let count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [X, Y] = applyHomography(H, x + 0.5, y + 0.5);
        if (Math.hypot(X, Y) <= maxRadius) {
          mask[y * w + x] = 1;
          count++;
        }
      }
    }
    return { mask, count };
  }

  function countDiff(a, b, mask, threshold) {
    let c = 0;
    for (let i = 0; i < a.length; i++) {
      if (mask[i] && Math.abs(a[i] - b[i]) > threshold) c++;
    }
    return c;
  }

  // Binary change map, with lone noisy pixels removed (needs >= 3 changed neighbours).
  function diffMap(a, b, mask, w, h, threshold) {
    const raw = new Uint8Array(w * h);
    for (let i = 0; i < raw.length; i++) {
      if (mask[i] && Math.abs(a[i] - b[i]) > threshold) raw[i] = 1;
    }
    const out = new Uint8Array(w * h);
    let count = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!raw[i]) continue;
        const n = raw[i - 1] + raw[i + 1] + raw[i - w] + raw[i + w] +
          raw[i - w - 1] + raw[i - w + 1] + raw[i + w - 1] + raw[i + w + 1];
        if (n >= 3) {
          out[i] = 1;
          count++;
        }
      }
    }
    return { map: out, count };
  }

  // Largest 8-connected blob in a binary map. Returns array of pixel indices.
  function largestBlob(map, w, h) {
    const seen = new Uint8Array(map.length);
    let best = [];
    const stack = [];
    for (let start = 0; start < map.length; start++) {
      if (!map[start] || seen[start]) continue;
      const blob = [];
      stack.push(start);
      seen[start] = 1;
      while (stack.length) {
        const i = stack.pop();
        blob.push(i);
        const x = i % w, y = (i / w) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (map[j] && !seen[j]) {
              seen[j] = 1;
              stack.push(j);
            }
          }
        }
      }
      if (blob.length > best.length) best = blob;
    }
    return best;
  }

  // ---------- Camera geometry ----------

  // Estimate the camera's focal length (pixels) from the board homography (board mm -> image),
  // assuming square pixels and the optical centre at (cx, cy). Returns null if it can't tell.
  function estimateFocal(Hb2i, cx, cy) {
    const T = [1, 0, -cx, 0, 1, -cy, 0, 0, 1];
    const B = mul3(T, Hb2i);
    const b1 = [B[0], B[3], B[6]], b2 = [B[1], B[4], B[7]];
    const ests = [];
    const d1 = b1[2] * b2[2];
    if (Math.abs(d1) > 1e-12) ests.push({ f2: -(b1[0] * b2[0] + b1[1] * b2[1]) / d1, wgt: Math.abs(d1) });
    const d2 = b1[2] * b1[2] - b2[2] * b2[2];
    if (Math.abs(d2) > 1e-12) ests.push({ f2: -(b1[0] ** 2 + b1[1] ** 2 - b2[0] ** 2 - b2[1] ** 2) / d2, wgt: Math.abs(d2) });
    let s = 0, wsum = 0;
    for (const e of ests) if (e.f2 > 0) { s += Math.sqrt(e.f2) * e.wgt; wsum += e.wgt; }
    return wsum ? s / wsum : null;
  }

  function mul3(a, b) {
    const o = new Array(9);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    return o;
  }

  // Vanishing point of lines sticking straight out of the board (homogeneous [x, y, w]).
  // A dart's image lies close to the line through its tip and this point, and its tip is the
  // end nearer to it.
  function boardNormalVanishing(Hb2i, f, cx, cy) {
    const Kinv = [1 / f, 0, -cx / f, 0, 1 / f, -cy / f, 0, 0, 1];
    const A = mul3(Kinv, Hb2i);
    let h1 = [A[0], A[3], A[6]], h2 = [A[1], A[4], A[7]], h3 = [A[2], A[5], A[8]];
    let lam = 2 / (Math.hypot(...h1) + Math.hypot(...h2));
    if (h3[2] * lam < 0) lam = -lam; // board must be in front of the camera
    const r1 = h1.map((v) => v * lam), r2 = h2.map((v) => v * lam);
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    return [f * r3[0] + cx * r3[2], f * r3[1] + cy * r3[2], r3[2]];
  }

  // Where a dart enters the board, using the camera geometry:
  //  1. fit the dart's main line through the blob (falling back to the line towards the
  //     vanishing point if the fit looks wrong, e.g. a shadow is merged in);
  //  2. take the end of that line nearer the vanishing point (the flights are the other end);
  //  3. follow faint changes along the line past the blob, because the thin steel point often
  //     barely shows in the difference image.
  function findTipGeom(blob, w, h, vp, faint, pxPerMm, maxWalk = Infinity) {
    const n = blob.length;
    let mx = 0, my = 0;
    for (const i of blob) { mx += i % w; my += (i / w) | 0; }
    mx /= n; my /= n;
    // Expected direction from the flights towards the tip. `vp` is either a function giving it
    // for a pixel, or the vanishing point of lines straight out of the board.
    let vx, vy;
    if (typeof vp === 'function') {
      [vx, vy] = vp(mx, my);
    } else if (Math.abs(vp[2]) > 1e-9) {
      vx = vp[0] / vp[2] - mx; vy = vp[1] / vp[2] - my;
    } else {
      vx = vp[0]; vy = vp[1];
    }
    const vl = Math.hypot(vx, vy) || 1;
    vx /= vl; vy /= vl;

    let sxx = 0, syy = 0, sxy = 0;
    for (const i of blob) {
      const dx = (i % w) - mx, dy = ((i / w) | 0) - my;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    sxx /= n; syy /= n; sxy /= n;
    const tr = sxx + syy, det = sxx * syy - sxy * sxy;
    const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
    let ax, ay;
    if (Math.abs(sxy) > 1e-9) { ax = l1 - syy; ay = sxy; } else if (sxx >= syy) { ax = 1; ay = 0; } else { ax = 0; ay = 1; }
    const al = Math.hypot(ax, ay) || 1;
    ax /= al; ay /= al;
    // Point the axis towards the vanishing point (towards the tip).
    if (ax * vx + ay * vy < 0) { ax = -ax; ay = -ay; }
    const elongation = l1 / Math.max(l2, 1e-6);
    const cosA = ax * vx + ay * vy;
    if (elongation < 2.5 || cosA < Math.cos((35 * Math.PI) / 180)) { ax = vx; ay = vy; }

    // Spread along the axis; the tip end is the far end in the axis direction.
    let tmax = -Infinity, tmin = Infinity;
    const ts = new Float32Array(n), ps = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      const i = blob[k];
      const dx = (i % w) - mx, dy = ((i / w) | 0) - my;
      ts[k] = dx * ax + dy * ay;
      ps[k] = -dx * ay + dy * ax;
      if (ts[k] > tmax) tmax = ts[k];
      if (ts[k] < tmin) tmin = ts[k];
    }
    // Centre line near the tip: median sideways offset of the front 20% of the blob.
    const front = [];
    const cut = tmax - (tmax - tmin) * 0.2;
    for (let k = 0; k < n; k++) if (ts[k] >= cut) front.push(ps[k]);
    front.sort((a, b) => a - b);
    const pc = front.length ? front[front.length >> 1] : 0;
    let tx = mx + ax * tmax - ay * pc, ty = my + ay * tmax + ax * pc;

    // Follow the dart forward past the blob. `faint` is a function giving how a pixel changed
    // (0 none, 1 shadow-like, 2 object-like): a grey barrel on a white segment looks like a
    // shadow, so we walk through both, but we end on the last object-like pixel, because the
    // steel point shows as object-like and a shadow beyond the tip does not.
    if (faint) {
      // The whole dart can't be longer on screen than maxWalk, measured from the flights' end.
      const maxExt = Math.max(3, Math.min(90 * pxPerMm, maxWalk - (tmax - tmin)));
      // Walk forward one pixel at a time, letting the path bend slightly to stay on the dart
      // (the fitted axis is rarely exactly on the thin point).
      let px = tx, py = ty, off = 0, gap = 0;
      let solid = null, any = null;
      for (let s = 1; s <= maxExt; s++) {
        let bestK = 0, bestO = 0;
        for (const o of [0, -1, 1, -2, 2]) {
          const lo = off + o * 0.5;
          const x = Math.round(px + ax - ay * lo), y = Math.round(py + ay + ax * lo);
          if (x < 0 || x >= w || y < 0 || y >= h) continue;
          const k = +faint(y * w + x);
          if (k > bestK) { bestK = k; bestO = lo; }
        }
        px += ax; py += ay;
        if (bestK) {
          off = bestO;
          gap = 0;
          const pos = [px - ay * off, py + ax * off];
          any = pos;
          if (bestK === 2) solid = pos;
        } else if (++gap > 2) break;
      }
      if (solid) { tx = solid[0]; ty = solid[1]; }
      else if (any && Math.hypot(any[0] - tx, any[1] - ty) <= 6 * pxPerMm) { tx = any[0]; ty = any[1]; }
    }
    return { x: tx + 0.5, y: ty + 0.5, elongation };
  }

  // Full camera model (board mm -> detector pixels) from the board homography and a focal length.
  function cameraFromHomography(Hb2i, f, cx, cy) {
    const Kinv = [1 / f, 0, -cx / f, 0, 1 / f, -cy / f, 0, 0, 1];
    const A = mul3(Kinv, Hb2i);
    const h1 = [A[0], A[3], A[6]], h2 = [A[1], A[4], A[7]], h3 = [A[2], A[5], A[8]];
    let lam = 2 / (Math.hypot(...h1) + Math.hypot(...h2));
    if (h3[2] * lam < 0) lam = -lam;
    const r1 = h1.map((v) => v * lam), r2 = h2.map((v) => v * lam), t = h3.map((v) => v * lam);
    const r3 = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const project = (X, Y, Z) => {
      const x = X * r1[0] + Y * r2[0] + Z * r3[0] + t[0];
      const y = X * r1[1] + Y * r2[1] + Z * r3[1] + t[1];
      const z = X * r1[2] + Y * r2[2] + Z * r3[2] + t[2];
      return [(f * x) / z + cx, (f * y) / z + cy];
    };
    return { project, r3, f, cx, cy };
  }

  // Pixels connected to `seed` through pixels where ok(i) is true (seed included).
  function growInto(seed, w, h, ok) {
    const seen = new Uint8Array(w * h);
    const out = [];
    const stack = [];
    for (const i of seed) { if (!seen[i]) { seen[i] = 1; stack.push(i); } }
    while (stack.length) {
      const i = stack.pop();
      out.push(i);
      const x = i % w, y = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (!seen[j] && ok(j)) { seen[j] = 1; stack.push(j); }
        }
      }
    }
    return out;
  }

  // ---------- Camera movement ----------

  // Mean brightness of masked pixels.
  function maskedMean(g, mask) {
    let s = 0, c = 0;
    for (let i = 0; i < g.length; i++) if (mask[i]) { s += g[i]; c++; }
    return c ? s / c : 0;
  }

  // Average difference between ref and cur when cur is shifted by (dx, dy), over masked
  // ref pixels, sampling every `step` pixels. Brightness is evened out first.
  function shiftCost(ref, cur, mask, w, h, dx, dy, step, mr, mc) {
    let s = 0, c = 0;
    for (let y = 0; y < h; y += step) {
      const yy = y + dy;
      if (yy < 0 || yy >= h) continue;
      for (let x = 0; x < w; x += step) {
        const i = y * w + x;
        if (!mask[i]) continue;
        const xx = x + dx;
        if (xx < 0 || xx >= w) continue;
        s += Math.abs((ref[i] - mr) - (cur[yy * w + xx] - mc));
        c++;
      }
    }
    return c > 50 ? s / c : Infinity;
  }

  function halve(g, w, h) {
    const w2 = w >> 1, h2 = h >> 1;
    const out = new Uint8Array(w2 * h2);
    for (let y = 0; y < h2; y++) {
      for (let x = 0; x < w2; x++) {
        const i = 2 * y * w + 2 * x;
        out[y * w2 + x] = (g[i] + g[i + 1] + g[i + w] + g[i + w + 1]) >> 2;
      }
    }
    return { g: out, w: w2, h: h2 };
  }

  // Find how far the picture has slid since `ref` was taken: cur(x+dx, y+dy) ~ ref(x, y).
  // Searches up to maxShift pixels, coarse then fine. Returns the best shift, its cost and
  // the cost of the starting guess (around dx0, dy0) so the caller can judge the gain.
  function estimateShift(ref, cur, mask, w, h, maxShift, dx0 = 0, dy0 = 0) {
    const mr = maskedMean(ref, mask);
    const mc = maskedMean(cur, mask);
    const R = halve(ref, w, h), C = halve(cur, w, h);
    const M = halve(Uint8Array.from(mask, (v) => v * 255), w, h);
    const m2 = Uint8Array.from(M.g, (v) => (v > 200 ? 1 : 0));
    const half = Math.ceil(maxShift / 2);
    const cx = Math.round(dx0 / 2), cy = Math.round(dy0 / 2);
    let best = { dx: cx, dy: cy, cost: Infinity };
    for (let dy = cy - half; dy <= cy + half; dy++) {
      for (let dx = cx - half; dx <= cx + half; dx++) {
        const cost = shiftCost(R.g, C.g, m2, R.w, R.h, dx, dy, 2, mr, mc);
        if (cost < best.cost) best = { dx, dy, cost };
      }
    }
    let fine = { dx: best.dx * 2, dy: best.dy * 2, cost: Infinity };
    const bx = fine.dx, by = fine.dy;
    for (let dy = by - 2; dy <= by + 2; dy++) {
      for (let dx = bx - 2; dx <= bx + 2; dx++) {
        const cost = shiftCost(ref, cur, mask, w, h, dx, dy, 2, mr, mc);
        if (cost < fine.cost) fine = { dx, dy, cost };
      }
    }
    const startCost = shiftCost(ref, cur, mask, w, h, Math.round(dx0), Math.round(dy0), 2, mr, mc);
    return { dx: fine.dx, dy: fine.dy, cost: fine.cost, startCost };
  }

  // ---------- Detector ----------

  // Watches frames, waits for the picture to settle after movement, then compares
  // against the last settled picture to find a new dart.
  class DartDetector {
    constructor(opts) {
      this.w = opts.width;
      this.h = opts.height;
      this.H = opts.homography; // processing pixels -> board mm
      this.sensitivity = opts.sensitivity ?? 28; // grey-level change counted as different
      this.motionThreshold = opts.motionThreshold ?? 20;
      this.settleFrames = opts.settleFrames ?? 4;
      // Camera model for working out which end of a dart is the tip. opts.camera gives the
      // focal length and optical centre in this detector's pixels, if known.
      const Hb2i = invert3(this.H);
      const cam = opts.camera || {};
      const cx = cam.cx ?? this.w / 2, cy = cam.cy ?? this.h / 2;
      const f = cam.f || estimateFocal(Hb2i, cx, cy) || 0.75 * this.w;
      this.vp = boardNormalVanishing(Hb2i, f, cx, cy);
      this.cam3 = cameraFromHomography(Hb2i, f, cx, cy);
      this.Hb2i = Hb2i;
      const { mask, count } = buildBoardMask(this.H, this.w, this.h, 240);
      this.mask = mask;
      this.maskCount = count;
      // Size limits for a dart, relative to how big the board looks.
      this.minDart = Math.max(12, Math.round(count * 0.0008));
      this.maxDart = Math.round(count * 0.12);
      // 4x4 blocks for movement checks: averaging blocks hides camera noise, which on a
      // phone easily changes single pixels by 20 grey levels from one frame to the next.
      this.bw = Math.floor(this.w / 4);
      this.bh = Math.floor(this.h / 4);
      this.blockMask = new Uint8Array(this.bw * this.bh);
      let bc = 0;
      for (let by = 0; by < this.bh; by++) {
        for (let bx = 0; bx < this.bw; bx++) {
          let c = 0;
          for (let y = by * 4; y < by * 4 + 4; y++) for (let x = bx * 4; x < bx * 4 + 4; x++) c += mask[y * this.w + x];
          if (c >= 8) { this.blockMask[by * this.bw + bx] = 1; bc++; }
        }
      }
      this.blockCount = bc;
      this.noise = 4; // estimated camera noise per pixel (standard deviation, grey levels)
      this.blockNoise = 1.5; // estimated noise of the change in a block's average between frames
      this.reset();
    }

    reset() {
      this.prev = null;
      this.prevBlocks = null;
      this.ref = null;
      this.moving = false;
      this.still = 0;
      this.dartsThisTurn = 0;
      this.lastDiff = null;
      this.lastAvg = null;
      this.acc = new Uint16Array(this.w * this.h);
      this.accN = 0;
    }

    // Forget the reference picture; a new one is taken once the picture is steady.
    resetReference() {
      this.ref = null;
      this.acc.fill(0);
      this.accN = 0;
    }

    blocks(gray) {
      const out = new Float32Array(this.bw * this.bh);
      const w = this.w;
      for (let by = 0; by < this.bh; by++) {
        for (let bx = 0; bx < this.bw; bx++) {
          let s = 0;
          for (let y = by * 4; y < by * 4 + 4; y++) {
            const r = y * w + bx * 4;
            s += gray[r] + gray[r + 1] + gray[r + 2] + gray[r + 3];
          }
          out[by * this.bw + bx] = s / 16;
        }
      }
      return out;
    }

    // Update the camera-noise estimate from two frames of a still picture.
    updateNoise(a, b) {
      const d = [];
      const step = Math.max(1, Math.floor(this.maskCount / 3000));
      for (let i = 0, k = 0; i < a.length; i++) {
        if (!this.mask[i]) continue;
        if (k++ % step === 0) d.push(Math.abs(a[i] - b[i]));
      }
      if (d.length < 50) return;
      d.sort((x, y) => x - y);
      // Median absolute difference of two noisy frames -> noise of one frame.
      const sigma = (d[d.length >> 1] * 1.4826) / Math.SQRT2;
      this.noiseSeen = (this.noiseSeen || 0) + 1;
      // Settle quickly at first, then follow slowly.
      const k = this.noiseSeen < 5 ? 0.5 : 0.1;
      this.noise = this.noise * (1 - k) + Math.max(0.5, sigma) * k;
    }

    // Average of the still frames collected so far.
    takeAverage() {
      const n = this.accN || 1;
      const out = new Uint8Array(this.acc.length);
      for (let i = 0; i < out.length; i++) out[i] = Math.round(this.acc[i] / n);
      this.acc.fill(0);
      this.accN = 0;
      return out;
    }

    // Which way a dart near pixel (x, y) runs on screen, from its flights towards its tip.
    // Darts stick out of the board with the back drooping about 12 degrees; perspective and
    // that droop together decide the direction.
    tipDirection(x, y) {
      const [X, Y] = applyHomography(this.H, x, y);
      const r = (12 * Math.PI) / 180;
      const [x0, y0] = this.cam3.project(X, Y, 0);
      const [x1, y1] = this.cam3.project(X, Y - 100 * Math.sin(r), 100 * Math.cos(r));
      return [x0 - x1, y0 - y1];
    }

    // How long a whole dart looks on screen near these pixels, at the most it could
    // (straight out, or drooping up to 30 degrees). Limits how far we follow it.
    dartLengthPx(pixels) {
      let mx = 0, my = 0;
      for (const i of pixels) { mx += i % this.w; my += (i / this.w) | 0; }
      mx /= pixels.length; my /= pixels.length;
      const [X, Y] = applyHomography(this.H, mx, my);
      const [x0, y0] = this.cam3.project(X, Y, 0);
      let best = 0;
      for (const a of [0, 15, 30]) {
        const r = (a * Math.PI) / 180;
        const [x1, y1] = this.cam3.project(X, Y - 150 * Math.sin(r), 150 * Math.cos(r));
        best = Math.max(best, Math.hypot(x1 - x0, y1 - y0));
      }
      return best;
    }

    // Call when the board has been cleared by hand.
    clearBoard(gray) {
      this.ref = gray || this.lastAvg || this.prev;
      this.dartsThisTurn = 0;
    }

    // Returns an event or null:
    //  {type:'dart', tipPx:{x,y}, board:[X,Y], score}
    //  {type:'cleared'} | {type:'blocked'} | {type:'moving'}
    processFrame(gray) {
      const blocks = this.blocks(gray);
      if (!this.prevBlocks) {
        this.prevBlocks = blocks;
        this.prev = gray;
        return null;
      }
      // Movement: blocks whose average brightness changed by more than camera noise could
      // explain. The noise of block averages is learned from the frames themselves.
      const diffs = new Float32Array(this.blockCount);
      for (let i = 0, k = 0; i < blocks.length; i++) if (this.blockMask[i]) diffs[k++] = Math.abs(blocks[i] - this.prevBlocks[i]);
      const blockThr = Math.max(3, 4.5 * this.blockNoise);
      let motion = 0;
      for (const d of diffs) if (d > blockThr) motion++;
      // Only learn from frames where most of the board is still (not while a hand passes).
      if (motion < this.blockCount * 0.2) {
        const sorted = diffs.slice().sort();
        const est = Math.max(0.3, sorted[sorted.length >> 1] * 1.4826);
        this.blockSeen = (this.blockSeen || 0) + 1;
        const k = this.blockSeen < 5 ? 0.5 : 0.1;
        this.blockNoise = this.blockNoise * (1 - k) + est * k;
      }
      const prev = this.prev;
      this.prevBlocks = blocks;
      this.prev = gray;
      const moveLimit = Math.max(2, Math.round(this.blockCount * 0.0015));
      if (motion > moveLimit) {
        const wasMoving = this.moving;
        this.moving = true;
        this.still = 0;
        this.acc.fill(0);
        this.accN = 0;
        return wasMoving ? null : { type: 'moving' };
      }
      // Still picture: learn the pixel noise and collect frames to average.
      this.updateNoise(gray, prev);
      for (let i = 0; i < gray.length; i++) this.acc[i] += gray[i];
      this.accN++;
      this.still++;
      if (!this.ref) {
        if (this.accN >= this.settleFrames) this.ref = this.lastAvg = this.takeAverage();
        return null;
      }
      if (!this.moving) {
        // Nothing happening: now and then soak up slow lighting changes.
        if (this.accN >= 12) {
          const avg = this.takeAverage();
          this.lastAvg = avg;
          if (countDiff(avg, this.ref, this.mask, this.threshold()) < this.minDart) this.ref = avg;
        }
        return null;
      }
      if (this.still < this.settleFrames) return null;
      this.moving = false;
      const avg = this.takeAverage();
      this.lastAvg = avg;
      return this.evaluate(avg);
    }

    // Grey-level change that counts as different between two averaged pictures.
    threshold() {
      const n = this.settleFrames;
      return Math.max(this.sensitivity, 4.5 * this.noise * Math.sqrt(2 / n));
    }

    // Undo an overall brightness change (the camera adjusting its exposure) so it isn't
    // mistaken for darts.
    matchBrightness(gray) {
      const r = [];
      const step = Math.max(1, Math.floor(this.maskCount / 3000));
      for (let i = 0, k = 0; i < gray.length; i++) {
        if (!this.mask[i] || this.ref[i] < 40) continue;
        if (k++ % step === 0) r.push((gray[i] + 1) / (this.ref[i] + 1));
      }
      if (r.length < 50) return gray;
      r.sort((a, b) => a - b);
      const ratio = r[r.length >> 1];
      if (Math.abs(ratio - 1) < 0.01) return gray;
      const out = new Uint8Array(gray.length);
      for (let i = 0; i < gray.length; i++) out[i] = Math.min(255, Math.round(gray[i] / ratio));
      return out;
    }

    evaluate(gray) {
      gray = this.matchBrightness(gray);
      const thr = this.threshold();
      const { map, count } = diffMap(gray, this.ref, this.mask, this.w, this.h, thr);
      this.lastDiff = map;
      if (count < this.minDart) {
        // Nothing real changed; soak up slow lighting changes.
        this.ref = gray;
        return null;
      }
      if (this.dartsThisTurn >= 3) {
        // After three darts the next settled change is the darts being pulled out.
        this.clearBoard(gray);
        return { type: 'cleared' };
      }
      if (count > this.maxDart) {
        // Something big is in the way (a person). Wait for it to move.
        return { type: 'blocked' };
      }
      // How each pixel changed: 0 = not, 1 = darker like a shadow, 2 = like an object.
      const faintT = Math.max(thr * 0.5, 3 * this.noise * Math.sqrt(2 / this.settleFrames));
      const ref = this.ref;
      const mask = this.mask;
      const kind = (i) => {
        if (!mask[i]) return 0;
        const g = gray[i], r = ref[i];
        if (Math.abs(g - r) <= faintT) return 0;
        // Getting darker by a shadow-like amount, or anything getting darker on a black segment
        // (darts show up lighter than black), looks like a shadow.
        return g < r && (r <= 45 || (g >= r * 0.2 && g <= r * 0.78)) ? 1 : 2;
      };
      // Find the dart itself, leaving out its shadow where we can tell them apart.
      const obj = new Uint8Array(map.length);
      for (let i = 0; i < map.length; i++) if (map[i] && kind(i) === 2) obj[i] = 1;
      let blob = largestBlob(obj, this.w, this.h);
      if (blob.length < this.minDart * 0.5) blob = largestBlob(map, this.w, this.h);
      if (blob.length < this.minDart * 0.5) {
        this.ref = gray;
        return null;
      }
      // Pixels per mm near the dart, to size the search for the faint steel point.
      const c = applyHomography(this.H, blob[0] % this.w, (blob[0] / this.w) | 0);
      const p0 = applyHomography(this.Hb2i, c[0], c[1]), p1 = applyHomography(this.Hb2i, c[0] + 10, c[1]);
      const pxPerMm = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 10;
      // Grow the dart into nearby object-like changes (to take in the thin point), then find
      // its front end and follow it to where it meets the board.
      const comp = growInto(blob, this.w, this.h, (i) => kind(i) === 2);
      const tip = findTipGeom(comp, this.w, this.h, (x, y) => this.tipDirection(x, y), kind, pxPerMm, this.dartLengthPx(comp));
      const board = applyHomography(this.H, tip.x, tip.y);
      const score = scoreAt(board[0], board[1]);
      this.ref = gray;
      this.dartsThisTurn++;
      return { type: 'dart', tipPx: { x: tip.x, y: tip.y }, board, score, blobSize: blob.length };
    }
  }

  const api = {
    RING, SEGMENTS, CAL_NUMBERS, CAL_BOARD_POINTS,
    computeHomography, applyHomography, invert3,
    scoreAt, throwLabel,
    toGray, buildBoardMask, diffMap, largestBlob, findTipGeom, estimateShift,
    estimateFocal, boardNormalVanishing, cameraFromHomography,
    DartDetector,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DartVision = api;
})(typeof window !== 'undefined' ? window : globalThis);
