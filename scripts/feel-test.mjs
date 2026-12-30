// 打击感批次测试：普攻三段连斩（服务端权威）+ AI 普攻 + 音频模块降级。
import assert from 'node:assert';
import { createMatch, step, basicAttack } from '../server/game/simulation.js';
import { createBrain, updateBots } from '../server/game/ai.js';
import { CONFIG, damageAfterDefense } from '../shared/data/config.js';
import { DEFAULT_LOADOUT } from '../shared/data/equipment.js';
import { DEFAULT_SKILLS } from '../shared/data/skills.js';

const DT = 1 / CONFIG.tickRate;
const T = (sec) => Math.round(sec * CONFIG.tickRate); // 按秒换算 tick 数（tickRate 变化不影响测试时长）
function makeMatch(loadoutA = { ...DEFAULT_LOADOUT }, extraB = {}) {
  const m = createMatch([
    { id: 'a', name: '甲', color: '#fff', loadout: loadoutA, skills: [...DEFAULT_SKILLS] },
    { id: 'b', name: '乙', color: '#fff', loadout: { ...DEFAULT_LOADOUT }, skills: [...DEFAULT_SKILLS], ...extraB },
  ], 42);
  const [a, b] = m.players;
  a.x = 1000; a.y = 800 - CONFIG.player.h; a.facing = 1;
  b.x = 1064; b.y = a.y; b.facing = -1; // 乙在甲正前方普攻范围内
  return m;
}
const advance = (m, sec) => { for (let i = 0; i < Math.round(sec / DT); i++) step(m, new Map(), DT); };

// --- 三段连斩：伤害递增 6/7/10（经防御与装备修正）、第三段击退、段间冷却 ---
{
  const m = makeMatch();
  const [a, b] = m.players;
  const expected = CONFIG.basicAttack.damages.map(d =>
    damageAfterDefense(d * (1 + a.basicDmgPct / 100), b.baseDefense));
  let hp = b.hp;
  for (let stage = 1; stage <= 3; stage++) {
    const r = basicAttack(m, 'a');
    assert(r.ok && r.stage === stage && r.hits === 1, `第${stage}段应命中，实际 ${JSON.stringify(r)}`);
    assert(hp - b.hp === expected[stage - 1], `第${stage}段伤害应为 ${expected[stage - 1]}，实际 ${hp - b.hp}`);
    hp = b.hp;
    // 段间冷却内立刻再按应被拒
    assert(!basicAttack(m, 'a').ok, '普攻冷却中应拒绝');
    if (stage < 3) advance(m, 0.4);
  }
  assert(b.vx > 200, `第三段应击退，乙 vx=${b.vx}`);
  assert(m.events.filter(e => e.type === 'basicAttack').length === 3, '应有3个普攻事件');
  assert(m.events.filter(e => e.type === 'damage' && e.source === 'basic').length === 3, '应有3次普攻伤害');
  console.log('普攻三段伤害', expected.join('/'), '第三段击退 vx', Math.round(b.vx));
}

// --- 连段窗口超时重置 + 空中可释放 + 背对打不到 ---
{
  const m = makeMatch();
  const [a, b] = m.players;
  assert(basicAttack(m, 'a').stage === 1);
  advance(m, 1.4); // 超过连段窗口
  b.x = a.x + 64; b.y = a.y; b.vx = 0;
  assert(basicAttack(m, 'a').stage === 1, '窗口超时应从第一段重来');
  advance(m, 0.4);
  a.y -= 150; a.onGround = false; b.y = a.y; b.x = a.x + 64; // 空中
  const r = basicAttack(m, 'a');
  assert(r.ok && r.stage === 2 && r.hits === 1, '空中应可接第二段');
  advance(m, 0.4);
  a.facing = -1; // 背对目标
  const hp = b.hp;
  const miss = basicAttack(m, 'a');
  assert(miss.ok && miss.hits === 0 && b.hp === hp, '背对目标不应命中');
}

// --- 装备普攻修正：战锤 +30% 普攻 ---
{
  const m = makeMatch({ ...DEFAULT_LOADOUT, weapon: 'war-hammer' });
  const [a, b] = m.players;
  assert(a.basicDmgPct >= 30, `战锤应给普攻修正，实际 ${a.basicDmgPct}`);
  const hp = b.hp;
  basicAttack(m, 'a');
  const expected = damageAfterDefense(6 * (1 + a.basicDmgPct / 100), b.baseDefense);
  assert(hp - b.hp === expected, `装备修正后伤害应为 ${expected}，实际 ${hp - b.hp}`);
  console.log('战锤普攻修正', a.basicDmgPct + '%', '第一段伤害', hp - b.hp);
}

// --- AI 会用普攻贴身输出（与真人同一 basicAttack 路径） ---
{
  const m = makeMatch({ ...DEFAULT_LOADOUT }, { isAI: true, difficulty: 'hard' });
  const [a, b] = m.players;
  b.facing = -1; // AI 乙面对甲
  const brains = new Map([['b', createBrain('hard')]]);
  const inputs = new Map();
  const hp0 = a.hp;
  for (let i = 0; i < T(6) && a.hp === hp0; i++) {
    // 保持贴身距离（模拟甲站桩），只验证 AI 主动普攻
    b.x = a.x + 70; b.y = a.y; b.vx = 0; b.facing = -1;
    updateBots(m, brains, inputs, () => ({ ok: false }), (id) => basicAttack(m, id));
    step(m, inputs, DT);
  }
  const aiBasics = m.events.filter(e => e.type === 'basicAttack' && e.playerId === 'b');
  assert(aiBasics.length >= 1, 'AI 应主动使用普攻');
  assert(a.hp < hp0, `AI 普攻应造成伤害，甲 hp ${hp0} -> ${a.hp}`);
  console.log('AI 普攻次数', aiBasics.length, '甲掉血', hp0 - a.hp);
}

// --- 音频模块：无 AudioContext 环境静默降级不报错 ---
{
  const { audio } = await import('../client/src/audio.js');
  assert(audio.unlock() === false, '无 AudioContext 时 unlock 应返回 false');
  assert(audio.sfx('hit') === false, '未解锁 sfx 应静默丢弃');
  audio.setBgm('lobby'); audio.setBgm('battle'); audio.stopBgm();
  const before = audio.muted;
  assert(audio.toggleMute() === !before, 'toggleMute 应翻转');
  audio.setMuted(before);
  for (const name of ['swing', 'hit', 'hitHeavy', 'jump', 'doubleJump', 'land', 'dodge', 'skill',
    'hurt', 'kill', 'fall', 'click', 'ready', 'countdown', 'start', 'victory', 'defeat', 'heartbeat', 'denied']) {
    audio.sfx(name, { stage: 3, skillId: 'fireball' }); // 不抛错即可
  }
  console.log('音频模块降级 OK，静音状态', audio.muted);
}

console.log('✅ 打击感测试全部通过');
