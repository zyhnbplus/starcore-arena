// 前后端共用配置
export const CONFIG = {
  tickRate: 30,               // 服务端 tick Hz
  matchDurationSec: 180,
  killTarget: 3,
  world: { width: 2400, height: 900, killY: 1050, killXMargin: 220 },
  gravity: 1500,              // px/s^2
  jumpVelocity: 760,          // px/s，可跳约 192px
  player: { w: 44, h: 64 },
  base: { hp: 100, mp: 50, stamina: 100, speed: 200, defense: 0 },
  costs: { jumpStamina: 20, dodgeStamina: 25 },
  regen: { staminaPerSec: 10, mpPerSec: 4 },
  dodge: { speed: 620, durationMs: 220, cooldownMs: 700 },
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
