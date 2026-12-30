// 服务器权威模拟：物理、技能判定、伤害/减益、胜负。纯逻辑，可独立测试。
import { CONFIG, damageAfterDefense } from '../../shared/data/config.js';
import { SKILL_BY_ID } from '../../shared/data/skills.js';
import { computeStats } from '../../shared/data/equipment.js';

export function seededRng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// 一段跳最大高度 = v^2/(2g) ≈ 192px；平台层间高差控制在其 85%（≈163px）以内，
// 实际生成目标 ≤155px，长按一段跳即可上台，二段跳只作容错/跨大间隙。
export const SINGLE_JUMP_HEIGHT = CONFIG.jumpVelocity ** 2 / (2 * CONFIG.gravity);
export const MAX_PLATFORM_RISE = Math.floor(SINGLE_JUMP_HEIGHT * 0.85); // 163
const platformGap = (a, b) => Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
// 从 a 一段跳（或下落）能否到达 b：上升高差 ≤163，水平间隙按上升/下落分别限幅
// （最慢配装移速约 110~150，跳跃滞空约 1s，间隙上限留足余量）
export function canSingleJump(a, b) {
  const rise = a.y - b.y; // >0 表示 b 更高
  if (rise > MAX_PLATFORM_RISE) return false;
  return platformGap(a, b) <= (rise > 0 ? 170 : 260);
}
// 连通校验：从地面出发一段跳可达全部平台才算合格
export function validateMapReachability(map) {
  const seen = new Set([0]);
  let changed = true;
  while (changed) {
    changed = false;
    map.platforms.forEach((b, i) => {
      if (seen.has(i)) return;
      for (const j of seen) if (canSingleJump(map.platforms[j], b)) { seen.add(i); changed = true; break; }
    });
  }
  const unreachable = map.platforms.map((_, i) => i).filter(i => !seen.has(i));
  return { ok: unreachable.length === 0, unreachable };
}

// 种子生成地图：地面 + 5-8 平台，分三层（y≈660/525/390，层差≈135）自下而上生成，
// 上层平台锚定在下层平台附近，保证每层一段跳可达；生成后连通校验，不合格换子种子重生成。
export function generateMap(seed) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const map = buildMap(seed + attempt * 7919, seed);
    if (validateMapReachability(map).ok) return map;
  }
  return buildMap(seed, seed); // 理论上到不了：分层构造本身保证可达
}
function buildMap(rngSeed, seed) {
  const rng = seededRng(rngSeed);
  const W = CONFIG.world.width;
  const ground = { x: 350, y: 800, w: 1700, h: 40, ground: true };
  const platforms = [ground];
  const count = 5 + Math.floor(rng() * 4); // 5-8
  const patterns = { 5: [2, 2, 1], 6: [[2, 2, 2], [3, 2, 1]], 7: [3, 2, 2], 8: [3, 3, 2] };
  const tiers = Array.isArray(patterns[count][0]) ? patterns[count][Math.floor(rng() * 2)] : patterns[count];
  const tierY = [660, 525, 390];
  let lower = [ground];
  tiers.forEach((n, tier) => {
    const placed = [];
    for (let i = 0; i < n; i++) {
      let p = null;
      for (let tries = 0; tries < 60 && !p; tries++) {
        const w = Math.round(240 + rng() * 180);
        let x;
        if (tier === 0) {
          // 第一层按分区铺开，保证左右都有落点
          const zoneW = (W - 240) / n;
          x = 120 + i * zoneW + rng() * Math.max(10, zoneW - w);
        } else {
          // 上层锚定下层平台：中心偏移 ≤360，水平间隙基本为 0
          const parent = lower[(i + Math.floor(rng() * lower.length)) % lower.length];
          const offset = (120 + rng() * 240) * (rng() < 0.5 ? -1 : 1);
          x = parent.x + parent.w / 2 + offset - w / 2;
        }
        x = Math.round(Math.max(100, Math.min(W - 100 - w, x)));
        const y = Math.round(tierY[tier] + (rng() * 20 - 10));
        const cand = { x, y, w, h: 24 };
        const overlap = platforms.some(q => !(cand.x + cand.w + 30 < q.x || q.x + q.w + 30 < cand.x || cand.y + cand.h + 90 < q.y || q.y + q.h + 90 < cand.y));
        if (!overlap && lower.some(q => canSingleJump(q, cand))) p = cand;
      }
      if (p) { platforms.push(p); placed.push(p); }
    }
    if (placed.length) lower = placed;
  });
  const spawns = [
    { x: 520, y: 800 - CONFIG.player.h }, { x: 1820, y: 800 - CONFIG.player.h },
    { x: 900, y: 800 - CONFIG.player.h }, { x: 1450, y: 800 - CONFIG.player.h },
  ];
  return { seed, width: W, height: CONFIG.world.height, platforms, spawns };
}

let projSeq = 1;
export function createMatch(roomPlayers, seed, winMode = 'default') {
  const map = generateMap(seed);
  const players = roomPlayers.map((rp, i) => {
    const stats = computeStats(rp.loadout, CONFIG.base);
    return {
      id: rp.id, name: rp.name, color: rp.color, seat: i,
      isAI: !!rp.isAI, difficulty: rp.difficulty || null,
      x: map.spawns[i].x, y: map.spawns[i].y, vx: 0, vy: 0,
      facing: i % 2 === 0 ? 1 : -1, onGround: true,
      maxHp: stats.hp, hp: stats.hp, maxMp: stats.mp, mp: stats.mp,
      maxStamina: stats.stamina, stamina: stats.stamina,
      baseSpeed: stats.speed, baseDefense: stats.defense,
      skillDmgPct: stats.skillDmgPct, basicDmgPct: stats.basicDmgPct,
      skills: [...rp.skills], cooldowns: [0, 0, 0, 0], // 剩余秒
      effects: [], alive: true, connected: true,
      kills: 0, damageDealt: 0, dodgeUntil: 0, dodgeCdUntil: 0, prevInput: {},
      lastGroundedAt: -9, jumpBufferUntil: -9, jumpCutDone: true, wasOnGround: true,
      airJumpsLeft: 1, jumpDeniedNotified: false, // 二段跳：空中可再跳一次，落地重置
      support: map.platforms[0], dropPlatform: null, dropUntil: -9, // 单向平台：当前承托平台 / 下落穿台忽略的平台
      basicCombo: 0, basicCdUntil: -9, basicComboUntil: -9, // 普攻连段状态
      loadout: rp.loadout,
    };
  });
  return {
    map, players, projectiles: [], events: [],
    timeLeft: CONFIG.matchDurationSec, elapsed: 0, winMode,
    finished: false, winnerId: null, finishReason: null,
  };
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function eff(p, kind) { return p.effects.filter(e => e.kind === kind).reduce((s, e) => s + e.value, 0); }
export function currentDefense(p) { return p.baseDefense + eff(p, 'defense'); }
function currentSpeed(p) {
  const pct = eff(p, 'speedPct') - eff(p, 'slowPct');
  return Math.max(40, p.baseSpeed * (1 + pct / 100));
}
function isSilenced(p) { return p.effects.some(e => e.kind === 'silence'); }

function dealDamage(match, attacker, target, raw, source, extra = {}) {
  if (!target.alive) return 0;
  const dmg = damageAfterDefense(raw, currentDefense(target));
  target.hp -= dmg;
  if (attacker) attacker.damageDealt += dmg;
  // dir：伤害来源方向（攻击者在目标哪一侧），客户端做方向性火花/击退动画
  const dir = attacker ? (Math.sign((target.x) - (attacker.x)) || attacker.facing || 1) : 0;
  match.events.push({ type: 'damage', targetId: target.id, attackerId: attacker?.id || null, amount: dmg, source, x: target.x, y: target.y, dir, ...extra });
  if (target.hp <= 0) eliminate(match, target, attacker, 'hp');
  return dmg;
}
function eliminate(match, p, attacker, reason) {
  if (!p.alive) return;
  p.alive = false; p.hp = Math.max(0, p.hp);
  if (attacker && attacker.id !== p.id) attacker.kills += 1;
  match.events.push({ type: 'eliminated', playerId: p.id, byId: attacker?.id || null, reason });
}

function applyEffect(match, caster, target, e, skill) {
  const dur = e.durationSec || 0;
  switch (e.kind) {
    case 'heal': target.hp = clamp(target.hp + e.value, 0, target.maxHp); break;
    case 'restoreMp': target.mp = clamp(target.mp + e.value, 0, target.maxMp); break;
    case 'stamina': target.stamina = clamp(target.stamina + e.value, 0, target.maxStamina); break;
    case 'knockback': target.vx += (caster ? Math.sign(target.x - caster.x) || caster.facing : 1) * e.value; target.vy = Math.min(target.vy, -260); break;
    case 'launch': target.vy = -e.value; target.onGround = false; break;
    case 'pull': if (caster) { target.vx += Math.sign(caster.x - target.x) * e.value; } break;
    default: // speedPct/slowPct/defense/silence/dot/skillDmgPct：带持续时间
      if (dur > 0) target.effects.push({ kind: e.kind, value: e.value, until: match.elapsed + dur, sourceId: caster?.id, skillId: skill?.id, tickAcc: 0 });
  }
  match.events.push({ type: 'effect', targetId: target.id, kind: e.kind, value: e.value, durationSec: dur, skillId: skill?.id });
}

function rectHit(p, cx, cy, w, h) { return Math.abs(p.x + CONFIG.player.w / 2 - cx) <= w / 2 + CONFIG.player.w / 2 && Math.abs(p.y + CONFIG.player.h / 2 - cy) <= h / 2 + CONFIG.player.h / 2; }
function circleHit(p, cx, cy, r) { const dx = p.x + CONFIG.player.w / 2 - cx, dy = p.y + CONFIG.player.h / 2 - cy; return dx * dx + dy * dy <= (r + 26) ** 2; }
function coneHit(p, caster, r, angleDeg) {
  const dx = (p.x + CONFIG.player.w / 2) - (caster.x + CONFIG.player.w / 2);
  const dy = (p.y + CONFIG.player.h / 2) - (caster.y + CONFIG.player.h / 2);
  const dist = Math.hypot(dx, dy);
  if (dist > r + 26) return false;
  if (dist < 40) return true;
  const ang = Math.atan2(dy, dx), faceAng = caster.facing > 0 ? 0 : Math.PI;
  let diff = Math.abs(ang - faceAng); if (diff > Math.PI) diff = 2 * Math.PI - diff;
  return diff <= (angleDeg / 2) * Math.PI / 180;
}

export function castSkill(match, playerId, slot) {
  const p = match.players.find(x => x.id === playerId);
  if (!p || !p.alive || match.finished) return { ok: false, error: '不可用' };
  const skill = SKILL_BY_ID[p.skills[slot]];
  if (!skill) return { ok: false, error: '无此技能' };
  if (isSilenced(p)) return { ok: false, error: '沉默中' };
  if (p.cooldowns[slot] > 0) return { ok: false, error: '冷却中' };
  if (p.mp < skill.mpCost) return { ok: false, error: '法力不足' };
  if (p.stamina < skill.staminaCost) return { ok: false, error: '体力不足' };
  p.mp -= skill.mpCost; p.stamina -= skill.staminaCost;
  p.cooldowns[slot] = skill.cooldownSec;
  const cx = p.x + CONFIG.player.w / 2, cy = p.y + CONFIG.player.h / 2;
  const dmgMul = 1 + (p.skillDmgPct + eff(p, 'skillDmgPct')) / 100;
  match.events.push({ type: 'skill', playerId: p.id, skillId: skill.id, slot, x: cx, y: cy, facing: p.facing });

  const hitEnemies = (test) => match.players.filter(t => t.alive && t.id !== p.id && test(t));
  const applyTo = (targets) => {
    for (const t of targets) {
      if (skill.damage > 0) dealDamage(match, p, t, skill.damage * dmgMul, skill.id);
      for (const e of skill.effects) applyEffect(match, p, t, e, skill);
    }
  };
  const r = skill.range || {};
  if (skill.shape === 'self') {
    if (r.dash) { // 位移：分步移动并做平台碰撞截断
      const steps = 12, dx = (r.dash * p.facing) / steps;
      for (let i = 0; i < steps; i++) { const nx = p.x + dx; if (collidesSolid(match, nx, p.y)) break; p.x = nx; }
    }
    if (r.leap) { p.vy = -r.leap; p.onGround = false; }
    for (const e of skill.effects) applyEffect(match, p, p, e, skill);
  } else if (skill.shape === 'rect') {
    const w = r.w || 110, h = r.h || 90;
    applyTo(hitEnemies(t => rectHit(t, cx + p.facing * w / 2, cy, w, h)));
    if (r.dash) { const steps = 12, dx = (r.dash * p.facing) / steps; for (let i = 0; i < steps; i++) { const nx = p.x + dx; if (collidesSolid(match, nx, p.y)) break; p.x = nx; } }
  } else if (skill.shape === 'circle') {
    const ox = (r.offsetX || 0) * p.facing;
    applyTo(hitEnemies(t => circleHit(t, cx + ox, cy, r.r || 150)));
    match.events.push({ type: 'aoe', x: cx + ox, y: cy, r: r.r || 150, skillId: skill.id });
  } else if (skill.shape === 'cone') {
    applyTo(hitEnemies(t => coneHit(t, p, r.r || 200, r.angle || 70)));
  } else if (skill.shape === 'projectile') {
    match.projectiles.push({
      id: projSeq++, ownerId: p.id, skillId: skill.id,
      x: cx + p.facing * 34, y: cy - 6, vx: p.facing * (r.speed || 600), vy: 0,
      r: r.r || 18, life: r.lifeSec || 1.5, damage: skill.damage * dmgMul, effects: skill.effects,
    });
  }
  return { ok: true, skillId: skill.id };
}

// 普攻三段连斩：无消耗，服务端权威前方矩形判定；移动中/空中均可释放，
// 沉默只封技能不封普攻。连段窗口内再按接下一段，超时或打完三段后从第一段重来。
export function basicAttack(match, playerId) {
  const p = match.players.find(x => x.id === playerId);
  if (!p || !p.alive || match.finished) return { ok: false, error: '不可用' };
  const B = CONFIG.basicAttack, now = match.elapsed;
  if (now < p.basicCdUntil) return { ok: false, error: '冷却中' };
  const stage = (now <= p.basicComboUntil && p.basicCombo >= 1 && p.basicCombo < 3) ? p.basicCombo + 1 : 1;
  p.basicCombo = stage;
  p.basicComboUntil = now + B.comboWindowMs / 1000;
  p.basicCdUntil = now + (stage === 3 ? B.finisherCooldownMs : B.cooldownMs) / 1000;
  const cx = p.x + CONFIG.player.w / 2, cy = p.y + CONFIG.player.h / 2;
  const raw = B.damages[stage - 1] * (1 + p.basicDmgPct / 100); // 装备普攻修正生效
  let hits = 0;
  for (const t of match.players) {
    if (!t.alive || t.id === p.id) continue;
    if (!rectHit(t, cx + p.facing * B.rangeW / 2, cy, B.rangeW, B.rangeH)) continue;
    hits++;
    dealDamage(match, p, t, raw, 'basic', { stage });
    if (stage === 3 && t.alive) { // 第三段小击退
      t.vx += p.facing * B.finisherKnockback;
      t.vy = Math.min(t.vy, -230);
      t.onGround = false;
    }
  }
  match.events.push({ type: 'basicAttack', playerId: p.id, stage, hits, x: cx, y: cy, facing: p.facing });
  return { ok: true, stage, hits };
}

// 单向平台：普通平台只在下落落顶时承托（见 stepPlayer 的 Y 轴判定），
// 上升/侧面/从下方顶头都不阻挡，一段跳可直接穿台上顶；只有地面是实心的。
function collidesSolid(match, x, y) {
  const { w, h } = CONFIG.player;
  return match.map.platforms.some(pl => pl.ground && x < pl.x + pl.w && x + w > pl.x && y < pl.y + pl.h && y + h > pl.y);
}

function stepPlayer(match, p, input, dt) {
  if (!p.alive) return;
  const now = match.elapsed;
  // 效果过期与持续伤害
  for (const e of p.effects) {
    if (e.kind === 'dot' && now < e.until) {
      e.tickAcc += dt;
      while (e.tickAcc >= 1) { e.tickAcc -= 1; const src = match.players.find(x => x.id === e.sourceId); dealDamage(match, src, p, e.value, e.skillId || 'dot'); if (!p.alive) return; }
    }
  }
  p.effects = p.effects.filter(e => now < e.until);
  p.cooldowns = p.cooldowns.map(c => Math.max(0, c - dt));
  p.stamina = clamp(p.stamina + CONFIG.regen.staminaPerSec * dt, 0, p.maxStamina);
  p.mp = clamp(p.mp + CONFIG.regen.mpPerSec * dt, 0, p.maxMp);

  const move = clamp(input?.move || 0, -1, 1);
  if (move !== 0) p.facing = move > 0 ? 1 : -1;
  const F = CONFIG.feel;
  if (p.onGround) p.lastGroundedAt = now;
  const dodging = now < p.dodgeUntil;
  if (input?.dodge && !p.prevInput.dodge && now >= p.dodgeCdUntil && p.stamina >= CONFIG.costs.dodgeStamina) {
    p.stamina -= CONFIG.costs.dodgeStamina;
    p.dodgeUntil = now + CONFIG.dodge.durationMs / 1000;
    p.dodgeCdUntil = now + CONFIG.dodge.cooldownMs / 1000;
    p.vx = p.facing * CONFIG.dodge.speed;
    match.events.push({ type: 'dodge', playerId: p.id, x: p.x, y: p.y, facing: p.facing });
  } else if (!dodging) {
    // 加速度曲线：起步/停步/转向顺滑；击退速度超过移速时只被摩擦慢慢吃掉
    const targetVx = move * currentSpeed(p);
    let accel = p.onGround ? (move !== 0 ? F.groundAccel : F.groundDecel) : F.airAccel;
    if (move !== 0 && Math.sign(p.vx) !== 0 && Math.sign(p.vx) !== Math.sign(move)) accel *= F.turnBoost;
    if (Math.abs(p.vx) > Math.abs(targetVx) && Math.sign(p.vx) === Math.sign(targetVx) && move !== 0 && !p.onGround) accel *= 0.35; // 空中击退保留
    const dv = targetVx - p.vx, maxDv = accel * dt;
    p.vx += clamp(dv, -maxDv, maxDv);
  }
  // 跳跃：输入缓冲 + 土狼时间（短按/提前按/边缘按都不吞）+ 二段跳。
  // 规则：地面/土狼时间内按 = 一段跳（耗20体力）；空中再按 = 二段跳（85%跳跃力，耗15体力），
  // 落地重置二段跳；走出边缘超过土狼时间后空中按跳直接用二段跳（只剩一次）。
  // 闪避/星跃/闪现/冲刺等位移技能不重置二段跳。体力不足时不触发，
  // 但保留缓冲（落地/体力回复后可补跳）并发 jumpDenied 事件给客户端反馈，不吞输入。
  // 下落穿台：站在单向平台上按「下+跳跃」直接掉到下层（不耗体力、不耗二段跳）。
  // 短暂忽略脚下这块平台，穿过去后恢复承托；地面实心不可穿。
  if (input?.down && input?.jump && !p.prevInput.jump && p.onGround && p.support && !p.support.ground) {
    p.dropPlatform = p.support;
    p.dropUntil = now + 0.3;
    p.support = null; p.onGround = false;
    p.vy = Math.max(p.vy, 90);
    p.jumpBufferUntil = -9; p.lastGroundedAt = -9; // 这次按键不算跳跃，土狼时间也不给
    match.events.push({ type: 'dropThrough', playerId: p.id, x: p.x, y: p.y, facing: p.facing });
  }
  if (input?.jump && !p.prevInput.jump && !(input?.down && p.dropPlatform && now < p.dropUntil)) {
    p.jumpBufferUntil = now + F.jumpBufferMs / 1000; p.jumpDeniedNotified = false;
  }
  const canGroundJump = p.onGround || (now - p.lastGroundedAt) * 1000 <= F.coyoteMs;
  if (now <= p.jumpBufferUntil && canGroundJump) {
    if (p.stamina >= CONFIG.costs.jumpStamina) {
      p.stamina -= CONFIG.costs.jumpStamina;
      p.vy = -CONFIG.jumpVelocity; p.onGround = false;
      p.jumpBufferUntil = -9; p.lastGroundedAt = -9; p.jumpCutDone = false;
      match.events.push({ type: 'jump', playerId: p.id, x: p.x, y: p.y, stage: 1, facing: p.facing });
    } else if (!p.jumpDeniedNotified) {
      p.jumpDeniedNotified = true;
      match.events.push({ type: 'jumpDenied', playerId: p.id, x: p.x, y: p.y, stage: 1 });
    }
  } else if (now <= p.jumpBufferUntil && !p.onGround && p.airJumpsLeft > 0) {
    if (p.stamina >= CONFIG.costs.doubleJumpStamina) {
      p.stamina -= CONFIG.costs.doubleJumpStamina;
      p.airJumpsLeft -= 1;
      p.vy = -CONFIG.jumpVelocity * F.doubleJumpMultiplier; p.onGround = false;
      p.jumpBufferUntil = -9; p.jumpCutDone = false; // 松键截断只作用这一段
      match.events.push({ type: 'jump', playerId: p.id, x: p.x, y: p.y, stage: 2, doubleJump: true, facing: p.facing });
    } else if (!p.jumpDeniedNotified) {
      p.jumpDeniedNotified = true;
      match.events.push({ type: 'jumpDenied', playerId: p.id, x: p.x, y: p.y, stage: 2 });
    }
  }
  // 可变跳高：上升中松开跳跃键截断速度（短按小跳、长按大跳）
  if (!input?.jump && !p.jumpCutDone && p.vy < -180) { p.vy *= F.jumpCutMultiplier; p.jumpCutDone = true; }
  if (p.vy >= 0) p.jumpCutDone = true;
  p.prevInput = { move, jump: !!input?.jump, dodge: !!input?.dodge, down: !!input?.down };
  const vyBefore = p.vy;

  p.vy += CONFIG.gravity * dt;
  p.vy = Math.min(p.vy, 1400);
  const PW = CONFIG.player.w, PH = CONFIG.player.h;
  // X 轴：只有实心地面挡侧面，单向平台侧面直接穿过
  let nx = p.x + p.vx * dt;
  if (collidesSolid(match, nx, p.y)) { // 贴边停下
    const step = Math.sign(p.vx) * 2;
    while (!collidesSolid(match, p.x + step, p.y) && Math.abs(p.x - nx) > 2) p.x += step;
    if (!dodging) p.vx = 0;
  } else p.x = nx;
  // Y 轴单向承托：下落中且本 tick 脚底跨过平台顶面才落顶站立；
  // 上升穿台、侧面穿台、从下方顶头都不阻挡。跨越判定（上一 tick 脚底在顶面
  // 上方/附近 -> 这一 tick 到达/越过顶面）保证高速下落不穿透、站立不抖。
  const prevBottom = p.y + PH;
  let ny = p.y + p.vy * dt;
  const newBottom = ny + PH;
  p.onGround = false;
  if (p.vy >= 0) {
    const pl = match.map.platforms
      .filter(q => p.x < q.x + q.w && p.x + PW > q.x
        && prevBottom <= q.y + 10 && newBottom >= q.y
        && !(q === p.dropPlatform && now < p.dropUntil))
      .sort((a, b) => a.y - b.y)[0]; // 多块同时跨过时落最高的那块
    if (pl) {
      ny = pl.y - PH;
      p.vy = 0; p.onGround = true; p.support = pl;
    }
  }
  if (!p.onGround) {
    p.support = null;
    // 实心地面顶头/侧入兜底：上升撞地面底面停住（普通平台不挡）
    if (collidesSolid(match, p.x, ny)) {
      const g = match.map.platforms.find(q => q.ground);
      if (p.vy < 0 && g && prevBottom - PH >= g.y + g.h - 12) { ny = g.y + g.h; p.vy = 0; }
      else if (g && prevBottom <= g.y + 10) { ny = g.y - PH; p.vy = 0; p.onGround = true; p.support = g; }
    }
  }
  p.y = ny;
  if (p.dropPlatform && (now >= p.dropUntil || p.y > p.dropPlatform.y + p.dropPlatform.h)) p.dropPlatform = null;

  if (p.onGround && !p.wasOnGround) {
    match.events.push({ type: 'landed', playerId: p.id, x: p.x, y: p.y, impact: Math.round(Math.max(0, vyBefore)) });
    p.jumpCutDone = true;
    p.airJumpsLeft = 1; // 落地重置二段跳
  }
  if (p.onGround) p.airJumpsLeft = 1;
  p.wasOnGround = p.onGround;
  // 坠落淘汰
  if (p.y > CONFIG.world.killY || p.x < -CONFIG.world.killXMargin || p.x > CONFIG.world.width + CONFIG.world.killXMargin) {
    eliminate(match, p, null, 'fall');
  }
}

function stepProjectiles(match, dt) {
  for (const pr of match.projectiles) {
    pr.x += pr.vx * dt; pr.y += pr.vy * dt; pr.life -= dt;
    // 投射物穿过单向平台，只被实心地面挡住（可从平台下方往上打）
    if (match.map.platforms.some(pl => pl.ground && pr.x > pl.x && pr.x < pl.x + pl.w && pr.y > pl.y && pr.y < pl.y + pl.h)) pr.life = 0;
    const owner = match.players.find(x => x.id === pr.ownerId);
    for (const t of match.players) {
      if (!t.alive || t.id === pr.ownerId) continue;
      if (circleHit(t, pr.x, pr.y, pr.r)) {
        if (pr.damage > 0) dealDamage(match, owner, t, pr.damage, pr.skillId);
        for (const e of pr.effects) applyEffect(match, owner, t, e, SKILL_BY_ID[pr.skillId]);
        pr.life = 0; break;
      }
    }
  }
  match.projectiles = match.projectiles.filter(pr => pr.life > 0);
}

function checkWin(match) {
  if (match.finished) return;
  const alive = match.players.filter(p => p.alive);
  const finish = (winner, reason) => { match.finished = true; match.winnerId = winner?.id || null; match.finishReason = reason; };
  const byHp = () => [...match.players].sort((a, b) => (b.alive - a.alive) || b.hp - a.hp || b.kills - a.kills)[0];
  const byKills = () => [...match.players].sort((a, b) => b.kills - a.kills || b.hp - a.hp)[0];
  if (match.winMode === 'kills') {
    const w = match.players.find(p => p.kills >= CONFIG.killTarget);
    if (w) return finish(w, 'kills');
    if (alive.length <= 1 && match.players.length > 1) return finish(alive[0] || byKills(), 'elimination');
  } else if (match.winMode === 'fall') {
    if (alive.length <= 1 && match.players.length > 1) return finish(alive[0], 'fall');
  } else { // default / timeHp
    if (match.winMode === 'default') {
      const w = match.players.find(p => p.kills >= CONFIG.killTarget);
      if (w) return finish(w, 'kills');
    }
    if (alive.length <= 1 && match.players.length > 1) return finish(alive[0] || byHp(), 'elimination');
  }
  if (match.timeLeft <= 0) finish(match.winMode === 'kills' ? byKills() : byHp(), 'time');
}

export function step(match, inputs, dt) {
  if (match.finished) return;
  match.elapsed += dt;
  match.timeLeft = Math.max(0, CONFIG.matchDurationSec - match.elapsed);
  for (const p of match.players) stepPlayer(match, p, inputs.get(p.id) || {}, dt);
  stepProjectiles(match, dt);
  checkWin(match);
}

export function snapshot(match) {
  return {
    timeLeft: Math.round(match.timeLeft * 10) / 10, elapsed: Math.round(match.elapsed * 10) / 10,
    finished: match.finished, winnerId: match.winnerId, finishReason: match.finishReason,
    players: match.players.map(p => ({
      id: p.id, name: p.name, color: p.color, seat: p.seat, isAI: p.isAI, difficulty: p.difficulty,
      x: Math.round(p.x), y: Math.round(p.y), vx: Math.round(p.vx), vy: Math.round(p.vy),
      facing: p.facing, onGround: p.onGround, onPlatform: !!(p.support && !p.support.ground),
      alive: p.alive, connected: p.connected,
      hp: Math.round(p.hp), maxHp: p.maxHp, mp: Math.round(p.mp), maxMp: p.maxMp,
      stamina: Math.round(p.stamina), maxStamina: p.maxStamina,
      defense: Math.round(currentDefense(p)), speed: Math.round(currentSpeed(p)),
      skills: p.skills, cooldowns: p.cooldowns.map(c => Math.round(c * 10) / 10),
      effects: p.effects.map(e => ({ kind: e.kind, value: e.value, remain: Math.round((e.until - match.elapsed) * 10) / 10 })),
      kills: p.kills, damageDealt: Math.round(p.damageDealt),
      silenced: isSilenced(p), dodging: match.elapsed < p.dodgeUntil, airJumpsLeft: p.airJumpsLeft,
      basicCombo: match.elapsed <= p.basicComboUntil ? p.basicCombo : 0,
      basicCd: Math.round(Math.max(0, p.basicCdUntil - match.elapsed) * 100) / 100,
    })),
    projectiles: match.projectiles.map(pr => ({ id: pr.id, skillId: pr.skillId, x: Math.round(pr.x), y: Math.round(pr.y), r: pr.r })),
  };
}
export function results(match) {
  return {
    winnerId: match.winnerId, reason: match.finishReason,
    players: match.players.map(p => ({ id: p.id, name: p.name, isAI: p.isAI, difficulty: p.difficulty, kills: p.kills, damageDealt: Math.round(p.damageDealt), hp: Math.round(p.hp), alive: p.alive }))
      .sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt),
  };
}
