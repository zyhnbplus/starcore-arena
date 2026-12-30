// 手机尺寸实测单向平台：走到最低平台正下方，一段跳穿台落顶，截图 art-src/oneway-platform.png。
// 用法：node scripts/oneway-shot.mjs（需 Chromium，CHROME_BIN 可指定；Phaser CDN 不通时用 /tmp/phaser.min.js 拦截）
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert';

const PORT = 3462, CDP = 9338, URL = `http://localhost:${PORT}`;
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
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/starcore-oneway-test', '--window-size=900,450', 'about:blank',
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
const me = () => evaluate(`(()=>{const s=__net.snapshot;const p=s.players.find(p=>p.id===__net.playerId);
  return{x:p.x,y:p.y,vy:p.vy,onGround:p.onGround,airJumpsLeft:p.airJumpsLeft,stamina:p.stamina}})()`);
async function touch(type, points) {
  await send('Input.dispatchTouchEvent', { type, touchPoints: points.map(p => ({ x: p.x, y: p.y, id: p.id })) });
}
async function tapRect(sel) {
  const r = await evaluate(`(()=>{const b=document.querySelector('${sel}').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  await touch('touchStart', [{ x: r.x, y: r.y, id: 7 }]); await sleep(90); await touch('touchEnd', []);
  return r;
}
// 摇杆多点触控：id1 摇杆（浮动原点110,300），id2 跳跃键
const joyPt = (dir) => ({ x: 110 + dir * 52, y: 300, id: 1 });
async function joyHold(dir) {
  await touch('touchStart', [{ x: 110, y: 300, id: 1 }]);
  await sleep(60);
  await touch('touchMove', [joyPt(dir)]);
}
async function joyRelease() { await touch('touchEnd', [{ x: 110, y: 300, id: 1 }]); }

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
  await evaluate(`document.querySelector('#name').value='单向平台测试'`);
  await tapRect('#create');
  await waitFor(`document.querySelector('#add-bot')`, '进房');
  await tapRect('#add-bot');
  await waitFor(`document.querySelector('#players').textContent.includes('AI')`, 'AI加入');
  await tapRect('#ready');
  await waitFor(`!document.querySelector('#start').disabled`, '可开始');
  await tapRect('#start');
  await waitFor(`document.querySelector('#touch-controls').classList.contains('on') && window.__net.snapshot && window.__net.map`, '进入战斗');
  await sleep(800);

  const map = await evaluate(`__net.map`);
  const lowest = [...map.platforms.slice(1)].sort((a, b) => b.y - a.y)[0];
  console.log('地图平台', map.platforms.map(p => `${p.x},${p.y},${p.w}`).join(' | '));
  console.log('目标最低平台', lowest);
  const centerX = lowest.x + lowest.w / 2 - 22;
  const jumpRect = await evaluate(`(()=>{const b=document.getElementById('btn-jump').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  async function moveToX(targetX, timeout = 9000) {
    const t0 = Date.now();
    let curDir = 0;
    while (Date.now() - t0 < timeout) {
      const p = await me();
      if (Math.abs(p.x - targetX) < 30 && p.onGround) { if (curDir) await joyRelease(); return p; }
      const d = Math.sign(targetX - p.x) || 1;
      if (d !== curDir) { if (curDir) await joyRelease(); await joyHold(d); curDir = d; }
      await sleep(120);
    }
    if (curDir) await joyRelease();
    return me();
  }
  let landed = null;
  for (let attempt = 1; attempt <= 3 && !landed; attempt++) {
    const pos = await moveToX(centerX); // 站到平台正下方
    console.log(`尝试${attempt} 平台正下方起跳位置`, pos, '平台', lowest);
    // 只按一次跳跃并按住（一段跳），不松开再按，绝不用二段跳
    await touch('touchStart', [{ x: jumpRect.x, y: jumpRect.y, id: 2 }]);
    let crossed = false;
    for (let i = 0; i < 60; i++) {
      const p = await me();
      if (p.y + 64 < lowest.y) crossed = true; // 脚底穿过平台顶面
      if (crossed && p.onGround) break;
      await sleep(60);
    }
    await touch('touchEnd', [{ x: jumpRect.x, y: jumpRect.y, id: 2 }]);
    const end = await me();
    console.log(`尝试${attempt} 穿过顶面=${crossed} 落点`, end);
    if (crossed && end.onGround && Math.abs(end.y - (lowest.y - 64)) < 4 && end.airJumpsLeft === 1) landed = end;
    if (!landed) await sleep(700);
  }
  assert(landed, '一段跳应穿台落到平台顶（且二段跳未消耗）');
  await sleep(350);
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync('art-src/oneway-platform.png', Buffer.from(r.data, 'base64'));
  console.log('截图 art-src/oneway-platform.png');
  console.log('✅ 手机尺寸一段跳穿台落顶实测通过', landed);
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
