// Dart Cam: camera, board setup, detection loop and a simple X01 scoreboard.
(function () {
  'use strict';
  const V = window.DartVision;
  const $ = (id) => document.getElementById(id);

  const video = $('video');
  const overlay = $('overlay');
  const octx = overlay.getContext('2d');
  const debugCanvas = $('debug');
  const proc = document.createElement('canvas');
  const pctx = proc.getContext('2d', { willReadFrequently: true });
  const PROC_WIDTH = 480;
  // Shown in Settings and saved with test clips, to tell which version a phone is running.
  const APP_VERSION = 11;

  let stream = null;
  let loopTimer = null;
  let detector = null;
  let calibrating = null; // setup in progress: frozen snapshot and the dots placed so far
  // Saved setup: 4 points as fractions of the picture, plus the snapshot they were placed on.
  let cal = loadJSON('dartcam.cal');
  if (Array.isArray(cal)) cal = { points: cal, ref: null }; // setup saved by the first version
  let wakeLock = null;

  // ---------- Storage ----------
  function loadJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function saveJSON(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode */ }
  }

  // ---------- Status ----------
  function setStatus(text, kind) {
    const s = $('status');
    s.textContent = text;
    s.className = kind || '';
  }
  function setMessage(text) { $('message').textContent = text || ''; }

  // Grey-level change counted as different, from the 1-10 sensitivity slider.
  const SENS_THRESHOLDS = [55, 50, 45, 40, 34, 28, 24, 20, 16, 12];
  function sensThreshold() {
    const v = Math.max(1, Math.min(10, Math.round(+$('sens').value || 6)));
    return SENS_THRESHOLDS[v - 1];
  }

  // ---------- Camera ----------
  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMessage('This browser cannot use the camera here. Open the app from its https:// address in Safari.');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
    } catch (e) {
      setMessage('Camera permission was refused. Allow camera access for this site in Settings > Safari > Camera.');
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise((r) => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
    proc.width = PROC_WIDTH;
    proc.height = Math.round((PROC_WIDTH * video.videoHeight) / video.videoWidth);
    $('startBtn').textContent = 'Camera on';
    $('startBtn').classList.remove('primary');
    requestWakeLock();
    resizeOverlay();
    buildDetector();
    if (!cal) startCalibration();
    if (!loopTimer) loopTimer = setInterval(tick, 100);
  }

  async function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    } catch (e) { /* not supported; user can turn off auto-lock */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && stream) requestWakeLock();
  });

  // ---------- Board setup ----------
  // Setup works on a frozen snapshot, so bumping the phone while tapping doesn't matter.
  // The snapshot is kept so that later small camera movements can be detected and undone.
  const LOUPE_R = 56; // zoom bubble radius in CSS pixels
  const LOUPE_ZOOM = 4;
  let calRefGray = cal && cal.ref ? decodeGray(cal.ref) : null;
  let calRefMask = null;
  let offset = { dx: 0, dy: 0 }; // how far the picture has slid since setup, in processing pixels
  let pendingAlign = !!calRefGray;

  function encodeGray(g) {
    let s = '';
    for (let i = 0; i < g.length; i += 0x8000) s += String.fromCharCode.apply(null, g.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function decodeGray(b64) {
    try {
      const s = atob(b64);
      const g = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) g[i] = s.charCodeAt(i);
      return g;
    } catch (e) { return null; }
  }

  // Setup points (fractions of the picture), moved by any detected camera shift.
  function currentPoints() {
    if (!cal) return null;
    return cal.points.map(([x, y]) => [x + offset.dx / proc.width, y + offset.dy / proc.height]);
  }

  function grabFrame() {
    pctx.drawImage(video, 0, 0, proc.width, proc.height);
    return V.toGray(pctx.getImageData(0, 0, proc.width, proc.height).data, proc.width, proc.height);
  }

  function startCalibration() {
    if (!stream) { setMessage('Start the camera first.'); return; }
    const snap = document.createElement('canvas');
    snap.width = video.videoWidth;
    snap.height = video.videoHeight;
    snap.getContext('2d').drawImage(video, 0, 0);
    const pts = currentPoints();
    calibrating = { snap, gray: grabFrame(), points: pts ? pts.map((p) => p.slice()) : [], drag: null };
    detector = null;
    $('calBtn').textContent = 'Cancel setup';
    setStatus('Setting up the board', 'warn');
    showCalPrompt();
    draw();
  }

  function cancelCalibration() {
    calibrating = null;
    $('calBtn').textContent = 'Set up board';
    showCalPrompt();
    buildDetector();
    render();
  }

  function finishCalibration() {
    const c = calibrating;
    if (!c || c.points.length < 4) return;
    cal = { points: c.points.map(([x, y]) => [clamp01(x), clamp01(y)]), ref: encodeGray(c.gray), w: proc.width, h: proc.height };
    saveJSON('dartcam.cal', cal);
    calRefGray = c.gray;
    calRefMask = null;
    offset = { dx: 0, dy: 0 };
    calibrating = null;
    $('calBtn').textContent = 'Set up board';
    showCalPrompt();
    buildDetector();
    pendingAlign = true; // the phone may have shifted while you were tapping
    // Seen from straight in front, a dart points almost at the camera and hides its own tip.
    const view = detector && detector.viewAngle();
    if (view && view.deg < 15) {
      setMessage(`Board set. The phone is almost straight in front of the board (${Math.round(view.deg)}° off), where darts hide their own points. ` +
        'For the best scoring, put it lower so it looks up at the board (around 30°, e.g. about 60 cm below the bull and 1 m out), or off to one side.');
    } else setMessage('Board set. If the phone moved while you tapped, it will be lined up again in a moment.');
    render();
  }

  function showCalPrompt() {
    const p = $('prompt');
    if (!calibrating) { p.style.display = 'none'; return; }
    const n = calibrating.points.length;
    p.style.display = 'block';
    $('promptText').textContent = n < 4
      ? `Touch near the outer edge of the double ring in the middle of ${V.CAL_NUMBERS[n]} and slide your finger until the cross in the zoom bubble sits on it. (${n + 1} of 4)`
      : 'Drag any dot until the green lines sit on the wires, then press Done. The picture is frozen, so it is fine if the phone moves.';
    $('doneBtn').disabled = n < 4;
  }

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  function eventPos(ev) {
    const r = overlay.getBoundingClientRect();
    return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height, w: r.width, h: r.height };
  }

  overlay.addEventListener('pointerdown', (ev) => {
    const c = calibrating;
    if (!c) return;
    ev.preventDefault();
    const p = eventPos(ev);
    // Grab the nearest existing dot if the finger is close to it.
    let idx = -1, bestD = 40;
    c.points.forEach(([x, y], i) => {
      const d = Math.hypot((x - p.x) * p.w, (y - p.y) * p.h);
      if (d < bestD) { bestD = d; idx = i; }
    });
    if (idx < 0) {
      if (c.points.length >= 4) return;
      c.points.push([p.x, p.y]);
      idx = c.points.length - 1;
    }
    // Move the dot relative to the finger, so the finger never has to cover it exactly.
    c.drag = { idx, fx: p.x, fy: p.y, px: c.points[idx][0], py: c.points[idx][1] };
    overlay.setPointerCapture(ev.pointerId);
    showCalPrompt();
    draw();
  });
  overlay.addEventListener('pointermove', (ev) => {
    const c = calibrating;
    if (!c || !c.drag) return;
    ev.preventDefault();
    const p = eventPos(ev);
    const d = c.drag;
    c.points[d.idx] = [clamp01(d.px + p.x - d.fx), clamp01(d.py + p.y - d.fy)];
    draw();
  });
  const endDrag = () => {
    if (!calibrating || !calibrating.drag) return;
    calibrating.drag = null;
    showCalPrompt();
    draw();
  };
  overlay.addEventListener('pointerup', endDrag);
  overlay.addEventListener('pointercancel', endDrag);

  // The detector works on a close-up of the board cut from the full-resolution video, so a
  // dart covers several times more pixels than in a scaled-down whole frame.
  const roiCanvas = document.createElement('canvas');
  const rctx = roiCanvas.getContext('2d', { willReadFrequently: true });
  const ROI_MAX = 720;
  let roi = null; // {x, y, w, h} in video pixels, and scale to detector pixels

  function computeRoi(pts) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const Hb = V.computeHomography(V.CAL_BOARD_POINTS, pts.map(([x, y]) => [x * vw, y * vh]));
    if (!Hb) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let k = 0; k < 48; k++) {
      // 250 mm covers the number ring plus flights sticking out past the edge.
      const a = (k / 48) * Math.PI * 2;
      const [x, y] = V.applyHomography(Hb, 250 * Math.cos(a), 250 * Math.sin(a));
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(vw, Math.ceil(x1)); y1 = Math.min(vh, Math.ceil(y1));
    if (x1 - x0 < 40 || y1 - y0 < 40) return null;
    const scale = Math.min(1, ROI_MAX / Math.max(x1 - x0, y1 - y0));
    // Focal length from the board's shape, for working out which way darts point on screen.
    let f = V.estimateFocal(Hb, vw / 2, vh / 2);
    if (!f || f < 0.4 * vw || f > 3 * vw) f = 0.75 * vw;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, scale, f };
  }

  function grabRoi() {
    rctx.drawImage(video, roi.x, roi.y, roi.w, roi.h, 0, 0, roiCanvas.width, roiCanvas.height);
    return V.toGray(rctx.getImageData(0, 0, roiCanvas.width, roiCanvas.height).data, roiCanvas.width, roiCanvas.height);
  }

  function buildDetector() {
    if (!cal || !proc.width || !video.videoWidth) return;
    const pts = currentPoints();
    roi = computeRoi(pts);
    if (!roi) { setMessage('Those points did not work. Please set up the board again.'); return; }
    roiCanvas.width = Math.round(roi.w * roi.scale);
    roiCanvas.height = Math.round(roi.h * roi.scale);
    debugCanvas.width = roiCanvas.width;
    debugCanvas.height = roiCanvas.height;
    const vw = video.videoWidth, vh = video.videoHeight;
    const toRoi = ([x, y]) => [(x * vw - roi.x) * roi.scale, (y * vh - roi.y) * roi.scale];
    const H = V.computeHomography(pts.map(toRoi), V.CAL_BOARD_POINTS);
    if (!H) { setMessage('Those points did not work. Please set up the board again.'); return; }
    detector = new V.DartDetector({
      width: roiCanvas.width,
      height: roiCanvas.height,
      homography: H,
      sensitivity: sensThreshold(),
      camera: { f: roi.f * roi.scale, cx: (vw / 2 - roi.x) * roi.scale, cy: (vh / 2 - roi.y) * roi.scale },
    });
    syncDetector();
    setStatus('Watching the board', 'ok');
  }

  // Detector pixel -> fraction of the whole picture.
  function roiToNorm(x, y) {
    return [(x / roi.scale + roi.x) / video.videoWidth, (y / roi.scale + roi.y) / video.videoHeight];
  }

  // Check whether the camera has slid since setup and, if so, move the board outline with it.
  // Works on the scaled-down whole frame, since the board may have slid out of the close-up.
  function realign() {
    const gray = grabFrame();
    if (!calRefGray || !cal || cal.w !== proc.width || cal.h !== proc.height || calRefGray.length !== gray.length) return false;
    if (!calRefMask) {
      const pts = cal.points.map(([x, y]) => [x * proc.width, y * proc.height]);
      const H = V.computeHomography(pts, V.CAL_BOARD_POINTS);
      if (!H) return false;
      calRefMask = V.buildBoardMask(H, proc.width, proc.height, 200).mask;
    }
    const r = V.estimateShift(calRefGray, gray, calRefMask, proc.width, proc.height, 40, offset.dx, offset.dy);
    const moved = r.dx !== offset.dx || r.dy !== offset.dy;
    if (!moved || r.cost > 18 || r.cost > r.startCost * 0.6) return false;
    offset = { dx: r.dx, dy: r.dy };
    buildDetector();
    // The new detector takes a fresh reference picture once the view is steady.
    setMessage('The camera moved a little, so I lined the board up again.');
    draw();
    return true;
  }

  // ---------- Detection loop ----------
  let lastCheck = ''; // what the last look at the board found, for the debug line
  const eventLog = (window.dartcamLog = []);
  // Every look the detector took at the board (how much changed, what it decided), for the
  // debug line and for test clips, which then also cover the minutes before recording.
  const lookLog = [];
  let lastLook = null;
  function tick() {
    if (calibrating) return;
    if (!detector || video.readyState < 2) return;
    const gray = grabRoi();
    const ev = detector.processFrame(gray);
    const look = detector.lastLook;
    let newLook = null;
    if (look && look !== lastLook) {
      lastLook = newLook = look;
      lookLog.push({ t: Math.round(performance.now()), ...look });
      if (lookLog.length > 400) lookLog.shift();
      const size = look.lowBar !== undefined ? `${look.count}, closer look ${look.lowBar}` : look.count;
      lastCheck = `${look.result} (change ${size} px, dart needs ${look.need})`;
    }
    if (ev) {
      // Recent events, for troubleshooting from the browser console (window.dartcamLog).
      eventLog.push({ t: Math.round(performance.now()), type: ev.type, label: ev.score && ev.score.label, tip: ev.tipPx && [+ev.tipPx.x.toFixed(1), +ev.tipPx.y.toFixed(1)], size: [detector.w, detector.h], motion: detector.lastMotion, limit: detector.lastLimit });
      if (eventLog.length > 200) eventLog.shift();
    }
    if (rec) logClip(ev, newLook);
    if ($('debugChk').checked) {
      drawDebug(gray);
      const d = detector;
      $('diag').textContent = `${d.moving ? 'Movement' : 'Still'} · moving patches ${d.lastMotion ?? 0} (counts from ${(d.lastLimit ?? 0) + 1}) · ` +
        `camera noise ${d.noise.toFixed(1)} · light ×${(d.lastFrameGain ?? 1).toFixed(2)} · ` +
        `shake ${!d.stab || !d.stab.patches ? 'off' : d.stab.ok ? `${d.stab.offset().toFixed(1)} px (jolt ${d.stab.jump.toFixed(1)})` : 'lost'} · ` +
        `last check: ${lastCheck || 'none yet'} · close-up ${roiCanvas.width}×${roiCanvas.height} · view ${Math.round(d.viewAngle().deg)}° · v${APP_VERSION}`;
    }
    if (pendingAlign && !detector.moving && detector.still >= detector.settleFrames) {
      pendingAlign = false;
      realign();
      return;
    }
    if (!ev) return;
    if (ev.type === 'moving') setStatus('Movement…', 'warn');
    else setStatus('Watching the board', 'ok');
    if (ev.type === 'dart') {
      if (ev.newTurn && game && !game.winner && turnInfo().locked) {
        // The darts were pulled without the app seeing it, and this dart landed on an empty
        // board: it starts the next turn.
        nextTurn();
      }
      if (game && (game.winner || turnInfo().locked)) {
        setMessage(`Saw another dart (${ev.score.label}) after this turn was full. If a score above is wrong, tap it to fix it.`);
      } else addDart(ev.score, roiToNorm(ev.tipPx.x, ev.tipPx.y));
    } else if (ev.type === 'cleared') {
      realign();
      const n = game ? game.darts.length : 3, short = game && !game.winner && !turnInfo().locked && n < 3;
      const who = game ? game.players[game.current].name : '';
      nextTurn();
      // Darts pulled before three were scored: one was probably missed.
      if (short) setMessage(`${who}'s turn ended with ${n} dart${n === 1 ? '' : 's'} scored. If one was missed, tap Undo and add it.`);
    } else if (ev.type === 'blocked') {
      // A big change is either someone standing in front or the phone being bumped.
      if (!realign()) setStatus('Something is in front of the board', 'warn');
    } else if (ev.type === 'rebased') {
      // The picture stayed very different for a few seconds with nothing moving.
      if (!realign()) setMessage('The light or the camera changed a lot, so I took a fresh look at the board.');
    }
  }

  // Debug view: the close-up the detector works on, dimmed. Red: what changed at the last
  // look at the board. Yellow: patches moving right now.
  function drawDebug(gray) {
    const d = detector;
    const w = debugCanvas.width, h = debugCanvas.height;
    if (!d || !gray || gray.length !== w * h) return;
    const ctx = debugCanvas.getContext('2d');
    const img = ctx.createImageData(w, h);
    const px = img.data;
    const map = d.lastDiff, ch = d.changedBlocks, bw = d.bw;
    for (let i = 0; i < gray.length; i++) {
      const v = d.mask[i] ? gray[i] * 0.55 : gray[i] * 0.25;
      let r = v, g = v, b = v;
      if (map && map[i]) { r = 255; g = 60; b = 60; }
      if (ch) {
        const x = i % w, y = (i / w) | 0;
        const bx = x >> 2, by = y >> 2;
        if (bx < bw && by < d.bh && ch[by * bw + bx]) { r = 255; g = 215; b = 0; }
      }
      px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---------- Test clip (for tracking down detection problems) ----------
  // Records the camera for a few seconds together with what the detector made of every
  // frame, and offers both files to share.
  const CLIP_SECONDS = 15;
  let rec = null;
  let clipFiles = null;

  function pickMime() {
    const types = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    for (const t of types) if (MediaRecorder.isTypeSupported(t)) return t;
    return '';
  }

  function startClip() {
    if (!stream) { $('clipStatus').textContent = 'Start the camera first.'; return; }
    if (!window.MediaRecorder) { $('clipStatus').textContent = 'This browser cannot record video clips.'; return; }
    const mime = pickMime();
    let recorder;
    try {
      recorder = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6000000 } : { videoBitsPerSecond: 6000000 });
    } catch (e) {
      $('clipStatus').textContent = 'Could not start recording (' + e.message + ').';
      return;
    }
    clipFiles = null;
    $('clipSendBtn').hidden = true;
    rec = { recorder, chunks: [], log: [], start: performance.now(), mime: recorder.mimeType || mime || 'video/mp4' };
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    recorder.onstop = finishClip;
    recorder.start(1000);
    rec.timer = setInterval(() => {
      const left = Math.ceil(CLIP_SECONDS - (performance.now() - rec.start) / 1000);
      if (left <= 0) stopClip();
      else $('clipBtn').textContent = `Stop recording (${left} s)`;
    }, 250);
    $('clipBtn').textContent = `Stop recording (${CLIP_SECONDS} s)`;
    $('clipStatus').textContent = 'Recording: throw a dart or two now, then pull them out.';
  }

  function stopClip() {
    if (!rec) return;
    clearInterval(rec.timer);
    if (rec.recorder.state !== 'inactive') rec.recorder.stop();
    $('clipBtn').textContent = 'Record test clip';
  }

  function logClip(ev, look) {
    const d = detector;
    rec.log.push({
      look: look || undefined,
      t: Math.round(performance.now() - rec.start),
      motion: d.lastMotion, limit: d.lastLimit, lone: d.lastLone,
      noise: +d.noise.toFixed(2), blockNoise: +d.blockNoise.toFixed(2), light: +(d.lastFrameGain || 1).toFixed(3),
      moving: d.moving, still: d.still,
      tone: d.lastTone ? { a: +d.lastTone.a.toFixed(3), b: +d.lastTone.b.toFixed(1), curve: +d.lastTone.curve.toFixed(1), field: +d.lastTone.field.toFixed(3) } : null,
      event: ev ? ev.type + (ev.score ? ' ' + ev.score.label : '') : null,
      tip: ev && ev.tipPx ? [Math.round(ev.tipPx.x), Math.round(ev.tipPx.y)] : undefined,
    });
  }

  function finishClip() {
    const r = rec;
    rec = null;
    if (!r || !r.chunks.length) { $('clipStatus').textContent = 'The clip came out empty. Please try again.'; return; }
    const type = r.mime.split(';')[0];
    const ext = type.includes('mp4') ? 'mp4' : 'webm';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const info = {
      app: 'Dart Cam', version: APP_VERSION, when: new Date().toISOString(), userAgent: navigator.userAgent,
      sensitivitySetting: +$('sens').value, clipStartMs: Math.round(r.start),
      video: { w: video.videoWidth, h: video.videoHeight }, proc: { w: proc.width, h: proc.height },
      setup: cal ? cal.points : null, offset, roi,
      detector: detector ? { w: detector.w, h: detector.h, threshold: detector.sensitivity, blockCount: detector.blockCount, minDart: detector.minDart, maxDart: detector.maxDart } : null,
      frames: r.log,
      // The last few minutes before and during the clip (times in ms, like clipStartMs).
      looks: lookLog.slice(), events: eventLog.slice(),
    };
    const logText = JSON.stringify(info);
    let parts = r.chunks;
    if (ext === 'mp4') {
      // Also tuck the log into the video file itself, as an MP4 "free" box (which players
      // skip), so it arrives even when only the video gets sent on.
      const body = new TextEncoder().encode('DARTCAM-LOG\n' + logText);
      const head = new Uint8Array(8);
      new DataView(head.buffer).setUint32(0, body.length + 8);
      head.set([0x66, 0x72, 0x65, 0x65], 4); // 'free'
      parts = r.chunks.concat([head, body]);
    }
    clipFiles = [
      new File(parts, `dartcam-clip-${stamp}.${ext}`, { type }),
      new File([logText], `dartcam-log-${stamp}.txt`, { type: 'text/plain' }),
    ];
    $('clipSendBtn').hidden = false;
    $('clipStatus').textContent = `Test clip ready (${(clipFiles[0].size / 1e6).toFixed(1)} MB). Tap "Send test clip" to save or share it.`;
  }

  async function sendClip() {
    if (!clipFiles) return;
    try {
      if (navigator.canShare && navigator.canShare({ files: clipFiles })) {
        await navigator.share({ files: clipFiles, title: 'Dart Cam test clip' });
        return;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    // No share sheet: download the files instead.
    for (const f of clipFiles) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f);
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    }
  }

  // ---------- Games ----------
  const G = window.DartGames;
  let game = null; // the current match (see games.js)

  function startMatch(gameId, names, opts) {
    game = G.newMatch(gameId, names.length ? names : ['Player 1'], opts);
    afterChange();
  }

  function loadMatch() {
    const saved = loadJSON('dartcam.match');
    if (saved && G.byId[saved.game]) { game = saved; return true; }
    return false;
  }

  function turnInfo() { return G.evalTurn(game); }

  function addDart(score, pos) {
    if (game.winner || turnInfo().locked) return;
    game.darts.push({ score, pos });
    afterChange();
  }

  function nextTurn() {
    if (game.winner) { syncDetector(); return; }
    G.commitTurn(game);
    afterChange();
  }

  function undo() {
    G.undo(game);
    afterChange();
  }

  // Keep the detector's dart count in step with the scoreboard. When a turn is over
  // we tell it three darts are in, so the next change it sees counts as pulling them out.
  function syncDetector() {
    if (!detector || !game) return;
    detector.dartsThisTurn = game.winner || turnInfo().locked ? 3 : game.darts.length;
  }

  function afterChange() {
    saveJSON('dartcam.match', game);
    syncDetector();
    render();
  }

  function render() {
    const def = G.gameOf(game);
    const ev = turnInfo();
    $('gameName').textContent = def.name;
    $('players').innerHTML = def.view(game, ev);
    document.querySelectorAll('.chip').forEach((chip, i) => {
      const d = game.darts[i];
      chip.textContent = d ? d.score.label : '–';
      chip.classList.toggle('empty', !d);
    });
    $('turnTotal').textContent = ev.summary;
    const name = game.players[game.current].name;
    let msg;
    if (game.winner) msg = `${game.winner} wins! Tap "New game" to play again.`;
    else if (ev.message) msg = `${ev.message} Pull your darts.`;
    else if (ev.locked) msg = 'Pull your darts for the next player.';
    else {
      const hint = def.hint ? def.hint(game, ev, game.darts) : '';
      msg = `${name} to throw.${hint ? ' ' + hint : ''}`;
    }
    if (!calibrating) setMessage(msg);
    draw();
  }

  // ---------- Choosing a game ----------
  let pickId = loadJSON('dartcam.lastGame') || 'x01';
  function openPicker() {
    const list = $('gameList');
    list.innerHTML = G.GAMES.map((g) => `<button class="game${g.id === pickId ? ' sel' : ''}" data-id="${g.id}"><b>${G.esc(g.name)}</b><span>${G.esc(g.blurb)}</span></button>`).join('');
    list.querySelectorAll('button').forEach((b) => (b.onclick = () => { pickId = b.dataset.id; openPicker(); }));
    const def = G.byId[pickId];
    const savedOpts = loadJSON('dartcam.opts.' + pickId) || {};
    $('gameOpts').innerHTML = def.options.map((o) => `<label>${G.esc(o.label)}<select data-key="${o.key}">${o.choices.map(([v, l]) =>
      `<option value="${G.esc(v)}"${String(savedOpts[o.key] ?? o.def) === String(v) ? ' selected' : ''}>${G.esc(l)}</option>`).join('')}</select></label>`).join('');
    $('pickRules').innerHTML = def.rules.map((r) => `<p>${G.esc(r)}</p>`).join('');
    $('pickNote').textContent = def.minPlayers > 1 ? `Needs at least ${def.minPlayers} players.` : '';
    $('picker').style.display = 'flex';
  }
  function startPicked() {
    const def = G.byId[pickId];
    const names = $('playersInput').value.split(',').map((s) => s.trim()).filter(Boolean);
    if (names.length < def.minPlayers) { $('pickNote').textContent = `${def.name} needs at least ${def.minPlayers} players. Add names separated by commas.`; return; }
    const opts = {};
    $('gameOpts').querySelectorAll('select').forEach((s) => (opts[s.dataset.key] = s.value));
    saveJSON('dartcam.players', $('playersInput').value);
    saveJSON('dartcam.lastGame', pickId);
    saveJSON('dartcam.opts.' + pickId, opts);
    $('picker').style.display = 'none';
    startMatch(pickId, names, opts);
  }
  function showRules() {
    const def = G.gameOf(game);
    $('rulesTitle').textContent = def.name;
    $('rulesBody').innerHTML = def.rules.map((r) => `<p>${G.esc(r)}</p>`).join('');
    $('rules').style.display = 'flex';
  }

  // ---------- Fixing a dart by hand ----------
  let editIndex = null;
  let editMult = 1;
  function openEditor(i) {
    if (game.winner) return;
    if (i > game.darts.length) i = game.darts.length;
    if (i === game.darts.length && turnInfo().locked) return;
    editIndex = i;
    setMult(game.darts[i] ? Math.max(1, game.darts[i].score.multiplier) : 1);
    $('delBtn').style.display = game.darts[i] ? '' : 'none';
    $('modal').style.display = 'flex';
  }
  function closeEditor() { $('modal').style.display = 'none'; editIndex = null; }
  function setMult(m) {
    editMult = m;
    document.querySelectorAll('.mult button[data-m]').forEach((b) => b.classList.toggle('sel', +b.dataset.m === m));
  }
  function applyEdit(number, multiplier) {
    if (number === 25 && multiplier === 3) multiplier = 2;
    const points = number * multiplier;
    const score = { number, multiplier, points, label: V.throwLabel(number, multiplier) };
    if (editIndex < game.darts.length) game.darts[editIndex].score = score;
    else game.darts.push({ score, pos: null });
    closeEditor();
    afterChange();
  }
  (function buildGrid() {
    const grid = $('numGrid');
    for (let n = 1; n <= 20; n++) {
      const b = document.createElement('button');
      b.textContent = n;
      b.onclick = () => applyEdit(n, editMult);
      grid.appendChild(b);
    }
    const bull = document.createElement('button');
    bull.textContent = 'Bull';
    bull.style.gridColumn = 'span 5';
    bull.onclick = () => applyEdit(25, editMult);
    grid.appendChild(bull);
  })();
  document.querySelectorAll('.mult button[data-m]').forEach((b) => (b.onclick = () => setMult(+b.dataset.m)));
  $('missBtn').onclick = () => applyEdit(0, 0);
  $('delBtn').onclick = () => { game.darts.splice(editIndex, 1); closeEditor(); afterChange(); };
  $('cancelBtn').onclick = closeEditor;
  document.querySelectorAll('.chip').forEach((c) => (c.onclick = () => openEditor(+c.dataset.i)));

  // ---------- Drawing ----------
  function resizeOverlay() {
    const dpr = window.devicePixelRatio || 1;
    overlay.width = overlay.clientWidth * dpr;
    overlay.height = overlay.clientHeight * dpr;
    draw();
  }
  window.addEventListener('resize', resizeOverlay);

  function drawBoardLines(points, color) {
    const w = overlay.width, h = overlay.height;
    const dpr = window.devicePixelRatio || 1;
    const Hd = V.computeHomography(V.CAL_BOARD_POINTS, points.map(([x, y]) => [x * w, y * h]));
    if (!Hd) return;
    octx.strokeStyle = color;
    octx.lineWidth = 1.5 * dpr;
    const R = V.RING;
    for (const r of [R.bullInner, R.bullOuter, R.trebleInner, R.trebleOuter, R.doubleInner, R.doubleOuter]) {
      octx.beginPath();
      for (let k = 0; k <= 72; k++) {
        const a = (k / 72) * Math.PI * 2;
        const [x, y] = V.applyHomography(Hd, r * Math.cos(a), r * Math.sin(a));
        k ? octx.lineTo(x, y) : octx.moveTo(x, y);
      }
      octx.stroke();
    }
    for (let k = 0; k < 20; k++) {
      const a = ((90 - (9 + 18 * k)) * Math.PI) / 180;
      const [x1, y1] = V.applyHomography(Hd, R.bullOuter * Math.cos(a), R.bullOuter * Math.sin(a));
      const [x2, y2] = V.applyHomography(Hd, R.doubleOuter * Math.cos(a), R.doubleOuter * Math.sin(a));
      octx.beginPath();
      octx.moveTo(x1, y1);
      octx.lineTo(x2, y2);
      octx.stroke();
    }
  }

  function draw() {
    const w = overlay.width, h = overlay.height;
    octx.clearRect(0, 0, w, h);
    $('debug').style.display = $('debugChk').checked && !calibrating ? 'block' : 'none';

    if (calibrating) {
      const c = calibrating;
      octx.drawImage(c.snap, 0, 0, w, h);
      if (c.points.length === 4) drawBoardLines(c.points, 'rgba(47,191,113,.9)');
      c.points.forEach(([x, y], i) => dot(x * w, y * h, '#f2b134', String(V.CAL_NUMBERS[i]), c.drag && c.drag.idx === i));
      if (c.drag) drawLoupe(c.points[c.drag.idx]);
      return;
    }
    const pts = currentPoints();
    if (!pts) return;
    drawBoardLines(pts, 'rgba(47,191,113,.85)');
    if (game) {
      game.darts.forEach((d) => { if (d.pos) dot(d.pos[0] * w, d.pos[1] * h, '#e5484d', d.score.label); });
    }
  }

  // Zoomed view of the frozen picture around the dot being placed, drawn above the finger.
  function drawLoupe([nx, ny]) {
    const c = calibrating;
    const dpr = window.devicePixelRatio || 1;
    const w = overlay.width, h = overlay.height;
    const r = LOUPE_R * dpr;
    const px = nx * w, py = ny * h;
    // Put the bubble above the dot if it fits, otherwise below, left or right of it.
    const gap = r + 34 * dpr;
    const spots = [[px, py - gap], [px, py + gap], [px - gap, py], [px + gap, py]];
    const room = ([x, y]) => Math.min(x - r, w - x - r, y - r, h - y - r);
    let [cx, cy] = spots.find((s) => room(s) >= 0) || spots.reduce((a, b) => (room(b) > room(a) ? b : a));
    cx = Math.min(w - r, Math.max(r, cx));
    cy = Math.min(h - r, Math.max(r, cy));
    // Source rectangle in snapshot pixels.
    const scale = c.snap.width / w;
    const half = (r / LOUPE_ZOOM) * scale;
    const sx = nx * c.snap.width, sy = ny * c.snap.height;
    octx.save();
    octx.beginPath();
    octx.arc(cx, cy, r, 0, Math.PI * 2);
    octx.fillStyle = '#000';
    octx.fill();
    octx.clip();
    octx.imageSmoothingEnabled = false;
    octx.drawImage(c.snap, sx - half, sy - half, half * 2, half * 2, cx - r, cy - r, r * 2, r * 2);
    octx.restore();
    octx.strokeStyle = '#fff';
    octx.lineWidth = 2 * dpr;
    octx.beginPath();
    octx.arc(cx, cy, r, 0, Math.PI * 2);
    octx.stroke();
    octx.strokeStyle = '#f2b134';
    octx.lineWidth = 1.5 * dpr;
    octx.beginPath();
    octx.moveTo(cx - r, cy); octx.lineTo(cx - 6 * dpr, cy);
    octx.moveTo(cx + 6 * dpr, cy); octx.lineTo(cx + r, cy);
    octx.moveTo(cx, cy - r); octx.lineTo(cx, cy - 6 * dpr);
    octx.moveTo(cx, cy + 6 * dpr); octx.lineTo(cx, cy + r);
    octx.stroke();
  }

  function dot(x, y, color, label, active) {
    const dpr = window.devicePixelRatio || 1;
    octx.fillStyle = color;
    octx.beginPath();
    octx.arc(x, y, (active ? 3 : 5) * dpr, 0, Math.PI * 2);
    octx.fill();
    if (label) {
      octx.font = `600 ${13 * dpr}px -apple-system, sans-serif`;
      octx.lineWidth = 3 * dpr;
      octx.strokeStyle = 'rgba(0,0,0,.8)';
      octx.strokeText(label, x + 8 * dpr, y - 8 * dpr);
      octx.fillStyle = '#fff';
      octx.fillText(label, x + 8 * dpr, y - 8 * dpr);
    }
  }

  // ---------- Buttons ----------
  $('versionLine').textContent = `Dart Cam version ${APP_VERSION}`;
  $('startBtn').onclick = () => { if (!stream) startCamera(); };
  $('calBtn').onclick = () => (calibrating ? cancelCalibration() : startCalibration());
  $('doneBtn').onclick = finishCalibration;
  $('restartBtn').onclick = () => {
    if (!calibrating) return;
    calibrating.points = [];
    showCalPrompt();
    draw();
  };
  $('clearBtn').onclick = () => {
    if (detector) detector.clearBoard();
    nextTurn();
  };
  $('undoBtn').onclick = undo;
  $('newGameBtn').onclick = openPicker;
  $('startGameBtn').onclick = startPicked;
  $('pickCancel').onclick = () => ($('picker').style.display = 'none');
  $('rulesBtn').onclick = showRules;
  $('rulesClose').onclick = () => ($('rules').style.display = 'none');
  $('debugChk').onchange = () => { $('diag').textContent = ''; draw(); };
  // Sensitivity 1-10, higher picks up smaller changes. (The first versions stored the raw
  // grey-level threshold, where higher meant less sensitive; that setting is dropped.)
  const sens = $('sens');
  const savedSens = loadJSON('dartcam.sensitivity');
  if (savedSens) sens.value = savedSens;
  $('sensVal').textContent = sens.value;
  sens.oninput = () => {
    $('sensVal').textContent = sens.value;
    saveJSON('dartcam.sensitivity', +sens.value);
    if (detector) detector.sensitivity = sensThreshold();
  };
  $('clipBtn').onclick = () => (rec ? stopClip() : startClip());
  $('clipSendBtn').onclick = sendClip;
  const savedPlayers = loadJSON('dartcam.players');
  if (savedPlayers) $('playersInput').value = savedPlayers;

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  if (!loadMatch()) game = G.newMatch('x01', ($('playersInput').value || 'Me, Dad').split(',').map((x) => x.trim()).filter(Boolean), {});
  afterChange();
})();
