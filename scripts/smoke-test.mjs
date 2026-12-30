// 冒烟测试：起服务器 → 2 名玩家建/加房 → 选装备技能 → 准备 → 开始 → 移动 → 放技能 → 断言。
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import assert from 'node:assert';

const PORT = 3456, URL = `http://localhost:${PORT}`;
const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 50; i++) { try { const r = await fetch(URL + '/healthz'); if (r.ok) return; } catch {} await sleep(200); }
  throw new Error('服务器未启动');
}
function client() {
  const s = io(URL, { transports: ['websocket'] });
  s.snapshots = []; s.lobbyState = null; s.events = [];
  s.on('snapshot', x => s.snapshots.push(x));
  s.on('lobby', x => s.lobbyState = x);
  s.on('events', x => s.events.push(...x));
  return new Promise(res => s.on('connect', () => res(s)));
}
const call = (s, ev, payload) => new Promise(res => s.emit(ev, payload ?? {}, res));

try {
  await waitHealth();
  const home = await (await fetch(URL + '/')).text();
  assert(home.includes('星核平台乱斗'), '首页应包含游戏名');
  const shared = await (await fetch(URL + '/shared/data/skills.js')).text();
  assert(shared.includes('fireball'), 'shared 数据应可被客户端访问');

  const a = await client(), b = await client();
  const created = await call(a, 'createRoom', { name: '甲' });
  assert(created.ok && /^\d{6}$/.test(created.code), '创建房间应返回6位码');
  const joined = await call(b, 'joinRoom', { code: created.code, name: '乙' });
  assert(joined.ok, '加入房间应成功');
  console.log('房间码', created.code);

  a.emit('setLoadout', { loadout: { head: 'iron-helm', chest: 'heavy-armor', weapon: 'long-blade', shoes: 'light-boots' }, skills: ['slash', 'fireball', 'swift', 'frost-nova'] });
  b.emit('setLoadout', { loadout: { head: 'sage-circlet', chest: 'mage-robe', weapon: 'arcane-wand', shoes: 'stamina-boots' }, skills: ['ice-shard', 'heal', 'blink', 'whirlwind'] });
  a.emit('ready', { ready: true }); b.emit('ready', { ready: true });
  await sleep(300);
  assert(a.lobbyState.players.length === 2 && a.lobbyState.players.every(p => p.ready), '大厅应显示2人全准备');

  const started = await call(a, 'start');
  assert(started.ok, '房主开始应成功: ' + JSON.stringify(started));
  await sleep(500);
  assert(a.snapshots.length > 5, '应持续收到快照');
  let snap = a.snapshots.at(-1);
  const meA = snap.players.find(p => p.id === a.id);
  const meB = snap.players.find(p => p.id === b.id);
  assert(meA.maxHp === 155, `重甲+铁盔生命应为155，实际${meA.maxHp}`); // 100+15+40
  assert(meB.maxMp === 125, `法师装法力应为125，实际${meB.maxMp}`);   // 50+头环25+法袍30+奥术杖20
  console.log('初始属性 A hp/mp', meA.hp, meA.mp, 'B hp/mp', meB.hp, meB.mp);
  const x0 = meA.x;
  // A 向右移动 1.2 秒
  const iv = setInterval(() => a.emit('input', { move: 1, jump: false, dodge: false }), 33);
  await sleep(1200); clearInterval(iv);
  snap = a.snapshots.at(-1);
  const moved = snap.players.find(p => p.id === a.id);
  assert(moved.x > x0 + 80, `移动后 x 应增加: ${x0} -> ${moved.x}`);
  console.log('移动', x0, '->', moved.x);
  // 跳跃耗体力
  const st0 = moved.stamina;
  a.emit('input', { move: 0, jump: true, dodge: false });
  await sleep(120);
  a.emit('input', { move: 0, jump: false, dodge: false });
  await sleep(200);
  snap = a.snapshots.at(-1);
  console.log('跳跃后体力', st0, '->', snap.players.find(p => p.id === a.id).stamina);
  // 放增益技能 swift：扣蓝 + 冷却
  const mp0 = snap.players.find(p => p.id === a.id).mp;
  const cast = await call(a, 'skill', { slot: 2 });
  assert(cast.ok, '放技能应成功');
  await sleep(300);
  snap = a.snapshots.at(-1);
  const after = snap.players.find(p => p.id === a.id);
  assert(after.mp < mp0, `技能应扣蓝: ${mp0} -> ${after.mp}`);
  assert(after.cooldowns[2] > 0, '技能应进入冷却');
  assert(after.speed > 200, `疾风步应加速: speed=${after.speed}`);
  console.log('技能扣蓝', mp0, '->', after.mp, '冷却', after.cooldowns[2], '移速', after.speed);
  // 冷却中再放应失败
  const again = await call(a, 'skill', { slot: 2 });
  assert(!again.ok, '冷却中放技能应被拒绝');
  // 火球投射物
  const fb = await call(a, 'skill', { slot: 1 });
  assert(fb.ok, '火球应成功');
  await sleep(250);
  assert(a.snapshots.some(s => s.projectiles.length > 0), '应广播投射物');
  console.log('投射物广播 OK，快照总数', a.snapshots.length);
  a.close(); b.close();
  console.log('✅ 冒烟测试全部通过');
} finally {
  server.kill();
}
