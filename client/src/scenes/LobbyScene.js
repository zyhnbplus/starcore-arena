// 大厅：DOM 覆盖层（创建/加入房间、选装备、选4技能、准备、开始、结算重开）
import { net } from '../net.js';
import { audio } from '../audio.js';
import { EQUIPMENT, SLOTS, DEFAULT_LOADOUT } from '/shared/data/equipment.js';
import { SKILLS, TYPE_NAMES, DEFAULT_SKILLS } from '/shared/data/skills.js';
import { CONFIG } from '/shared/data/config.js';

export class LobbyScene extends Phaser.Scene {
  constructor() { super('Lobby'); }
  preload() {
    this.load.spritesheet('hero', '/assets/hero-sheet.png', { frameWidth: 288, frameHeight: 272 });
    this.load.image('bg', '/assets/bg.jpg');
    for (const sk of SKILLS) this.load.image('icon-' + sk.id, '/assets/icons/' + sk.id + '.png');
  }
  create() {
    audio.setBgm('lobby');
    this.el = document.getElementById('lobby');
    this.el.classList.remove('hidden');
    this.loadout = { ...DEFAULT_LOADOUT };
    this.skills = [...DEFAULT_SKILLS];
    this.results = null;
    this.renderEntry();
    (this._offs || []).forEach(off => off());
    this._offs = [
      net.on('lobby', () => { if (this.inRoom) this.renderRoom(); }),
      net.on('matchStart', () => { this.el.classList.add('hidden'); this.scene.start('Battle'); }),
      net.on('matchEnd', (r) => { this.results = r; }),
    ];
    // 战斗结束回大厅时由 BattleScene 唤醒
    this.events.on('wake', () => { this.el.classList.remove('hidden'); this.renderRoom(); });
  }
  esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  renderEntry() {
    this.inRoom = false;
    this.el.innerHTML = `
      <div class="hero-wrap"><img class="hero-img" src="/assets/hero-attack.png" alt="星核战士">
      <div><h1>⭐ 星核平台乱斗</h1><div class="sub">2-4人联机 · 可加AI陪练 · 180 秒平台乱斗</div></div>
      <img class="hero-img flip" src="/assets/hero-run.png" alt="星核战士"></div>
      <div class="card">
        <div class="row"><input id="name" placeholder="你的昵称" maxlength="12" style="flex:1">
        <button id="create">创建房间</button></div>
        <div class="row" style="margin-top:10px"><input id="code" placeholder="6位房间码" maxlength="6" inputmode="numeric" style="flex:1">
        <button id="join" class="ghost">加入房间</button></div>
        <div id="msg"></div>
      </div>
      <details class="card help-card"><summary>📖 操作说明（手机点右上角「⛶ 全屏」体验最佳）</summary>
      <div style="margin-top:6px">左下摇杆移动（推得越远跑得越快），右下大圆 ⚔️ 普攻三段连斩（无消耗），旁边跳跃/闪避，上排技能1-4，可多指同时按；桌面 A/D 移动、空格跳、Shift 闪避、J 普攻、U/I/O/P 技能。空中再按一次跳跃=二段跳；平台是单向的，一段跳可直接穿台上顶，站在平台上摇杆下拉+跳跃（桌面 S/↓+空格）可穿台下落。初始属性人人一致，装备含正负词条。</div></details>`;
    const name = () => this.el.querySelector('#name').value.trim() || '玩家';
    const msg = (t) => { this.el.querySelector('#msg').textContent = t; };
    this.el.querySelector('#create').onclick = async () => {
      const r = await net.call('createRoom', { name: name() });
      if (r.ok) { this.inRoom = true; this.renderRoom(); } else msg(r.error || '创建失败');
    };
    this.el.querySelector('#join').onclick = async () => {
      const r = await net.call('joinRoom', { code: this.el.querySelector('#code').value.trim(), name: name() });
      if (r.ok) { this.inRoom = true; this.renderRoom(); } else msg(r.error || '加入失败');
    };
  }
  syncLoadout() { net.send('setLoadout', { loadout: this.loadout, skills: this.skills }); }
  renderRoom() {
    const s = net.lobby; if (!s) return;
    const me = s.players.find(p => p.id === net.playerId);
    const isHost = s.hostId === net.playerId;
    const allReady = s.players.length >= 2 && s.players.every(p => p.ready);
    const equipHtml = SLOTS.map(slot => `
      <div class="slot-title">${slot.name}</div><div class="grid">
      ${EQUIPMENT.filter(e => e.slot === slot.id).map(e => `
        <div class="pick ${this.loadout[slot.id] === e.id ? 'sel' : ''}" data-equip="${e.id}" data-slot="${slot.id}">
          <b>${e.name}</b><span>${e.desc}</span></div>`).join('')}</div>`).join('');
    const skillHtml = SKILLS.map(sk => `
      <div class="pick skill-pick ${this.skills.includes(sk.id) ? 'sel' : ''}" data-skill="${sk.id}">
        <img class="sk-icon" src="/assets/icons/${sk.id}.png" alt="${sk.name}">
        <b>${sk.name} <small>[${TYPE_NAMES[sk.type]}]</small></b>
        <span>${sk.desc}<br>法力${sk.mpCost} · 冷却${sk.cooldownSec}s · 体力${sk.staminaCost}</span></div>`).join('');
    const DIFF_NAMES = { easy: '简单', normal: '普通', hard: '困难' };
    const playerHtml = s.players.map(p => `<div>${p.id === s.hostId ? '👑' : '•'} ${p.isAI ? '🤖 ' : ''}${this.esc(p.name)}${p.isAI ? ` <small style="color:#ffd54f">[AI·${DIFF_NAMES[p.difficulty] || '普通'}]</small>` : ''} ${p.ready ? '✅已准备' : '⏳未准备'} ${p.connected ? '' : '（掉线）'}
      ${isHost && p.isAI && s.phase !== 'battle' ? `<select data-bot-diff="${p.id}">${Object.entries(DIFF_NAMES).map(([k, v]) => `<option value="${k}" ${p.difficulty === k ? 'selected' : ''}>${v}</option>`).join('')}</select> <button class="ghost" data-remove-bot="${p.id}" style="padding:2px 10px">移除</button>` : ''}
      <br><small style="color:#9fb0e8">技能：${p.skills.map(id => SKILLS.find(x => x.id === id)?.name).join('、')}</small></div>`).join('');
    const resultHtml = this.results ? `<div class="card"><b>🏆 结算</b>
      <div>胜者：${this.results.players.find(p => p.id === this.results.winnerId)?.isAI ? '🤖 ' : ''}${this.esc(this.results.players.find(p => p.id === this.results.winnerId)?.name || '无')}（${this.results.reason}）</div>
      ${this.results.players.map(p => `<div>${p.isAI ? '🤖 ' : ''}${this.esc(p.name)}：击杀 ${p.kills} · 伤害 ${p.damageDealt} · 剩余生命 ${p.hp}</div>`).join('')}
      ${isHost ? '<button id="restart" style="margin-top:8px">重开（回大厅）</button>' : '<div>等待房主重开…</div>'}</div>` : '';
    this.el.innerHTML = `
      <h1>⭐ 星核平台乱斗</h1>
      <div class="card"><div class="row"><span>房间码</span><span class="code">${s.code}</span>
        <span style="color:#9fb0e8">发给朋友加入（2-4人）</span></div>
        <div id="players">${playerHtml}</div>
        ${isHost && s.phase !== 'battle' ? `<div class="row" style="margin-top:10px">
          <button id="add-bot" class="ghost" ${s.players.length >= 4 ? 'disabled' : ''}>🤖 添加AI陪练</button>
          <select id="bot-diff">${Object.entries(DIFF_NAMES).map(([k, v]) => `<option value="${k}" ${k === (this.botDiff || 'normal') ? 'selected' : ''}>${v}</option>`).join('')}</select>
          <span style="color:#9fb0e8;font-size:13px">单人 + AI 即可开打，最多4名参战者</span></div>` : ''}
        <div class="row" style="margin-top:10px">
          <button id="ready" class="${me?.ready ? 'ready-on' : ''}">${me?.ready ? '取消准备' : '准备'}</button>
          ${isHost ? `<button id="start" ${allReady ? '' : 'disabled'}>开始战斗</button>
          <select id="winmode">${CONFIG.winModes.map(m => `<option value="${m.id}" ${s.winMode === m.id ? 'selected' : ''}>${m.name}</option>`).join('')}</select>` : '<span style="color:#9fb0e8">等待房主开始</span>'}
        </div><div id="msg"></div></div>
      ${resultHtml}
      <div class="card"><b>🎒 选择装备（每槽1件）</b>${equipHtml}</div>
      <div class="card"><b>🃏 选择技能卡（已选 ${this.skills.length}/4）</b><div class="grid" style="margin-top:8px">${skillHtml}</div></div>`;
    this.el.querySelector('#ready').onclick = () => { audio.sfx('ready'); this.syncLoadout(); net.send('ready', { ready: !me?.ready }); };
    const startBtn = this.el.querySelector('#start');
    if (startBtn) startBtn.onclick = async () => {
      audio.sfx('countdown');
      this.syncLoadout();
      const r = await net.call('start');
      if (!r.ok) this.el.querySelector('#msg').textContent = r.error;
    };
    const wm = this.el.querySelector('#winmode');
    if (wm) wm.onchange = () => net.send('setWinMode', { winMode: wm.value });
    const addBot = this.el.querySelector('#add-bot');
    if (addBot) addBot.onclick = async () => {
      const diff = this.el.querySelector('#bot-diff')?.value || 'normal';
      this.botDiff = diff;
      const r = await net.call('addBot', { difficulty: diff });
      if (!r.ok) this.el.querySelector('#msg').textContent = r.error;
    };
    const botDiffSel = this.el.querySelector('#bot-diff');
    if (botDiffSel) botDiffSel.onchange = () => { this.botDiff = botDiffSel.value; };
    this.el.querySelectorAll('[data-remove-bot]').forEach(el => el.onclick = async () => {
      const r = await net.call('removeBot', { botId: el.dataset.removeBot });
      if (!r.ok) this.el.querySelector('#msg').textContent = r.error;
    });
    this.el.querySelectorAll('[data-bot-diff]').forEach(el => el.onchange = () =>
      net.call('setBotDifficulty', { botId: el.dataset.botDiff, difficulty: el.value }));
    const rs = this.el.querySelector('#restart');
    if (rs) rs.onclick = async () => { this.results = null; await net.call('restart'); };
    this.el.querySelectorAll('[data-equip]').forEach(el => el.onclick = () => {
      this.loadout[el.dataset.slot] = el.dataset.equip; this.syncLoadout(); this.renderRoom();
    });
    this.el.querySelectorAll('[data-skill]').forEach(el => el.onclick = () => {
      const id = el.dataset.skill;
      if (this.skills.includes(id)) this.skills = this.skills.filter(x => x !== id);
      else if (this.skills.length < 4) this.skills.push(id);
      this.syncLoadout(); this.renderRoom();
    });
  }
}
