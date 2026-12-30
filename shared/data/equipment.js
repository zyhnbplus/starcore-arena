// 装备：4 槽位 × 3 件。stats 为属性修正（可正可负），skillDmg/basicDmg 为百分比修正。
export const SLOTS = [
  { id: 'head', name: '头部' }, { id: 'chest', name: '胸部' },
  { id: 'weapon', name: '武器' }, { id: 'shoes', name: '鞋子' },
];
const E = (id, name, slot, stats, skillDmg, basicDmg, desc) =>
  ({ id, name, slot, stats: { hp: 0, mp: 0, stamina: 0, speed: 0, defense: 0, ...stats }, skillDmg, basicDmg, desc });
export const EQUIPMENT = [
  E('iron-helm', '铁盔', 'head', { hp: 15, defense: 8, speed: -10 }, 0, 0, '+15生命 +8防御，-10移速'),
  E('sage-circlet', '贤者头环', 'head', { mp: 25, hp: -10 }, 10, 0, '+25法力 +10%技能伤害，-10生命'),
  E('wind-hood', '疾风兜帽', 'head', { speed: 25, defense: -5 }, 0, 5, '+25移速 +5%普攻，-5防御'),
  E('heavy-armor', '重甲', 'chest', { hp: 40, defense: 20, speed: -35 }, 0, 0, '+40生命 +20防御，-35移速'),
  E('leather-armor', '皮甲', 'chest', { hp: 15, defense: 8, stamina: 10 }, 0, 0, '+15生命 +8防御 +10体力'),
  E('mage-robe', '法袍', 'chest', { mp: 30, defense: -5, hp: -5 }, 15, 0, '+30法力 +15%技能伤害，-5防御 -5生命'),
  E('long-blade', '长刃', 'weapon', { mp: -15 }, 25, 15, '+25%技能伤害 +15%普攻，-15法力上限'),
  E('war-hammer', '战锤', 'weapon', { speed: -20, hp: 10 }, 10, 30, '+30%普攻 +10%技能伤害 +10生命，-20移速'),
  E('arcane-wand', '奥术杖', 'weapon', { mp: 20, hp: -10 }, 20, -10, '+20法力 +20%技能伤害，-10生命 -10%普攻'),
  E('light-boots', '轻靴', 'shoes', { speed: 45, stamina: -20 }, 0, 0, '+45移速，-20体力上限'),
  E('stamina-boots', '耐力靴', 'shoes', { stamina: 40, speed: -10 }, 0, 0, '+40体力上限，-10移速'),
  E('iron-boots', '铁靴', 'shoes', { defense: 10, hp: 10, speed: -25 }, 0, 5, '+10防御 +10生命 +5%普攻，-25移速'),
];
export const EQUIP_BY_ID = Object.fromEntries(EQUIPMENT.map(e => [e.id, e]));
export const DEFAULT_LOADOUT = { head: 'leather-armor', chest: 'leather-armor', weapon: 'long-blade', shoes: 'light-boots' };
// 修正默认：每槽第一件
DEFAULT_LOADOUT.head = 'iron-helm'; DEFAULT_LOADOUT.chest = 'heavy-armor';
DEFAULT_LOADOUT.weapon = 'long-blade'; DEFAULT_LOADOUT.shoes = 'light-boots';
export function computeStats(loadout, base) {
  const s = { ...base }; let skillDmg = 0, basicDmg = 0;
  for (const slot of SLOTS) {
    const eq = EQUIP_BY_ID[loadout?.[slot.id]];
    if (!eq || eq.slot !== slot.id) continue;
    for (const k of Object.keys(s)) s[k] += eq.stats[k] || 0;
    skillDmg += eq.skillDmg; basicDmg += eq.basicDmg;
  }
  s.hp = Math.max(30, s.hp); s.mp = Math.max(10, s.mp);
  s.stamina = Math.max(30, s.stamina); s.speed = Math.max(80, s.speed);
  return { ...s, skillDmgPct: skillDmg, basicDmgPct: basicDmg };
}
