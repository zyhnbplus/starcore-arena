// 性能探针：手机尺寸进战斗（真人+3AI），分场景采集 rAF 帧间隔/长任务/update耗时
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';

const PORT = 3461, CDP = 9337, URL = `http://localhost:${PORT}`;
const SHOT = process.argv[2] || '';
function findChrome() {
  const cache = homedir() + '/.cache/puppeteer/chrome';
  try { for (const v of readdirSync(cache)) { const p = `${cache}/${v}/chrome-linux64/chrome`; if (existsSync(p)) return p; } } catch {}
  return '/opt/meta-chromium/chrome';
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const server = spawn('node', ['server/index.js'], { cwd: homedir() + '/workspace/starcore-arena', env: { ...process.env, PORT }, stdio: 'ignore' });
const chrome = spawn(findChrome(), ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--disable-webgl',
  '--autoplay-policy=no-user-gesture-required', `--remote-debugging-port=${CDP}`,
  '--user-data-dir=/tmp/starcore-perf', '--window-size=900,450', 'about:blank'], { stdio: 'ignore' });
let ws, seq = 0; const pending = new Map();
function send(method, params = {}) {
  const id = ++seq; ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails).slice(0, 800));
  return r.result.value;
}
async function waitFor(expr, label, timeout = 25000) {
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
      if (m.params.request.url.includes('phaser')) {
        await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/javascript' }],
          body: readFileSync('/tmp/phaser.min.js').toString('base64') }).catch(() => {});
      } else await send('Fetch.continueRequest', { requestId: m.params.requestId }).catch(() => {});
    }
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*phaser*' }] });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 } });
  await send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await send('Page.navigate', { url: URL });
  await waitFor(`window.__game && document.querySelector('#create')`, '大厅加载');
  await sleep(500);
  await evaluate(`document.querySelector('#name').value='安安'`);
  await tapRect('#create');
  await waitFor(`document.querySelector('#add-bot')`, '进房');
  for (let i = 0; i < 3; i++) { await evaluate(`document.querySelector('#add-bot')?.click()`); await sleep(450); }
  await waitFor(`(__net.lobby?.players.length||0)===4`, '4人满房');
  await evaluate(`document.querySelector('#ready')?.click()`);
  await sleep(600);
  console.log('大厅状态', await evaluate(`JSON.stringify(__net.lobby?.players.map(p=>({n:p.name,ai:p.isAI,ready:p.ready})))`));
  await waitFor(`!document.querySelector('#start').disabled`, '可开始');
  await evaluate(`document.querySelector('#start')?.click()`);
  await waitFor(`document.querySelector('#touch-controls').classList.contains('on') && window.__net.snapshot && window.__battle`, '进入战斗');
  await sleep(1200);

  const env = await evaluate(`(()=>{const c=document.querySelector('#game canvas');
    return {dpr:devicePixelRatio, canvasW:c.width, canvasH:c.height, cssW:c.clientWidth, cssH:c.clientHeight,
      renderer:__game.renderer.type===2?'WebGL':'Canvas', quality:__battle.quality, fpsEma:Math.round(__battle.fpsEma),
      interpDelayMs:Math.round(Math.max(66,Math.min(150,__net.snapIntervalEma*2.2))),
      snapIntervalMs:Math.round(__net.snapIntervalEma), audioVoices:__audio._voices, bgm:__audio.bgm}})()`);
  console.log('环境', JSON.stringify(env));

  // 安装探针：rAF 间隔、长任务、BattleScene.update 耗时、输入->本地动作延迟标记
  await evaluate(`(()=>{
    window.__probe={frames:[],long:[],upd:[],on:false};
    let last=performance.now();
    const loop=(t)=>{ if(window.__probe.on) window.__probe.frames.push(t-last); last=t; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    try{ new PerformanceObserver(l=>{for(const e of l.getEntries()) if(window.__probe.on) window.__probe.long.push(Math.round(e.duration));}).observe({entryTypes:['longtask']}); }catch(e){}
    const orig=__battle.update.bind(__battle);
    __battle.update=(time,delta)=>{ const s=performance.now(); orig(time,delta);
      if(window.__probe.on) window.__probe.upd.push(performance.now()-s); };
    // 模拟玩家操作：周期移动/跳跃/普攻/技能
    window.__drive=(on)=>{ clearInterval(window.__driveTimer); if(!on){__battle.keyMove=0;__battle.sendInput(true);return;}
      let dir=1,n=0;
      window.__driveTimer=setInterval(()=>{ n++;
        if(n%14===0) dir=-dir;
        __battle.keyMove=dir; __battle.sendInput(true);
        if(n%5===0){ __battle.keyJump=true; __battle.refreshJump(); setTimeout(()=>{__battle.keyJump=false;__battle.refreshJump();},180); }
        if(n%3===0) __battle.basic();
        if(n%7===0) __battle.cast(n%28===0?3:(n%21===0?2:(n%14===0?1:0)));
      },420); };
    return true; })()`);

  async function scenario(name, setup, secs = 8) {
    await evaluate(setup);
    await evaluate(`__probe.frames=[];__probe.long=[];__probe.upd=[];__probe.on=true;__drive(true);true`);
    await sleep(secs * 1000);
    const r = await evaluate(`(()=>{__probe.on=false;__drive(false);
      const pct=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s.length?Math.round(s[Math.min(s.length-1,Math.floor(s.length*p))]*10)/10:0};
      const avg=a=>a.length?Math.round(a.reduce((x,y)=>x+y,0)/a.length*10)/10:0;
      return {frames:__probe.frames.length, avgMs:avg(__probe.frames), p50:pct(__probe.frames,.5), p95:pct(__probe.frames,.95),
        p99:pct(__probe.frames,.99), maxMs:Math.round(Math.max(...__probe.frames,0)),
        over33:__probe.frames.filter(f=>f>33).length, over50:__probe.frames.filter(f=>f>50).length,
        longTasks:__probe.long.length, longMax:Math.max(...__probe.long,0),
        updAvgMs:avg(__probe.upd), updP95:pct(__probe.upd,.95),
        fpsEma:Math.round(__battle.fpsEma), quality:__battle.quality, voices:__audio._voices};})()`);
    console.log(name, JSON.stringify(r));
    await sleep(600);
    return r;
  }

  // 函数级耗时包装
  await evaluate(`(()=>{
    window.__fn={};
    const wrap=(obj,name,label)=>{const orig=obj[name].bind(obj);obj[name]=(...a)=>{const s=performance.now();const r=orig(...a);
      const d=performance.now()-s;const e=window.__fn[label]||(window.__fn[label]={ms:0,n:0});e.ms+=d;e.n++;return r;};};
    wrap(__battle,'onEvent','onEvent'); wrap(__battle,'burst','burst'); wrap(__battle,'spawnTrail','trail');
    wrap(__battle,'spawnGhost','ghost'); wrap(__battle,'updateSkillButtons','skillBtns');
    wrap(__battle,'updateAuras','auras'); wrap(__net,'sample','sample'); wrap(__audio,'sfx','sfx');
    wrap(__battle,'ring','ring'); wrap(__battle,'slashArc','slashArc');
    return true;})()`);
  if (process.env.SHOT_ONLY) {
    await evaluate(`__drive(true);true`); await sleep(3500);
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(SHOT, Buffer.from(r.data, 'base64')); console.log('截图', SHOT);
    await evaluate(`__drive(false);true`);
  } else {
  await scenario('A 基线(音效开/画质自动)', `__audio.setMuted(false);__audio.unlock();__battle.qualityCheckAt=0;window.__fn={};true`);
  console.log('函数耗时A', await evaluate(`JSON.stringify(Object.fromEntries(Object.entries(__fn).map(([k,v])=>[k,{ms:Math.round(v.ms),n:v.n}])))`));
  await scenario('B 静音', `__audio.setMuted(true);true`);
  await scenario('C 音效开+低画质q0', `__audio.setMuted(false);__battle.quality=0;__battle.qualityCheckAt=performance.now()+1e9;true`);
  await scenario('D 音效开+q2+停粒子', `__battle.quality=2;__battle.emitters.forEach(e=>e.setVisible(false));true`);
  await scenario('E 音效开+q2+粒子开(复测基线)', `__battle.emitters.forEach(e=>e.setVisible(true));window.__fn={};true`);
  console.log('函数耗时E', await evaluate(`JSON.stringify(Object.fromEntries(Object.entries(__fn).map(([k,v])=>[k,{ms:Math.round(v.ms),n:v.n}])))`));
  await evaluate(`__battle.emitters.forEach(e=>e.setVisible(true));__audio.setMuted(false);__battle.qualityCheckAt=0;true`);
  await sleep(800);
  }
  if (SHOT) {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(SHOT, Buffer.from(r.data, 'base64'));
    console.log('截图', SHOT);
  }
} finally {
  try { ws?.close(); } catch {}
  chrome.kill(); server.kill();
}
