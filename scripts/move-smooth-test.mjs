// 移动平滑度实测：手机尺寸进战斗，记录本地角色渲染位置序列，
// 统计稳态奔跑时帧间速度的抖动（CV / 速度突变 / 停滞帧）与输入响应延迟。
// 用法：node scripts/move-smooth-test.mjs [截图路径]
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert';

const PORT = 3463, CDP = 9339, URL = `http://localhost:${PORT}`;
const SHOT = process.argv[2] || 'art-src/move-smooth.png';
function findChrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cache = homedir() + '/.cache/puppeteer/chrome';
  try { for (const v of readdirSync(cache)) { const p = `${cache}/${v}/chrome-linux64/chrome`; if (existsSync(p)) return p; } } catch {}
  return ['/usr/bin/chromium', '/usr/bin/google-chrome', '/opt/meta-chromium/chrome'].find(p => existsSync(p));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT }, stdio: 'ignore' });
const chrome = spawn(findChrome(), ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-webgl',
  `--remote-debugging-port=${CDP}`, '--user-data-dir=/tmp/starcore-move-smooth', '--window-size=900,450', 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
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
  ws.onmessage = async (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id); pending.delete(m.id);
      if (m.error) rej(new Error(JSON.stringify(m.error))); else res(m.result);
    } else if (m.method === 'Fetch.requestPaused') {
      if (existsSync('/tmp/phaser.min.js') && m.params.request.url.includes('phaser')) {
        await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }],
          body: readFileSync('/tmp/phaser.min.js').toString('base64') }).catch(() => {});
      } else await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*phaser*' }] });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 1, mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  await send('Page.navigate', { url: URL });
  await waitFor(`window.__game && document.querySelector('#create')`, '大厅加载');
  await sleep(500);
  await evaluate(`document.querySelector('#name').value='平滑测试'`);
  await tapRect('#create');
  await waitFor(`document.querySelector('#add-bot')`, '进房');
  // 简单 AI 干扰最小；选难度若有控件则设置
  await evaluate(`(()=>{const s=document.querySelector('#bot-difficulty')||document.querySelector('select');if(s){s.value='easy';s.dispatchEvent(new Event('change',{bubbles:true}));}return true})()`);
  await tapRect('#add-bot');
  await waitFor(`document.querySelector('#players').textContent.includes('AI')`, 'AI加入');
  await tapRect('#ready');
  await waitFor(`!document.querySelector('#start').disabled`, '可开始');
  await tapRect('#start');
  await waitFor(`document.querySelector('#touch-controls').classList.contains('on') && window.__net.snapshot && window.__battle`, '进入战斗');
  await sleep(1000);

  if (process.env.LATENCY_MS) { // 模拟上行延迟：input 延迟发出，验证预测不橡皮筋
    const ms = Number(process.env.LATENCY_MS);
    await evaluate(`(()=>{const orig=__net.socket.emit.bind(__net.socket);
      __net.socket.emit=(ev,...a)=>{ if(ev==='input') setTimeout(()=>orig(ev,...a),${ms}); else orig(ev,...a); };
      return true})()`);
    console.log('模拟上行延迟 ms', ms);
  }
  // 记录探针：每 rAF 记录渲染位置/服务器位置/输入/相机
  await evaluate(`(()=>{
    window.__track={rows:[],on:false,marks:{}};
    const loop=(t)=>{
      if(window.__track.on){
        const v=__battle.views.get(__net.playerId);
        const me=__net.snapshot?.players.find(p=>p.id===__net.playerId);
        if(v&&me) window.__track.rows.push({t:Math.round(t*10)/10,x:v.cont.x,y:v.cont.y,
          sx:me.x,sy:me.y,vx:me.vx,vy:me.vy,move:__battle.inputState.move,
          camX:__battle.camCenter?__battle.camCenter.x:0,
          predX:__battle.pred?__battle.pred.x:null,predY:__battle.pred?__battle.pred.y:null,
          err:__battle.predErr??null});
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    return true; })()`);

  async function phase(name, setup, ms) {
    await evaluate(`__track.rows=[];__track.on=true;${setup};true`);
    await sleep(ms);
    const rows = await evaluate(`(()=>{__track.on=false;return __track.rows})()`);
    return { name, rows };
  }
  const settle = await phase('settle', `__battle.keyMove=0;__battle.sendInput(true)`, 700);
  const runR = await phase('runRight', `__track.marks.runR=performance.now();__battle.keyMove=1;__battle.sendInput(true)`, 2000);
  const stop = await phase('stop', `__battle.keyMove=0;__battle.sendInput(true)`, 900);
  const runL = await phase('runLeft', `__battle.keyMove=-1;__battle.sendInput(true)`, 1800);
  // 跳跃中移动
  const jump = await phase('jumpRun', `__battle.keyMove=1;__battle.sendInput(true);__battle.keyJump=true;__battle.refreshJump();
    setTimeout(()=>{__battle.keyJump=false;__battle.refreshJump();},260)`, 1600);
  await evaluate(`__battle.keyMove=0;__battle.sendInput(true);true`);
  await sleep(500);

  function stats(rows, { dir = 1, skipMs = 500, tailMs = 200 } = {}) {
    if (rows.length < 10) return { frames: rows.length };
    const t0 = rows[0].t, t1 = rows[rows.length - 1].t;
    const seg = rows.filter(r => r.t - t0 >= skipMs && t1 - r.t >= tailMs);
    const vels = [], dts = [];
    for (let i = 1; i < seg.length; i++) {
      const dt = (seg[i].t - seg[i - 1].t) / 1000;
      if (dt <= 0 || dt > 0.1) continue;
      dts.push(dt * 1000);
      vels.push(dir * (seg[i].x - seg[i - 1].x) / dt);
    }
    const mean = vels.reduce((a, b) => a + b, 0) / vels.length;
    const sd = Math.sqrt(vels.reduce((a, v) => a + (v - mean) ** 2, 0) / vels.length);
    const dv = []; for (let i = 1; i < vels.length; i++) dv.push(Math.abs(vels[i] - vels[i - 1]));
    const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 10) / 10 : 0; };
    return {
      frames: seg.length, dist: Math.round(dir * (seg[seg.length - 1].x - seg[0].x)),
      frameMsAvg: Math.round(dts.reduce((a, b) => a + b, 0) / dts.length * 10) / 10,
      velMean: Math.round(mean), velSd: Math.round(sd * 10) / 10,
      velCV: Math.round(sd / Math.abs(mean) * 1000) / 1000,
      velP5: pct(vels, 0.05), velP95: pct(vels, 0.95),
      dvP95: pct(dv, 0.95), dvMax: Math.round(Math.max(...dv, 0)),
      stallFrames: vels.filter(v => v < mean * 0.35).length,
      surgeFrames: vels.filter(v => v > mean * 1.65).length,
      reverseFrames: vels.filter(v => v < -10).length,
    };
  }
  // 输入响应延迟：runRight 段内从首帧到渲染速度 >60px/s 的时间（近似，含探针启动误差）
  function responseMs(rows) {
    for (let i = 1; i < rows.length; i++) {
      const dt = (rows[i].t - rows[i - 1].t) / 1000;
      if (dt > 0 && (rows[i].x - rows[i - 1].x) / dt > 60) return Math.round(rows[i].t - rows[0].t);
    }
    return -1;
  }
  const out = {
    tickSnapIntervalMs: await evaluate(`Math.round(__net.snapIntervalEma)`),
    runRight: stats(runR.rows, { dir: 1 }),
    runLeft: stats(runL.rows, { dir: -1 }),
    responseMs: responseMs(runR.rows),
    jumpMinY: Math.round(Math.min(...jump.rows.map(r => r.y))),
    jumpStartY: Math.round(jump.rows[0]?.y ?? 0),
    predErrMax: Math.round(Math.max(0, ...runR.rows.map(r => r.err ?? 0)) * 10) / 10,
  };
  console.log('移动平滑度', JSON.stringify(out, null, 1));
  // 截图：再跑起来截一张
  await evaluate(`__battle.keyMove=1;__battle.sendInput(true);true`);
  await sleep(900);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));
  console.log('截图', SHOT);
  await evaluate(`__battle.keyMove=0;__battle.sendInput(true);true`);
  assert(out.runRight.frames > 30, '应采集到足够帧');
  assert(out.runRight.dist > 200, `稳态段应移动足够距离，实际 ${out.runRight.dist}`);
  console.log('✅ 移动平滑度测量完成');
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
