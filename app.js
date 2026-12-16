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

  // ---------- Camera ----------
  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMessage('This browser cannot use the camera here. Open the app from its https:// address in Safari.');
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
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
    debugCanvas.width = proc.width;
    debugCanvas.height = proc.height;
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
    setMessage('Board set. If the phone moved while you tapped, it will be lined up again in a moment.');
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

  function buildDetector() {
    if (!cal || !proc.width) return;
    const pts = currentPoints().map(([x, y]) => [x * proc.width, y * proc.height]);
    const H = V.computeHomography(pts, V.CAL_BOARD_POINTS);
    if (!H) { setMessage('Those points did not work. Please set up the board again.'); return; }
    detector = new V.DartDetector({
      width: proc.width, height: proc.height, homography: H, sensitivity: +$('sens').value,
    });
    syncDetector();
    setStatus('Watching the board', 'ok');
  }

  // Check whether the camera has slid since setup and, if so, move the board outline with it.
  function realign(gray) {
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
    if (detector) { detector.ref = gray; detector.prev = gray; }
    setMessage('The camera moved a little, so I lined the board up again.');
    draw();
    return true;
  }

  // ---------- Detection loop ----------
  function tick() {
    if (calibrating) return;
    if (!detector || video.readyState < 2) return;
    const gray = grabFrame();
    const ev = detector.processFrame(gray);
    if ($('debugChk').checked) drawDebug();
    if (pendingAlign && !detector.moving && detector.still >= detector.settleFrames) {
      pendingAlign = false;
      realign(gray);
      return;
    }
    if (!ev) return;
    if (ev.type === 'moving') setStatus('Movement…', 'warn');
    else setStatus('Watching the board', 'ok');
    if (ev.type === 'dart') {
      addDart(ev.score, [ev.tipPx.x / proc.width, ev.tipPx.y / proc.height]);
    } else if (ev.type === 'cleared') {
      realign(gray);
      nextTurn();
    } else if (ev.type === 'blocked') {
      // A big change is either someone standing in front or the phone being bumped.
      if (!realign(gray)) setStatus('Something is in front of the board', 'warn');
    }
  }

  function drawDebug() {
    const map = detector && detector.lastDiff;
    if (!map) return;
    const ctx = debugCanvas.getContext('2d');
    const img = ctx.createImageData(debugCanvas.width, debugCanvas.height);
    for (let i = 0; i < map.length; i++) {
      const v = map[i] ? 255 : detector.mask[i] ? 40 : 0;
      img.data[i * 4] = v;
      img.data[i * 4 + 1] = map[i] ? 80 : v;
      img.data[i * 4 + 2] = map[i] ? 80 : v;
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---------- Game (X01, double out) ----------
  let game;
  function newGame() {
    const names = $('playersInput').value.split(',').map((s) => s.trim()).filter(Boolean);
    const start = parseInt($('startInput').value, 10) || 501;
    game = {
      start,
      players: (names.length ? names : ['Player 1']).map((name) => ({ name, score: start })),
      current: 0,
      darts: [], // {score, pos}
      history: [],
      winner: null,
    };
    saveJSON('dartcam.players', $('playersInput').value);
    render();
  }

  function turnState() {
    const p = game.players[game.current];
    let remaining = p.score;
    let bust = false, won = false;
    for (const d of game.darts) {
      remaining -= d.score.points;
      if (remaining < 0 || remaining === 1 || (remaining === 0 && d.score.multiplier !== 2)) { bust = true; break; }
      if (remaining === 0) { won = true; break; }
    }
    const total = game.darts.reduce((s, d) => s + d.score.points, 0);
    const locked = bust || won || game.darts.length >= 3;
    return { remaining: bust ? p.score : remaining, bust, won, total, locked };
  }

  function addDart(score, pos) {
    if (game.winner) return;
    if (turnState().locked) return;
    game.darts.push({ score, pos });
    afterChange();
  }

  function nextTurn() {
    if (game.winner) { syncDetector(); return; }
    const st = turnState();
    const p = game.players[game.current];
    game.history.push({ player: game.current, darts: game.darts, before: p.score });
    if (st.won) {
      p.score = 0;
      game.winner = p.name;
    } else if (!st.bust) {
      p.score = st.remaining;
    }
    if (!game.winner) game.current = (game.current + 1) % game.players.length;
    game.darts = [];
    afterChange();
  }

  function undo() {
    if (game.darts.length) {
      game.darts.pop();
    } else if (game.history.length) {
      const h = game.history.pop();
      game.winner = null;
      game.current = h.player;
      game.players[h.player].score = h.before;
      game.darts = h.darts;
    }
    afterChange();
  }

  // Keep the detector's dart count in step with the scoreboard. When a turn is over
  // we tell it three darts are in, so the next change it sees counts as pulling them out.
  function syncDetector() {
    if (!detector || !game) return;
    detector.dartsThisTurn = turnState().locked || game.winner ? 3 : game.darts.length;
  }

  function afterChange() {
    syncDetector();
    render();
  }

  function render() {
    const st = turnState();
    const wrap = $('players');
    wrap.innerHTML = '';
    game.players.forEach((p, i) => {
      const div = document.createElement('div');
      div.className = 'player' + (i === game.current && !game.winner ? ' active' : '');
      const shown = i === game.current && !game.winner ? st.remaining : p.score;
      div.innerHTML = `<div class="name"></div><div class="score">${shown}</div>`;
      div.querySelector('.name').textContent = p.name;
      wrap.appendChild(div);
    });
    document.querySelectorAll('.chip').forEach((chip, i) => {
      const d = game.darts[i];
      chip.textContent = d ? d.score.label : '–';
      chip.classList.toggle('empty', !d);
    });
    $('turnTotal').textContent = st.total;
    if (game.winner) setMessage(`${game.winner} wins! Start a new game from Settings.`);
    else if (st.bust) setMessage('Bust! Pull your darts.');
    else if (st.won) setMessage('Checkout! Pull your darts.');
    else if (game.darts.length >= 3) setMessage('Pull your darts for the next player.');
    else if (!calibrating && detector) setMessage(`${game.players[game.current].name} to throw.`);
    draw();
  }

  // ---------- Fixing a dart by hand ----------
  let editIndex = null;
  let editMult = 1;
  function openEditor(i) {
    if (game.winner) return;
    if (i > game.darts.length) i = game.darts.length;
    if (i === game.darts.length && turnState().locked) return;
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
    if (detector && detector.prev) detector.clearBoard(detector.prev);
    nextTurn();
  };
  $('undoBtn').onclick = undo;
  $('newGameBtn').onclick = newGame;
  $('debugChk').onchange = draw;
  const sens = $('sens');
  const savedSens = loadJSON('dartcam.sens');
  if (savedSens) sens.value = savedSens;
  $('sensVal').textContent = sens.value;
  sens.oninput = () => {
    $('sensVal').textContent = sens.value;
    saveJSON('dartcam.sens', +sens.value);
    if (detector) detector.sensitivity = +sens.value;
  };
  const savedPlayers = loadJSON('dartcam.players');
  if (savedPlayers) $('playersInput').value = savedPlayers;

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  newGame();
})();
