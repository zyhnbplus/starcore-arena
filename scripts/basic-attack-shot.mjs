// 普攻动作帧截图：手机横屏视口真实开局（建房+AI），点普攻三段并断言动作帧，
// 第三段下劈截图存 art-src/basic-attack.png。用法：node scripts/basic-attack-shot.mjs（需 Chromium，可用 CHROME_BIN 指定；Phaser 本地副本在 /tmp/phaser.min.js 时自动拦截）
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert';

const PORT = 3461, CDP = 9337, URL = `http://localhost:${PORT}`;
function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = homedir() + '/.cache/puppeteer/chrome';
  try { for (const v of readdirSync(cache)) { const p = `${cache}/${v}/chrome-linux64/chrome`; if (existsSync(p)) return p; } } catch {}
  return ['/usr/bin/chromium', '/usr/bin/google-chrome', '/opt/meta-chromium/chrome'].find(p => existsSync(p));
}
const CHROME = findChrome();
assert(CHROME, '未找到 Chromium');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
const chrome = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader',
  '--autoplay-policy=no-user-gesture-required',
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/starcore-basic-shot', '--window-size=900,450', 'about:blank'],
  { stdio: ['ignore', 'pipe', 'pipe'] });

let ws, seq = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++seq; ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
  return r.result.value;
}
async function waitFor(expr, label, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await evaluate(`!!(${expr})`).catch(() => false)) return; await sleep(250); }
  throw new Error('等待超时: ' + label);
}
async function shot(path) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path, Buffer.from(r.data, 'base64')); console.log('截图', path);
}
async function tapRect(sel) {
  const r = await evaluate(`(()=>{const b=document.querySelector('${sel}').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y, id: 7 }] });
  await sleep(90);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

try {
  for (let i = 0; i < 50; i++) { try { if ((await fetch(URL + '/healthz')).ok) break; } catch {} await sleep(200); }
  let targets;
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json(); if (targets.length) break; } catch {}
    await sleep(200);
  }
  const page = targets.find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const pageErrors = [];
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id); pending.delete(m.id);
      if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result);
    } else if (m.method === 'Fetch.requestPaused') {
      const local = '/tmp/phaser.min.js';
      if (existsSync(local) && m.params.request.url.includes('phaser')) {
        await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }],
          body: readFileSync(local).toString('base64') }).catch(() => {});
      } else await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
    } else if (m.method === 'Runtime.exceptionThrown') {
      pageErrors.push(JSON.stringify(m.params.exceptionDetails?.exception?.description || m.params).slice(0, 300));
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*phaser*' }] });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  await send('Page.navigate', { url: URL });
  await waitFor(`window.__game && document.querySelector('#create')`, '大厅加载');
  await sleep(500);
  await evaluate(`document.querySelector('#name').value='安安'`);
  await tapRect('#create');
  await waitFor(`document.querySelector('#add-bot')`, '进房');
  await tapRect('#add-bot');
  await waitFor(`document.querySelector('#players').textContent.includes('AI')`, 'AI加入');
  await tapRect('#ready');
  await waitFor(`!document.querySelector('#start').disabled`, '可开始');
  await tapRect('#start');
  await waitFor(`document.querySelector('#touch-controls').classList.contains('on') && window.__net.snapshot && window.__battle`, '进入战斗');
  await sleep(1000);

  // 真实点普攻三段，逐段断言动作帧 8横斩/9上挑/10下劈，第三段截图
  const frameOf = () => evaluate(`(()=>{const v=__battle.views.get(__net.playerId);
    return {frame:v.spr.frame.name, state:v.state, lungeStage:v.lungeStage}})()`);
  const frames = [];
  for (let i = 0; i < 3; i++) {
    await tapRect('#btn-attack');
    await sleep(i === 2 ? 130 : 160);
    frames.push(await frameOf());
    if (i === 2) await shot('art-src/basic-attack.png');
    await sleep(300);
  }
  console.log('普攻动作帧', frames);
  assert(frames[0].frame === 8 && frames[0].state === 'basic1', '第一段应为横斩帧8');
  assert(frames[1].frame === 9 && frames[1].state === 'basic2', '第二段应为上挑帧9');
  assert(frames[2].frame === 10 && frames[2].state === 'basic3', '第三段应为下劈帧10');
  console.log('✅ 普攻动作帧截图脚本全部通过');
  assert(pageErrors.length === 0, '页面不应有未捕获异常: ' + pageErrors.join(' | '));
  
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
