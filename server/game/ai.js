// AI 机器人陪练：服务端大脑。每 tick 生成与真人相同的输入（move/jump/dodge）
// 并通过 castSkill 释放技能，走同一套冷却/法力/体力/范围校验，不作弊。
import { CONFIG } from '../../shared/data/config.js';
import { SKILL_BY_ID } from '../../shared/data/skills.js';

export const AI_DIFFICULTIES = {
  easy:   { id: 'easy',   name: '简单', thinkMin: 0.45, thinkMax: 0.85, skillGapMin: 1.7, skillGapMax: 2.8, skillChance: 0.45, mistake: 0.20, aimError: 110, dodgeChance: 0.15, aggression: 0.6 },
  normal: { id: 'normal', name: '普通', thinkMin: 0.25, thinkMax: 0.50, skillGapMin: 0.95, skillGapMax: 1.7, skillChance: 0.70, mistake: 0.10, aimError: 55,  dodgeChance: 0.35, aggression: 0.85 },
  hard:   { id: 'hard',   name: '困难', thinkMin: 0.12, thinkMax: 0.28, skillGapMin: 0.45, skillGapMax: 0.95, skillChance: 0.92, mistake: 0.04, aimError: 18,  dodgeChance: 0.60, aggression: 1.0 },
};
export const AI_NAMES = ['阿铁', '小核', '影刃', '疾风', '铁壁', '星尘', '夜枭', '雷霆'];
const CENTER_X = CONFIG.world.width / 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);

export function createBrain(difficulty = 'normal') {
  return {
    cfg: AI_DIFFICULTIES[difficulty] || AI_DIFFICULTIES.normal,
    input: { move: 0, jump: false, dodge: false, down: false },
    nextThinkAt: rand(0.2, 0.6),   // 开局反应延迟
    nextSkillAt: rand(0.8, 1.6),   // 开局不立刻放技能
    nextBasicAt: rand(0.5, 1.0),   // 普攻连段节奏
    strafeDir: 0, strafeUntil: 0,
    openedWithBuff: false,
    jumpHoldUntil: 0, pendingJumpAt: 0, // 跳跃需按住才跳得高；二段跳需先松开再按
  };
}

const cx = (p) => p.x + CONFIG.player.w / 2;
const cy = (p) => p.y + CONFIG.player.h / 2;

// 脚下是否有平台（往下探一小段）
function groundBelow(match, p, drop = 90) {
  return match.map.platforms.some(pl =>
    cx(p) > pl.x - 6 && cx(p) < pl.x + pl.w + 6 &&
    pl.y >= p.y + CONFIG.player.h - 4 && pl.y <= p.y + CONFIG.player.h + drop);
}
// 前方脚下是否悬空（再走就要掉下去）
function edgeAhead(match, p, dir) {
  const probeX = cx(p) + dir * 70;
  return !match.map.platforms.some(pl =>
    probeX > pl.x && probeX < pl.x + pl.w &&
    pl.y >= p.y + CONFIG.player.h - 6 && pl.y <= p.y + CONFIG.player.h + 160);
}

function skillCandidates(match, p, target, brain) {
  const out = [];
  if (!target) return out;
  const dx = cx(target) - cx(p), dy = cy(target) - cy(p);
  const dist = Math.hypot(dx, dy), adx = Math.abs(dx);
  const facingTarget = Math.sign(dx) === p.facing || adx < 30;
  const hpPct = p.hp / p.maxHp, lowHp = hpPct < 0.38;
  const danger = p.y > 760 || cx(p) < 400 || cx(p) > CONFIG.world.width - 400;

  p.skills.forEach((id, slot) => {
    const sk = SKILL_BY_ID[id];
    if (!sk || p.cooldowns[slot] > 0 || p.mp < sk.mpCost || p.stamina < sk.staminaCost) return;
    if (p.effects.some(e => e.kind === 'silence')) return;
    const r = sk.range || {};
    let score = 0;
    if (sk.type === 'buff') {
      if (id === 'heal') score = hpPct < 0.68 ? 9 : 0;
      else if (id === 'mana-surge') score = (p.mp < p.maxMp * 0.35 || p.stamina < 30) ? 6 : 0;
      else if (id === 'swift') score = (adx > 420 || lowHp) ? 5 : 0;
      else if (id === 'iron-skin') score = (dist < 420 || lowHp || !brain.openedWithBuff) ? 5 : 0;
      else if (id === 'rage') score = dist < 520 ? 6 : 0;
      else score = !brain.openedWithBuff ? 4 : 0;
    } else if (sk.type === 'debuff') {
      const reach = (r.r || 180) * 0.92;
      if (sk.shape === 'cone') score = (facingTarget && dist < (r.r || 220) * 0.9 && Math.abs(dy) < 110) ? 7 : 0;
      else score = dist < reach ? 7 : 0;
    } else if (sk.type === 'melee') {
      const reach = sk.shape === 'circle' ? (r.r || 130) : (r.w || 110) + 46;
      score = (dist < reach && Math.abs(dy) < 92 && (sk.shape === 'circle' || facingTarget)) ? 9 : 0;
    } else if (sk.type === 'ranged') {
      if (sk.shape === 'projectile') score = (facingTarget && adx > 105 && adx < 780 && Math.abs(dy) < 140) ? 8.5 : 0;
      else if (r.offsetX) score = (facingTarget && Math.abs(adx - r.offsetX) < 195 && Math.abs(dy) < 190) ? 8 : 0; // 陨星
      else score = dist < (r.r || 200) * 0.95 ? 7 : 0; // 星雨等自身圆形
    } else if (sk.type === 'move') {
      if (id === 'dash-strike') score = (facingTarget && adx > 150 && adx < 400 && Math.abs(dy) < 100) ? 8 : 0;
      else if (id === 'blink') score = ((facingTarget && adx > 480) || (danger && Math.sign(CENTER_X - cx(p)) === p.facing)) ? 6 : 0;
      else if (id === 'sky-leap') score = (dy < -150 && adx < 460) || (danger && !p.onGround && p.vy > 260) ? 7 : 0;
      else if (id === 'shadow-step') score = (facingTarget && (lowHp || dist < 130)) ? 6 : 0;
      else score = 0;
    }
    if (score > 0) out.push({ slot, id, type: sk.type, score: score + Math.random() * 2.5 });
  });
  return out.sort((a, b) => b.score - a.score);
}

function think(match, p, brain) {
  const cfg = brain.cfg, now = match.elapsed;
  const input = { move: 0, jump: false, dodge: false, down: false };
  const opponents = match.players.filter(t => t.alive && t.id !== p.id);
  const target = opponents.sort((a, b) =>
    Math.hypot(cx(a) - cx(p), cy(a) - cy(p)) - Math.hypot(cx(b) - cx(p), cy(b) - cy(p)))[0];

  // 坠落/边缘回救优先：往地图中心跑，空中下坠时跳/闪避
  const offStage = cx(p) < 400 || cx(p) > CONFIG.world.width - 400;
  const falling = !p.onGround && p.vy > 300 && !groundBelow(match, p, 220);
  if (offStage || (falling && (cx(p) < 520 || cx(p) > CONFIG.world.width - 520))) {
    input.move = Math.sign(CENTER_X - cx(p)) || 1;
    // 回救：空中下坠时用二段跳（没用过才有），同真人规则耗体力
    if (!p.onGround && p.vy > 240 && p.airJumpsLeft > 0 && p.stamina >= CONFIG.costs.doubleJumpStamina && Math.random() < 0.9) input.jump = true;
    if (p.onGround && Math.random() < 0.4) input.dodge = true;
    brain.input = input;
    return target;
  }
  if (!target) { brain.input = input; return null; }

  // 感知误差：难度越低，判断的位置越不准
  const perceivedDx = (cx(target) - cx(p)) + rand(-cfg.aimError, cfg.aimError);
  const dy = cy(target) - cy(p);
  const dist = Math.hypot(perceivedDx, dy);
  const hpPct = p.hp / p.maxHp;
  const lowHp = hpPct < 0.38;
  const hasMelee = p.skills.some(id => ['melee', 'debuff'].includes(SKILL_BY_ID[id]?.type));
  let preferred = hasMelee ? 82 : 390;
  if (lowHp) preferred = 430;                       // 低血拉开
  else if (Math.random() > cfg.aggression) preferred += 130; // 简单难度更怂

  // 偶尔走位：横向拉扯一小段时间
  if (now > brain.strafeUntil && Math.random() < 0.22) {
    brain.strafeDir = Math.random() < 0.5 ? -1 : 1;
    brain.strafeUntil = now + rand(0.35, 0.8);
  }
  if (Math.abs(perceivedDx) > preferred + 26) input.move = Math.sign(perceivedDx);
  else if (Math.abs(perceivedDx) < preferred - 46) input.move = -Math.sign(perceivedDx) || brain.strafeDir;
  else if (now < brain.strafeUntil) input.move = brain.strafeDir;
  // 朝向修正：技能都朝面朝方向释放，风筝/拉开时也要回头面对目标才能出手
  const dxSign = Math.sign(cx(target) - cx(p));
  // 纯远程被贴身时先拉开再回头，避免回头冲进对方近战距离
  const turnMinDist = hasMelee ? 0 : 235;
  if (dxSign && dxSign !== p.facing && dist > turnMinDist && dist < 840 && Math.abs(dy) < 180 && Math.random() < 0.85) {
    input.move = dxSign;
  }

  // 平台地形：单向平台可直接穿台上顶——目标在上方原地/斜跳穿台上去追；
  // 目标在下方且站在单向平台上，用「下+跳」下落穿台下去追，不绕边不卡平台下。
  if (p.onGround) {
    if (dy > 90 && p.support && !p.support.ground && Math.abs(perceivedDx) < 520 && Math.random() < 0.92) {
      input.down = true; input.jump = true; input.move = Math.sign(perceivedDx) || input.move;
    }
    else if (dy < -72 && Math.abs(perceivedDx) < 460 && Math.random() < 0.9) input.jump = true;
    else if (input.move !== 0 && edgeAhead(match, p, input.move)) {
      // 前方悬空：目标在对面且不低太多就跳过去，否则停步别自杀
      if (Math.sign(cx(target) - cx(p)) === input.move && dy > -260 && Math.random() < 0.8) input.jump = true;
      else if (dy > 60) { /* 目标在下方，允许走下去 */ }
      else input.move = 0;
    }
    // 随机小跳增加生气（低频）
    if (!input.jump && Math.random() < 0.05) input.jump = true;
  } else if (!p.onGround && p.airJumpsLeft > 0 && p.stamina >= CONFIG.costs.doubleJumpStamina) {
    // 二段跳：一段跳到顶/开始下落后，目标还在上方就再跳一段上高台；
    // 跨大间隙或脚下无平台时二段跳保命。上升初期不浪费（vy 还很负时等一等）
    // 一段跳约193px可穿台上一层（层差约135），目标只高一层时不浪费二段跳
    const wantHigh = dy < -195 && Math.abs(perceivedDx) < 520 && p.vy > -140;
    const wantSave = p.vy > 330 && !groundBelow(match, p, 210);
    if ((wantHigh && Math.random() < 0.92) || (wantSave && Math.random() < 0.85)) {
      input.jump = true;
      if (wantSave && !wantHigh) input.move = Math.sign(cx(target) - cx(p)) || Math.sign(CENTER_X - cx(p)) || input.move;
    }
  }

  // 躲投射物：有敌方投射物朝自己飞来
  const incoming = match.projectiles.some(pr => pr.ownerId !== p.id &&
    Math.sign(pr.vx) === Math.sign(cx(p) - pr.x) &&
    Math.abs(pr.x - cx(p)) < 240 && Math.abs(pr.y - cy(p)) < 70);
  if (incoming && Math.random() < cfg.dodgeChance) {
    if (p.onGround && Math.random() < 0.55) input.jump = true;
    else input.dodge = true;
  }
  // 贴身被打时偶尔闪避拉开（纯远程更积极，闪避方向靠面朝：先确保背对目标逃跑）
  if (dist < 150 && (hpPct < 0.55 || !hasMelee) && Math.random() < cfg.dodgeChance * (hasMelee ? 0.7 : 1.1)) {
    if (!hasMelee && dxSign && p.facing === dxSign) input.move = -dxSign; // 先转身，下个思考周期再闪
    else if (!edgeAhead(match, p, p.facing)) input.dodge = true; // 别闪出场外
  }

  // 失误：偶尔发呆或走反
  if (Math.random() < cfg.mistake) {
    if (Math.random() < 0.5) input.move = 0;
    else input.move = -input.move;
    input.jump = false; input.down = false;
  }
  brain.input = input;
  return target;
}

// 每 tick 调用：为每个 AI 生成输入写入 inputs，并按反应节奏尝试放技能。
// castFn(id, slot) 必须是与真人相同的 castSkill 校验路径；
// basicFn(id) 是与真人相同的 basicAttack 普攻路径（贴身连段输出）。
export function updateBots(match, brains, inputs, castFn, basicFn) {
  if (!match || match.finished) return;
  const now = match.elapsed;
  for (const [id, brain] of brains) {
    const p = match.players.find(x => x.id === id);
    if (!p || !p.alive) { inputs.delete(id); continue; }
    // dodge 边沿触发脉冲一 tick；jump 需按住约 0.26s 才跳满高度（松键截断），
    // 二段跳必须先松开再按：想跳但键还按着时，先松开 50ms 再补按。
    if (brain.input.dodge) brain.input = { ...brain.input, dodge: false };
    // 下落穿台是单 tick 脉冲：下+跳只发一 tick，避免穿台后跳跃键还按着误触二段跳
    if (brain.input.down) { brain.input = { ...brain.input, down: false, jump: false }; brain.jumpHoldUntil = 0; brain.pendingJumpAt = 0; }
    if (brain.pendingJumpAt && now >= brain.pendingJumpAt) {
      brain.pendingJumpAt = 0;
      brain.input = { ...brain.input, jump: true };
      brain.jumpHoldUntil = now + 0.26;
    } else if (brain.input.jump && now >= brain.jumpHoldUntil) {
      brain.input = { ...brain.input, jump: false };
    }
    let target = null;
    if (now >= brain.nextThinkAt) {
      brain.nextThinkAt = now + rand(brain.cfg.thinkMin, brain.cfg.thinkMax);
      const wasJumpHeld = brain.input.jump;
      target = think(match, p, brain);
      if (brain.input.jump) {
        if (wasJumpHeld) { brain.input = { ...brain.input, jump: false }; brain.pendingJumpAt = now + 0.06; }
        else brain.jumpHoldUntil = now + 0.26;
      }
    } else {
      target = match.players.filter(t => t.alive && t.id !== p.id)
        .sort((a, b) => Math.hypot(cx(a) - cx(p), cy(a) - cy(p)) - Math.hypot(cx(b) - cx(p), cy(b) - cy(p)))[0];
      // 边缘紧急回救不等思考周期：空中下坠且二段跳还在就立刻用
      if ((cx(p) < 380 || cx(p) > CONFIG.world.width - 380) && !brain.input.jump
        && !p.onGround && p.vy > 300 && p.airJumpsLeft > 0) {
        brain.input = { move: Math.sign(CENTER_X - cx(p)) || 1, jump: true, dodge: false, down: false };
        brain.jumpHoldUntil = now + 0.26;
      }
    }
    inputs.set(id, { ...brain.input });

    // 普攻连段：贴身且面对目标时按连段节奏挥砍（难度越高越勤、越少犹豫）
    if (basicFn && target && now >= brain.nextBasicAt) {
      const dx = cx(target) - cx(p), dy = cy(target) - cy(p);
      const inRange = Math.abs(dx) < 128 && Math.abs(dy) < 86 && (Math.sign(dx) === p.facing || Math.abs(dx) < 34);
      if (inRange && Math.random() < 0.35 + brain.cfg.skillChance * 0.6) {
        basicFn(id);
        brain.nextBasicAt = now + rand(0.34, 0.34 + (1 - brain.cfg.skillChance) * 0.55);
      } else {
        brain.nextBasicAt = now + rand(0.18, 0.4);
      }
    }

    if (now >= brain.nextSkillAt && target) {
      const cands = skillCandidates(match, p, target, brain);
      if (cands.length && Math.random() < brain.cfg.skillChance) {
        const chosen = cands[0];
        const r = castFn(id, chosen.slot);
        if (r?.ok && chosen.type === 'buff') brain.openedWithBuff = true;
        brain.nextSkillAt = now + rand(brain.cfg.skillGapMin, brain.cfg.skillGapMax);
      } else {
        brain.nextSkillAt = now + rand(0.25, 0.6); // 没合适技能/犹豫，稍后再看
      }
    }
  }
}
