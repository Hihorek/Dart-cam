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

  // Undo a change in the light or the camera's exposure between a reference picture and a
  // new one, so that it isn't mistaken for darts. Three steps, each robust to the few pixels
  // that changed for real (darts and their shadows):
  //  1. a straight-line fit new ≈ a·ref + b (exposure and contrast),
  //  2. a bend in that line per band of grey levels (bright parts clipping, gamma changes),
  //  3. a smooth brightness field over the picture (the phone brightening one part of the
  //     picture more than another, a lamp warming up on one side).
  // Returns the new picture mapped back to the reference's brightness, or the picture itself
  // when the change is too small to matter. info describes what was found.
  function matchTone(gray, ref, mask, w, h, noise) {
    const info = { a: 1, b: 0, curve: 0, field: 0 };
    const N = gray.length;
    const step = N > 200000 ? 3 : 2;
    const hr = new Float64Array(256), hc = new Float64Array(256);
    let n = 0;
    for (let i = 0; i < N; i += step) {
      if (!mask[i]) continue;
      hr[ref[i]]++; hc[gray[i]]++; n++;
    }
    if (n < 200) return { out: gray, info };
    const quant = (hist, q) => {
      let c = 0; const t = q * n;
      for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= t) return v; }
      return 255;
    };
    // 1. Straight line, started from robust quantiles and refined by least squares on the
    // pixels that agree with it.
    const r1 = quant(hr, 0.2), r2 = quant(hr, 0.8), c1 = quant(hc, 0.2), c2 = quant(hc, 0.8);
    let a = r2 - r1 > 10 ? (c2 - c1) / (r2 - r1) : 1;
    if (!(a > 0.4 && a < 2.5)) a = 1;
    let b = (c1 + c2) / 2 - (a * (r1 + r2)) / 2;
    let tol = Math.max(12, 6 * noise);
    for (let it = 0; it < 4; it++) {
      let sx = 0, sy = 0, sxx = 0, sxy = 0, m = 0;
      for (let i = 0; i < N; i += step) {
        if (!mask[i]) continue;
        const x = ref[i], y = gray[i];
        if (y >= 253 || y <= 2 || x >= 253) continue; // clipped
        if (Math.abs(y - (a * x + b)) > tol) continue;
        sx += x; sy += y; sxx += x * x; sxy += x * y; m++;
      }
      if (m < 100) break;
      const det = m * sxx - sx * sx;
      if (det <= 0) break;
      const na = (m * sxy - sx * sy) / det;
      if (!(na > 0.4 && na < 2.5)) break;
      a = na;
      b = (sy - a * sx) / m;
      tol = Math.max(6, 4 * noise);
    }
    // 2. What's left over, per band of 16 grey levels in the reference (median, so darts
    // don't count).
    const BANDS = 16;
    const bins = Array.from({ length: BANDS }, () => []);
    for (let i = 0; i < N; i += step) {
      if (!mask[i]) continue;
      bins[ref[i] >> 4].push(gray[i] - (a * ref[i] + b));
    }
    const res = new Float64Array(BANDS);
    const have = new Uint8Array(BANDS);
    const minBin = Math.max(60, n * 0.004);
    for (let k = 0; k < BANDS; k++) {
      const v = bins[k];
      if (v.length < minBin) continue;
      v.sort((x, y) => x - y);
      res[k] = v[v.length >> 1];
      have[k] = 1;
    }
    // Expected new grey level for each reference level, kept rising.
    const F = new Float64Array(256);
    const resAt = (r) => {
      const t = (r - 7.5) / 16;
      const k0 = Math.floor(t), k1 = k0 + 1;
      const val = (k) => (k >= 0 && k < BANDS && have[k] ? res[k] : null);
      // Nearest bands with enough pixels on each side; none means no correction there.
      let lo = null, hi = null, lk = k0, hk = k1;
      while (lk >= 0 && (lo = val(lk)) === null) lk--;
      while (hk < BANDS && (hi = val(hk)) === null) hk++;
      if (lo === null && hi === null) return 0;
      if (lo === null) return hk - t > 1.5 ? hi * Math.max(0, 1 - (hk - t - 1.5) / 2) : hi;
      if (hi === null) return t - lk > 1.5 ? lo * Math.max(0, 1 - (t - lk - 1.5) / 2) : lo;
      const span = hk - lk;
      const g = (t - lk) / span;
      return lo * (1 - g) + hi * g;
    };
    let curve = 0;
    for (let r = 0; r < 256; r++) {
      F[r] = a * r + b + resAt(r);
      if (r > 0 && F[r] < F[r - 1] + 0.05) F[r] = F[r - 1] + 0.05;
    }
    const lo = quant(hr, 0.01), hi = quant(hr, 0.99);
    for (let r = lo; r <= hi; r++) curve = Math.max(curve, Math.abs(F[r] - r));
    info.a = a; info.b = b; info.curve = curve;
    // New grey level -> reference level.
    let out = gray;
    if (curve >= 1.5) {
      const inv = new Uint8Array(256);
      let r = 0;
      for (let v = 0; v < 256; v++) {
        while (r < 255 && F[r + 1] <= v) r++;
        // Between F[r] and F[r+1].
        let x;
        if (v <= F[0]) x = 0;
        else if (r >= 255) x = 255;
        else x = r + (v - F[r]) / Math.max(1e-6, F[r + 1] - F[r]);
        inv[v] = Math.max(0, Math.min(255, Math.round(x)));
      }
      out = new Uint8Array(N);
      for (let i = 0; i < N; i++) out[i] = inv[gray[i]];
    }
    // 3. Smooth brightness field: robust gain per cell of about 120 px, blended between cells.
    const nx = Math.max(2, Math.round(w / 120)), ny = Math.max(2, Math.round(h / 120));
    const cw = w / nx, ch = h / ny;
    const gains = new Float64Array(nx * ny).fill(NaN);
    const ftol = Math.max(5, 3 * noise);
    for (let cy = 0; cy < ny; cy++) {
      for (let cx = 0; cx < nx; cx++) {
        const x0 = Math.floor(cx * cw), x1 = Math.floor((cx + 1) * cw);
        const y0 = Math.floor(cy * ch), y1 = Math.floor((cy + 1) * ch);
        const rs = [];
        for (let y = y0; y < y1; y += 2) {
          for (let x = x0; x < x1; x += 2) {
            const i = y * w + x;
            if (!mask[i] || ref[i] < 50 || ref[i] > 250 || out[i] > 252) continue;
            rs.push(out[i] / ref[i]);
          }
        }
        if (rs.length < 150) continue;
        rs.sort((p, q) => p - q);
        let g = rs[rs.length >> 1];
        // Refine on the pixels that agree, so a dart in the cell doesn't pull it.
        let sxy = 0, sxx = 0;
        for (let y = y0; y < y1; y += 2) {
          for (let x = x0; x < x1; x += 2) {
            const i = y * w + x;
            if (!mask[i] || ref[i] < 50 || ref[i] > 250 || out[i] > 252) continue;
            if (Math.abs(out[i] - g * ref[i]) > ftol) continue;
            sxy += out[i] * ref[i]; sxx += ref[i] * ref[i];
          }
        }
        if (sxx > 0) g = sxy / sxx;
        gains[cy * nx + cx] = Math.max(0.8, Math.min(1.25, g));
      }
    }
    // Cells without enough board take the average of their neighbours (or no change).
    for (let pass = 0; pass < 3; pass++) {
      for (let k = 0; k < gains.length; k++) {
        if (!Number.isNaN(gains[k])) continue;
        const cx = k % nx, cy = (k / nx) | 0;
        let s = 0, c = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = cx + dx, yy = cy + dy;
          if (xx < 0 || yy < 0 || xx >= nx || yy >= ny) continue;
          const g = gains[yy * nx + xx];
          if (!Number.isNaN(g)) { s += g; c++; }
        }
        if (c) gains[k] = s / c;
      }
    }
    let field = 0;
    for (let k = 0; k < gains.length; k++) {
      if (Number.isNaN(gains[k])) gains[k] = 1;
      field = Math.max(field, Math.abs(gains[k] - 1));
    }
    info.field = field;
    // Worth it only if it moves a bright pixel by more than a grey level or two.
    if (field * 200 < 2.5) return { out, info };
    const res2 = new Uint8Array(N);
    for (let y = 0; y < h; y++) {
      let ty = (y + 0.5) / ch - 0.5;
      ty = Math.max(0, Math.min(ny - 1, ty));
      const y0 = Math.min(ny - 2, Math.floor(ty)), fy = ty - y0;
      for (let x = 0; x < w; x++) {
        let tx = (x + 0.5) / cw - 0.5;
        tx = Math.max(0, Math.min(nx - 1, tx));
        const x0 = Math.min(nx - 2, Math.floor(tx)), fx = tx - x0;
        const g00 = gains[y0 * nx + x0], g10 = gains[y0 * nx + x0 + 1];
        const g01 = gains[(y0 + 1) * nx + x0], g11 = gains[(y0 + 1) * nx + x0 + 1];
        const g = (g00 * (1 - fx) + g10 * fx) * (1 - fy) + (g01 * (1 - fx) + g11 * fx) * fy;
        const i = y * w + x;
        res2[i] = Math.max(0, Math.min(255, Math.round(out[i] / g)));
      }
    }
    return { out: res2, info };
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
    return bestBlob(map, w, h, (blob) => blob.length);
  }

  // The 8-connected blob of a binary map with the highest score(blob).
  function bestBlob(map, w, h, score) {
    const seen = new Uint8Array(map.length);
    let best = [], bestScore = -Infinity;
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
      const sc = score(blob);
      if (sc > bestScore) { bestScore = sc; best = blob; }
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
  // Tip search settings (tuned on the 3D simulator, tests/eval_tip.js):
  const FAN_DEG = 10; // also try walking up to this many degrees either side of the blob's axis
  const SOLID_RUN = 3; // object-like pixels in a row that count as the dart's point
  const GAP_MM = 8; // longest stretch of the dart that may be invisible (a white shaft on white)
  const TIP_BACK = 1; // pixels the app's blur adds to the end of the point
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
      // maxWalk is a number, or a function giving the longest a dart with its tip at a pixel
      // can look (checked as we go, since that depends on where the tip is).
      const lenAt = typeof maxWalk === 'function' ? maxWalk : null;
      const maxExt = lenAt ? 90 * pxPerMm : Math.max(3, Math.min(90 * pxPerMm, maxWalk - (tmax - tmin)));
      const backX = mx + ax * tmin, backY = my + ay * tmin;
      // A light-coloured shaft can be invisible against a light segment, so allow short gaps.
      const maxGap = Math.max(2, Math.round(GAP_MM * pxPerMm));
      // Walk forward one pixel at a time from (sx, sy) in direction (dx, dy), letting the path
      // bend slightly to stay on the dart (the fitted axis is rarely exactly on the thin point).
      const walk = (sx, sy, dx, dy) => {
        let px = sx, py = sy, off = 0, gap = 0, run = 0;
        let solid = null, any = null, solidAt = 0;
        for (let s = 1; s <= maxExt; s++) {
          let bestK = 0, bestO = 0;
          for (const o of [0, -1, 1, -2, 2]) {
            const lo = off + o * 0.5;
            const x = Math.round(px + dx - dy * lo), y = Math.round(py + dy + dx * lo);
            if (x < 0 || x >= w || y < 0 || y >= h) continue;
            const k = +faint(y * w + x);
            if (k > bestK) { bestK = k; bestO = lo; }
          }
          if (!bestK) {
            // Lost it: the thin point may sit a little to one side of where the wide barrel
            // (and its shadow) led us. Look a bit further sideways, for object-like pixels only.
            for (const o of [-3, 3, -4, 4, -5, 5, -6, 6]) {
              const lo = off + o * 0.5;
              const x = Math.round(px + dx - dy * lo), y = Math.round(py + dy + dx * lo);
              if (x < 0 || x >= w || y < 0 || y >= h) continue;
              if (+faint(y * w + x) === 2) { bestK = 2; bestO = lo; break; }
            }
          }
          px += dx; py += dy;
          if (lenAt && Math.hypot(px - backX, py - backY) > lenAt(px, py)) break;
          if (bestK) {
            off = bestO;
            gap = 0;
            const pos = [px - dy * off, py + dx * off];
            any = pos;
            // The steel point shows as an unbroken line of object-like pixels; the edge of a
            // shadow beyond the tip only has scattered ones. So only a run counts.
            // A slightly-darker pixel right next to a shadow is the shadow's soft edge.
            let solidHere = bestK === 2;
            if (solidHere && faint.weak) {
              const cx = Math.round(px - dy * bestO), cy = Math.round(py + dx * bestO);
              const ci = cy * w + cx;
              if (faint.weak(ci)) {
                for (const o of [-2, -1, 1, 2]) {
                  const x = Math.round(cx - dy * o), y = Math.round(cy + dx * o);
                  if (x >= 0 && x < w && y >= 0 && y < h && +faint(y * w + x) === 1) { solidHere = false; break; }
                }
              }
            }
            run = solidHere ? run + 1 : 0;
            if (run >= SOLID_RUN) { solid = pos; solidAt = s; }
          } else {
            run = 0;
            if (++gap > maxGap) break;
          }
        }
        return { solid, any, solidAt };
      };
      // The blob's axis can be off by several degrees (the flights pull it), so also try
      // directions around it and keep the one that follows the dart furthest.
      let best = null, bestScore = -Infinity;
      for (let deg = 0; deg <= FAN_DEG; deg += 2) {
        for (const sg of deg ? [1, -1] : [1]) {
          const a = (sg * deg * Math.PI) / 180;
          const dx = ax * Math.cos(a) - ay * Math.sin(a), dy = ax * Math.sin(a) + ay * Math.cos(a);
          const r = walk(tx, ty, dx, dy);
          const score = r.solidAt - 0.25 * deg;
          if (score > bestScore) { bestScore = score; best = r; best.dir = [dx, dy]; }
        }
      }
      const { solid, any } = best;
      // The app's 3x3 blur spreads the point's end by about a pixel; step back by that much.
      if (solid) { tx = solid[0] - best.dir[0] * TIP_BACK; ty = solid[1] - best.dir[1] * TIP_BACK; }
      else if (any && Math.hypot(any[0] - tx, any[1] - ty) <= 6 * pxPerMm) { tx = any[0]; ty = any[1]; }
    }
    return { x: tx + 0.5, y: ty + 0.5, elongation, axis: [ax, ay], expected: [vx, vy] };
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
      this.stale = 0;
      this.runBlocks = null;
      this.movingFor = 0;
      this.lateCheck = false;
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

    // Brightness change between two frames for every 4x4 block: the median change over
    // areas of 8x8 blocks, blended smoothly between areas. A dart or a hand covers too
    // little of an area to upset the median.
    blockGains(cur, prev, fresh) {
      const bw = this.bw, bh = this.bh, bm = this.blockMask;
      const C = 8;
      const nx = Math.max(1, Math.ceil(bw / C)), ny = Math.max(1, Math.ceil(bh / C));
      const lists = Array.from({ length: nx * ny }, () => []);
      const all = [];
      for (let by = 0; by < bh; by++) {
        for (let bx = 0; bx < bw; bx++) {
          const i = by * bw + bx;
          if (!bm[i] || prev[i] < 30 || cur[i] < 5) continue;
          const r = cur[i] / prev[i];
          lists[((by / C) | 0) * nx + ((bx / C) | 0)].push(r);
          if (((bx + by) & 3) === 0) all.push(r);
        }
      }
      const med = (v) => { v.sort((p, q) => p - q); return v[v.length >> 1]; };
      const global = all.length >= 20 ? med(all) : 1;
      const g = new Float64Array(nx * ny).fill(NaN);
      for (let k = 0; k < g.length; k++) {
        const v = lists[k];
        if (v.length >= 16) g[k] = Math.max(global * 0.85, Math.min(global * 1.15, med(v)));
      }
      // Areas with too little board borrow from their neighbours.
      for (let pass = 0; pass < 4; pass++) {
        let missing = 0;
        for (let k = 0; k < g.length; k++) {
          if (!Number.isNaN(g[k])) continue;
          const cx = k % nx, cy = (k / nx) | 0;
          let s = 0, c = 0;
          if (cx > 0 && !Number.isNaN(g[k - 1])) { s += g[k - 1]; c++; }
          if (cx < nx - 1 && !Number.isNaN(g[k + 1])) { s += g[k + 1]; c++; }
          if (cy > 0 && !Number.isNaN(g[k - nx])) { s += g[k - nx]; c++; }
          if (cy < ny - 1 && !Number.isNaN(g[k + nx])) { s += g[k + nx]; c++; }
          if (c) g[k] = s / c; else missing++;
        }
        if (!missing) break;
      }
      for (let k = 0; k < g.length; k++) if (Number.isNaN(g[k])) g[k] = global;
      if (!fresh) this.lastFrameGain = global;
      const out = fresh ? new Float32Array(bw * bh) : this.gainBuf || (this.gainBuf = new Float32Array(bw * bh));
      // Blend between area centres, carrying the slope on past the outermost ones.
      const coord = (b, n) => {
        if (n === 1) return [0, 0, 0];
        const t = (b + 0.5) / C - 0.5;
        const i0 = Math.max(0, Math.min(n - 2, Math.floor(t)));
        return [i0, i0 + 1, Math.max(-1, Math.min(2, t - i0))];
      };
      for (let by = 0; by < bh; by++) {
        const [y0, y1, fy] = coord(by, ny);
        for (let bx = 0; bx < bw; bx++) {
          const [x0, x1, fx] = coord(bx, nx);
          const v = (g[y0 * nx + x0] * (1 - fx) + g[y0 * nx + x1] * fx) * (1 - fy) +
            (g[y1 * nx + x0] * (1 - fx) + g[y1 * nx + x1] * fx) * fy;
          out[by * bw + bx] = Math.max(global * 0.8, Math.min(global * 1.2, v));
        }
      }
      return out;
    }

    // Update the camera-noise estimate from two frames of a still picture.
    // gainB: brightness change per 4x4 block between the frames (see blockGains), or none.
    updateNoise(a, b, gainB) {
      const d = [];
      const step = Math.max(1, Math.floor(this.maskCount / 3000));
      const w = this.w, bw = this.bw, bh = this.bh;
      for (let i = 0, k = 0; i < a.length; i++) {
        if (!this.mask[i]) continue;
        if (k++ % step !== 0) continue;
        let g = 1;
        if (gainB) {
          const bx = Math.min(bw - 1, (i % w) >> 2), by = Math.min(bh - 1, ((i / w) | 0) >> 2);
          g = gainB[by * bw + bx];
        }
        d.push(Math.abs(a[i] - g * b[i]));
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
    // Longest a dart (about 160 mm, leaning back by up to 30 degrees) can look on screen with
    // its tip at pixel (x, y), plus a margin.
    dartLengthAt(x, y) {
      const [X, Y] = applyHomography(this.H, x, y);
      const [x0, y0] = this.cam3.project(X, Y, 0);
      let best = 0;
      for (const a of [0, 15, 30]) {
        const r = (a * Math.PI) / 180;
        const [x1, y1] = this.cam3.project(X, Y - 165 * Math.sin(r), 165 * Math.cos(r));
        best = Math.max(best, Math.hypot(x1 - x0, y1 - y0));
      }
      return best * 1.08 + 3;
    }

    // Call when the board has been cleared by hand.
    clearBoard(gray) {
      this.ref = gray || this.lastAvg || this.prev;
      this.dartsThisTurn = 0;
    }

    // Blocks that changed between two block pictures, after taking out any change in
    // brightness (per area, see blockGains). Counts only changed blocks next to another
    // changed block: a dart or a hand changes a patch of blocks, camera noise changes single
    // blocks here and there. Spots that keep flickering on their own are left out.
    blockMotion(cur, prev, gains, changed) {
      const bw = this.bw, bh = this.bh, bm = this.blockMask, chronic = this.chronic;
      changed.fill(0);
      const diffs = new Float32Array(this.blockCount);
      const blockThr = Math.max(3, 4.5 * this.blockNoise);
      for (let i = 0, k = 0; i < cur.length; i++) {
        if (!bm[i]) continue;
        const pv = gains[i] * prev[i];
        const d = Math.abs(cur[i] - pv);
        diffs[k++] = d;
        // Darts change a block by far more than 5% of its brightness; flicker left over
        // after the correction doesn't.
        if (d > blockThr && d > 0.05 * pv) changed[i] = 1;
      }
      let motion = 0, lone = 0;
      for (let by = 0; by < bh; by++) {
        for (let bx = 0; bx < bw; bx++) {
          const i = by * bw + bx;
          if (!changed[i] || chronic[i] > 0.35) continue;
          let nb = 0;
          for (let dy = -1; dy <= 1 && !nb; dy++) {
            const yy = by + dy;
            if (yy < 0 || yy >= bh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const xx = bx + dx;
              if ((dx || dy) && xx >= 0 && xx < bw && changed[yy * bw + xx]) { nb = 1; break; }
            }
          }
          if (nb) motion++; else lone++;
        }
      }
      return { motion, lone, diffs };
    }

    // Returns an event or null:
    //  {type:'dart', tipPx:{x,y}, board:[X,Y], score}
    //  {type:'cleared'} | {type:'blocked'} | {type:'moving'} | {type:'rebased'}
    processFrame(gray) {
      const blocks = this.blocks(gray);
      if (!this.prevBlocks) {
        this.prevBlocks = blocks;
        this.prev = gray;
        this.chronic = new Float32Array(this.bw * this.bh);
        this.changedBlocks = new Uint8Array(this.bw * this.bh);
        this.driftChanged = new Uint8Array(this.bw * this.bh);
        return null;
      }
      // 1. Movement since the last frame. Brightness changes (mains-light flicker, light
      // bands rolling down the picture, the camera adjusting its exposure) are measured per
      // area and taken out first; otherwise a flickering light makes the whole board look
      // like it is moving all the time.
      const gainB = this.blockGains(blocks, this.prevBlocks);
      const m = this.blockMotion(blocks, this.prevBlocks, gainB, this.changedBlocks);
      let motion = m.motion;
      const quiet = motion < this.blockCount * 0.02;
      // Learn the noise of block averages, only from frames where most of the board is still.
      if (motion < this.blockCount * 0.2) {
        const sorted = m.diffs.slice().sort();
        const est = Math.max(0.3, sorted[sorted.length >> 1] * 1.4826);
        this.blockSeen = (this.blockSeen || 0) + 1;
        const k = this.blockSeen < 5 ? 0.5 : 0.1;
        this.blockNoise = this.blockNoise * (1 - k) + est * k;
      }
      // Remember spots that keep changing on their own (a screen, a flickering reflection).
      if (quiet) {
        const ch = this.changedBlocks, cr = this.chronic;
        for (let i = 0; i < cr.length; i++) cr[i] = cr[i] * 0.92 + (ch[i] ? 0.08 : 0);
      }
      const prev = this.prev;
      this.prevBlocks = blocks;
      this.prev = gray;
      // 2. Movement since this still spell began: catches changes too slow or too small to
      // see from one frame to the next, so an average never mixes before and after a dart.
      if (this.runBlocks) {
        const g2 = this.blockGains(blocks, this.runBlocks, true);
        motion = Math.max(motion, this.blockMotion(blocks, this.runBlocks, g2, this.driftChanged).motion);
      }
      let limit = Math.max(2, Math.round(this.blockCount * 0.0015));
      // Safety valve: if the picture hasn't settled for 3 seconds and every frame shows only
      // a little movement (no person-sized changes), treat that much as normal for now.
      this.recent = this.recent || [];
      this.recent.push(motion);
      if (this.recent.length > 30) this.recent.shift();
      if (this.moving && this.movingFor >= 30 && this.recent.length >= 30) {
        const sorted = this.recent.slice().sort((x, y) => x - y);
        const typical = sorted[Math.floor(sorted.length * 0.6)];
        if (typical < this.blockCount * 0.02) limit = Math.max(limit, Math.round(typical * 1.5));
      }
      this.lastLimit = limit;
      this.lastLone = m.lone;
      this.lastMotion = motion;
      if (motion > limit) {
        const wasMoving = this.moving;
        this.moving = true;
        this.movingFor = (this.movingFor || 0) + 1;
        this.still = 0;
        this.runBlocks = null;
        this.acc.fill(0);
        this.accN = 0;
        return wasMoving ? null : { type: 'moving' };
      }
      // Still picture: learn the pixel noise and collect frames to average.
      if (!this.runBlocks) this.runBlocks = blocks;
      this.updateNoise(gray, prev, gainB);
      for (let i = 0; i < gray.length; i++) this.acc[i] += gray[i];
      this.accN++;
      this.still++;
      if (!this.ref) {
        if (this.accN >= this.settleFrames) {
          this.ref = this.lastAvg = this.takeAverage();
          this.moving = false;
          this.movingFor = 0;
          this.runBlocks = null;
        }
        return null;
      }
      if (!this.moving) {
        // Nothing moving. Every second or so compare with the reference anyway: soak up slow
        // lighting changes, and catch anything that changed without us seeing it move.
        if (this.accN >= 10) {
          const avg = this.takeAverage();
          this.lastAvg = avg;
          this.runBlocks = null;
          const n = countDiff(this.matchBrightness(avg), this.ref, this.mask, this.threshold());
          if (n < this.minDart) {
            // The reference follows the camera's current brightness.
            this.ref = avg;
            return null;
          }
          // Something is different: look again with a fresh average.
          this.moving = true;
          this.movingFor = 0;
          this.still = 0;
          this.lateCheck = true;
        }
        return null;
      }
      if (this.still < this.settleFrames) return null;
      this.moving = false;
      this.movingFor = 0;
      this.runBlocks = null;
      const late = this.lateCheck;
      this.lateCheck = false;
      const avg = this.takeAverage();
      this.lastAvg = avg;
      const ev = this.evaluate(avg);
      if (ev && ev.type === 'blocked') {
        // Very different with nothing moving, three looks in a row (about four seconds):
        // not a person (people move), so the light or the camera changed. Start again from
        // what we see now.
        this.stale = late ? (this.stale || 0) + 1 : 0;
        if (this.stale >= 3) {
          this.ref = avg;
          this.stale = 0;
          return { type: 'rebased' };
        }
      } else this.stale = 0;
      return ev;
    }

    // Grey-level change that counts as different between two averaged pictures.
    threshold() {
      const n = this.settleFrames;
      return Math.max(this.sensitivity, 4.5 * this.noise * Math.sqrt(2 / n));
    }

    // Map a new picture back to the reference picture's brightness (see matchTone).
    matchBrightness(gray) {
      if (!this.ref) return gray;
      const { out, info } = matchTone(gray, this.ref, this.mask, this.w, this.h, this.noise);
      this.lastTone = info;
      return out;
    }

    // raw: a settled (averaged) picture. It is compared after undoing any change in the
    // light; whenever it becomes the new reference, it is kept as the camera sees it now.
    evaluate(raw) {
      const gray = this.matchBrightness(raw);
      const thr = this.threshold();
      const { map, count } = diffMap(gray, this.ref, this.mask, this.w, this.h, thr);
      this.lastDiff = map;
      if (count < this.minDart) {
        // Nothing real changed; soak up slow lighting changes.
        this.ref = raw;
        return null;
      }
      if (this.dartsThisTurn >= 3) {
        // After three darts the next settled change is the darts being pulled out.
        this.clearBoard(raw);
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
      // Object-like only because it got a little darker (could be the soft edge of a shadow).
      kind.weak = (i) => gray[i] < ref[i] && gray[i] >= ref[i] * 0.2;
      // Find the dart itself, leaving out its shadow where we can tell them apart. Shadows
      // only ever make the board darker, and not by much in a well-lit room, so among the
      // object-like patches pick the one with the most pixels that got lighter (flights,
      // shafts, a steel point on a dark segment) or very much darker (a black barrel on a
      // light segment). A soft shadow can pass for an object, but has none of those.
      const obj = new Uint8Array(map.length);
      for (let i = 0; i < map.length; i++) if (map[i] && kind(i) === 2) obj[i] = 1;
      const strong = (i) => gray[i] > ref[i] + faintT || gray[i] < ref[i] * 0.2;
      let blob = bestBlob(obj, this.w, this.h, (b) => { let c = 0; for (const i of b) if (strong(i)) c++; return c + 0.25 * b.length; });
      if (blob.length < this.minDart * 0.5) blob = largestBlob(map, this.w, this.h);
      if (blob.length < this.minDart * 0.5) {
        this.ref = raw;
        return null;
      }
      // Pixels per mm near the dart, to size the search for the faint steel point.
      const c = applyHomography(this.H, blob[0] % this.w, (blob[0] / this.w) | 0);
      const p0 = applyHomography(this.Hb2i, c[0], c[1]), p1 = applyHomography(this.Hb2i, c[0] + 10, c[1]);
      const pxPerMm = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / 10;
      // Grow the dart into nearby object-like changes (to take in the thin point), then find
      // its front end and follow it to where it meets the board.
      const comp = growInto(blob, this.w, this.h, (i) => kind(i) === 2);
      const tip = findTipGeom(comp, this.w, this.h, (x, y) => this.tipDirection(x, y), kind, pxPerMm, (x, y) => this.dartLengthAt(x, y));
      const board = applyHomography(this.H, tip.x, tip.y);
      const score = scoreAt(board[0], board[1]);
      this.ref = raw;
      this.dartsThisTurn++;
      return { type: 'dart', tipPx: { x: tip.x, y: tip.y }, board, score, blobSize: blob.length, axis: tip.axis, expected: tip.expected };
    }
  }

  const api = {
    RING, SEGMENTS, CAL_NUMBERS, CAL_BOARD_POINTS,
    computeHomography, applyHomography, invert3,
    scoreAt, throwLabel,
    toGray, buildBoardMask, diffMap, matchTone, largestBlob, findTipGeom, estimateShift,
    estimateFocal, boardNormalVanishing, cameraFromHomography,
    DartDetector,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DartVision = api;
})(typeof window !== 'undefined' ? window : globalThis);
