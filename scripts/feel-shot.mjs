// 打击感截图：手机横屏视口真实开局（建房+AI），点普攻连段，
// 再用战斗事件触发击杀播报/连击画面与结算面板截图（art-src/feel-battle.png、feel-result.png）。
// 用法：node scripts/feel-shot.mjs（需 Chromium，可用 CHROME_BIN 指定；Phaser 本地副本在 /tmp/phaser.min.js 时自动拦截）
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert';

const PORT = 3458, CDP = 9334, URL = `http://localhost:${PORT}`;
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
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/starcore-feel-shot', '--window-size=900,450', 'about:blank'],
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

  // 音频断言：手势后已解锁、合成函数无报错、静音开关可用
  const audioCheck = await evaluate(`(()=>{const a=window.__audio; a.unlock();
    const names=['swing','hit','hitHeavy','jump','doubleJump','land','dodge','skill','hurt','kill','fall','click','ready','countdown','start','victory','defeat','heartbeat','denied'];
    const played=names.filter(n=>a.sfx(n,{stage:2,skillId:'fireball'})).length;
    return {unlocked:a.unlocked, bgm:a.bgm, played, muted:a.muted, muteBtn:document.querySelector('#mute-btn').textContent}})()`);
  console.log('音频检查', audioCheck);
  assert(audioCheck.unlocked, 'AudioContext 应在手势后解锁');
  assert(audioCheck.played >= 10, `多数音效合成应实际发出，实际 ${audioCheck.played}`);

  // 真实点普攻三段（间隔>段间冷却、<连段窗口）
  for (let i = 0; i < 3; i++) { await tapRect('#btn-attack'); await sleep(430); }
  const comboCheck = await evaluate(`(()=>{const me=__net.snapshot.players.find(p=>p.id===__net.playerId);
    return {combo:me.basicCombo, indicator:document.querySelector('#btn-attack .combo').textContent,
      btns:['btn-attack','btn-jump','btn-dodge','btn-skill-0','btn-skill-1','btn-skill-2','btn-skill-3'].map(id=>{
        const b=document.getElementById(id).getBoundingClientRect();
        return {id,w:Math.round(b.width),bottom:Math.round(b.bottom),right:Math.round(b.right)}})}})()`);
  console.log('普攻连段', comboCheck);
  for (const b of comboCheck.btns) assert(b.w >= 56 && b.bottom <= 390 && b.right <= 844, `${b.id} 应完整可见 ${JSON.stringify(b)}`);

  // 触发连击 + 双杀播报画面（走真实 onEvent 表现路径）
  await evaluate(`(()=>{
    const me=__net.snapshot.players.find(p=>p.id===__net.playerId);
    const foe=__net.snapshot.players.find(p=>p.id!==__net.playerId);
    for (let i=0;i<4;i++) __battle.onEvent({type:'damage',targetId:foe.id,attackerId:me.id,amount:12+i*6,source:'basic',stage:2,x:foe.x,y:foe.y,dir:1});
    __battle.onEvent({type:'eliminated',playerId:foe.id,byId:me.id,reason:'hp'});
    __battle.onEvent({type:'eliminated',playerId:foe.id,byId:me.id,reason:'hp'});
    return true; })()`);
  await sleep(420);
  const bannerCheck = await evaluate(`(()=>({banner:__battle.banner.text, sub:__battle.bannerSub.text,
    combo:__battle.comboText.text, slow:__battle.tweens.timeScale}))()`);
  console.log('播报检查', bannerCheck);
  assert(bannerCheck.banner.includes('双'), '应显示双杀播报');
  await shot('art-src/feel-battle.png');
  await sleep(900);

  // 结算面板（胜者+MVP+再来一局）
  await evaluate(`(()=>{
    const me=__net.snapshot.players.find(p=>p.id===__net.playerId);
    const foe=__net.snapshot.players.find(p=>p.id!==__net.playerId);
    __battle.onMatchEnd({winnerId:me.id,reason:'elimination',players:[
      {id:me.id,name:me.name,isAI:false,kills:3,damageDealt:186,hp:88,alive:true},
      {id:foe.id,name:foe.name,isAI:true,difficulty:'normal',kills:1,damageDealt:97,hp:0,alive:false}]});
    return true; })()`);
  await sleep(700);
  const resultCheck = await evaluate(`(()=>({on:document.querySelector('#result-panel').classList.contains('on'),
    title:document.querySelector('#result-title').textContent,
    lines:document.querySelector('#result-lines').textContent,
    again:document.querySelector('#result-again').textContent}))()`);
  console.log('结算检查', resultCheck);
  assert(resultCheck.on && resultCheck.lines.includes('MVP'), '结算应显示 MVP');
  await shot('art-src/feel-result.png');
  assert(pageErrors.length === 0, '页面不应有未捕获异常: ' + pageErrors.join(' | '));
  console.log('✅ 打击感截图脚本全部通过');
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
