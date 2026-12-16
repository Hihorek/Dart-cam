// Headless Chrome check of the game picker and rules sheet (no camera needed).
// Usage: node tests/cdp_ui.js [port]   Writes screenshots to /tmp/ui-*.png
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = process.argv[2] || '8765';
(async () => {
  const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--remote-debugging-port=9335', '--window-size=400,860', '--user-data-dir=/tmp/chr-ui-' + Date.now(), 'about:blank'], { stdio: 'ignore' });
  await sleep(2500);
  const list = await new Promise((r) => http.get('http://127.0.0.1:9335/json', (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => r(JSON.parse(d))); }));
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = {}; const errors = [];
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; } if (d.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(d.params).slice(0, 300)); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true })).result?.result?.value;
  const shot = async (f) => { const s = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(f, Buffer.from(s.result.data, 'base64')); };
  await send('Runtime.enable');
  await send('Page.navigate', { url: `http://localhost:${port}/index.html` });
  await sleep(1500);
  await ev(`document.getElementById('newGameBtn').click()`);
  await sleep(300);
  await ev(`document.querySelector('#gameList [data-id=cricket]').click()`);
  await sleep(200);
  await shot('/tmp/ui-picker.png');
  await ev(`document.getElementById('startGameBtn').click()`);
  await sleep(300);
  await shot('/tmp/ui-cricket.png');
  console.log('after start:', await ev(`document.getElementById('gameName').textContent + ' | ' + document.getElementById('message').textContent`));
  await ev(`document.getElementById('rulesBtn').click()`);
  await sleep(200);
  await shot('/tmp/ui-rules.png');
  console.log('rules paragraphs:', await ev(`document.querySelectorAll('#rulesBody p').length`));
  console.log(errors.length ? 'PAGE ERRORS\n' + errors.join('\n') : 'no page errors');
  chrome.kill();
  process.exit(0);
})();
