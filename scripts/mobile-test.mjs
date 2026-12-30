// 手机端无头测试：CDP 模拟横屏触摸视口，验证按钮完整可见、多点触控、跳跃/技能有反应，并截图。
// 用法：node scripts/mobile-test.mjs（需本机有 Chromium/Chrome，可用 CHROME_BIN 指定）
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert';

const PORT = 3457, CDP = 9333, URL = `http://localhost:${PORT}`;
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
assert(CHROME, '未找到 Chromium，可用 CHROME_BIN 指定');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader',
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/starcore-mobile-test', '--window-size=900,450', 'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });

let ws, seq = 0;
const pending = new Map(); const handlers = new Map();
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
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
async function shot(path) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path, Buffer.from(r.data, 'base64'));
  console.log('截图', path);
}
async function touch(type, points) {
  await send('Input.dispatchTouchEvent', { type, touchPoints: points.map(p => ({ x: p.x, y: p.y, id: p.id })) });
}
async function tapRect(sel) {
  const r = await evaluate(`(()=>{const e=document.querySelector('${sel}');const b=e.getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2,w:b.width,h:b.height,bottom:b.bottom,right:b.right}})()`);
  await touch('touchStart', [{ x: r.x, y: r.y, id: 7 }]);
  await sleep(90);
  await touch('touchEnd', []);
  return r;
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
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id); pending.delete(m.id);
      if (m.error) rej(new Error(m.method + ' ' + JSON.stringify(m.error))); else res(m.result);
    } else if (m.method === 'Fetch.requestPaused') {
      // Phaser CDN 在无头环境可能走不通：用本地副本拦截替代（线上代码不变）
      const local = '/tmp/phaser.min.js';
      if (existsSync(local) && m.params.request.url.includes('phaser')) {
        await send('Fetch.fulfillRequest', {
          requestId: m.params.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }],
          body: readFileSync(local).toString('base64'),
        }).catch(() => {});
      } else {
        await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
      }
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
  await sleep(600);
  const lobbyCheck = await evaluate(`(()=>({w:innerWidth,h:innerHeight,vw:visualViewport.width,vh:visualViewport.height,
    fs:!!document.querySelector('#fullscreen-btn'), lobbyH:document.querySelector('#lobby').getBoundingClientRect().height}))()`);
  console.log('大厅视口', lobbyCheck);
  assert(lobbyCheck.fs, '应有全屏按钮');
  await shot('art-src/mobile-lobby.png');

  // 建房 + AI + 准备 + 开始（触摸点击）
  await evaluate(`document.querySelector('#name').value='手机测试'`);
  await tapRect('#create');
  await waitFor(`document.querySelector('#add-bot')`, '进房');
  await tapRect('#add-bot');
  await waitFor(`document.querySelector('#players').textContent.includes('AI')`, 'AI加入');
  await tapRect('#ready');
  await waitFor(`!document.querySelector('#start').disabled`, '可开始');
  await tapRect('#start');
  await waitFor(`document.querySelector('#touch-controls').classList.contains('on') && window.__net.snapshot`, '进入战斗');
  await sleep(900);

  const btnCheck = await evaluate(`(()=>{const ids=['btn-attack','btn-jump','btn-dodge','btn-skill-0','btn-skill-1','btn-skill-2','btn-skill-3'];
    return ids.map(id=>{const b=document.getElementById(id).getBoundingClientRect();
      return{id,w:Math.round(b.width),h:Math.round(b.height),top:Math.round(b.top),bottom:Math.round(b.bottom),left:Math.round(b.left),right:Math.round(b.right)}})})()`);
  console.log('按钮布局 844x390', btnCheck);
  for (const b of btnCheck) {
    assert(b.w >= 56 && b.h >= 56, `${b.id} 触控区应≥56px，实际 ${b.w}x${b.h}`);
    assert(b.top >= 0 && b.bottom <= 390 && b.left >= 0 && b.right <= 844, `${b.id} 应完整在可视区内 ${JSON.stringify(b)}`);
  }
  const me0 = await evaluate(`(()=>{const s=__net.snapshot;const me=s.players.find(p=>p.id===__net.playerId);return{x:me.x,y:me.y,onGround:me.onGround}})()`);
  console.log('出生', me0);

  // 多点触控：摇杆右推 + 同时按跳跃
  const jumpRect = await evaluate(`(()=>{const b=document.getElementById('btn-jump').getBoundingClientRect();return{x:b.x+b.width/2,y:b.y+b.height/2}})()`);
  await touch('touchStart', [{ x: 110, y: 300, id: 1 }, { x: jumpRect.x, y: jumpRect.y, id: 2 }]);
  await sleep(120);
  await touch('touchMove', [{ x: 162, y: 300, id: 1 }, { x: jumpRect.x, y: jumpRect.y, id: 2 }]);
  let minY = 1e9, mid = null;
  for (let i = 0; i < 18; i++) {
    await sleep(60);
    mid = await evaluate(`(()=>{const s=__net.snapshot;const me=s.players.find(p=>p.id===__net.playerId);
      return{x:me.x,y:me.y,vy:me.vy,onGround:me.onGround,stamina:me.stamina,move:__battle.inputState.move,jump:__battle.inputState.jump}})()`);
    minY = Math.min(minY, mid.y);
  }
  mid.minY = minY;
  console.log('摇杆+跳跃同时按', mid);
  assert(mid.x > me0.x + 15, `摇杆应移动角色 ${me0.x} -> ${mid.x}`);
  if (!(mid.minY < me0.y - 25)) { // 偶发被平台/AI 干扰：松开后单独再按一次跳跃验证
    await touch('touchEnd', []); await sleep(500);
    await touch('touchStart', [{ x: jumpRect.x, y: jumpRect.y, id: 2 }]);
    for (let i = 0; i < 14; i++) {
      await sleep(60);
      const cur = await evaluate(`(()=>{const me=__net.snapshot.players.find(p=>p.id===__net.playerId);return{y:me.y}})()`);
      mid.minY = Math.min(mid.minY, cur.y);
    }
    console.log('跳跃重试 minY', mid.minY);
  }
  assert(mid.minY < me0.y - 25, `跳跃应有反应 y ${me0.y} -> minY ${mid.minY}`);
  await touch('touchEnd', []);
  await sleep(900);

  // 技能：点技能2（火球）应进入冷却/产生投射物
  let skillCheck = { cd: 0 };
  for (let i = 0; i < 4 && skillCheck.cd <= 0; i++) {
    await tapRect('#btn-skill-1');
    await sleep(500);
    skillCheck = await evaluate(`(()=>{const s=__net.snapshot;const me=s.players.find(p=>p.id===__net.playerId);
      return{cd:me.cooldowns[1],proj:s.projectiles.length,mp:me.mp,silenced:me.silenced}})()`);
  }
  console.log('技能释放', skillCheck);
  assert(skillCheck.cd > 0, '技能应进入冷却');
  // 普攻键：无消耗连段，应进入连段状态（basicCombo≥1 或连段冷却中）
  await tapRect('#btn-attack');
  await sleep(250);
  const atkCheck = await evaluate(`(()=>{const s=__net.snapshot;const me=s.players.find(p=>p.id===__net.playerId);
    return{combo:me.basicCombo,cd:me.basicCd,indicator:document.querySelector('#btn-attack .combo').textContent}})()`);
  console.log('普攻键', atkCheck);
  assert(atkCheck.combo >= 1 || atkCheck.cd > 0, '普攻键应触发连段');
  // 技能1按钮
  let sk0 = { cd: 0 };
  for (let i = 0; i < 4 && sk0.cd <= 0; i++) {
    await tapRect('#btn-skill-0');
    await sleep(500);
    sk0 = await evaluate(`(()=>{const s=__net.snapshot;const me=s.players.find(p=>p.id===__net.playerId);return{cd:me.cooldowns[0]}})()`);
  }
  console.log('技能1键', sk0);
  assert(sk0.cd > 0, '技能1应进入冷却');

  // 第二种手机尺寸 915x412：按钮仍完整可见（模拟地址栏伸缩后的 resize 重排）
  await send('Emulation.setDeviceMetricsOverride', {
    width: 915, height: 412, deviceScaleFactor: 2, mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 },
  });
  await sleep(700);
  const btnCheck2 = await evaluate(`(()=>{const ids=['btn-attack','btn-jump','btn-dodge','btn-skill-0','btn-skill-3'];
    return{vw:visualViewport.width,vh:visualViewport.height,canvas:[document.querySelector('#game canvas').clientWidth,document.querySelector('#game canvas').clientHeight],
    btns:ids.map(id=>{const b=document.getElementById(id).getBoundingClientRect();return{id,bottom:Math.round(b.bottom),right:Math.round(b.right)}}),vp:{...__viewport,safe:undefined,game:undefined,listeners:undefined},div:[document.getElementById('game').clientWidth,document.getElementById('game').clientHeight],canvasStyle:document.querySelector('#game canvas').getAttribute('style'),scale:[__game.scale.width,__game.scale.height]}})()`);
  console.log('按钮布局 915x412', btnCheck2);
  for (const b of btnCheck2.btns) assert(b.bottom <= 412 && b.right <= 915, `${b.id} 在915x412应完整可见`);
  assert(Math.abs(btnCheck2.canvas[1] - 412) <= 2, `画布高度应等于可视高度，实际 ${btnCheck2.canvas}`);
  await shot('art-src/mobile-battle.png');
  console.log('✅ 手机端测试全部通过');
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
