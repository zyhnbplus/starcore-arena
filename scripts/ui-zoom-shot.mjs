// 界面优化实测：相机 zoom 扩大视野 + DOM 属性条 HUD + 元素精简。
// 手机 844x390 与桌面 1280x720 各截一张战斗画面。
// 用法：node scripts/ui-zoom-shot.mjs（需 Chromium，CHROME_BIN 可指定；Phaser CDN 不通时用 /tmp/phaser.min.js 拦截）
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert';

const PORT = 3463, CDP = 9339, URL = `http://localhost:${PORT}`;
function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = homedir() + '/.cache/puppeteer/chrome';
  try {
    for (const v of readdirSync(cache)) {
      const p = `${cache}/${v}/chrome-linux64/chrome`;
      if (existsSync(p)) return p;
    }
  } catch {}
  return ['/usr/bin/chromium', '/usr/bin/google-chrome', '/opt/meta-chromium/chrome'].find(p => existsSync(p));
}
const CHROME = findChrome();
assert(CHROME, '未找到 Chromium');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/starcore-uizoom-test', '--window-size=1320,780', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

let ws, seq = 0;
const pending = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
  return r.result.value;
}
async function waitFor(expr, label, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await evaluate(`!!(${expr})`).catch(() => false)) return;
    await sleep(250);
  }
  throw new Error('等待超时: ' + label);
}
async function touch(type, points) {
  await send('Input.dispatchTouchEvent', { type, touchPoints: points.map(p => ({ x: p.x, y: p.y, id: p.id })) });
}
async function tapRect(sel) {
  const r = await evaluate(`(()=>{const b=document.querySelector('${sel}').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  await touch('touchStart', [{ x: r.x, y: r.y, id: 7 }]); await sleep(90); await touch('touchEnd', []);
  return r;
}
async function shot(path) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path, Buffer.from(r.data, 'base64'));
  console.log('截图', path);
}
const hudState = () => evaluate(`(()=>{
  const b=window.__battle, cam=b.cameras.main;
  return {
    zoom: cam.zoom, viewW: Math.round(cam.width/cam.zoom), viewH: Math.round(cam.height/cam.zoom),
    hudOn: document.getElementById('battle-hud').classList.contains('on'),
    hpW: document.getElementById('bar-hp').style.width,
    hpVal: document.getElementById('val-hp').textContent,
    mpVal: document.getElementById('val-mp').textContent,
    stVal: document.getElementById('val-st').textContent,
    chips: document.getElementById('hud-chips').textContent,
    timer: document.getElementById('hud-timer').textContent,
    pchips: document.querySelectorAll('#hud-players .pchip').length,
    fps: document.getElementById('hud-fps').textContent,
  };})()`);

try {
  mkdirSync('art-src', { recursive: true });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(URL + '/healthz')).ok) break; } catch {} await sleep(200); }
  let targets;
  for (let i = 0; i < 50; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json(); if (targets.length) break; } catch {}
    await sleep(200);
  }
  const page = targets.find(t => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.on = rej; ws.onerror = rej; });
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id); pending.delete(m.id);
      if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result);
    } else if (m.method === 'Fetch.requestPaused') {
      const local = '/tmp/phaser.min.js';
      if (existsSync(local) && m.params.request.url.includes('phaser')) {
        await send('Fetch.fulfillRequest', {
          requestId: m.params.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }],
          body: readFileSync(local).toString('base64'),
        }).catch(() => {});
      } else await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*phaser*' }] });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 844, height: 390, deviceScaleFactor: 2, mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 },
  });
  await send('Page.navigate', { url: URL });
  await waitFor(`window.__game && document.querySelector('#create')`, '大厅加载');
  await evaluate(`document.querySelector('#name').value='界面测试'`);
  await tapRect('#create');
  await waitFor(`document.querySelector('#add-bot')`, '进房');
  await tapRect('#add-bot');
  await waitFor(`document.querySelector('#players').textContent.includes('AI')`, 'AI加入');
  await tapRect('#add-bot');
  await sleep(400);
  await tapRect('#ready');
  await waitFor(`!document.querySelector('#start').disabled`, '可开始');
  await tapRect('#start');
  await waitFor(`document.querySelector('#touch-controls').classList.contains('on') && window.__net.snapshot && window.__battle`, '进入战斗');
  await sleep(1200);
  // 往地图中心跑一段，让画面里有多层平台与对手
  await touch('touchStart', [{ x: 110, y: 300, id: 1 }]);
  await sleep(60);
  await touch('touchMove', [{ x: 162, y: 300, id: 1 }]);
  await sleep(1600);
  await touch('touchEnd', [{ x: 162, y: 300, id: 1 }]);
  await sleep(500);
  const phone = await hudState();
  console.log('手机 HUD', phone);
  assert(phone.hudOn, 'DOM HUD 应开启');
  assert(phone.zoom <= 0.75, `手机 zoom 应 ≤0.75，实际 ${phone.zoom}`);
  assert(phone.viewW >= 1100, `手机可见宽度应 ≥1100 世界px，实际 ${phone.viewW}`);
  assert(phone.hpVal.includes('/'), '生命条应有数值');
  assert(phone.pchips >= 2, '顶部玩家条应有玩家芯片');
  await shot('art-src/ui-zoom-battle.png');

  // 桌面尺寸：同一场战斗切 1280x720（关触摸模拟，pointer 变回 fine）
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280, height: 720, deviceScaleFactor: 1, mobile: false,
  });
  await sleep(900);
  const desktop = await hudState();
  console.log('桌面 HUD', desktop);
  assert(desktop.zoom >= 0.8 && desktop.zoom <= 0.9, `桌面 zoom 应在 0.8~0.9，实际 ${desktop.zoom}`);
  await shot('art-src/ui-zoom-desktop.png');
  console.log('✅ 界面优化实测通过：手机 zoom', phone.zoom, '可见宽', phone.viewW, '| 桌面 zoom', desktop.zoom, '可见宽', desktop.viewW);
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
