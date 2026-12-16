const { spawn } = require('child_process');
const http = require('http');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
(async () => {
  const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--remote-debugging-port=9333', '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/user/tests/fake.y4m', '--user-data-dir=/tmp/chr-' + Date.now(), 'about:blank'], { stdio: 'ignore' });
  await sleep(2500);
  const list = await new Promise(r => http.get('http://127.0.0.1:9333/json', res => { let d = ''; res.on('data', c => d += c); res.on('end', () => r(JSON.parse(d))); }));
  const ws = new WebSocket(list.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0; const pend = {};
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend[d.id]) { pend[d.id](d); delete pend[d.id]; } if (d.method === 'Runtime.consoleAPICalled' || d.method === 'Runtime.exceptionThrown') console.log('PAGE', JSON.stringify(d.params).slice(0, 300)); };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; pend[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://localhost:8765/index.html' });
  await sleep(1500);
  await ev(`localStorage.setItem('dartcam.cal', JSON.stringify(${process.argv[2]})); location.reload(); 1`);
  await sleep(1500);
  await ev(`document.getElementById('startBtn').click(); 1`);
  const log = [];
  for (let s = 0; s < 22; s++) {
    await sleep(1000);
    log.push(await ev(`[document.getElementById('status').textContent, [...document.querySelectorAll('.chip')].map(c=>c.textContent).join(' '), [...document.querySelectorAll('.player')].map(p=>p.innerText.replace(/\\n/g,':')).join(' | '), document.getElementById('message').textContent].join(' || ')`));
  }
  console.log([...new Set(log)].join('\n'));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  require('fs').writeFileSync('/home/user/tests/shot.png', Buffer.from(shot.result.data, 'base64'));
  chrome.kill();
  process.exit(0);
})();
