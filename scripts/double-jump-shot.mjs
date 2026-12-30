// 手机尺寸实测二段跳上平台：无头 Chromium 844x390 触摸跳跃键 + 键盘移动，截图 art-src/double-jump.png。
// 用法：node scripts/double-jump-shot.mjs（需 Chromium，CHROME_BIN 可指定；Phaser CDN 不通时用 /tmp/phaser.min.js 拦截）
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert';

const PORT = 3461, CDP = 9337, URL = `http://localhost:${PORT}`;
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
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/starcore-djump-test', '--window-size=900,450', 'about:blank',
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
  await evaluate(`document.querySelector('#name').value='二段跳测试'`);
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
  const fromLeft = lowest.x > 520;
  const dir = fromLeft ? 1 : -1;
  const startX = fromLeft ? lowest.x - 120 : lowest.x + lowest.w + 76;
  const jumpRect = await evaluate(`(()=>{const b=document.getElementById('btn-jump').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);

  async function moveToX(targetX, timeout = 8000) {
    const t0 = Date.now();
    let curDir = 0;
    while (Date.now() - t0 < timeout) {
      const p = await me();
      if (Math.abs(p.x - targetX) < 26 && p.onGround) { if (curDir) await joyRelease(); return p; }
      const d = Math.sign(targetX - p.x) || 1;
      if (d !== curDir) { if (curDir) await joyRelease(); await joyHold(d); curDir = d; }
      await sleep(120);
    }
    if (curDir) await joyRelease();
    return me();
  }

  let landed = null, shotTaken = false;
  for (let attempt = 1; attempt <= 3 && !landed; attempt++) {
    const pos = await moveToX(startX);
    console.log(`尝试${attempt} 起跳位置`, pos);
    // 按住移动方向 + 触摸跳跃（一段），松开，再按（二段）
    await joyHold(dir);
    await touch('touchStart', [joyPt(dir), { x: jumpRect.x, y: jumpRect.y, id: 2 }]);
    await sleep(330);
    await touch('touchEnd', [{ x: jumpRect.x, y: jumpRect.y, id: 2 }]);
    await sleep(170);
    const mid = await me();
    await touch('touchStart', [joyPt(dir), { x: jumpRect.x, y: jumpRect.y, id: 2 }]);
    await sleep(190);
    const after2 = await me();
    console.log('一段跳后', mid, '二段跳后', after2);
    if (!shotTaken && after2.airJumpsLeft === 0) {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync('art-src/double-jump.png', Buffer.from(r.data, 'base64'));
      shotTaken = true;
      console.log('截图 art-src/double-jump.png');
    }
    await sleep(160);
    await touch('touchEnd', [{ x: jumpRect.x, y: jumpRect.y, id: 2 }]);
    // 继续朝平台移动直到越过平台中心附近再停
    const centerX = lowest.x + lowest.w / 2 - 22;
    for (let i = 0; i < 40; i++) {
      const p = await me();
      if (p.onGround) break;
      if ((dir > 0 && p.x >= centerX - 40) || (dir < 0 && p.x <= centerX + 40)) break;
      await sleep(60);
    }
    await joyRelease();
    for (let i = 0; i < 50; i++) {
      const p = await me();
      if (p.onGround) { landed = Math.abs(p.y - (lowest.y - 64)) < 4 ? p : null; break; }
      await sleep(80);
    }
    console.log(`尝试${attempt} 落点`, await me(), landed ? '已上平台' : '未上平台');
    if (!landed) await sleep(600);
  }
  assert(shotTaken, '应截到二段跳画面（airJumpsLeft=0）');
  assert(landed, '二段跳后应落到目标平台上');
  assert(landed.airJumpsLeft === 1, '落地后二段跳应重置');
  console.log('✅ 手机尺寸二段跳上平台实测通过', landed);
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
