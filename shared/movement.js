// 前后端共用的角色移动物理（服务器权威模拟与客户端本地预测同一套代码，保证手感一致）。
// 只处理移动：加速度曲线、跳跃/二段跳/土狼/缓冲/可变跳高、闪避、单向平台、下落穿台。
// 伤害、技能、效果、胜负仍只在服务器 simulation.js 判定，预测不改变任何判定结果。
import { CONFIG } from './data/config.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// 单向平台：普通平台只在下落落顶时承托（见 stepMovement 的 Y 轴判定），
// 上升/侧面/从下方顶头都不阻挡，一段跳可直接穿台上顶；只有地面是实心的。
export function collidesSolid(platforms, x, y) {
  const { w, h } = CONFIG.player;
  return platforms.some(pl => pl.ground && x < pl.x + pl.w && x + w > pl.x && y < pl.y + pl.h && y + h > pl.y);
}

// p: 角色移动状态（x/y/vx/vy/facing/onGround/stamina/airJumpsLeft/support/dropPlatform/
//    dropUntil/dodgeUntil/dodgeCdUntil/lastGroundedAt/jumpBufferUntil/jumpCutDone/
//    jumpDeniedNotified/wasOnGround/prevInput）
// input: {move:-1..1, jump, dodge, down}
// env: {platforms, now（秒）, speed（当前移速，含装备/效果）, events?（收集 jump/dodge/landed 等事件）}
export function stepMovement(p, input, dt, env) {
  const now = env.now;
  const events = env.events;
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
    events?.push({ type: 'dodge', playerId: p.id, x: p.x, y: p.y, facing: p.facing });
  } else if (!dodging) {
    // 加速度曲线：起步/停步/转向顺滑；击退速度超过移速时只被摩擦慢慢吃掉
    const targetVx = move * env.speed;
    let accel = p.onGround ? (move !== 0 ? F.groundAccel : F.groundDecel) : F.airAccel;
    if (move !== 0 && Math.sign(p.vx) !== 0 && Math.sign(p.vx) !== Math.sign(move)) accel *= F.turnBoost;
    if (Math.abs(p.vx) > Math.abs(targetVx) && Math.sign(p.vx) === Math.sign(targetVx) && move !== 0 && !p.onGround) accel *= 0.35; // 空中击退保留
    const dv = targetVx - p.vx, maxDv = accel * dt;
    p.vx += clamp(dv, -maxDv, maxDv);
  }
  // 跳跃：输入缓冲 + 土狼时间 + 二段跳（规则与服务器一致，见 simulation 历史注释）。
  // 下落穿台：站在单向平台上按「下+跳跃」直接掉到下层（不耗体力、不耗二段跳）。
  if (input?.down && input?.jump && !p.prevInput.jump && p.onGround && p.support && !p.support.ground) {
    p.dropPlatform = p.support;
    p.dropUntil = now + 0.3;
    p.support = null; p.onGround = false;
    p.vy = Math.max(p.vy, 90);
    p.jumpBufferUntil = -9; p.lastGroundedAt = -9;
    events?.push({ type: 'dropThrough', playerId: p.id, x: p.x, y: p.y, facing: p.facing });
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
      events?.push({ type: 'jump', playerId: p.id, x: p.x, y: p.y, stage: 1, facing: p.facing });
    } else if (!p.jumpDeniedNotified) {
      p.jumpDeniedNotified = true;
      events?.push({ type: 'jumpDenied', playerId: p.id, x: p.x, y: p.y, stage: 1 });
    }
  } else if (now <= p.jumpBufferUntil && !p.onGround && p.airJumpsLeft > 0) {
    if (p.stamina >= CONFIG.costs.doubleJumpStamina) {
      p.stamina -= CONFIG.costs.doubleJumpStamina;
      p.airJumpsLeft -= 1;
      p.vy = -CONFIG.jumpVelocity * F.doubleJumpMultiplier; p.onGround = false;
      p.jumpBufferUntil = -9; p.jumpCutDone = false;
      events?.push({ type: 'jump', playerId: p.id, x: p.x, y: p.y, stage: 2, doubleJump: true, facing: p.facing });
    } else if (!p.jumpDeniedNotified) {
      p.jumpDeniedNotified = true;
      events?.push({ type: 'jumpDenied', playerId: p.id, x: p.x, y: p.y, stage: 2 });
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
  if (collidesSolid(env.platforms, nx, p.y)) {
    const step = Math.sign(p.vx) * 2;
    while (!collidesSolid(env.platforms, p.x + step, p.y) && Math.abs(p.x - nx) > 2) p.x += step;
    if (!dodging) p.vx = 0;
  } else p.x = nx;
  // Y 轴单向承托：下落中且本 tick 脚底跨过平台顶面才落顶站立（跨越判定防穿透/抖动）
  const prevBottom = p.y + PH;
  let ny = p.y + p.vy * dt;
  const newBottom = ny + PH;
  p.onGround = false;
  if (p.vy >= 0) {
    const pl = env.platforms
      .filter(q => p.x < q.x + q.w && p.x + PW > q.x
        && prevBottom <= q.y + 10 && newBottom >= q.y
        && !(q === p.dropPlatform && now < p.dropUntil))
      .sort((a, b) => a.y - b.y)[0];
    if (pl) {
      ny = pl.y - PH;
      p.vy = 0; p.onGround = true; p.support = pl;
    }
  }
  if (!p.onGround) {
    p.support = null;
    if (collidesSolid(env.platforms, p.x, ny)) {
      const g = env.platforms.find(q => q.ground);
      if (p.vy < 0 && g && prevBottom - PH >= g.y + g.h - 12) { ny = g.y + g.h; p.vy = 0; }
      else if (g && prevBottom <= g.y + 10) { ny = g.y - PH; p.vy = 0; p.onGround = true; p.support = g; }
    }
  }
  p.y = ny;
  if (p.dropPlatform && (now >= p.dropUntil || p.y > p.dropPlatform.y + p.dropPlatform.h)) p.dropPlatform = null;

  if (p.onGround && !p.wasOnGround) {
    events?.push({ type: 'landed', playerId: p.id, x: p.x, y: p.y, impact: Math.round(Math.max(0, vyBefore)) });
    p.jumpCutDone = true;
    p.airJumpsLeft = 1;
  }
  if (p.onGround) p.airJumpsLeft = 1;
  p.wasOnGround = p.onGround;
}
