// AI 陪练测试：单人建房 → 加AI → 准备开始 → AI 移动/放技能 → 双方互伤 → 移除/难度/上限校验。
import { spawn } from 'node:child_process';
import { io } from 'socket.io-client';
import assert from 'node:assert';

const PORT = 3458, URL = `http://localhost:${PORT}`;
const server = spawn('node', ['server/index.js'], { env: { ...process.env, PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitHealth() {
  for (let i = 0; i < 50; i++) { try { const r = await fetch(URL + '/healthz'); if (r.ok) return; } catch {} await sleep(200); }
  throw new Error('服务器未启动');
}
function client() {
  const s = io(URL, { transports: ['websocket'] });
  s.snapshots = []; s.lobbyState = null; s.events = []; s.matchEnd = null;
  s.on('snapshot', x => s.snapshots.push(x));
  s.on('lobby', x => s.lobbyState = x);
  s.on('events', x => s.events.push(...x));
  s.on('matchEnd', x => s.matchEnd = x);
  return new Promise(res => s.on('connect', () => res(s)));
}
const call = (s, ev, payload) => new Promise(res => s.emit(ev, payload ?? {}, res));

try {
  await waitHealth();
  const a = await client();
  const created = await call(a, 'createRoom', { name: '真人' });
  assert(created.ok, '建房应成功');

  // 非法难度回退普通；添加 AI 后自动准备、随机配装
  const added = await call(a, 'addBot', { difficulty: 'hard' });
  assert(added.ok && added.botId, '房主添加AI应成功: ' + JSON.stringify(added));
  await sleep(300);
  let lobby = a.lobbyState;
  assert(lobby.players.length === 2, '大厅应有真人+AI共2名');
  const botLobby = lobby.players.find(p => p.isAI);
  assert(botLobby && botLobby.ready && botLobby.difficulty === 'hard', 'AI应自动准备且难度为困难');
  assert(botLobby.skills.length === 4 && new Set(botLobby.skills).size === 4, 'AI应随机选4张不重复技能');
  assert(Object.keys(botLobby.loadout).length === 4, 'AI应随机选4槽装备');
  console.log('AI大厅', botLobby.name, botLobby.difficulty, botLobby.skills.join(','));

  // 改难度 + 再加两个填满 + 第四个应被拒
  const diff = await call(a, 'setBotDifficulty', { botId: botLobby.id, difficulty: 'normal' });
  assert(diff.ok, '改AI难度应成功');
  assert((await call(a, 'addBot', { difficulty: 'easy' })).ok, '加第2个AI应成功');
  assert((await call(a, 'addBot', {})).ok, '加第3个AI应成功');
  const overflow = await call(a, 'addBot', {});
  assert(!overflow.ok, '超过4人添加AI应被拒绝');
  await sleep(300);
  assert(a.lobbyState.players.length === 4, '房间应满员4名');
  // 移除一个 AI 再加回普通难度（保持单人+AI对战干净：移除多余两个）
  const bots = a.lobbyState.players.filter(p => p.isAI);
  for (const b of bots.slice(1)) assert((await call(a, 'removeBot', { botId: b.id })).ok, '移除AI应成功');
  await sleep(300);
  assert(a.lobbyState.players.length === 2, '移除后应剩真人+1个AI');
  console.log('添加/移除/难度/上限校验 OK');

  // 真人配装准备，单人+AI 开始
  a.emit('setLoadout', { loadout: { head: 'iron-helm', chest: 'heavy-armor', weapon: 'long-blade', shoes: 'light-boots' }, skills: ['slash', 'fireball', 'swift', 'frost-nova'] });
  a.emit('ready', { ready: true });
  await sleep(300);
  const started = await call(a, 'start');
  assert(started.ok, '单人+AI开始应成功: ' + JSON.stringify(started));
  await sleep(600);
  let snap = a.snapshots.at(-1);
  const me0 = snap.players.find(p => p.id === a.id);
  const bot0 = snap.players.find(p => p.isAI);
  assert(bot0, '快照应包含AI玩家且带isAI标识');
  console.log('开局 真人x', me0.x, 'AIx', bot0.x, 'AI技能', bot0.skills.join(','));

  // 真人向右冲向 AI 并周期性放技能；观察 AI 移动、放技能、双方掉血（最多等 45 秒）
  const botStartX = bot0.x;
  let botMoved = false, botCast = false, meHurt = false, botHurt = false;
  const iv = setInterval(() => {
    const s = a.snapshots.at(-1);
    const me = s?.players.find(p => p.id === a.id), bot = s?.players.find(p => p.isAI);
    if (!me || !bot) return;
    const dx = bot.x - me.x, dy = bot.y - me.y;
    a.emit('input', {
      move: Math.abs(dx) > 70 ? Math.sign(dx) : 0,
      jump: (dy < -70 && Math.random() < 0.5) || Math.random() < 0.04,
      dodge: false,
    });
  }, 50);
  const castIv = setInterval(async () => {
    const s = a.snapshots.at(-1); if (!s) return;
    const me = s.players.find(p => p.id === a.id), bot = s.players.find(p => p.isAI);
    if (!me?.alive || !bot?.alive) return;
    const dist = Math.abs(bot.x - me.x);
    if (dist < 150) await call(a, 'skill', { slot: 0 });       // 星刃斩
    else if (dist < 260) await call(a, 'skill', { slot: 3 });  // 寒霜新星
    else if (dist < 760) await call(a, 'skill', { slot: 1 });  // 火球
  }, 650);
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && !(botMoved && botCast && meHurt && botHurt) && !a.matchEnd) {
    await sleep(400);
    snap = a.snapshots.at(-1); if (!snap) continue;
    const me = snap.players.find(p => p.id === a.id), bot = snap.players.find(p => p.isAI);
    if (Math.abs(bot.x - botStartX) > 120) botMoved = true;
    if (a.events.some(e => e.type === 'skill' && e.playerId === bot.id)) botCast = true;
    if (me.hp < me.maxHp) meHurt = true;
    if (bot.hp < bot.maxHp) botHurt = true;
  }
  clearInterval(iv); clearInterval(castIv);
  snap = a.snapshots.at(-1);
  const me = snap.players.find(p => p.id === a.id), bot = snap.players.find(p => p.isAI);
  console.log(`战斗结果 AI移动=${botMoved} AI放技能=${botCast} 真人掉血=${meHurt}(${me.hp}/${me.maxHp}) AI掉血=${botHurt}(${bot.hp}/${bot.maxHp}) AI伤害输出=${bot.damageDealt}`);
  assert(botMoved, 'AI应主动移动接近');
  assert(botCast, 'AI应释放技能');
  assert(botHurt, '真人应能对AI造成伤害');
  assert(meHurt, 'AI应能对真人造成伤害');

  // 重开：AI 保留并重新配装自动准备（若对局已结束才可 restart 回大厅）
  if (a.matchEnd) {
    const rs = await call(a, 'restart');
    assert(rs.ok, '重开应成功');
    await sleep(300);
    const kept = a.lobbyState.players.find(p => p.isAI);
    assert(kept && kept.ready, '重开后AI应保留并自动准备');
    console.log('重开保留AI OK，新技能', kept.skills.join(','));
  } else {
    console.log('对局未结束，跳过重开断言（restart 逻辑由代码路径覆盖）');
  }
  a.close();

  // 单元断言：结算重开保留AI并重新配装；真人全走房间解散
  const { Room, rooms } = await import('../server/game/room.js');
  const fakeIo = { to: () => ({ emit() {} }) };
  const fakeSocket = { id: 'host-1', join() {}, data: {} };
  const room = new Room(fakeIo, fakeSocket, '房主');
  assert(room.addBot('host-1', 'easy').ok, '单元：添加AI');
  const skillsBefore = [...room.players.values()].find(p => p.isAI).skills.join(',');
  room.phase = 'finished';
  assert(room.restart('host-1').ok, '单元：重开应成功');
  const keptBot = [...room.players.values()].find(p => p.isAI);
  assert(keptBot && keptBot.ready && keptBot.skills.length === 4, '单元：重开后AI保留/自动准备/重新配装');
  console.log('单元重开保留AI OK，技能', skillsBefore, '->', keptBot.skills.join(','));
  room.disconnect('host-1');
  assert(!rooms.has(room.code), '单元：无在线真人时房间应解散');
  console.log('单元断线解散 OK');

  console.log('✅ AI陪练测试全部通过');
} finally {
  server.kill();
}
