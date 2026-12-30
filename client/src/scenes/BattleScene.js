// 战斗场景：渲染服务器快照并插值，触控摇杆/按钮 + 键盘，只发送输入与技能请求。
import { net } from '../net.js';
import { SKILL_BY_ID } from '/shared/data/skills.js';
import { CONFIG } from '/shared/data/config.js';

export class BattleScene extends Phaser.Scene {
  constructor() { super('Battle'); }
  create() {
    this.views = new Map(); this.projViews = new Map();
    this.inputState = { move: 0, jump: false, dodge: false };
    this.touchMove = 0; this.lastSent = 0; this.ended = false;
    const map = net.map;
    this.cameras.main.setBounds(0, 0, map.width, map.height + 200);
    this.cameras.main.setBackgroundColor('#141b3d');
    // 星空背景占位
    const bg = this.add.graphics();
    bg.fillStyle(0xffffff, 0.5);
    for (let i = 0; i < 160; i++) bg.fillCircle(Math.random() * map.width, Math.random() * 700, Math.random() * 2 + 0.5);
    bg.fillStyle(0xffd54f, 0.9); bg.fillCircle(2050, 130, 46); // 星核
    const g = this.add.graphics();
    for (const pl of map.platforms) {
      g.fillStyle(pl.ground ? 0x2e7d5b : 0x3a4785, 1); g.fillRect(pl.x, pl.y, pl.w, pl.h);
      g.fillStyle(0x8be9c9, 1); g.fillRect(pl.x, pl.y, pl.w, 5);
    }
    this.hud = this.add.text(14, 10, '', { fontSize: '18px', color: '#ffffff', backgroundColor: 'rgba(0,0,0,.35)', padding: { x: 8, y: 5 } }).setScrollFactor(0).setDepth(50);
    this.selfHud = this.add.text(14, 48, '', { fontSize: '15px', color: '#cfe0ff', backgroundColor: 'rgba(0,0,0,.35)', padding: { x: 8, y: 5 } }).setScrollFactor(0).setDepth(50);
    this.setupControls();
    net.on('events', (evs) => evs.forEach(e => this.onEvent(e)));
    net.on('matchEnd', (r) => {
      if (this.ended) return; this.ended = true;
      const winner = r.players.find(p => p.id === r.winnerId);
      this.add.text(this.scale.width / 2, this.scale.height / 2 - 40,
        `🏆 ${winner ? winner.name : '无人'} 获胜！\n${r.players.map(p => `${p.name} 击杀${p.kills} 伤害${p.damageDealt}`).join('\n')}\n3秒后回大厅…`,
        { fontSize: '24px', color: '#ffd54f', align: 'center', backgroundColor: 'rgba(0,0,0,.55)', padding: { x: 18, y: 14 } })
        .setOrigin(0.5).setScrollFactor(0).setDepth(99);
      this.time.delayedCall(3000, () => { this.scene.start('Lobby'); });
    });
  }
  onEvent(e) {
    if (e.type === 'damage') {
      const t = this.add.text(e.x + 22, e.y - 14, `-${e.amount}`, { fontSize: '20px', color: '#ff5252', fontStyle: 'bold' }).setDepth(60);
      this.tweens.add({ targets: t, y: e.y - 60, alpha: 0, duration: 800, onComplete: () => t.destroy() });
    } else if (e.type === 'aoe') {
      const c = this.add.circle(e.x, e.y, e.r, 0xff7043, 0.35).setDepth(5);
      this.tweens.add({ targets: c, alpha: 0, duration: 450, onComplete: () => c.destroy() });
    } else if (e.type === 'skill') {
      const c = this.add.circle(e.x, e.y, 34, 0xffd54f, 0.45).setDepth(5);
      this.tweens.add({ targets: c, scale: 1.8, alpha: 0, duration: 350, onComplete: () => c.destroy() });
    } else if (e.type === 'eliminated') {
      const t = this.add.text(this.scale.width / 2, 90, '💥 有玩家被淘汰！', { fontSize: '22px', color: '#ff8a65' }).setOrigin(0.5).setScrollFactor(0).setDepth(90);
      this.time.delayedCall(1600, () => t.destroy());
    }
  }
  makeButton(x, y, r, label, onDown, onUp) {
    const c = this.add.circle(x, y, r, 0xffffff, 0.16).setScrollFactor(0).setDepth(80).setInteractive();
    c.setStrokeStyle(2, 0xffffff, 0.5);
    const t = this.add.text(x, y, label, { fontSize: r > 34 ? '17px' : '13px', color: '#fff', align: 'center' }).setOrigin(0.5).setScrollFactor(0).setDepth(81);
    c.on('pointerdown', () => { c.setFillStyle(0xffffff, 0.35); onDown(); });
    const release = () => { c.setFillStyle(0xffffff, 0.16); onUp && onUp(); };
    c.on('pointerup', release); c.on('pointerout', release);
    return { c, t, x, y, r };
  }
  setupControls() {
    const W = () => this.scale.width, H = () => this.scale.height;
    // 左侧虚拟摇杆
    this.joyBase = this.add.circle(96, H() - 96, 58, 0xffffff, 0.10).setScrollFactor(0).setDepth(80).setStrokeStyle(2, 0xffffff, 0.4);
    this.joyKnob = this.add.circle(96, H() - 96, 26, 0xffffff, 0.35).setScrollFactor(0).setDepth(81);
    this.joyPointer = null;
    this.input.on('pointerdown', (p) => { if (p.x < W() * 0.4 && p.y > H() * 0.45) this.joyPointer = p.id; });
    this.input.on('pointermove', (p) => {
      if (p.id !== this.joyPointer) return;
      const dx = Phaser.Math.Clamp(p.x - 96, -52, 52);
      this.joyKnob.x = 96 + dx;
      this.touchMove = Math.abs(dx) < 10 ? 0 : Math.sign(dx);
    });
    const joyEnd = (p) => { if (p.id === this.joyPointer) { this.joyPointer = null; this.touchMove = 0; this.joyKnob.x = 96; } };
    this.input.on('pointerup', joyEnd);
    // 右侧按钮：跳跃/闪避/技能1-4
    this.btnJump = this.makeButton(W() - 76, H() - 76, 42, '跳跃', () => this.inputState.jump = true, () => this.inputState.jump = false);
    this.btnDodge = this.makeButton(W() - 176, H() - 64, 34, '闪避', () => this.inputState.dodge = true, () => this.inputState.dodge = false);
    this.skillBtns = [0, 1, 2, 3].map(i => {
      const x = W() - 76 - (i % 2) * 92, y = H() - 196 - Math.floor(i / 2) * 92;
      return this.makeButton(x, y, 40, `技能${i + 1}`, () => this.cast(i));
    });
    this.scale.on('resize', () => this.scene.restart());
    // 桌面键盘
    this.keys = this.input.keyboard.addKeys('A,D,SPACE,SHIFT,J,K,L,U');
    this.input.keyboard.on('keydown-J', () => this.cast(0));
    this.input.keyboard.on('keydown-K', () => this.cast(1));
    this.input.keyboard.on('keydown-L', () => this.cast(2));
    this.input.keyboard.on('keydown-U', () => this.cast(3));
  }
  async cast(slot) {
    const r = await net.call('skill', { slot });
    if (r && !r.ok && r.error) {
      const t = this.add.text(this.scale.width / 2, this.scale.height - 40, r.error, { fontSize: '18px', color: '#ffd54f' }).setOrigin(0.5).setScrollFactor(0).setDepth(95);
      this.time.delayedCall(900, () => t.destroy());
    }
  }
  playerView(p) {
    let v = this.views.get(p.id);
    if (v) return v;
    const body = this.add.rectangle(22, 32, CONFIG.player.w, CONFIG.player.h, p.color).setStrokeStyle(3, 0xffffff, 0.8);
    const eye = this.add.circle(32, 22, 5, 0x111111);
    const name = this.add.text(22, -26, p.name, { fontSize: '15px', color: '#fff' }).setOrigin(0.5);
    const barBg = this.add.rectangle(22, -12, 56, 7, 0x000000, 0.55);
    const bar = this.add.rectangle(22 - 28, -12, 56, 7, 0x69f0ae).setOrigin(0, 0.5);
    const cont = this.add.container(p.x, p.y, [body, eye, name, barBg, bar]).setDepth(20);
    v = { cont, body, eye, bar, tx: p.x, ty: p.y };
    this.views.set(p.id, v);
    return v;
  }
  update(time) {
    const snap = net.snapshot; if (!snap) return;
    // 输入发送（约30Hz）
    const k = this.keys;
    const keyMove = (k.D.isDown ? 1 : 0) - (k.A.isDown ? 1 : 0);
    this.inputState.move = keyMove || this.touchMove;
    if (k.SPACE.isDown) this.inputState.jump = true; else if (!this.btnJump.c.input?.isDown) this.inputState.jump = this.inputState.jump && false;
    this.inputState.dodge = k.SHIFT.isDown || this.inputState.dodge;
    if (time - this.lastSent > 33) { this.lastSent = time; net.send('input', { ...this.inputState }); }
    // 玩家渲染 + 插值
    for (const p of snap.players) {
      const v = this.playerView(p);
      v.tx = p.x; v.ty = p.y;
      v.cont.x += (v.tx - v.cont.x) * 0.45;
      v.cont.y += (v.ty - v.cont.y) * 0.45;
      v.eye.x = p.facing > 0 ? 32 : 12;
      v.bar.width = 56 * Math.max(0, p.hp / p.maxHp);
      v.bar.fillColor = p.hp / p.maxHp > 0.35 ? 0x69f0ae : 0xff5252;
      v.cont.setAlpha(p.alive ? (p.connected ? 1 : 0.45) : 0.18);
      if (p.id === net.playerId) this.cameras.main.centerOn(v.cont.x + 22, Math.min(620, v.cont.y + 80));
    }
    // 投射物
    const seen = new Set();
    for (const pr of snap.projectiles) {
      seen.add(pr.id);
      let c = this.projViews.get(pr.id);
      if (!c) { c = this.add.circle(pr.x, pr.y, pr.r, 0xffab40).setDepth(30); this.projViews.set(pr.id, c); }
      c.x += (pr.x - c.x) * 0.6; c.y += (pr.y - c.y) * 0.6;
    }
    for (const [id, c] of this.projViews) if (!seen.has(id)) { c.destroy(); this.projViews.delete(id); }
    // HUD
    const me = snap.players.find(p => p.id === net.playerId);
    const mm = String(Math.floor(snap.timeLeft / 60)), ss = String(Math.floor(snap.timeLeft % 60)).padStart(2, '0');
    this.hud.setText(`⏱ ${mm}:${ss}   ${snap.players.map(p => `${p.name} ❤${p.hp} ⚔${p.kills}`).join('   ')}`);
    if (me) {
      this.selfHud.setText(`生命 ${me.hp}/${me.maxHp}  法力 ${me.mp}/${me.maxMp}  体力 ${me.stamina}/${me.maxStamina}  防御 ${me.defense}${me.silenced ? '  🔇沉默' : ''}`);
      me.skills.forEach((id, i) => {
        const sk = SKILL_BY_ID[id], btn = this.skillBtns[i], cd = me.cooldowns[i];
        btn.t.setText(cd > 0 ? `${sk.name}\n${cd.toFixed(1)}s` : `${sk.name}\n蓝${sk.mpCost}`);
        btn.c.setFillStyle(me.mp < sk.mpCost ? 0xff5252 : 0xffffff, cd > 0 ? 0.07 : 0.16);
      });
    }
  }
}
