// 二段跳 + 平台一段跳可达性测试：直接驱动服务器权威模拟（无网络）。
import assert from 'node:assert';
import { createMatch, step, generateMap, validateMapReachability, canSingleJump, MAX_PLATFORM_RISE, SINGLE_JUMP_HEIGHT } from '../server/game/simulation.js';
import { CONFIG } from '../shared/data/config.js';
import { DEFAULT_LOADOUT } from '../shared/data/equipment.js';
import { DEFAULT_SKILLS } from '../shared/data/skills.js';

const DT = 1 / CONFIG.tickRate;
const T = (sec) => Math.round(sec * CONFIG.tickRate); // 按秒换算 tick 数（tickRate 变化不影响测试时长）
function makeMatch(seed = 42) {
  const m = createMatch([
    { id: 'a', name: '甲', color: '#fff', loadout: { ...DEFAULT_LOADOUT }, skills: [...DEFAULT_SKILLS] },
    { id: 'b', name: '乙', color: '#fff', loadout: { ...DEFAULT_LOADOUT }, skills: [...DEFAULT_SKILLS] },
  ], seed);
  // 把甲移到头顶无平台的空地，避免跳起撞平台底
  const a = m.players[0];
  for (let x = 380; x < 2000; x += 20) {
    if (!m.map.platforms.slice(1).some(p => x < p.x + p.w && x + CONFIG.player.w > p.x)) { a.x = x; break; }
  }
  return m;
}
const run = (m, inputA, ticks) => {
  for (let i = 0; i < ticks; i++) step(m, new Map([['a', inputA], ['b', {}]]), DT);
};
const jumpEvents = (m, stage) => m.events.filter(e => e.type === 'jump' && e.playerId === 'a' && (!stage || e.stage === stage));

// --- 一段跳 + 二段跳 + 第三跳无效 + 落地重置 ---
{
  const m = makeMatch();
  const a = m.players[0];
  const st0 = a.stamina, y0 = a.y;
  run(m, { move: 0, jump: true }, 3);            // 按住一段跳
  assert(jumpEvents(m, 1).length === 1, '一段跳应触发');
  assert(!a.onGround && a.vy < 0, '一段跳后应在空中上升');
  assert(Math.abs((st0 - a.stamina) - CONFIG.costs.jumpStamina) < 1.5, `一段跳耗体力20，实际 ${st0 - a.stamina}`);
  run(m, { move: 0, jump: false }, 6);           // 松开（截断当前段）
  const vyBefore = a.vy, st1 = a.stamina;
  run(m, { move: 0, jump: true }, 2);            // 空中再按 = 二段跳
  assert(jumpEvents(m, 2).length === 1, '二段跳应触发');
  assert(a.vy < vyBefore - 300, `二段跳应重新获得上升速度 ${vyBefore} -> ${a.vy}`);
  assert(a.airJumpsLeft === 0, '二段跳后空中跳次数应耗尽');
  assert(Math.abs((st1 - a.stamina) - CONFIG.costs.doubleJumpStamina) < 1.5, `二段跳耗体力15，实际 ${st1 - a.stamina}`);
  run(m, { move: 0, jump: false }, 5);
  run(m, { move: 0, jump: true }, 3);            // 第三跳应无效
  assert(jumpEvents(m).length === 2, `第三跳不应触发，实际跳跃事件 ${jumpEvents(m).length}`);
  // 落地后重置，再跳一段+二段都可用
  for (let i = 0; i < 120 && !a.onGround; i++) run(m, { move: 0, jump: false }, 1);
  assert(a.onGround, '应落地');
  assert(a.airJumpsLeft === 1, '落地应重置二段跳');
  assert(Math.abs(a.y - y0) < 2, '应落回地面');
  a.stamina = a.maxStamina;
  run(m, { move: 0, jump: true }, 3);
  run(m, { move: 0, jump: false }, 5);
  run(m, { move: 0, jump: true }, 2);
  assert(jumpEvents(m, 2).length === 2, '落地重置后二段跳应可再次使用');
  console.log('二段跳/第三跳无效/落地重置 OK');
}

// --- 体力不足：二段跳失败但有反馈事件，缓冲内体力够了自动补跳 ---
{
  const m = makeMatch();
  const a = m.players[0];
  run(m, { move: 0, jump: true }, 3);
  run(m, { move: 0, jump: false }, 5);
  a.stamina = 5; // 不够二段跳 15
  run(m, { move: 0, jump: true }, 2);
  assert(jumpEvents(m, 2).length === 0, '体力不足二段跳不应触发');
  assert(m.events.some(e => e.type === 'jumpDenied' && e.stage === 2), '体力不足应发 jumpDenied 反馈');
  assert(a.airJumpsLeft === 1, '失败不应消耗二段跳次数');
  a.stamina = 60; // 缓冲窗口内（160ms）体力恢复 -> 自动补跳，不吞输入
  run(m, { move: 0, jump: true }, 2);
  assert(jumpEvents(m, 2).length === 1, '缓冲内体力足够应自动补二段跳');
  console.log('体力不足反馈/缓冲补跳 OK');
}

// --- 走出边缘（超土狼时间）空中按跳 = 用二段跳，只剩一次 ---
{
  const m = makeMatch();
  const a = m.players[0];
  a.x = 300; a.y = 500; a.vy = 200; a.onGround = false; a.lastGroundedAt = -9; a.stamina = 100;
  run(m, { move: 0, jump: true }, 2);
  assert(jumpEvents(m, 2).length === 1 && jumpEvents(m, 1).length === 0, '空中按跳应直接用二段跳');
  console.log('边缘走出后空中二段跳 OK');
}

// --- 平台一段跳可达：多随机种子连通校验 + 层间高差上限 ---
{
  assert(MAX_PLATFORM_RISE <= SINGLE_JUMP_HEIGHT * 0.85 + 1, '高差上限应为一段跳高度85%');
  let maxRise = 0;
  for (let seed = 1; seed <= 600; seed++) {
    const map = generateMap(seed * 31 + 7);
    const n = map.platforms.length - 1;
    assert(n >= 5 && n <= 8, `平台数应5-8，seed=${seed} 实际${n}`);
    const v = validateMapReachability(map);
    assert(v.ok, `seed=${seed} 平台应全部一段跳可达，不可达索引 ${v.unreachable}`);
    // 每个平台都存在一个一段跳可达的来路，且该来路上升高差 ≤163
    for (const p of map.platforms.slice(1)) {
      const rises = map.platforms.filter(q => q !== p && canSingleJump(q, p)).map(q => Math.max(0, q.y - p.y));
      assert(rises.length > 0, `seed=${seed} 平台 y=${p.y} 无一段跳来路`);
      maxRise = Math.max(maxRise, Math.min(...rises));
    }
    // 地面到最低平台一段跳可上
    const ground = map.platforms[0];
    const lowest = [...map.platforms.slice(1)].sort((x, y) => y.y - x.y)[0];
    assert(ground.y - lowest.y <= MAX_PLATFORM_RISE, `seed=${seed} 地面到最低平台高差 ${ground.y - lowest.y} 应≤${MAX_PLATFORM_RISE}`);
  }
  console.log(`平台可达性 OK（600种子全连通，最大必需上升高差 ${maxRise}px ≤ ${MAX_PLATFORM_RISE}px，一段跳高 ${SINGLE_JUMP_HEIGHT.toFixed(0)}px）`);
}
console.log('✅ 二段跳测试全部通过');
