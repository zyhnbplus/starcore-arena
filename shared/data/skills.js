// 24 张技能卡，数据驱动，前后端共用。
// type: buff/debuff/melee/ranged/move
// shape: self/rect/circle/cone/projectile
// effects: [{kind, value, durationSec}] kind 见 simulation.js applyEffect
const S = (id, name, type, desc, mp, cd, stamina, shape, range, damage, effects, durationSec, target) =>
  ({ id, name, type, desc, mpCost: mp, cooldownSec: cd, staminaCost: stamina, shape, range, damage, effects, durationSec, target });
export const SKILLS = [
  // 增益 5
  S('swift', '疾风步', 'buff', '移速+40%，持续4秒', 10, 10, 0, 'self', {}, 0, [{ kind: 'speedPct', value: 40, durationSec: 4 }], 4, 'self'),
  S('iron-skin', '铁壁', 'buff', '防御+30，持续5秒', 12, 14, 0, 'self', {}, 0, [{ kind: 'defense', value: 30, durationSec: 5 }], 5, 'self'),
  S('heal', '星辉治愈', 'buff', '回复30生命', 18, 16, 0, 'self', {}, 0, [{ kind: 'heal', value: 30, durationSec: 0 }], 0, 'self'),
  S('mana-surge', '法力涌泉', 'buff', '回复25法力并回20体力', 0, 18, 0, 'self', {}, 0, [{ kind: 'restoreMp', value: 25, durationSec: 0 }, { kind: 'stamina', value: 20, durationSec: 0 }], 0, 'self'),
  S('rage', '狂怒', 'buff', '技能伤害+30%、移速+15%，持续5秒', 15, 20, 10, 'self', {}, 0, [{ kind: 'skillDmgPct', value: 30, durationSec: 5 }, { kind: 'speedPct', value: 15, durationSec: 5 }], 5, 'self'),
  // 减益 5（服务器范围判定）
  S('frost-nova', '寒霜新星', 'debuff', '半径180内敌人减速50%并受8伤害，持续3秒', 14, 12, 0, 'circle', { r: 180 }, 8, [{ kind: 'slowPct', value: 50, durationSec: 3 }], 3, 'enemy'),
  S('armor-break', '破甲吼', 'debuff', '前方扇形敌人防御-25，持续4秒', 10, 12, 5, 'cone', { r: 220, angle: 70 }, 5, [{ kind: 'defense', value: -25, durationSec: 4 }], 4, 'enemy'),
  S('silence', '沉默领域', 'debuff', '半径200内敌人沉默3秒（不能放技能）', 16, 18, 0, 'circle', { r: 200 }, 0, [{ kind: 'silence', value: 1, durationSec: 3 }], 3, 'enemy'),
  S('poison', '剧毒扩散', 'debuff', '半径170内敌人中毒，每秒6伤害持续4秒', 14, 14, 0, 'circle', { r: 170 }, 0, [{ kind: 'dot', value: 6, durationSec: 4 }], 4, 'enemy'),
  S('gravity-well', '重力井', 'debuff', '半径240内敌人减速35%并被拉向中心，持续2.5秒', 18, 16, 0, 'circle', { r: 240 }, 6, [{ kind: 'slowPct', value: 35, durationSec: 2.5 }, { kind: 'pull', value: 260, durationSec: 0 }], 2.5, 'enemy'),
  // 近战 5（矩形/扇形）
  S('slash', '星刃斩', 'melee', '前方矩形18伤害', 6, 3, 10, 'rect', { w: 110, h: 90 }, 18, [], 0, 'enemy'),
  S('heavy-smash', '重锤猛击', 'melee', '前方矩形30伤害并击退', 12, 7, 20, 'rect', { w: 100, h: 100 }, 30, [{ kind: 'knockback', value: 520, durationSec: 0 }], 0, 'enemy'),
  S('whirlwind', '旋风斩', 'melee', '周围半径130敌人16伤害', 14, 9, 15, 'circle', { r: 130 }, 16, [{ kind: 'knockback', value: 300, durationSec: 0 }], 0, 'enemy'),
  S('uppercut', '升龙拳', 'melee', '前方扇形20伤害并击飞', 10, 6, 15, 'cone', { r: 120, angle: 80 }, 20, [{ kind: 'launch', value: 620, durationSec: 0 }], 0, 'enemy'),
  S('triple-cut', '三段斩', 'melee', '前方矩形24伤害，冷却短', 8, 4, 12, 'rect', { w: 120, h: 80 }, 24, [], 0, 'enemy'),
  // 远程 5（投射物/圆形）
  S('fireball', '火球术', 'ranged', '投射火球，命中22伤害', 12, 5, 0, 'projectile', { speed: 620, r: 22, lifeSec: 1.6 }, 22, [], 0, 'enemy'),
  S('ice-shard', '冰锥', 'ranged', '快速冰锥14伤害并减速30%2秒', 8, 3.5, 0, 'projectile', { speed: 820, r: 16, lifeSec: 1.4 }, 14, [{ kind: 'slowPct', value: 30, durationSec: 2 }], 2, 'enemy'),
  S('meteor', '陨星坠落', 'ranged', '前方420处圆形爆炸34伤害', 22, 12, 0, 'circle', { r: 150, offsetX: 420 }, 34, [{ kind: 'knockback', value: 380, durationSec: 0 }], 0, 'enemy'),
  S('arc-bolt', '电弧弹', 'ranged', '投射电弧18伤害并沉默1秒', 14, 7, 0, 'projectile', { speed: 700, r: 18, lifeSec: 1.5 }, 18, [{ kind: 'silence', value: 1, durationSec: 1 }], 1, 'enemy'),
  S('star-rain', '星雨', 'ranged', '自身周围半径260敌人12伤害', 16, 10, 0, 'circle', { r: 260 }, 12, [], 0, 'enemy'),
  // 位移 4
  S('dash-strike', '冲刺突袭', 'move', '向前冲刺320并对路径敌人14伤害', 10, 6, 15, 'rect', { w: 340, h: 90, dash: 320 }, 14, [], 0, 'enemy'),
  S('blink', '闪现', 'move', '向面朝方向瞬移300（不穿平台）', 18, 12, 0, 'self', { dash: 300, blink: true }, 0, [], 0, 'self'),
  S('sky-leap', '星跃', 'move', '向上跃起并回复15体力', 8, 7, 0, 'self', { leap: 820 }, 0, [{ kind: 'stamina', value: 15, durationSec: 0 }], 0, 'self'),
  S('shadow-step', '影步', 'move', '向后闪避260并移速+25%2秒', 10, 8, 10, 'self', { dash: -260 }, 0, [{ kind: 'speedPct', value: 25, durationSec: 2 }], 2, 'self'),
];
export const SKILL_BY_ID = Object.fromEntries(SKILLS.map(s => [s.id, s]));
export const DEFAULT_SKILLS = ['slash', 'fireball', 'swift', 'frost-nova'];
export const TYPE_NAMES = { buff: '增益', debuff: '减益', melee: '近战', ranged: '远程', move: '位移' };
