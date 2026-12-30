// 服务器权威模拟：物理、技能判定、伤害/减益、胜负。纯逻辑，可独立测试。
import { CONFIG, damageAfterDefense } from '../../shared/data/config.js';
import { SKILL_BY_ID } from '../../shared/data/skills.js';
import { computeStats } from '../../shared/data/equipment.js';

export function seededRng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// 种子生成地图：地面（中间）+ 5-8 平台不重叠，高度差 <=150（可跳 ~192）
export function generateMap(seed) {
  const rng = seededRng(seed);
  const W = CONFIG.world.width;
  const platforms = [{ x: 350, y: 800, w: 1700, h: 40, ground: true }];
  const count = 5 + Math.floor(rng() * 4); // 5-8
  let guard = 0;
  while (platforms.length < count + 1 && guard++ < 300) {
    const w = 220 + rng() * 260, x = 120 + rng() * (W - 240 - w);
    const y = 300 + rng() * 380;
    const p = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: 24 };
    const overlap = platforms.some(q => !(p.x + p.w + 30 < q.x || q.x + q.w + 30 < p.x || p.y + p.h + 90 < q.y || q.y + q.h + 90 < p.y));
    // 保证至少与某个已有平台高度差可跳且水平可达
    const reachable = platforms.some(q => Math.abs(q.y - p.y) <= 300 && Math.abs((q.x + q.w / 2) - (p.x + p.w / 2)) < 900);
    if (!overlap && reachable) platforms.push(p);
  }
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

function dealDamage(match, attacker, target, raw, source) {
  if (!target.alive) return 0;
  const dmg = damageAfterDefense(raw, currentDefense(target));
  target.hp -= dmg;
  if (attacker) attacker.damageDealt += dmg;
  match.events.push({ type: 'damage', targetId: target.id, attackerId: attacker?.id || null, amount: dmg, source, x: target.x, y: target.y });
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
      for (let i = 0; i < steps; i++) { const nx = p.x + dx; if (collides(match, nx, p.y)) break; p.x = nx; }
    }
    if (r.leap) { p.vy = -r.leap; p.onGround = false; }
    for (const e of skill.effects) applyEffect(match, p, p, e, skill);
  } else if (skill.shape === 'rect') {
    const w = r.w || 110, h = r.h || 90;
    applyTo(hitEnemies(t => rectHit(t, cx + p.facing * w / 2, cy, w, h)));
    if (r.dash) { const steps = 12, dx = (r.dash * p.facing) / steps; for (let i = 0; i < steps; i++) { const nx = p.x + dx; if (collides(match, nx, p.y)) break; p.x = nx; } }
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

function collides(match, x, y) {
  const { w, h } = CONFIG.player;
  return match.map.platforms.some(pl => x < pl.x + pl.w && x + w > pl.x && y < pl.y + pl.h && y + h > pl.y);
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
  // 跳跃：输入缓冲 + 土狼时间（短按/提前按/边缘按都不吞）
  if (input?.jump && !p.prevInput.jump) p.jumpBufferUntil = now + F.jumpBufferMs / 1000;
  const canJump = p.onGround || (now - p.lastGroundedAt) * 1000 <= F.coyoteMs;
  if (now <= p.jumpBufferUntil && canJump && p.stamina >= CONFIG.costs.jumpStamina) {
    p.stamina -= CONFIG.costs.jumpStamina;
    p.vy = -CONFIG.jumpVelocity; p.onGround = false;
    p.jumpBufferUntil = -9; p.lastGroundedAt = -9; p.jumpCutDone = false;
    match.events.push({ type: 'jump', playerId: p.id, x: p.x, y: p.y });
  }
  // 可变跳高：上升中松开跳跃键截断速度（短按小跳、长按大跳）
  if (!input?.jump && !p.jumpCutDone && p.vy < -180) { p.vy *= F.jumpCutMultiplier; p.jumpCutDone = true; }
  if (p.vy >= 0) p.jumpCutDone = true;
  p.prevInput = { move, jump: !!input?.jump, dodge: !!input?.dodge };
  const vyBefore = p.vy;

  p.vy += CONFIG.gravity * dt;
  p.vy = Math.min(p.vy, 1400);
  // X 轴
  let nx = p.x + p.vx * dt;
  if (collides(match, nx, p.y)) { // 贴边停下
    const step = Math.sign(p.vx) * 2;
    while (!collides(match, p.x + step, p.y) && Math.abs(p.x - nx) > 2) p.x += step;
    if (!dodging) p.vx = 0;
  } else p.x = nx;
  // Y 轴
  let ny = p.y + p.vy * dt;
  if (collides(match, p.x, ny)) {
    if (p.vy > 0) { // 落地：对齐到平台顶
      const pl = match.map.platforms.filter(q => p.x < q.x + q.w && p.x + CONFIG.player.w > q.x && ny + CONFIG.player.h > q.y && p.y + CONFIG.player.h <= q.y + 30)
        .sort((a, b) => a.y - b.y)[0];
      if (pl) ny = pl.y - CONFIG.player.h;
      p.onGround = true;
    }
    p.vy = 0;
    if (!collides(match, p.x, ny)) p.y = ny;
  } else { p.y = ny; if (p.vy !== 0) p.onGround = false; }
  if (p.vy === 0 && collides(match, p.x, p.y + 2)) p.onGround = true;

  if (p.onGround && !p.wasOnGround) {
    match.events.push({ type: 'landed', playerId: p.id, x: p.x, y: p.y, impact: Math.round(Math.max(0, vyBefore)) });
    p.jumpCutDone = true;
  }
  p.wasOnGround = p.onGround;
  // 坠落淘汰
  if (p.y > CONFIG.world.killY || p.x < -CONFIG.world.killXMargin || p.x > CONFIG.world.width + CONFIG.world.killXMargin) {
    eliminate(match, p, null, 'fall');
  }
}

function stepProjectiles(match, dt) {
  for (const pr of match.projectiles) {
    pr.x += pr.vx * dt; pr.y += pr.vy * dt; pr.life -= dt;
    if (match.map.platforms.some(pl => pr.x > pl.x && pr.x < pl.x + pl.w && pr.y > pl.y && pr.y < pl.y + pl.h)) pr.life = 0;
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
      facing: p.facing, onGround: p.onGround, alive: p.alive, connected: p.connected,
      hp: Math.round(p.hp), maxHp: p.maxHp, mp: Math.round(p.mp), maxMp: p.maxMp,
      stamina: Math.round(p.stamina), maxStamina: p.maxStamina,
      defense: Math.round(currentDefense(p)), speed: Math.round(currentSpeed(p)),
      skills: p.skills, cooldowns: p.cooldowns.map(c => Math.round(c * 10) / 10),
      effects: p.effects.map(e => ({ kind: e.kind, value: e.value, remain: Math.round((e.until - match.elapsed) * 10) / 10 })),
      kills: p.kills, damageDealt: Math.round(p.damageDealt),
      silenced: isSilenced(p), dodging: match.elapsed < p.dodgeUntil,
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
