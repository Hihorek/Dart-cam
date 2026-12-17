// Headless Chrome test: board setup by dragging on a frozen frame, then a camera bump, then three darts.
// Usage: node cdp_setup.js <video.y4m> [port of a local server serving the app] [setup points JSON]
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const [video, port] = [process.argv[2], process.argv[3] || '8765'];
(async () => {
  const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--remote-debugging-port=9334', '--use-fake-ui-for-media-stream', '--window-size=420,900',
    '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + video, '--user-data-dir=/tmp/chr-' + Date.now(), 'about:blank'], { stdio: 'ignore' });
  await sleep(2500);
  const list = await new Promise(r => http.get('http://127.0.0.1:9334/json', res => { let d = ''; res.on('data', c => d += c); res.on('end', () => r(JSON.parse(d))); }));
  const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pend = {};
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; } if (d.method === 'Runtime.exceptionThrown') console.log('PAGE ERROR', JSON.stringify(d.params).slice(0, 400)); };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
  const shot = async (f) => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(f, Buffer.from(s.result.data, 'base64')); };
  const mouse = (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await send('Runtime.enable');
  await send('Page.navigate', { url: `http://localhost:${port}/index.html` });
  await sleep(1500);
  await ev(`document.getElementById('startBtn').click(); 1`);
  await sleep(1200);
  const rect = await ev(`(()=>{const r=document.getElementById('overlay').getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height}})()`);
  const targets = process.argv[4] ? JSON.parse(process.argv[4]) : [[0.5, 0.08], [0.8, 0.5], [0.49, 0.93], [0.19, 0.49]];
  // Press 15px away from each target, then slide 15px so the dot lands on it (dots move with the finger).
  for (const [i, [nx, ny]] of targets.entries()) {
    const tx = rect.x + nx * rect.w, ty = rect.y + ny * rect.h;
    await mouse('mousePressed', tx + 15, ty + 15);
    for (let k = 1; k <= 5; k++) await mouse('mouseMoved', tx + 15 - k * 3, ty + 15 - k * 3);
    if (i === 3) await shot('/home/user/tests/loupe.png');
    await mouse('mouseReleased', tx, ty);
  }
  await shot('/home/user/tests/setup.png');
  await ev(`document.getElementById('doneBtn').click(); 1`);
  const cal = await ev(`JSON.parse(localStorage.getItem('dartcam.cal')).points`);
  console.log('saved points', JSON.stringify(cal));
  const log = [];
  for (let s = 0; s < 20; s++) {
    await sleep(1000);
    log.push(await ev(`[document.getElementById('status').textContent, [...document.querySelectorAll('.chip')].map(c=>c.textContent).join(' '), [...document.querySelectorAll('.player')].map(p=>p.innerText.replace(/\\n/g,':')).join(' | '), document.getElementById('message').textContent].join(' || ')`));
  }
  console.log([...new Set(log)].join('\n'));
  if (process.env.EVLOG) console.log(JSON.stringify(await ev('window.dartcamLog'), null, 0));
  await shot('/home/user/tests/after.png');
  chrome.kill();
  process.exit(0);
})();
