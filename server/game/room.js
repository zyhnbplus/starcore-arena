// 房间管理：创建/加入/准备/开始/重开，驱动 simulation tick。
import { CONFIG } from '../../shared/data/config.js';
import { SKILLS, SKILL_BY_ID, DEFAULT_SKILLS } from '../../shared/data/skills.js';
import { EQUIPMENT, EQUIP_BY_ID, SLOTS, DEFAULT_LOADOUT } from '../../shared/data/equipment.js';
import { createMatch, step, castSkill, basicAttack, snapshot, results } from './simulation.js';
import { AI_DIFFICULTIES, AI_NAMES, createBrain, updateBots } from './ai.js';

const randPick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export function randomLoadout() {
  const out = {};
  for (const slot of SLOTS) out[slot.id] = randPick(EQUIPMENT.filter(e => e.slot === slot.id)).id;
  return out;
}
export function randomSkills() {
  // 保证至少一张攻击 + 一张增益/位移，其余随机，像真人配卡
  const attacks = SKILLS.filter(s => s.type === 'melee' || s.type === 'ranged');
  const utility = SKILLS.filter(s => s.type === 'buff' || s.type === 'move');
  const chosen = [randPick(attacks).id, randPick(utility).id];
  const rest = SKILLS.map(s => s.id).filter(id => !chosen.includes(id));
  while (chosen.length < 4) chosen.push(rest.splice(Math.floor(Math.random() * rest.length), 1)[0]);
  return chosen.sort(() => Math.random() - 0.5);
}

const COLORS = [0x4fc3f7, 0xff8a65, 0xaed581, 0xba68c8];
export const rooms = new Map(); // code -> Room

function genCode() {
  let code;
  do { code = String(Math.floor(100000 + Math.random() * 900000)); } while (rooms.has(code));
  return code;
}
export function validateLoadout(loadout) {
  const out = { ...DEFAULT_LOADOUT };
  for (const slot of SLOTS) {
    const eq = EQUIP_BY_ID[loadout?.[slot.id]];
    if (eq && eq.slot === slot.id) out[slot.id] = eq.id;
  }
  return out;
}
export function validateSkills(skills) {
  const uniq = [...new Set(Array.isArray(skills) ? skills : [])].filter(id => SKILL_BY_ID[id]);
  return uniq.length === 4 ? uniq : [...DEFAULT_SKILLS];
}

export class Room {
  constructor(io, hostSocket, name) {
    this.io = io; this.code = genCode();
    this.hostId = hostSocket.id; this.winMode = 'default';
    this.phase = 'lobby'; // lobby | battle | finished
    this.players = new Map(); this.inputs = new Map();
    this.match = null; this.timer = null; this.seed = null;
    this.brains = new Map(); this.botSeq = 0;
    this.addPlayer(hostSocket, name);
    rooms.set(this.code, this);
  }
  reseat() {
    [...this.players.values()].forEach((p, i) => { p.seat = i; p.color = COLORS[i % 4]; });
  }
  addPlayer(socket, name) {
    const seat = this.players.size;
    const p = {
      id: socket.id, name: String(name || `玩家${seat + 1}`).slice(0, 12),
      color: COLORS[seat % 4], seat, ready: false, connected: true,
      isAI: false, difficulty: null,
      loadout: { ...DEFAULT_LOADOUT }, skills: [...DEFAULT_SKILLS],
    };
    this.players.set(socket.id, p);
    socket.join(this.code); socket.data.roomCode = this.code;
    return p;
  }
  addBot(hostId, difficulty = 'normal') {
    if (hostId !== this.hostId) return { ok: false, error: '只有房主可添加AI' };
    if (this.phase === 'battle') return { ok: false, error: '战斗中不能添加AI' };
    if (this.players.size >= 4) return { ok: false, error: '房间已满（最多4人）' };
    const diff = AI_DIFFICULTIES[difficulty] ? difficulty : 'normal';
    const usedNames = new Set([...this.players.values()].map(p => p.name));
    const baseName = AI_NAMES.find(n => !usedNames.has(`星核AI·${n}`)) || `星核AI${++this.botSeq}`;
    const id = `ai-${this.code}-${++this.botSeq}`;
    const p = {
      id, name: baseName.startsWith('星核AI') ? baseName : `星核AI·${baseName}`,
      color: COLORS[this.players.size % 4], seat: this.players.size,
      ready: true, connected: true, isAI: true, difficulty: diff,
      loadout: randomLoadout(), skills: randomSkills(),
    };
    this.players.set(id, p); this.reseat(); this.broadcastLobby();
    return { ok: true, botId: id };
  }
  removeBot(hostId, botId) {
    if (hostId !== this.hostId) return { ok: false, error: '只有房主可移除AI' };
    if (this.phase === 'battle') return { ok: false, error: '战斗中不能移除AI' };
    const p = this.players.get(botId);
    if (!p?.isAI) return { ok: false, error: '该玩家不是AI' };
    this.players.delete(botId); this.inputs.delete(botId); this.brains.delete(botId);
    this.reseat(); this.broadcastLobby();
    return { ok: true };
  }
  setBotDifficulty(hostId, botId, difficulty) {
    if (hostId !== this.hostId) return { ok: false, error: '只有房主可调整AI难度' };
    const p = this.players.get(botId);
    if (!p?.isAI || !AI_DIFFICULTIES[difficulty]) return { ok: false, error: '参数无效' };
    p.difficulty = difficulty; this.broadcastLobby();
    return { ok: true };
  }
  lobbyState() {
    return {
      code: this.code, hostId: this.hostId, phase: this.phase, winMode: this.winMode,
      players: [...this.players.values()].map(p => ({ ...p })),
    };
  }
  broadcastLobby() { this.io.to(this.code).emit('lobby', this.lobbyState()); }
  setLoadout(id, loadout, skills) {
    const p = this.players.get(id); if (!p || p.isAI || this.phase === 'battle') return;
    p.loadout = validateLoadout(loadout); p.skills = validateSkills(skills);
    this.broadcastLobby();
  }
  setReady(id, ready) {
    const p = this.players.get(id); if (!p || p.isAI) return;
    p.ready = !!ready; this.broadcastLobby();
  }
  canStart(id) {
    return id === this.hostId && this.players.size >= 2 && this.players.size <= 4
      && [...this.players.values()].every(p => p.ready && p.connected);
  }
  start(id) {
    if (!this.canStart(id)) return { ok: false, error: '需要2-4人且全员准备，房主才能开始' };
    this.seed = Math.floor(Math.random() * 2 ** 31);
    this.match = createMatch([...this.players.values()], this.seed, this.winMode);
    this.phase = 'battle'; this.inputs.clear();
    this.brains = new Map([...this.players.values()].filter(p => p.isAI)
      .map(p => [p.id, createBrain(p.difficulty)]));
    this.io.to(this.code).emit('matchStart', { seed: this.seed, map: this.match.map, winMode: this.winMode, snapshot: snapshot(this.match) });
    this.broadcastLobby();
    const dt = 1 / CONFIG.tickRate;
    clearInterval(this.timer);
    this.timer = setInterval(() => {
      // AI 与真人共用输入表与 castSkill 校验路径
      updateBots(this.match, this.brains, this.inputs,
        (id, slot) => castSkill(this.match, id, slot),
        (id) => basicAttack(this.match, id));
      step(this.match, this.inputs, dt);
      const events = this.match.events.splice(0);
      this.io.to(this.code).emit('snapshot', snapshot(this.match));
      if (events.length) this.io.to(this.code).emit('events', events);
      if (this.match.finished) {
        clearInterval(this.timer); this.phase = 'finished';
        this.io.to(this.code).emit('matchEnd', results(this.match));
        this.broadcastLobby();
      }
    }, dt * 1000);
    return { ok: true };
  }
  restart(id) {
    if (id !== this.hostId) return { ok: false, error: '只有房主可重开' };
    clearInterval(this.timer);
    this.phase = 'lobby'; this.match = null; this.brains.clear(); this.inputs.clear();
    for (const p of this.players.values()) {
      if (p.isAI) { // AI 保留，重新随机配装并自动准备
        p.loadout = randomLoadout(); p.skills = randomSkills(); p.ready = true;
      } else p.ready = false;
    }
    this.broadcastLobby();
    return { ok: true };
  }
  handleInput(id, input) {
    this.inputs.set(id, { move: Math.max(-1, Math.min(1, Number(input?.move) || 0)), jump: !!input?.jump, dodge: !!input?.dodge, down: !!input?.down, seq: Number.isFinite(input?.seq) ? input.seq : 0 });
  }
  handleSkill(id, slot) {
    if (this.phase !== 'battle' || !this.match) return { ok: false, error: '未在战斗中' };
    return castSkill(this.match, id, Math.max(0, Math.min(3, Number(slot) || 0)));
  }
  handleBasic(id) {
    if (this.phase !== 'battle' || !this.match) return { ok: false, error: '未在战斗中' };
    return basicAttack(this.match, id);
  }
  disconnect(id) {
    const p = this.players.get(id);
    if (p) { p.connected = false; p.ready = false; }
    if (this.match) { const mp = this.match.players.find(x => x.id === id); if (mp) mp.connected = false; }
    this.inputs.delete(id);
    if (this.phase === 'lobby') { this.players.delete(id); this.reseat(); }
    // 没有在线真人时房间解散（AI 不能独立维持房间）
    const humansOnline = [...this.players.values()].some(x => !x.isAI && x.connected);
    if (!humansOnline) {
      clearInterval(this.timer); rooms.delete(this.code); return;
    }
    if (id === this.hostId) { // 房主转移给下一个在线真人
      const next = [...this.players.values()].find(x => !x.isAI && x.connected);
      if (next) this.hostId = next.id;
    }
    this.broadcastLobby();
  }
}
