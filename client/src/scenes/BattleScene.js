// 战斗场景：精灵角色 + 星空视差背景 + 服务器快照插值，只发送输入与技能请求。
import { net } from '../net.js';
import { SKILLS, SKILL_BY_ID } from '/shared/data/skills.js';
import { CONFIG } from '/shared/data/config.js';

const SEAT_TINTS = [0xffffff, 0xffc0ae, 0xbdf5c9, 0xdcc2ff];
const SEAT_COLORS = ['#7ce7ff', '#ffab7a', '#9dffb0', '#d3a6ff'];
const SPRITE_H = 108;

export class BattleScene extends Phaser.Scene {
  constructor() { super('Battle'); }
  preload() {
    if (!this.textures.exists('hero')) {
      this.load.spritesheet('hero', '/assets/hero-sheet.png', { frameWidth: 288, frameHeight: 272 });
      this.load.image('bg', '/assets/bg.jpg');
      for (const sk of SKILLS) this.load.image('icon-' + sk.id, '/assets/icons/' + sk.id + '.png');
    }
  }
  makeAnims() {
    if (this.anims.exists('hero-run')) return;
    this.anims.create({ key: 'hero-idle', frames: [{ key: 'hero', frame: 0 }], frameRate: 1 });
    this.anims.create({ key: 'hero-attack', frames: this.anims.generateFrameNumbers('hero', { frames: [1, 2] }), frameRate: 11, repeat: 0 });
    this.anims.create({ key: 'hero-jump', frames: [{ key: 'hero', frame: 3 }], frameRate: 1 });
    this.anims.create({ key: 'hero-run', frames: this.anims.generateFrameNumbers('hero', { start: 4, end: 7 }), frameRate: 10, repeat: -1 });
  }
  create() {
    this.views = new Map(); this.projViews = new Map();
    this.inputState = { move: 0, jump: false, dodge: false };
    this.touchMove = 0; this.lastSent = 0; this.ended = false;
    const map = net.map;
    const W = this.scale.width, H = this.scale.height;
    this.cameras.main.setBounds(0, 0, map.width, map.height + 200);
    this.cameras.main.setBackgroundColor('#0a0f2e');
    // 视差星空背景
    this.bg = this.add.image(W / 2, H / 2, 'bg').setScrollFactor(0).setDepth(-10);
    const ts = Math.max(W / 1600, H / 900) * 1.22;
    this.bg.setScale(ts); this.bgW = W; this.bgH = H;
    // 粒子贴图
    if (!this.textures.exists('dot')) {
      const dg = this.make.graphics({ x: 0, y: 0 }, false);
      dg.fillStyle(0xffffff, 1); dg.fillCircle(8, 8, 8);
      dg.fillStyle(0xffffff, 0.35); dg.fillCircle(8, 8, 8);
      dg.generateTexture('dot', 16, 16); dg.destroy();
    }
    this.makeAnims();
    this.drawPlatforms(map);
    this.hud = this.add.text(14, 10, '', { fontSize: '18px', color: '#eaf6ff', backgroundColor: 'rgba(8,14,44,.62)', padding: { x: 10, y: 6 } }).setScrollFactor(0).setDepth(50);
    this.selfHud = this.add.text(14, 50, '', { fontSize: '15px', color: '#bfe9ff', backgroundColor: 'rgba(8,14,44,.62)', padding: { x: 10, y: 6 } }).setScrollFactor(0).setDepth(50);
    this.setupControls();
    net.on('events', (evs) => evs.forEach(e => this.onEvent(e)));
    net.on('matchEnd', (r) => {
      if (this.ended) return; this.ended = true;
      const winner = r.players.find(p => p.id === r.winnerId);
      this.add.text(this.scale.width / 2, this.scale.height / 2 - 40,
        `🏆 ${winner ? (winner.isAI ? '🤖 ' : '') + winner.name : '无人'} 获胜！\n${r.players.map(p => `${p.isAI ? '🤖 ' : ''}${p.name} 击杀${p.kills} 伤害${p.damageDealt}`).join('\n')}\n3秒后回大厅…`,
        { fontSize: '24px', color: '#ffd54f', align: 'center', backgroundColor: 'rgba(8,14,44,.78)', padding: { x: 18, y: 14 } })
        .setOrigin(0.5).setScrollFactor(0).setDepth(99);
      this.time.delayedCall(3000, () => { this.scene.start('Lobby'); });
    });
  }
  drawPlatforms(map) {
    const g = this.add.graphics().setDepth(0);
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const pl of map.platforms) {
      const h = pl.ground ? 58 : pl.h;
      // 底部阴影
      g.fillStyle(0x02040f, 0.35); g.fillRoundedRect(pl.x + 4, pl.y + 8, pl.w, h, 8);
      // 岩体渐变
      g.fillGradientStyle(0x2a3568, 0x232c5c, 0x11173d, 0x0c1130, 1);
      g.fillRoundedRect(pl.x, pl.y, pl.w, h, 7);
      // 岩体纹理斜纹
      g.lineStyle(2, 0x3d4c94, 0.35);
      for (let x = pl.x + 18; x < pl.x + pl.w - 10; x += 46) {
        g.beginPath(); g.moveTo(x, pl.y + h - 6); g.lineTo(x + 16, pl.y + 12); g.strokePath();
      }
      // 顶部发光青边
      g.fillStyle(0x54f2ff, 0.28); g.fillRoundedRect(pl.x - 2, pl.y - 5, pl.w + 4, 12, 6);
      g.fillStyle(0x9ff7ff, 1); g.fillRoundedRect(pl.x, pl.y - 2, pl.w, 5, 3);
      g.fillStyle(0x2fd8e8, 1); g.fillRect(pl.x, pl.y + 3, pl.w, 3);
      // 星核水晶点缀
      const n = Math.floor(pl.w / 260);
      for (let i = 0; i < n; i++) {
        const cx = pl.x + 40 + rnd() * (pl.w - 80), cy = pl.y + 16 + rnd() * Math.max(8, h - 30);
        g.fillStyle(0x63e6ff, 0.85);
        g.fillTriangle(cx, cy - 9, cx - 5, cy + 4, cx + 5, cy + 4);
        g.fillStyle(0xffb347, 0.9); g.fillCircle(cx, cy, 2);
      }
      // 两端橙色能量钉
      g.fillStyle(0xff9a3d, 1);
      g.fillCircle(pl.x + 9, pl.y + 12, 3.5); g.fillCircle(pl.x + pl.w - 9, pl.y + 12, 3.5);
    }
  }
  burst(x, y, color, count = 16, speed = 220) {
    const em = this.add.particles(x, y, 'dot', {
      speed: { min: speed * 0.3, max: speed }, lifespan: { min: 260, max: 620 },
      scale: { start: 0.9, end: 0 }, tint: color, emitting: false, blendMode: 'ADD',
    }).setDepth(45);
    em.explode(count, x, y);
    this.time.delayedCall(800, () => em.destroy());
  }
  onEvent(e) {
    if (e.type === 'damage') {
      const t = this.add.text(e.x + 22, e.y - 52, `-${e.amount}`, { fontSize: '22px', color: '#ff6b5e', fontStyle: 'bold', stroke: '#2a0505', strokeThickness: 4 }).setOrigin(0.5).setDepth(60);
      this.tweens.add({ targets: t, y: e.y - 104, alpha: 0, duration: 820, onComplete: () => t.destroy() });
      this.burst(e.x + 22, e.y + 26, [0xff8a5e, 0xffd54f, 0xffffff], 14, 260);
      const v = this.views.get(e.targetId);
      if (v) { v.hurtUntil = this.time.now + 150; }
    } else if (e.type === 'aoe') {
      const c = this.add.circle(e.x, e.y, e.r, 0xff7043, 0.22).setDepth(5).setStrokeStyle(3, 0xffb347, 0.9);
      this.tweens.add({ targets: c, alpha: 0, scale: 1.12, duration: 480, onComplete: () => c.destroy() });
      this.burst(e.x, e.y, [0xff9a3d, 0xffd54f], 24, 340);
    } else if (e.type === 'skill') {
      const v = this.views.get(e.playerId);
      if (v) { v.attackUntil = this.time.now + 380; v.state = 'attack'; v.spr.play('hero-attack', true); }
      const c = this.add.circle(e.x, e.y, 36, 0x54f2ff, 0.30).setDepth(5).setStrokeStyle(2, 0xbffcff, 0.9);
      this.tweens.add({ targets: c, scale: 1.9, alpha: 0, duration: 360, onComplete: () => c.destroy() });
      this.burst(e.x, e.y, [0x54f2ff, 0xffb347, 0xffffff], 10, 190);
    } else if (e.type === 'effect' && (e.kind === 'heal' || e.kind === 'restoreMp')) {
      const v = this.views.get(e.targetId);
      if (v) this.burst(v.cont.x + 22, v.cont.y + 20, e.kind === 'heal' ? [0x69f0ae, 0xd8ffe9] : [0x54c8ff, 0xd8f4ff], 12, 140);
    } else if (e.type === 'eliminated') {
      const v = this.views.get(e.playerId);
      if (v) this.burst(v.cont.x + 22, v.cont.y + 30, [0xff6b5e, 0xffd54f, 0xffffff], 42, 420);
      const t = this.add.text(this.scale.width / 2, 96, '💥 有玩家被淘汰！', { fontSize: '24px', color: '#ffb347', fontStyle: 'bold', stroke: '#1a0d00', strokeThickness: 4 }).setOrigin(0.5).setScrollFactor(0).setDepth(90);
      this.time.delayedCall(1600, () => t.destroy());
    }
  }
  makeButton(x, y, r, label, onDown, onUp) {
    const c = this.add.circle(x, y, r, 0x0d1b4d, 0.55).setScrollFactor(0).setDepth(80).setInteractive();
    c.setStrokeStyle(2.5, 0x54f2ff, 0.75);
    const t = this.add.text(x, y, label, { fontSize: r > 34 ? '16px' : '13px', color: '#eaf6ff', align: 'center', fontStyle: 'bold' }).setOrigin(0.5).setScrollFactor(0).setDepth(81);
    c.on('pointerdown', () => { c.setFillStyle(0x1d3a8a, 0.8); onDown(); });
    const release = () => { c.setFillStyle(0x0d1b4d, 0.55); onUp && onUp(); };
    c.on('pointerup', release); c.on('pointerout', release);
    return { c, t, x, y, r };
  }
  setupControls() {
    const W = () => this.scale.width, H = () => this.scale.height;
    this.joyBase = this.add.circle(96, H() - 96, 58, 0x0d1b4d, 0.45).setScrollFactor(0).setDepth(80).setStrokeStyle(2.5, 0x54f2ff, 0.6);
    this.joyKnob = this.add.circle(96, H() - 96, 26, 0x54f2ff, 0.45).setScrollFactor(0).setDepth(81).setStrokeStyle(2, 0xbffcff, 0.9);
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
    this.btnJump = this.makeButton(W() - 76, H() - 76, 42, '跳跃', () => this.inputState.jump = true, () => this.inputState.jump = false);
    this.btnJump.c.setStrokeStyle(2.5, 0xffb347, 0.9);
    this.btnDodge = this.makeButton(W() - 176, H() - 64, 34, '闪避', () => this.inputState.dodge = true, () => this.inputState.dodge = false);
    this.skillBtns = [0, 1, 2, 3].map(i => {
      const x = W() - 76 - (i % 2) * 92, y = H() - 196 - Math.floor(i / 2) * 92;
      const btn = this.makeButton(x, y, 40, '', () => this.cast(i));
      btn.icon = this.add.image(x, y - 4, 'icon-slash').setDisplaySize(70, 70).setScrollFactor(0).setDepth(81);
      const maskG = this.make.graphics({ x: 0, y: 0 }, false).setScrollFactor(0);
      maskG.fillStyle(0xffffff); maskG.fillCircle(x, y - 4, 33);
      btn.icon.setMask(maskG.createGeometryMask());
      btn.shade = this.add.graphics().setScrollFactor(0).setDepth(82);
      btn.t.setY(y + 30).setFontSize(11).setDepth(83);
      btn.cdText = this.add.text(x, y - 4, '', { fontSize: '19px', color: '#ffffff', fontStyle: 'bold', stroke: '#05081f', strokeThickness: 4 }).setOrigin(0.5).setScrollFactor(0).setDepth(83);
      btn.skillId = null;
      return btn;
    });
    this.scale.on('resize', () => this.scene.restart());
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
    const seat = p.seat ?? 0;
    const shadow = this.add.ellipse(22, 66, 56, 13, 0x02040f, 0.5);
    const glow = this.add.ellipse(22, 64, 74, 18, seat === 1 ? 0xff8a5e : 0x54f2ff, 0.22);
    const spr = this.add.sprite(22, 68, 'hero', 0).setOrigin(0.5, 1);
    spr.setDisplaySize(SPRITE_H * 288 / 272, SPRITE_H);
    spr.setTint(SEAT_TINTS[seat % 4]);
    const name = this.add.text(22, -64, p.isAI ? `🤖 ${p.name}` : p.name, { fontSize: '15px', color: SEAT_COLORS[seat % 4], fontStyle: 'bold', stroke: '#05081f', strokeThickness: 4 }).setOrigin(0.5);
    const barBg = this.add.rectangle(22, -48, 60, 8, 0x05081f, 0.72).setStrokeStyle(1, 0x9ff7ff, 0.55);
    const bar = this.add.rectangle(22 - 29, -48, 58, 6, 0x69f0ae).setOrigin(0, 0.5);
    const cont = this.add.container(p.x, p.y, [glow, shadow, spr, name, barBg, bar]).setDepth(20);
    v = { cont, spr, bar, name, tx: p.x, ty: p.y, seat, attackUntil: 0, hurtUntil: 0, phase: Math.random() * 6.28, state: '' };
    this.views.set(p.id, v);
    return v;
  }
  setState(v, state) {
    if (v.state === state) return; v.state = state;
    v.spr.play('hero-' + state, true);
  }
  update(time) {
    const snap = net.snapshot; if (!snap) return;
    if (this.bg) {
      this.bg.x = this.bgW / 2 - (this.cameras.main.scrollX - 560) * 0.09;
      this.bg.y = this.bgH / 2 - (this.cameras.main.scrollY - 160) * 0.06;
    }
    const k = this.keys;
    const keyMove = (k.D.isDown ? 1 : 0) - (k.A.isDown ? 1 : 0);
    this.inputState.move = keyMove || this.touchMove;
    if (k.SPACE.isDown) this.inputState.jump = true; else if (!this.btnJump.c.input?.isDown) this.inputState.jump = false;
    this.inputState.dodge = k.SHIFT.isDown || this.inputState.dodge;
    if (time - this.lastSent > 33) { this.lastSent = time; net.send('input', { ...this.inputState }); }
    for (const p of snap.players) {
      const v = this.playerView(p);
      v.tx = p.x; v.ty = p.y;
      v.cont.x += (v.tx - v.cont.x) * 0.45;
      v.cont.y += (v.ty - v.cont.y) * 0.45;
      const moving = Math.abs(p.vx) > 35;
      const attacking = time < v.attackUntil;
      if (!attacking) this.setState(v, !p.onGround ? 'jump' : (moving ? 'run' : 'idle'));
      v.spr.setFlipX(p.facing < 0);
      // 呼吸 / 奔跑弹跳 / 空中倾斜
      let bob = 0, rot = 0;
      if (attacking) { rot = p.facing * 0.06; }
      else if (!p.onGround) { rot = Phaser.Math.Clamp(p.vy / 2600, -0.16, 0.2) * p.facing; }
      else if (moving) { bob = -Math.abs(Math.sin(time / 100 + v.phase)) * 2.5; rot = p.facing * 0.05; }
      else { bob = Math.sin(time / 480 + v.phase) * 2.2; }
      v.spr.y = 68 + bob;
      v.spr.rotation = rot;
      // 受击闪白
      if (time < v.hurtUntil) v.spr.setTintFill(0xffffff);
      else { v.spr.clearTint(); v.spr.setTint(SEAT_TINTS[v.seat % 4]); }
      v.bar.width = 58 * Math.max(0, p.hp / p.maxHp);
      v.bar.fillColor = p.hp / p.maxHp > 0.35 ? 0x69f0ae : 0xff5252;
      v.cont.setAlpha(p.alive ? (p.connected ? 1 : 0.45) : 0.18);
      if (p.id === net.playerId) this.cameras.main.centerOn(v.cont.x + 22, Math.min(620, v.cont.y + 80));
    }
    // 投射物：发光核心 + 拖尾
    const seen = new Set();
    for (const pr of snap.projectiles) {
      seen.add(pr.id);
      let c = this.projViews.get(pr.id);
      if (!c) {
        const halo = this.add.circle(0, 0, pr.r * 1.9, 0xff9a3d, 0.30);
        const core = this.add.circle(0, 0, pr.r * 0.72, 0xffe9b0, 1).setStrokeStyle(2, 0xffb347, 1);
        c = this.add.container(pr.x, pr.y, [halo, core]).setDepth(30);
        c.lastTrail = 0;
        this.projViews.set(pr.id, c);
      }
      c.x += (pr.x - c.x) * 0.6; c.y += (pr.y - c.y) * 0.6;
      c.setScale(1 + Math.sin(time / 55) * 0.14);
      if (time - c.lastTrail > 36) {
        c.lastTrail = time;
        const tr = this.add.circle(c.x, c.y, pr.r * 0.62, 0xffb347, 0.42).setDepth(29);
        this.tweens.add({ targets: tr, alpha: 0, scale: 0.25, duration: 300, onComplete: () => tr.destroy() });
      }
    }
    for (const [id, c] of this.projViews) if (!seen.has(id)) {
      this.burst(c.x, c.y, [0xffb347, 0xffe9b0], 10, 200);
      c.destroy(); this.projViews.delete(id);
    }
    const me = snap.players.find(p => p.id === net.playerId);
    const mm = String(Math.floor(snap.timeLeft / 60)), ss = String(Math.floor(snap.timeLeft % 60)).padStart(2, '0');
    this.hud.setText(`⏱ ${mm}:${ss}   ${snap.players.map(p => `${p.isAI ? '🤖' : ''}${p.name} ❤${p.hp} ⚔${p.kills}`).join('   ')}`);
    if (me) {
      this.selfHud.setText(`生命 ${me.hp}/${me.maxHp}  法力 ${me.mp}/${me.maxMp}  体力 ${me.stamina}/${me.maxStamina}  防御 ${me.defense}${me.silenced ? '  🔇沉默' : ''}`);
      me.skills.forEach((id, i) => {
        const sk = SKILL_BY_ID[id], btn = this.skillBtns[i], cd = me.cooldowns[i];
        if (btn.skillId !== id) { btn.skillId = id; btn.icon.setTexture('icon-' + id); btn.t.setText(sk.name); }
        const noMp = me.mp < sk.mpCost;
        btn.cdText.setText(cd > 0 ? cd.toFixed(1) : (noMp ? `蓝${sk.mpCost}` : ''));
        btn.cdText.setColor(cd > 0 ? '#ffffff' : '#ff8a7a');
        btn.icon.setAlpha(cd > 0 ? 0.72 : (noMp ? 0.5 : 1));
        if (noMp && cd <= 0) btn.icon.setTint(0xcc7777); else btn.icon.clearTint();
        btn.c.setFillStyle(noMp ? 0x5c1626 : 0x0d1b4d, 0.55);
        btn.c.setStrokeStyle(2.5, cd > 0 ? 0x5a6b9e : (noMp ? 0xff6b5e : 0x54f2ff), 0.9);
        btn.shade.clear();
        if (cd > 0) {
          const frac = Math.min(1, cd / sk.cooldownSec);
          btn.shade.fillStyle(0x02040f, 0.58);
          btn.shade.slice(btn.x, btn.y - 4, 34, Phaser.Math.DegToRad(-90), Phaser.Math.DegToRad(-90 + 360 * frac), false);
          btn.shade.fillPath();
        }
      });
    }
  }
}
