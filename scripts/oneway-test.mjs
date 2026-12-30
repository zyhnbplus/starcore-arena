// 单向平台测试：上升穿台不挡、一段跳直接上顶、落顶站稳、侧面穿过、
// 下落穿台（下+跳）、地面实心、AI 穿台上台/下落穿台追击。直接驱动服务器模拟。
import assert from 'node:assert';
import { createMatch, step } from '../server/game/simulation.js';
import { createBrain, updateBots } from '../server/game/ai.js';
import { CONFIG } from '../shared/data/config.js';
import { DEFAULT_LOADOUT } from '../shared/data/equipment.js';
import { DEFAULT_SKILLS } from '../shared/data/skills.js';

const DT = 1 / CONFIG.tickRate;
const T = (sec) => Math.round(sec * CONFIG.tickRate); // 按秒换算 tick 数（tickRate 变化不影响测试时长）
const PH = CONFIG.player.h;
// 固定地图：地面 y800 + 一块平台 y660（层差140，一段跳约193可直接上）
function makeMatch() {
  const m = createMatch([
    { id: 'a', name: '甲', color: '#fff', loadout: { ...DEFAULT_LOADOUT }, skills: [...DEFAULT_SKILLS] },
    { id: 'b', name: '乙', color: '#fff', loadout: { ...DEFAULT_LOADOUT }, skills: [...DEFAULT_SKILLS] },
  ], 42);
  m.map.platforms = [
    { x: 350, y: 800, w: 1700, h: 40, ground: true },
    { x: 900, y: 660, w: 420, h: 24 },
  ];
  const [a, b] = m.players;
  a.x = 1060; a.y = 800 - PH; a.vx = 0; a.vy = 0; a.onGround = true; a.support = m.map.platforms[0];
  b.x = 1800; b.y = 800 - PH; b.onGround = true; b.support = m.map.platforms[0];
  return m;
}
const run = (m, inputA, ticks, inputB = {}) => {
  for (let i = 0; i < ticks; i++) step(m, new Map([['a', inputA], ['b', inputB]]), DT);
};

// --- 一段跳直接穿台上顶：头顶正上方有平台也不挡，不用二段跳 ---
{
  const m = makeMatch();
  const a = m.players[0];
  let crossedTop = false, minBottom = 1e9;
  for (let i = 0; i < T(3); i++) {
    step(m, new Map([['a', { move: 0, jump: true }], ['b', {}]]), DT); // 长按一段跳
    minBottom = Math.min(minBottom, a.y + PH);
    if (a.y + PH < 660) crossedTop = true; // 脚底穿过平台顶面
    if (a.onGround && i > 5) break;
  }
  assert(crossedTop, `上升应穿过平台顶面，脚底最高到 ${minBottom}`);
  assert(a.onGround && Math.abs(a.y - (660 - PH)) < 1, `应落顶站立 y=${a.y} 期望 ${660 - PH}`);
  assert(a.support === m.map.platforms[1], '承托应为该平台');
  const jumps = m.events.filter(e => e.type === 'jump' && e.playerId === 'a');
  assert(jumps.length === 1 && jumps[0].stage === 1, `只用一段跳，实际 ${JSON.stringify(jumps.map(j => j.stage))}`);
  // 站立稳定不抖
  const y0 = a.y;
  run(m, { move: 0, jump: false }, T(1));
  assert(a.onGround && a.y === y0, `站立应稳定 y ${y0} -> ${a.y}`);
  // 平台上横走不掉、边缘站立正常
  a.x = 900 + 420 - CONFIG.player.w + 20; // 脚下只剩小半重叠
  run(m, { move: 0, jump: false }, T(0.34));
  assert(a.onGround && Math.abs(a.y - (660 - PH)) < 1, '边缘站立应承托');
  console.log('一段跳穿台上顶/落顶站稳/边缘站立 OK');
}

// --- 侧面穿过：脚底低于平台顶时横移进平台不被挡、不被吸上顶 ---
{
  const m = makeMatch();
  const a = m.players[0];
  a.x = 820; a.y = 660 - PH + 34; a.vy = 0; a.onGround = false; a.support = null; // 脚底在顶面下34px
  let maxX = a.x;
  for (let i = 0; i < T(0.85); i++) { run(m, { move: 1, jump: false }, 1); maxX = Math.max(maxX, a.x); }
  assert(maxX > 960, `侧面应穿进平台内部，x 最大 ${maxX}`);
  assert(a.y > 660 - PH + 10, `脚底低于顶面不应被吸上顶 y=${a.y}`);
  console.log('侧面穿过 OK');
}

// --- 高速下落落顶不穿透 ---
{
  const m = makeMatch();
  const a = m.players[0];
  a.x = 1060; a.y = 660 - PH - 120; a.vy = 1350; a.onGround = false; a.support = null;
  run(m, { move: 0, jump: false }, T(0.4));
  assert(a.onGround && Math.abs(a.y - (660 - PH)) < 1, `高速下落应落顶不穿透 y=${a.y}`);
  console.log('高速下落不穿透 OK');
}

// --- 下落穿台：下+跳掉到地面，不耗体力/二段跳；地面上按无效 ---
{
  const m = makeMatch();
  const a = m.players[0];
  a.y = 660 - PH; a.onGround = true; a.support = m.map.platforms[1];
  const st0 = a.stamina;
  run(m, { move: 0, jump: true, down: true }, T(0.07));
  assert(m.events.some(e => e.type === 'dropThrough' && e.playerId === 'a'), '应触发下落穿台事件');
  assert(!m.events.some(e => e.type === 'jump' && e.playerId === 'a'), '穿台不应算跳跃');
  run(m, { move: 0, jump: false, down: true }, T(2));
  assert(a.onGround && Math.abs(a.y - (800 - PH)) < 1, `应掉落到地面 y=${a.y}`);
  assert(a.stamina >= st0 - 0.5, `穿台不耗体力 ${st0} -> ${a.stamina}`);
  assert(a.airJumpsLeft === 1, '穿台不耗二段跳');
  // 地面上 下+跳：地面实心不可穿，应正常起跳
  m.events.length = 0;
  run(m, { move: 0, jump: false, down: false }, T(0.1));
  run(m, { move: 0, jump: true, down: true }, T(0.1));
  assert(m.events.some(e => e.type === 'jump' && e.stage === 1), '地面上下+跳应正常起跳');
  assert(!m.events.some(e => e.type === 'dropThrough'), '地面不可穿台');
  console.log('下落穿台/地面不可穿 OK');
}

// --- 地面实心：侧面撞地面被挡 ---
{
  const m = makeMatch();
  const a = m.players[0];
  a.x = 260; a.y = 800 - PH + 30; a.vy = 0; a.onGround = false; a.support = null; // 与地面侧面同高
  for (let i = 0; i < T(1); i++) { a.y = 800 - PH + 30; a.vy = -50; run(m, { move: 1, jump: false }, 1); }
  assert(a.x + CONFIG.player.w <= 352, `地面侧面应挡住，x=${a.x}`);
  console.log('地面实心侧面 OK');
}

// --- AI 穿台上台：目标在平台上，AI 在正下方一段跳穿台上去 ---
{
  const m = makeMatch();
  const [a, b] = m.players;
  b.x = 1060; b.y = 660 - PH; b.onGround = true; b.support = m.map.platforms[1]; // 目标在台上
  const brain = createBrain('hard');
  brain.nextSkillAt = 1e9; brain.nextBasicAt = 1e9; brain.nextThinkAt = 0;
  const brains = new Map([['a', brain]]);
  let landedOnPlatform = false;
  for (let i = 0; i < T(5); i++) {
    const inputs = new Map([['b', {}]]);
    updateBots(m, brains, inputs, () => ({ ok: false }), () => {});
    step(m, inputs, DT);
    if (a.onGround && Math.abs(a.y - (660 - PH)) < 2) { landedOnPlatform = true; break; }
  }
  assert(landedOnPlatform, `AI 应穿台上到平台，AI 位置 ${a.x},${a.y}`);
  console.log('AI 穿台上台 OK');
}

// --- AI 下落穿台：AI 在台上、目标在正下方地面，用下+跳穿台下去 ---
{
  const m = makeMatch();
  const [a, b] = m.players;
  a.y = 660 - PH; a.onGround = true; a.support = m.map.platforms[1];
  b.x = 1060; // 目标在正下方地面
  const brain = createBrain('hard');
  brain.nextSkillAt = 1e9; brain.nextBasicAt = 1e9; brain.nextThinkAt = 0;
  const brains = new Map([['a', brain]]);
  let sawDrop = false, reachedGround = false;
  for (let i = 0; i < T(5); i++) {
    const inputs = new Map([['b', {}]]);
    updateBots(m, brains, inputs, () => ({ ok: false }), () => {});
    if (inputs.get('a')?.down) sawDrop = true;
    step(m, inputs, DT);
    if (a.onGround && Math.abs(a.y - (800 - PH)) < 2) { reachedGround = true; break; }
  }
  assert(sawDrop, 'AI 应使用下+跳下落穿台');
  assert(reachedGround, `AI 应下到地面追击，AI 位置 ${a.x},${a.y}`);
  console.log('AI 下落穿台 OK');
}
console.log('✅ 单向平台测试全部通过');
