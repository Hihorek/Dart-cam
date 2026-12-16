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

  // Find where a dart meets the board. A dart seen at an angle is a long shape with a
  // thin end (tip and barrel) and a wide end (flight); we take the far point of the thin end.
  // If the shape is roughly round (dart seen head-on) we use its centre.
  function findTip(blob, w) {
    const n = blob.length;
    let mx = 0, my = 0;
    for (const i of blob) {
      mx += i % w;
      my += (i / w) | 0;
    }
    mx /= n;
    my /= n;
    let sxx = 0, syy = 0, sxy = 0;
    for (const i of blob) {
      const dx = (i % w) - mx, dy = ((i / w) | 0) - my;
      sxx += dx * dx;
      syy += dy * dy;
      sxy += dx * dy;
    }
    sxx /= n;
    syy /= n;
    sxy /= n;
    const tr = sxx + syy, det = sxx * syy - sxy * sxy;
    const l1 = tr / 2 + Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    const l2 = tr / 2 - Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
    if (l2 > 0 && l1 / l2 < 3) return { x: mx + 0.5, y: my + 0.5, elongation: l1 / Math.max(l2, 1e-6) };

    // Main axis direction.
    let ax, ay;
    if (Math.abs(sxy) > 1e-9) {
      ax = l1 - syy;
      ay = sxy;
    } else if (sxx >= syy) {
      ax = 1;
      ay = 0;
    } else {
      ax = 0;
      ay = 1;
    }
    const len = Math.hypot(ax, ay);
    ax /= len;
    ay /= len;

    let tmin = Infinity, tmax = -Infinity;
    const ts = new Float32Array(n), ps = new Float32Array(n);
    blob.forEach((i, k) => {
      const dx = (i % w) - mx, dy = ((i / w) | 0) - my;
      ts[k] = dx * ax + dy * ay;
      ps[k] = -dx * ay + dy * ax;
      if (ts[k] < tmin) tmin = ts[k];
      if (ts[k] > tmax) tmax = ts[k];
    });
    const span = tmax - tmin;
    // Width of each end, measured over the outer 25% of the length.
    const endWidth = (lo, hi) => {
      let s = 0, s2 = 0, c = 0;
      for (let k = 0; k < n; k++) {
        if (ts[k] >= lo && ts[k] <= hi) {
          s += ps[k];
          s2 += ps[k] * ps[k];
          c++;
        }
      }
      if (c < 2) return 0;
      const m = s / c;
      return Math.sqrt(Math.max(0, s2 / c - m * m));
    };
    const wMin = endWidth(tmin, tmin + span * 0.25);
    const wMax = endWidth(tmax - span * 0.25, tmax);
    const tipAtMin = wMin <= wMax;

    // Average the pixels in the last 6% of the thin end to get a stable tip point.
    const edge = span * 0.06;
    let sx = 0, sy = 0, c = 0;
    for (let k = 0; k < n; k++) {
      const inEnd = tipAtMin ? ts[k] <= tmin + edge : ts[k] >= tmax - edge;
      if (inEnd) {
        sx += blob[k] % w;
        sy += (blob[k] / w) | 0;
        c++;
      }
    }
    return { x: sx / c + 0.5, y: sy / c + 0.5, elongation: l1 / Math.max(l2, 1e-6) };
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
      const { mask, count } = buildBoardMask(this.H, this.w, this.h, 240);
      this.mask = mask;
      this.maskCount = count;
      // Size limits for a dart, relative to how big the board looks.
      this.minDart = Math.max(12, Math.round(count * 0.0008));
      this.maxDart = Math.round(count * 0.12);
      this.reset();
    }

    reset() {
      this.prev = null;
      this.ref = null;
      this.moving = false;
      this.still = 0;
      this.dartsThisTurn = 0;
      this.lastDiff = null;
    }

    // Call when the board has been cleared by hand.
    clearBoard(gray) {
      this.ref = gray;
      this.dartsThisTurn = 0;
    }

    // Returns an event or null:
    //  {type:'dart', tipPx:{x,y}, board:[X,Y], score}
    //  {type:'cleared'} | {type:'blocked'} | {type:'moving'}
    processFrame(gray) {
      if (!this.ref) {
        this.ref = gray;
        this.prev = gray;
        return null;
      }
      const motion = countDiff(gray, this.prev, this.mask, this.motionThreshold);
      this.prev = gray;
      const moveLimit = Math.max(6, this.minDart * 0.4);
      if (motion > moveLimit) {
        const wasMoving = this.moving;
        this.moving = true;
        this.still = 0;
        return wasMoving ? null : { type: 'moving' };
      }
      this.still++;
      if (!this.moving || this.still < this.settleFrames) return null;
      this.moving = false;
      return this.evaluate(gray);
    }

    evaluate(gray) {
      const { map, count } = diffMap(gray, this.ref, this.mask, this.w, this.h, this.sensitivity);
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
      const blob = largestBlob(map, this.w, this.h);
      if (blob.length < this.minDart) {
        this.ref = gray;
        return null;
      }
      const tip = findTip(blob, this.w);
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
    toGray, buildBoardMask, diffMap, largestBlob, findTip, estimateShift,
    DartDetector,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DartVision = api;
})(typeof window !== 'undefined' ? window : globalThis);
