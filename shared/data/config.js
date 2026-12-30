// 前后端共用配置
export const CONFIG = {
  tickRate: 45,               // 服务端 tick/快照 Hz（30→45：远程插值与判定更细；CPU 可忽略，带宽约 90KB/s/人）
  matchDurationSec: 180,
  killTarget: 3,
  world: { width: 2400, height: 900, killY: 1050, killXMargin: 220 },
  gravity: 1500,              // px/s^2
  jumpVelocity: 760,          // px/s，可跳约 192px
  player: { w: 44, h: 64 },
  base: { hp: 100, mp: 50, stamina: 100, speed: 200, defense: 0 },
  costs: { jumpStamina: 20, doubleJumpStamina: 15, dodgeStamina: 25 },
  regen: { staminaPerSec: 10, mpPerSec: 4 },
  dodge: { speed: 620, durationMs: 220, cooldownMs: 700 },
  // 普攻三段连斩：无消耗，服务端权威矩形判定，装备 basicDmg 百分比修正生效
  basicAttack: {
    damages: [6, 7, 10],        // 三段原始伤害（第三段带小击退）
    rangeW: 108, rangeH: 92,    // 前方判定矩形
    cooldownMs: 340,            // 段间最小间隔
    finisherCooldownMs: 560,    // 第三段后收招
    comboWindowMs: 950,         // 连段窗口：窗口内再按接下一段，超时从第一段重来
    finisherKnockback: 380,     // 第三段击退速度 px/s
  },
  // 战斗手感（服务端统一判定，真人/AI 同规则）
  feel: {
    coyoteMs: 120,        // 走出平台边缘后仍可起跳的宽限
    jumpBufferMs: 160,    // 落地前提前按跳不吞输入
    jumpCutMultiplier: 0.52, // 松开跳跃键提前截断上升（可变跳高，只作用当前一段）
    doubleJumpMultiplier: 0.85, // 二段跳跳跃力 = 一段的 85%（约 646px/s）
    groundAccel: 3600,    // 地面加速度 px/s^2（起步顺滑不瞬移）
    groundDecel: 4300,    // 地面减速度
    airAccel: 1950,       // 空中加速度（保留惯性与击退）
    turnBoost: 1.9,       // 反向移动时加速倍率（转向跟手）
  },
  winModes: [
    { id: 'default', name: '默认：淘汰 + 3击杀 + 时间到血量胜' },
    { id: 'timeHp', name: '时间到血量高者胜' },
    { id: 'kills', name: '击杀数胜（先到3杀）' },
    { id: 'fall', name: '坠落淘汰（最后存活者胜）' },
  ],
};
export function damageAfterDefense(raw, defense) {
  return Math.max(1, Math.round(raw * 100 / (100 + Math.max(-50, defense))));
}
