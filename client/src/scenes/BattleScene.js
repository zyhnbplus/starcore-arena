// 战斗场景：精灵角色 + 星空视差背景 + 快照插值 + DOM 多点触控 + 差异化技能特效。
// 只发送输入与技能请求，服务器权威不变。
import { net } from '../net.js';
import { viewport } from '../viewport.js';
import { audio } from '../audio.js';
import { SKILLS, SKILL_BY_ID } from '/shared/data/skills.js';

const SEAT_TINTS = [0xffffff, 0xffc0ae, 0xbdf5c9, 0xdcc2ff];
const SEAT_COLORS = ['#7ce7ff', '#ffab7a', '#9dffb0', '#d3a6ff'];
const SPRITE_H = 108;

// 技能 -> 特效配色（命中粒子/拖尾/光环统一）
const SKILL_FX = {
  'swift': [0x69f0ae, 0xd8ffe9], 'iron-skin': [0xffd54f, 0xfff3c4], 'heal': [0x69f0ae, 0xeafff2],
  'mana-surge': [0x54c8ff, 0xd8f4ff], 'rage': [0xff5252, 0xffb347],
  'frost-nova': [0x8be9ff, 0xe6fbff], 'armor-break': [0xffab7a, 0xff7043], 'silence': [0xb388ff, 0x7c4dff],
  'poison': [0x9dff57, 0x4caf50], 'gravity-well': [0xba68c8, 0x7b1fa2],
  'slash': [0x54f2ff, 0xffffff], 'heavy-smash': [0xff9a3d, 0xff7043], 'whirlwind': [0xbffcff, 0x54f2ff],
  'uppercut': [0xffb347, 0xfff3c4], 'triple-cut': [0x54f2ff, 0xb388ff],
  'fireball': [0xff7043, 0xffd54f], 'ice-shard': [0x8be9ff, 0xffffff], 'meteor': [0xff7043, 0xff5252],
  'arc-bolt': [0x82b1ff, 0xe3f2fd], 'star-rain': [0xffd54f, 0xfff8e1],
  'dash-strike': [0x54f2ff, 0xffb347], 'blink': [0xb388ff, 0xffffff], 'sky-leap': [0x9ff7ff, 0xffffff],
  'shadow-step': [0x9575cd, 0x311b92],
};
const fxColors = (id) => SKILL_FX[id] || [0x54f2ff, 0xffb347];

let activeBattle = null; // DOM 触控回调指向当前战斗场景
let touchBound = false;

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
    this.anims.create({ key: 'hero-attack', frames: this.anims.generateFrameNumbers('hero', { frames: [1, 2] }), frameRate: 12, repeat: 0 });
    this.anims.create({ key: 'hero-jump', frames: [{ key: 'hero', frame: 3 }], frameRate: 1 });
    this.anims.create({ key: 'hero-run', frames: this.anims.generateFrameNumbers('hero', { start: 4, end: 7 }), frameRate: 11, repeat: -1 });
    // 普攻三段专属动作帧: 8横斩 9上挑 10下劈（技能保留 hero-attack 预备+挥出）
    for (let stage = 1; stage <= 3; stage++) {
      this.anims.create({ key: 'hero-basic' + stage, frames: [{ key: 'hero', frame: 7 + stage }], frameRate: 1 });
    }
  }
  create() {
    activeBattle = this;
    window.__battle = this;
    this.views = new Map(); this.projViews = new Map();
    this.inputState = { move: 0, jump: false, dodge: false };
    this.touchMove = 0; this.keyMove = 0;
    this.touchJump = false; this.keyJump = false; this.touchDodge = false; this.keyDodge = false;
    this.jumpDownAt = 0; this.dodgeDownAt = 0; this.jumpReleaseTimer = null; this.dodgeReleaseTimer = null;
    this.lastSentAt = 0; this.ended = false; this.castBuffer = null;
    this.fpsEma = 60; this.quality = 2; this.qualityCheckAt = 0; // 2高 1中 0低
    this.hudAt = 0; this.btnAt = 0; this.hudCache = ''; this.selfCache = '';
    this.killStreaks = new Map(); // playerId -> {count, at} 连杀播报
    this.comboCount = 0; this.comboUntil = 0; // 自己连续命中连击
    this.lowHpOn = false; this.heartbeatAt = 0; this.slowTimer = null;
    audio.setBgm('battle'); audio.sfx('start');
    const map = net.map;
    this.cameras.main.setBounds(0, 0, map.width, map.height + 200);
    this.cameras.main.setBackgroundColor('#0a0f2e');
    this.bg = this.add.image(0, 0, 'bg').setScrollFactor(0).setDepth(-10);
    if (!this.textures.exists('dot')) {
      const dg = this.make.graphics({ x: 0, y: 0 }, false);
      dg.fillGradientStyle(0xffffff, 0xffffff, 0xffffff, 0xffffff, 1, 1, 0, 0);
      dg.fillCircle(8, 8, 8); dg.generateTexture('dot', 16, 16); dg.destroy();
    }
    this.makeAnims();
    this.drawPlatforms(map);
    this.makeEmitters();
    this.makePools();
    const hudStyle = { fontSize: '17px', color: '#eaf6ff', backgroundColor: 'rgba(8,14,44,.62)', padding: { x: 10, y: 6 } };
    this.hud = this.add.text(14, 10, '', hudStyle).setScrollFactor(0).setDepth(50);
    this.selfHud = this.add.text(14, 48, '', { ...hudStyle, fontSize: '14px', color: '#bfe9ff' }).setScrollFactor(0).setDepth(50);
    // 击杀播报大字 + 连击计数
    this.banner = this.add.text(0, 0, '', { fontSize: '46px', color: '#ffd54f', fontStyle: 'bold', stroke: '#3a1500', strokeThickness: 7, align: 'center' })
      .setOrigin(0.5).setScrollFactor(0).setDepth(96).setAlpha(0);
    this.bannerSub = this.add.text(0, 0, '', { fontSize: '19px', color: '#eaf6ff', fontStyle: 'bold', stroke: '#05081f', strokeThickness: 4, align: 'center' })
      .setOrigin(0.5).setScrollFactor(0).setDepth(96).setAlpha(0);
    this.comboText = this.add.text(0, 0, '', { fontSize: '27px', color: '#7ce7ff', fontStyle: 'bold', stroke: '#04263a', strokeThickness: 5 })
      .setOrigin(0.5).setScrollFactor(0).setDepth(95).setAlpha(0);
    this.setupKeyboard();
    this.bindTouchControls();
    document.getElementById('touch-controls').classList.add('on');
    this.layout();
    this._onViewport = () => this.layout();
    viewport.listeners.push(this._onViewport);
    this._offs = [
      net.on('events', (evs) => evs.forEach(e => this.onEvent(e))),
      net.on('matchEnd', (r) => this.onMatchEnd(r)),
    ];
    this.events.once('shutdown', () => this.cleanup());
    this.sendInput(true);
  }
  cleanup() {
    document.getElementById('touch-controls').classList.remove('on');
    document.getElementById('lowhp-vignette')?.classList.remove('on');
    document.getElementById('result-panel')?.classList.remove('on');
    clearTimeout(this.slowTimer);
    if (this.tweens) this.tweens.timeScale = 1;
    if (this.anims) this.anims.globalTimeScale = 1;
    viewport.listeners = viewport.listeners.filter(f => f !== this._onViewport);
    (this._offs || []).forEach(off => off());
    clearTimeout(this.jumpReleaseTimer); clearTimeout(this.dodgeReleaseTimer);
    if (activeBattle === this) activeBattle = null;
  }
  onMatchEnd(r) {
    if (this.ended) return; this.ended = true;
    document.getElementById('touch-controls').classList.remove('on');
    document.getElementById('lowhp-vignette')?.classList.remove('on');
    const winner = r.players.find(p => p.id === r.winnerId);
    const iWon = r.winnerId === net.playerId;
    audio.setBgm(null);
    audio.sfx(iWon ? 'victory' : 'defeat');
    // MVP：击杀优先、伤害次之（与结算排序一致取第一，但标注口径）
    const mvp = [...r.players].sort((a, b) => b.kills - a.kills || b.damageDealt - a.damageDealt)[0];
    const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const panel = document.getElementById('result-panel');
    document.getElementById('result-title').textContent =
      `🏆 ${winner ? (winner.isAI ? '🤖 ' : '') + winner.name : '无人'} 获胜！`;
    document.getElementById('result-lines').innerHTML = r.players.map(p =>
      `${p.isAI ? '🤖 ' : ''}${esc(p.name)}　击杀 ${p.kills} · 伤害 ${p.damageDealt} · 生命 ${p.hp}` +
      `${mvp && p.id === mvp.id ? '　<span style="color:#ffd54f;font-weight:900">⭐ MVP</span>' : ''}`).join('<br>');
    const again = document.getElementById('result-again');
    const isHost = net.lobby?.hostId === net.playerId;
    again.textContent = isHost ? '🔁 再来一局' : '🏠 回大厅';
    panel.classList.add('on');
    // 胜者星光粒子
    const wv = winner && this.views.get(winner.id);
    const sx = wv ? wv.cont.x + 22 : this.cameras.main.scrollX + this.scale.width / 2;
    const sy = wv ? wv.cont.y : this.cameras.main.scrollY + this.scale.height / 2;
    for (let i = 0; i < 4; i++) this.time.delayedCall(i * 220, () => this.burst(sx + (Math.random() - 0.5) * 160, sy + (Math.random() - 0.5) * 90, 'gold', 26));
    let gone = false;
    const leave = async () => {
      if (gone) return; gone = true;
      panel.classList.remove('on');
      if (isHost) await net.call('restart'); // 房主重开回大厅（AI 保留重新配装）
      audio.setBgm('lobby');
      this.scene.start('Lobby');
    };
    again.onclick = () => { audio.sfx('click'); leave(); };
    this.time.delayedCall(12000, leave); // 兜底自动回大厅
  }
  showBanner(main, sub, color = '#ffd54f') {
    const W = this.scale.width, H = this.scale.height;
    this.banner.setText(main).setColor(color).setPosition(W / 2, H * 0.3);
    this.bannerSub.setText(sub || '').setPosition(W / 2, H * 0.3 + 44);
    this.tweens.killTweensOf([this.banner, this.bannerSub]);
    this.banner.setScale(2.1).setAlpha(0);
    this.bannerSub.setAlpha(0);
    this.tweens.add({ targets: this.banner, scale: 1, alpha: 1, duration: 240, ease: 'Back.easeOut' });
    this.tweens.add({ targets: this.bannerSub, alpha: 1, duration: 240, delay: 90 });
    this.tweens.add({ targets: [this.banner, this.bannerSub], alpha: 0, duration: 420, delay: 1650 });
  }
  slowMo() {
    // 击杀慢动作：仅表现层（补间/动画），不影响服务器权威与输入发送
    this.tweens.timeScale = 0.32;
    this.anims.globalTimeScale = 0.32;
    clearTimeout(this.slowTimer);
    this.slowTimer = setTimeout(() => {
      if (this.tweens) this.tweens.timeScale = 1;
      if (this.anims) this.anims.globalTimeScale = 1;
    }, 620);
  }
  playerName(id) {
    const p = net.snapshot?.players.find(x => x.id === id);
    return p ? (p.isAI ? '🤖 ' : '') + p.name : '???';
  }
  layout() {
    const W = this.scale.width, H = this.scale.height, safe = viewport.safe;
    if (this.bg) {
      const ts = Math.max(W / 1600, H / 900) * 1.18;
      this.bg.setScale(ts); this.bgW = W; this.bgH = H;
      this.bg.x = W / 2; this.bg.y = H / 2;
    }
    if (this.hud) { this.hud.setPosition(safe.left + 10, safe.top + 8); this.selfHud.setPosition(safe.left + 10, safe.top + 46); }
    if (this.banner) { this.banner.setPosition(W / 2, H * 0.3); this.bannerSub.setPosition(W / 2, H * 0.3 + 44); }
    if (this.comboText) this.comboText.setPosition(W - safe.right - 150, H * 0.42);
    // 摇杆默认位置（安全区内）
    const base = document.getElementById('joy-base');
    if (base && !this.joyActive) {
      base.style.left = (safe.left + 92) + 'px';
      base.style.top = (H - safe.bottom - 92) + 'px';
    }
  }
  // ===== 平台预渲染成一张纹理（每帧零 Graphics 重绘） =====
  drawPlatforms(map) {
    const key = 'platforms-' + map.seed;
    if (!this.textures.exists(key)) {
      const g = this.make.graphics({ x: 0, y: 0 }, false);
      let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (const pl of map.platforms) {
        const h = pl.ground ? 58 : pl.h;
        g.fillStyle(0x02040f, 0.35); g.fillRoundedRect(pl.x + 4, pl.y + 8, pl.w, h, 8);
        g.fillGradientStyle(0x2a3568, 0x232c5c, 0x11173d, 0x0c1130, 1);
        g.fillRoundedRect(pl.x, pl.y, pl.w, h, 7);
        g.lineStyle(2, 0x3d4c94, 0.35);
        for (let x = pl.x + 18; x < pl.x + pl.w - 10; x += 46) {
          g.beginPath(); g.moveTo(x, pl.y + h - 6); g.lineTo(x + 16, pl.y + 12); g.strokePath();
        }
        g.fillStyle(0x54f2ff, 0.28); g.fillRoundedRect(pl.x - 2, pl.y - 5, pl.w + 4, 12, 6);
        g.fillStyle(0x9ff7ff, 1); g.fillRoundedRect(pl.x, pl.y - 2, pl.w, 5, 3);
        g.fillStyle(0x2fd8e8, 1); g.fillRect(pl.x, pl.y + 3, pl.w, 3);
        const n = Math.floor(pl.w / 260);
        for (let i = 0; i < n; i++) {
          const cx = pl.x + 40 + rnd() * (pl.w - 80), cy = pl.y + 16 + rnd() * Math.max(8, h - 30);
          g.fillStyle(0x63e6ff, 0.85); g.fillTriangle(cx, cy - 9, cx - 5, cy + 4, cx + 5, cy + 4);
          g.fillStyle(0xffb347, 0.9); g.fillCircle(cx, cy, 2);
        }
        g.fillStyle(0xff9a3d, 1);
        g.fillCircle(pl.x + 9, pl.y + 12, 3.5); g.fillCircle(pl.x + pl.w - 9, pl.y + 12, 3.5);
      }
      g.generateTexture(key, map.width, map.height + 80);
      g.destroy();
    }
    this.add.image(0, 0, key).setOrigin(0, 0).setDepth(0);
  }
  // ===== 粒子发射器池（按配色复用，不再每次新建） =====
  makeEmitters() {
    this.emitters = new Map();
    const palettes = {
      cyan: [0x54f2ff, 0xbffcff, 0xffffff], fire: [0xff7043, 0xffd54f, 0xff5252],
      ice: [0x8be9ff, 0xe6fbff, 0xffffff], green: [0x69f0ae, 0xd8ffe9], poison: [0x9dff57, 0x4caf50],
      purple: [0xb388ff, 0x7c4dff], gold: [0xffd54f, 0xfff3c4], blue: [0x54c8ff, 0xd8f4ff],
      red: [0xff5252, 0xffb347], white: [0xffffff, 0xdfe9ff],
    };
    for (const [name, tint] of Object.entries(palettes)) {
      const em = this.add.particles(0, 0, 'dot', {
        speed: { min: 60, max: 300 }, lifespan: { min: 240, max: 640 },
        scale: { start: 0.95, end: 0 }, alpha: { start: 1, end: 0 },
        tint, emitting: false, blendMode: 'ADD',
      }).setDepth(45);
      this.emitters.set(name, em);
    }
    // 上升型（治疗/回蓝/毒泡）
    for (const [name, tint] of Object.entries({ riseGreen: palettes.green, riseBlue: palettes.blue, risePoison: palettes.poison })) {
      const em = this.add.particles(0, 0, 'dot', {
        speedX: { min: -36, max: 36 }, speedY: { min: -170, max: -80 },
        lifespan: { min: 500, max: 950 }, scale: { start: 0.8, end: 0 },
        alpha: { start: 0.95, end: 0 }, tint, emitting: false, blendMode: 'ADD',
      }).setDepth(45);
      this.emitters.set(name, em);
    }
  }
  paletteFor(skillId) {
    const map = { fireball: 'fire', meteor: 'fire', 'heavy-smash': 'fire', rage: 'red', 'uppercut': 'gold',
      'frost-nova': 'ice', 'ice-shard': 'ice', heal: 'green', swift: 'green', 'mana-surge': 'blue',
      silence: 'purple', 'gravity-well': 'purple', blink: 'purple', 'shadow-step': 'purple',
      poison: 'poison', 'star-rain': 'gold', 'iron-skin': 'gold', 'arc-bolt': 'blue' };
    return map[skillId] || 'cyan';
  }
  burst(x, y, palette, count = 14) {
    const em = this.emitters.get(palette) || this.emitters.get('cyan');
    const n = Math.max(3, Math.round(count * [0.4, 0.7, 1][this.quality]));
    em.explode(n, x, y);
  }
  rise(x, y, palette, count = 12) {
    const em = this.emitters.get(palette);
    if (em) em.explode(Math.max(3, Math.round(count * [0.4, 0.7, 1][this.quality])), x, y);
  }
  // ===== 对象池：残影 / 拖尾点 =====
  makePools() {
    this.ghosts = [];
    for (let i = 0; i < 24; i++) {
      const s = this.add.sprite(-999, -999, 'hero', 0).setOrigin(0.5, 1).setDepth(18).setVisible(false);
      s.setDisplaySize(SPRITE_H * 288 / 272, SPRITE_H);
      this.ghosts.push(s);
    }
    this.ghostIdx = 0;
    this.trails = [];
    for (let i = 0; i < 60; i++) {
      const c = this.add.circle(-999, -999, 10, 0xffffff, 0.4).setDepth(29).setVisible(false);
      this.trails.push(c);
    }
    this.trailIdx = 0;
  }
  spawnGhost(v, tint) {
    const g = this.ghosts[this.ghostIdx++ % this.ghosts.length];
    g.setFrame(v.spr.frame.name).setFlipX(v.spr.flipX);
    g.setPosition(v.cont.x + 22, v.cont.y + 68).setTint(tint).setAlpha(0.45).setVisible(true);
    this.tweens.killTweensOf(g);
    this.tweens.add({ targets: g, alpha: 0, duration: 320, onComplete: () => g.setVisible(false) });
  }
  spawnTrail(x, y, r, color, dur = 280) {
    const c = this.trails[this.trailIdx++ % this.trails.length];
    c.setPosition(x, y).setRadius(r).setFillStyle(color, 0.45).setScale(1).setAlpha(0.45).setVisible(true);
    this.tweens.killTweensOf(c);
    this.tweens.add({ targets: c, alpha: 0, scale: 0.2, duration: dur, onComplete: () => c.setVisible(false) });
  }
  ring(x, y, r, color, dur = 420, width = 4, fillAlpha = 0.12) {
    const c = this.add.circle(x, y, Math.max(8, r * 0.25), color, fillAlpha).setDepth(6).setStrokeStyle(width, color, 0.95);
    this.tweens.add({ targets: c, radius: r, alpha: 0, duration: dur, ease: 'Cubic.easeOut', onComplete: () => c.destroy() });
    return c;
  }
  slashArc(x, y, facing, color, big = false) {
    const g = this.add.graphics().setDepth(46);
    const R = big ? 96 : 78;
    g.lineStyle(big ? 13 : 9, color, 0.9);
    g.beginPath(); g.arc(x, y, R, facing > 0 ? -1.15 : Math.PI - 1.15, facing > 0 ? 0.75 : Math.PI + 0.75, false); g.strokePath();
    g.lineStyle(4, 0xffffff, 0.95);
    g.beginPath(); g.arc(x, y, R - 8, facing > 0 ? -1.0 : Math.PI - 1.0, facing > 0 ? 0.6 : Math.PI + 0.6, false); g.strokePath();
    g.setAlpha(1);
    this.tweens.add({ targets: g, alpha: 0, scaleX: 1.12, scaleY: 1.12, x: facing * 14, duration: 240, ease: 'Cubic.easeOut', onComplete: () => g.destroy() });
  }
  // ===== 事件与技能特效 =====
  onEvent(e) {
    const cx = (v) => v.cont.x + 22, cy = (v) => v.cont.y + 32;
    if (e.type === 'damage') {
      // 伤害数字分级：大伤害金色大字（暴击感）
      const amt = e.amount;
      const tier = amt >= 28 ? { size: 36, color: '#ffd54f', label: `💥-${amt}` }
        : amt >= 18 ? { size: 29, color: '#ffb347', label: `-${amt}` }
        : amt >= 10 ? { size: 24, color: '#ff8a5e', label: `-${amt}` }
        : { size: 19, color: '#ff6b5e', label: `-${amt}` };
      const t = this.add.text(e.x + 22, e.y - 52, tier.label, { fontSize: tier.size + 'px', color: tier.color, fontStyle: 'bold', stroke: '#2a0505', strokeThickness: 4 }).setOrigin(0.5).setDepth(60);
      t.setScale(1.35);
      this.tweens.add({ targets: t, scale: 1, duration: 140, ease: 'Back.easeOut' });
      this.tweens.add({ targets: t, y: e.y - 108, alpha: 0, duration: 850, onComplete: () => t.destroy() });
      this.burst(e.x + 22, e.y + 26, this.paletteFor(e.source), amt >= 18 ? 20 : 13);
      // 方向性火花：沿击退方向飞溅
      const dir = e.dir || 1;
      for (let i = 0; i < 5; i++) {
        this.spawnTrail(e.x + 22 + dir * (14 + i * 17), e.y + 18 + (Math.random() - 0.5) * 34,
          6 - i * 0.7, fxColors(e.source)[0], 240);
      }
      const v = this.views.get(e.targetId);
      if (v) { v.hurtUntil = this.time.now + 150; v.hurtDir = dir; v.hurtAt = this.time.now; }
      // 命中反馈：自己打中轻震屏+顿感+连击计数，自己受伤红闪
      if (e.attackerId === net.playerId && e.targetId !== net.playerId) {
        audio.sfx(amt >= 18 ? 'hitHeavy' : 'hit');
        this.cameras.main.shake(amt >= 18 ? 110 : 70, amt >= 18 ? 0.004 : 0.0028);
        const av = this.views.get(e.attackerId);
        if (av) av.punchUntil = this.time.now + 120;
        const nowMs = performance.now();
        this.comboCount = nowMs <= this.comboUntil ? this.comboCount + 1 : 1;
        this.comboUntil = nowMs + 2500;
        if (this.comboCount >= 2) {
          this.comboText.setText(`🔥 ${this.comboCount} 连击`);
          this.tweens.killTweensOf(this.comboText);
          this.comboText.setAlpha(1).setScale(1.3);
          this.tweens.add({ targets: this.comboText, scale: 1, duration: 150, ease: 'Back.easeOut' });
          this.tweens.add({ targets: this.comboText, alpha: 0, duration: 400, delay: 2100 });
        }
      }
      if (e.targetId === net.playerId) {
        audio.sfx('hurt');
        this.cameras.main.shake(90, 0.0035);
        const vg = document.getElementById('hurt-vignette');
        vg.style.transition = 'none'; vg.style.opacity = '1';
        requestAnimationFrame(() => { vg.style.transition = 'opacity .45s'; vg.style.opacity = '0'; });
      }
    } else if (e.type === 'basicAttack') {
      // 普攻专属动作帧（服务器事件带 stage，真人/AI 同路径）: 1横斩 2上挑 3下劈
      const stage = Math.min(3, Math.max(1, e.stage || 1));
      const v = this.views.get(e.playerId);
      if (v) {
        v.attackUntil = this.time.now + (stage === 3 ? 430 : 310);
        v.state = 'basic' + stage;
        v.spr.play('hero-basic' + stage, true);
        v.lungeAt = this.time.now; v.lungeDir = e.facing || 1; v.lungeStage = stage;
      }
      audio.sfx('swing', { stage });
      // 剑弧与动作帧同步: 横斩平、 上挑高、 下劈低
      const arcY = e.y + (stage === 2 ? -30 : stage === 3 ? 20 : 0);
      this.slashArc(e.x + (e.facing || 1) * 40, arcY, e.facing || 1,
        stage === 3 ? 0xffd54f : 0x54f2ff, stage === 3);
      if (stage === 3) this.ring(e.x + (e.facing || 1) * 66, e.y + 16, 58, 0xffd54f, 340, 5, 0.1);
    } else if (e.type === 'skill') {
      const v = this.views.get(e.playerId);
      if (v) { v.attackUntil = this.time.now + 380; v.state = 'attack'; v.spr.play('hero-attack', true); }
      audio.sfx('skill', { skillId: e.skillId });
      this.skillFx(e, v);
    } else if (e.type === 'aoe') {
      this.aoeFx(e);
    } else if (e.type === 'effect') {
      const v = this.views.get(e.targetId);
      if (!v) return;
      if (e.kind === 'heal') { this.rise(cx(v), cy(v) + 26, 'riseGreen', 14); this.ring(cx(v), cy(v) + 30, 46, 0x69f0ae, 460, 3, 0.05); }
      else if (e.kind === 'restoreMp') this.rise(cx(v), cy(v) + 26, 'riseBlue', 12);
      else if (e.kind === 'stamina') this.rise(cx(v), cy(v) + 26, 'riseGreen', 7);
    } else if (e.type === 'jump') {
      if (e.playerId === net.playerId) audio.sfx(e.stage === 2 ? 'doubleJump' : 'jump');
      const v = this.views.get(e.playerId);
      if (v) {
        v.stretchUntil = this.time.now + 160;
        if (e.stage === 2) {
          // 二段跳：脚下星环扩散 + 残影 + 小翻滚，跳跃动画帧复用
          v.flipUntil = this.time.now + 380; v.flipDir = e.facing || 1;
          this.ring(cx(v), v.cont.y + 68, 56, 0x54f2ff, 420, 5, 0.1);
          this.ring(cx(v), v.cont.y + 68, 34, 0xffd54f, 340, 3, 0.06);
          this.spawnGhost(v, 0x54f2ff);
          this.burst(cx(v), v.cont.y + 64, 'cyan', 12);
          const star = this.add.star(cx(v), v.cont.y + 66, 4, 5, 14, 0xffd54f, 1).setDepth(47);
          this.tweens.add({ targets: star, angle: 180, alpha: 0, scale: 1.8, duration: 380, onComplete: () => star.destroy() });
        } else this.burst(cx(v), v.cont.y + 66, 'white', 5);
      }
    } else if (e.type === 'jumpDenied') {
      // 体力不足跳不起来：自己头顶飘字反馈，输入不被吞（缓冲内体力够了会自动补跳）
      if (e.playerId === net.playerId) {
        audio.sfx('denied');
        const t = this.add.text(e.x + 22, e.y - 56, '体力不足', { fontSize: '17px', color: '#ffd54f', fontStyle: 'bold', stroke: '#2a1a05', strokeThickness: 4 }).setOrigin(0.5).setDepth(60);
        this.tweens.add({ targets: t, y: e.y - 92, alpha: 0, duration: 650, onComplete: () => t.destroy() });
        const btn = document.getElementById('btn-jump');
        if (btn) { btn.classList.add('denied'); setTimeout(() => btn.classList.remove('denied'), 320); }
      }
    } else if (e.type === 'landed') {
      if (e.playerId === net.playerId && e.impact > 260) audio.sfx('land');
      const v = this.views.get(e.playerId);
      if (v) {
        v.squashUntil = this.time.now + (e.impact > 700 ? 220 : 150);
        v.squashAmt = e.impact > 700 ? 0.2 : 0.12;
        if (e.impact > 420) this.burst(cx(v), v.cont.y + 66, 'white', e.impact > 800 ? 12 : 7);
      }
    } else if (e.type === 'dodge') {
      if (e.playerId === net.playerId) audio.sfx('dodge');
      const v = this.views.get(e.playerId);
      if (v) { this.spawnGhost(v, 0x54f2ff); this.burst(cx(v), cy(v), 'cyan', 7); }
    } else if (e.type === 'eliminated') {
      const v = this.views.get(e.playerId);
      if (v) { this.burst(cx(v), cy(v), 'fire', 36); this.ring(cx(v), cy(v), 130, 0xffb347, 560, 5, 0.1); }
      const nowMs = performance.now();
      const victimStreak = this.killStreaks.get(e.playerId)?.count || 0;
      this.killStreaks.delete(e.playerId);
      if (e.reason === 'fall' && !e.byId) {
        audio.sfx('fall');
        this.showBanner('坠 落 ！', `${this.playerName(e.playerId)} 掉出场外`, '#8be9ff');
      } else if (e.byId) {
        const prev = this.killStreaks.get(e.byId);
        const count = prev && nowMs - prev.at <= 6000 ? prev.count + 1 : 1;
        this.killStreaks.set(e.byId, { count, at: nowMs });
        const label = victimStreak >= 2 ? '终 结 ！'
          : count >= 4 ? `${count} 连杀！` : count === 3 ? '三 杀 ！' : count === 2 ? '双 杀 ！' : '击 杀 ！';
        audio.sfx('kill');
        this.showBanner(label, `${this.playerName(e.byId)} ⚔ ${this.playerName(e.playerId)}`,
          count >= 2 || victimStreak >= 2 ? '#ff8a5e' : '#ffd54f');
        this.slowMo(); // 击杀慢动作（仅表现层）
        this.cameras.main.shake(150, 0.0045);
      }
    }
  }
  skillFx(e, v) {
    const x = e.x, y = e.y, f = e.facing || 1, id = e.skillId;
    const colors = fxColors(id);
    switch (id) {
      case 'slash': case 'triple-cut':
        this.slashArc(x + f * 34, y, f, colors[0]);
        if (id === 'triple-cut') this.time.delayedCall(110, () => this.slashArc(x + f * 40, y - 6, f, colors[1]));
        break;
      case 'heavy-smash':
        this.slashArc(x + f * 30, y, f, colors[0], true);
        this.ring(x + f * 62, y + 26, 72, colors[0], 380, 6, 0.14);
        this.burst(x + f * 62, y + 20, 'fire', 16);
        break;
      case 'uppercut': {
        const g = this.add.graphics().setDepth(46);
        g.lineStyle(10, colors[0], 0.9);
        g.beginPath(); g.arc(x + f * 30, y + 16, 74, f > 0 ? 0.5 : Math.PI - 0.5, f > 0 ? -1.5 : Math.PI + 1.5, f < 0); g.strokePath();
        this.tweens.add({ targets: g, alpha: 0, y: -22, duration: 300, onComplete: () => g.destroy() });
        this.burst(x + f * 44, y - 18, 'gold', 12);
        break;
      }
      case 'whirlwind': {
        const g = this.add.graphics({ x, y }).setDepth(46);
        for (let i = 0; i < 3; i++) {
          g.lineStyle(7, i % 2 ? 0xffffff : colors[0], 0.85);
          g.beginPath(); g.arc(0, 0, 92, i * 2.1, i * 2.1 + 1.5, false); g.strokePath();
        }
        this.tweens.add({ targets: g, angle: 340, alpha: 0, duration: 460, ease: 'Cubic.easeOut', onComplete: () => g.destroy() });
        this.burst(x, y, 'cyan', 14);
        break;
      }
      case 'dash-strike':
        if (v) { this.spawnGhost(v, colors[0]); this.time.delayedCall(70, () => v && this.spawnGhost(v, colors[1])); }
        this.slashArc(x + f * 60, y, f, colors[0]);
        break;
      case 'blink': case 'shadow-step':
        if (v) this.spawnGhost(v, colors[0]);
        this.burst(x, y, 'purple', 16); this.ring(x, y, 58, colors[0], 380, 4, 0.08);
        this.time.delayedCall(90, () => { if (v) { this.burst(v.cont.x + 22, v.cont.y + 32, 'purple', 14); this.ring(v.cont.x + 22, v.cont.y + 32, 52, colors[0], 340, 3, 0.06); } });
        break;
      case 'sky-leap':
        this.ring(x, y + 34, 64, colors[0], 420, 4, 0.06);
        this.burst(x, y + 30, 'cyan', 12);
        break;
      case 'swift':
        this.ring(x, y + 30, 52, colors[0], 400, 3, 0.05);
        this.burst(x - f * 20, y + 16, 'green', 10);
        break;
      case 'iron-skin': {
        const g = this.add.graphics({ x, y }).setDepth(47);
        g.lineStyle(4, colors[0], 0.95); g.fillStyle(colors[0], 0.1);
        const pts = [];
        for (let i = 0; i < 6; i++) { const a = i * Math.PI / 3 - Math.PI / 2; pts.push(new Phaser.Math.Vector2(Math.cos(a) * 54, Math.sin(a) * 62)); }
        g.fillPoints(pts, true); g.strokePoints(pts, true);
        this.tweens.add({ targets: g, alpha: 0, scale: 1.25, duration: 620, onComplete: () => g.destroy() });
        break;
      }
      case 'rage':
        this.burst(x, y + 18, 'red', 20);
        this.ring(x, y + 30, 58, colors[0], 440, 5, 0.08);
        break;
      case 'armor-break': {
        const g = this.add.graphics().setDepth(46);
        g.fillStyle(colors[0], 0.2); g.lineStyle(3, colors[0], 0.9);
        g.slice(x, y, 210, f > 0 ? -0.62 : Math.PI - 0.62, f > 0 ? 0.62 : Math.PI + 0.62, false);
        g.fillPath(); g.strokePath();
        this.tweens.add({ targets: g, alpha: 0, duration: 420, onComplete: () => g.destroy() });
        this.burst(x + f * 90, y, 'fire', 12);
        break;
      }
      case 'meteor': {
        const tx = x + f * 420, ty = y;
        const warn = this.add.circle(tx, ty + 30, 150, 0xff5252, 0.1).setDepth(5).setStrokeStyle(3, 0xff7043, 0.9);
        const rock = this.add.circle(tx - f * 190, ty - 330, 30, 0xffb347, 1).setDepth(48).setStrokeStyle(3, 0xff7043, 1);
        this.tweens.add({ targets: rock, x: tx, y: ty, duration: 300, ease: 'Quad.easeIn',
          onUpdate: () => this.spawnTrail(rock.x, rock.y, 20, 0xff7043, 320),
          onComplete: () => { rock.destroy(); warn.destroy(); } });
        break;
      }
      case 'star-rain':
        for (let i = 0; i < (this.quality === 0 ? 7 : 14); i++) {
          const sx = x + (Math.random() - 0.5) * 480, sy = y - 300 - Math.random() * 90;
          const star = this.add.star(sx, sy, 4, 4, 11, 0xffd54f, 1).setDepth(47);
          this.tweens.add({ targets: star, x: sx - 60, y: y + 40, angle: 160, alpha: 0.15, duration: 420 + Math.random() * 220, delay: i * 28,
            onComplete: () => star.destroy() });
        }
        break;
      default:
        this.ring(x, y, 46, colors[0], 340, 3, 0.1);
        this.burst(x, y, this.paletteFor(id), 9);
    }
  }
  aoeFx(e) {
    const id = e.skillId, colors = fxColors(id);
    if (id === 'frost-nova') {
      this.ring(e.x, e.y, e.r, 0x8be9ff, 560, 7, 0.14);
      this.ring(e.x, e.y, e.r * 0.7, 0xe6fbff, 460, 3, 0.06);
      this.burst(e.x, e.y, 'ice', 24);
      for (let i = 0; i < 10; i++) {
        const a = i / 10 * Math.PI * 2;
        const shard = this.add.triangle(e.x, e.y, 0, -14, -5, 8, 5, 8, 0xbffcff, 0.95).setDepth(46).setRotation(a + Math.PI / 2);
        this.tweens.add({ targets: shard, x: e.x + Math.cos(a) * e.r * 0.92, y: e.y + Math.sin(a) * e.r * 0.92, alpha: 0, duration: 460, ease: 'Cubic.easeOut', onComplete: () => shard.destroy() });
      }
    } else if (id === 'silence') {
      const dome = this.add.circle(e.x, e.y, e.r, 0x7c4dff, 0.13).setDepth(5).setStrokeStyle(3, 0xb388ff, 0.9);
      const label = this.add.text(e.x, e.y - e.r - 16, '🔇 沉默领域', { fontSize: '16px', color: '#d1c4e9', fontStyle: 'bold', stroke: '#1a0533', strokeThickness: 4 }).setOrigin(0.5).setDepth(47);
      this.tweens.add({ targets: [dome, label], alpha: 0, duration: 1500, ease: 'Quad.easeIn', onComplete: () => { dome.destroy(); label.destroy(); } });
      this.burst(e.x, e.y, 'purple', 18);
    } else if (id === 'poison') {
      const cloud = this.add.circle(e.x, e.y, e.r, 0x4caf50, 0.14).setDepth(5).setStrokeStyle(3, 0x9dff57, 0.8);
      this.tweens.add({ targets: cloud, alpha: 0, scale: 1.1, duration: 1700, onComplete: () => cloud.destroy() });
      for (let i = 0; i < 4; i++) this.time.delayedCall(i * 260, () => this.rise(e.x + (Math.random() - 0.5) * e.r, e.y + 40, 'risePoison', 9));
    } else if (id === 'gravity-well') {
      const g = this.add.graphics({ x: e.x, y: e.y }).setDepth(6);
      for (let arm = 0; arm < 3; arm++) {
        g.lineStyle(6 - arm, arm ? 0xba68c8 : 0xe1bee7, 0.85);
        g.beginPath();
        for (let t = 0; t <= 1.01; t += 0.08) {
          const a = arm * 2.1 + t * 4.4, r = e.r * (1 - t * 0.85);
          const px = Math.cos(a) * r, py = Math.sin(a) * r * 0.82;
          if (t === 0) g.moveTo(px, py); else g.lineTo(px, py);
        }
        g.strokePath();
      }
      const core = this.add.circle(e.x, e.y, 22, 0x311b92, 0.9).setDepth(7).setStrokeStyle(3, 0xba68c8, 1);
      this.tweens.add({ targets: g, angle: -300, alpha: 0, duration: 1400, ease: 'Quad.easeIn', onComplete: () => g.destroy() });
      this.tweens.add({ targets: core, scale: 1.7, alpha: 0, duration: 1400, onComplete: () => core.destroy() });
    } else if (id === 'meteor') {
      this.ring(e.x, e.y, e.r, 0xff7043, 520, 8, 0.2);
      this.burst(e.x, e.y, 'fire', 34);
      this.cameras.main.shake(130, 0.004);
    } else if (id === 'whirlwind') {
      this.ring(e.x, e.y, e.r, colors[0], 420, 5, 0.08);
      this.burst(e.x, e.y, 'cyan', 16);
    } else {
      this.ring(e.x, e.y, e.r, colors[0], 480, 5, 0.12);
      this.burst(e.x, e.y, this.paletteFor(id), 20);
    }
  }
  // ===== 输入：DOM 多点触控 + 键盘 =====
  sendInput(force = false) {
    const now = performance.now();
    if (!force && now - this.lastSentAt < 16) return;
    this.lastSentAt = now;
    this.inputState.move = this.keyMove || this.touchMove;
    net.send('input', { ...this.inputState });
  }
  setJump(held) {
    const want = held;
    if (want === this.inputState.jump) return;
    if (want) {
      clearTimeout(this.jumpReleaseTimer);
      this.inputState.jump = true; this.jumpDownAt = performance.now();
      this.sendInput(true);
    } else {
      // 最短保持 100ms：保证服务器 tick 必能看到按下（防短按被吞）
      const wait = Math.max(0, 100 - (performance.now() - this.jumpDownAt));
      clearTimeout(this.jumpReleaseTimer);
      this.jumpReleaseTimer = setTimeout(() => { this.inputState.jump = false; this.sendInput(true); }, wait);
    }
  }
  setDodge(held) {
    if (held === this.inputState.dodge) return;
    if (held) {
      clearTimeout(this.dodgeReleaseTimer);
      this.inputState.dodge = true; this.dodgeDownAt = performance.now();
      this.sendInput(true);
    } else {
      const wait = Math.max(0, 100 - (performance.now() - this.dodgeDownAt));
      clearTimeout(this.dodgeReleaseTimer);
      this.dodgeReleaseTimer = setTimeout(() => { this.inputState.dodge = false; this.sendInput(true); }, wait);
    }
  }
  refreshJump() { this.setJump(this.touchJump || this.keyJump); }
  refreshDodge() { this.setDodge(this.touchDodge || this.keyDodge); }
  async cast(slot) {
    const me = net.snapshot?.players.find(p => p.id === net.playerId);
    const cd = me?.cooldowns?.[slot] ?? 0;
    if (cd > 0 && cd <= 0.4) { // 技能输入缓冲：冷却将结束时提前按不吞
      this.castBuffer = { slot, at: performance.now() + cd * 1000 };
      return;
    }
    const r = await net.call('skill', { slot });
    if (r && !r.ok && r.error && r.error !== '冷却中') {
      const t = this.add.text(this.scale.width / 2, this.scale.height - 52, r.error, { fontSize: '18px', color: '#ffd54f', stroke: '#1a0d00', strokeThickness: 3 }).setOrigin(0.5).setScrollFactor(0).setDepth(95);
      this.time.delayedCall(900, () => t.destroy());
    }
  }
  basic() {
    // 普攻连段：本地先播挥砍音的兜底在服务端事件里，这里只发请求（服务端权威判定）
    net.call('basicAttack');
  }
  setupKeyboard() {
    const kb = this.input.keyboard;
    if (!kb) return;
    const keyA = kb.addKey('A'), keyD = kb.addKey('D'), keyL = kb.addKey('LEFT'), keyR = kb.addKey('RIGHT');
    const updateMove = () => {
      const a = kb.checkDown(keyA) || kb.checkDown(keyL);
      const d = kb.checkDown(keyD) || kb.checkDown(keyR);
      this.keyMove = (d ? 1 : 0) - (a ? 1 : 0);
      this.sendInput(true);
    };
    kb.on('keydown-A', updateMove); kb.on('keyup-A', updateMove);
    kb.on('keydown-D', updateMove); kb.on('keyup-D', updateMove);
    kb.on('keydown-LEFT', updateMove); kb.on('keyup-LEFT', updateMove);
    kb.on('keydown-RIGHT', updateMove); kb.on('keyup-RIGHT', updateMove);
    kb.on('keydown-SPACE', (e) => { if (!e.repeat) { this.keyJump = true; this.refreshJump(); } });
    kb.on('keyup-SPACE', () => { this.keyJump = false; this.refreshJump(); });
    kb.on('keydown-W', (e) => { if (!e.repeat) { this.keyJump = true; this.refreshJump(); } });
    kb.on('keyup-W', () => { this.keyJump = false; this.refreshJump(); });
    kb.on('keydown-SHIFT', (e) => { if (!e.repeat) { this.keyDodge = true; this.refreshDodge(); } });
    kb.on('keyup-SHIFT', () => { this.keyDodge = false; this.refreshDodge(); });
    kb.on('keydown-J', (e) => { if (!e.repeat) this.basic(); }); // J 普攻连段
    kb.on('keydown-U', (e) => { if (!e.repeat) this.cast(0); });
    kb.on('keydown-I', (e) => { if (!e.repeat) this.cast(1); });
    kb.on('keydown-O', (e) => { if (!e.repeat) this.cast(2); });
    kb.on('keydown-P', (e) => { if (!e.repeat) this.cast(3); });
    kb.on('keydown-K', (e) => { if (!e.repeat) this.cast(1); }); // 兼容旧键位
    kb.on('keydown-L', (e) => { if (!e.repeat) this.cast(2); });
  }
  bindTouchControls() {
    if (touchBound) return; touchBound = true;
    const bindBtn = (id, onDown, onUp) => {
      const el = document.getElementById(id);
      let pid = null;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (pid !== null) return;
        pid = e.pointerId;
        try { el.setPointerCapture(pid); } catch (err) { /* 忽略 */ }
        el.classList.add('pressed');
        if (activeBattle) onDown(activeBattle);
      });
      const release = (e) => {
        if (e.pointerId !== pid) return;
        pid = null; el.classList.remove('pressed');
        if (activeBattle && onUp) onUp(activeBattle);
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
      el.addEventListener('contextmenu', e => e.preventDefault());
    };
    bindBtn('btn-jump', b => { b.touchJump = true; b.refreshJump(); }, b => { b.touchJump = false; b.refreshJump(); });
    bindBtn('btn-dodge', b => { b.touchDodge = true; b.refreshDodge(); }, b => { b.touchDodge = false; b.refreshDodge(); });
    bindBtn('btn-attack', b => b.basic());
    bindBtn('btn-skill-0', b => b.cast(0));
    bindBtn('btn-skill-1', b => b.cast(1));
    bindBtn('btn-skill-2', b => b.cast(2));
    bindBtn('btn-skill-3', b => b.cast(3));
    // 浮动摇杆：左下区域任意位置按下即以该点为中心
    const zone = document.getElementById('joy-zone');
    const base = document.getElementById('joy-base');
    const knob = document.getElementById('joy-knob');
    let joyPid = null, ox = 0, oy = 0;
    zone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (joyPid !== null || !activeBattle) return;
      joyPid = e.pointerId;
      try { zone.setPointerCapture(joyPid); } catch (err) { /* 忽略 */ }
      const safe = viewport.safe;
      ox = Math.max(safe.left + 70, Math.min(e.clientX, viewport.w * 0.42));
      oy = Math.max(viewport.h * 0.4, Math.min(e.clientY, viewport.h - safe.bottom - 70));
      base.style.left = ox + 'px'; base.style.top = oy + 'px';
      activeBattle.joyActive = true;
      knob.style.transform = 'translate(-50%,-50%)';
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== joyPid || !activeBattle) return;
      e.preventDefault();
      let dx = e.clientX - ox, dy = e.clientY - oy;
      const len = Math.hypot(dx, dy), max = 52;
      if (len > max) { dx = dx / len * max; dy = dy / len * max; }
      knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
      const dead = 9;
      activeBattle.touchMove = Math.abs(dx) < dead ? 0
        : Math.sign(dx) * Math.min(1, (Math.abs(dx) - dead) / 30); // 模拟量：推得越远跑得越快
      activeBattle.sendInput();
    });
    const joyEnd = (e) => {
      if (e.pointerId !== joyPid) return;
      joyPid = null;
      knob.style.transform = 'translate(-50%,-50%)';
      if (activeBattle) {
        activeBattle.joyActive = false;
        activeBattle.touchMove = 0;
        activeBattle.sendInput(true);
        activeBattle.layout();
      }
    };
    zone.addEventListener('pointerup', joyEnd);
    zone.addEventListener('pointercancel', joyEnd);
    zone.addEventListener('lostpointercapture', joyEnd);
  }
  updateSkillButtons(me) {
    const ids = ['btn-skill-0', 'btn-skill-1', 'btn-skill-2', 'btn-skill-3'];
    // 普攻连段指示：●○○ / ●●○ / ●●●
    const atk = document.getElementById('btn-attack');
    if (atk) {
      const combo = me.basicCombo || 0;
      atk.querySelector('.combo').textContent = '●'.repeat(combo) + '○'.repeat(3 - combo);
    }
    me.skills.forEach((id, i) => {
      const sk = SKILL_BY_ID[id], cd = me.cooldowns[i];
      const el = document.getElementById(ids[i]);
      if (el.dataset.skillId !== id) {
        el.dataset.skillId = id;
        el.querySelector('img').src = '/assets/icons/' + id + '.png';
        el.querySelector('.sk-name').textContent = sk.name;
      }
      const noMp = me.mp < sk.mpCost;
      el.classList.toggle('no-mp', noMp && cd <= 0);
      const cdEl = el.querySelector('.cd'), shade = el.querySelector('.shade');
      if (cd > 0) {
        cdEl.textContent = cd.toFixed(1);
        const frac = Math.min(1, cd / sk.cooldownSec);
        shade.style.background = `conic-gradient(rgba(2,4,15,.62) ${frac * 360}deg, transparent ${frac * 360}deg)`;
      } else {
        cdEl.textContent = noMp ? `蓝${sk.mpCost}` : '';
        cdEl.style.color = noMp ? '#ff8a7a' : '#fff';
        shade.style.background = 'transparent';
      }
    });
  }
  playerView(p) {
    let v = this.views.get(p.id);
    if (v) return v;
    const seat = p.seat ?? 0;
    const glow = this.add.ellipse(22, 64, 74, 18, seat === 1 ? 0xff8a5e : 0x54f2ff, 0.22);
    const shadow = this.add.ellipse(22, 66, 56, 13, 0x02040f, 0.5);
    const aura = this.add.graphics();
    const spr = this.add.sprite(22, 68, 'hero', 0).setOrigin(0.5, 1);
    spr.setDisplaySize(SPRITE_H * 288 / 272, SPRITE_H);
    spr.setTint(SEAT_TINTS[seat % 4]);
    const status = this.add.text(22, -84, '', { fontSize: '15px', stroke: '#05081f', strokeThickness: 3 }).setOrigin(0.5);
    const name = this.add.text(22, -64, p.isAI ? `🤖 ${p.name}` : p.name, { fontSize: '15px', color: SEAT_COLORS[seat % 4], fontStyle: 'bold', stroke: '#05081f', strokeThickness: 4 }).setOrigin(0.5);
    const barBg = this.add.rectangle(22, -48, 60, 8, 0x05081f, 0.72).setStrokeStyle(1, 0x9ff7ff, 0.55);
    const bar = this.add.rectangle(22 - 29, -48, 58, 6, 0x69f0ae).setOrigin(0, 0.5);
    const cont = this.add.container(p.x, p.y, [glow, shadow, aura, spr, status, name, barBg, bar]).setDepth(20);
    v = { cont, spr, bar, name, status, aura, seat, attackUntil: 0, hurtUntil: 0, squashUntil: 0, squashAmt: 0.12,
      stretchUntil: 0, punchUntil: 0, ghostAt: 0, auraKey: '', phase: Math.random() * 6.28, state: '',
      flipUntil: 0, flipDir: 1, lungeAt: 0, lungeDir: 1, lungeStage: 0 };
    this.views.set(p.id, v);
    return v;
  }
  setState(v, state) {
    if (v.state === state) return; v.state = state;
    v.spr.play('hero-' + state, true);
  }
  updateAuras(v, p, time) {
    const kinds = new Set(p.effects.map(e => e.kind));
    const key = [...kinds].sort().join(',');
    if (key !== v.auraKey) {
      v.auraKey = key;
      v.aura.clear();
      if (kinds.has('defense') && p.effects.some(e => e.kind === 'defense' && e.value > 0)) {
        v.aura.lineStyle(3, 0xffd54f, 0.85); v.aura.strokeCircle(22, 30, 46);
      }
      if (kinds.has('slowPct')) { v.aura.lineStyle(3, 0x8be9ff, 0.9); v.aura.strokeEllipse(22, 64, 66, 18); }
      if (kinds.has('dot')) { v.aura.lineStyle(3, 0x9dff57, 0.8); v.aura.strokeEllipse(22, 64, 58, 15); }
      if (kinds.has('silence')) { v.aura.lineStyle(3, 0xb388ff, 0.9); v.aura.strokeCircle(22, 26, 50); }
      const icons = [];
      if (kinds.has('silence')) icons.push('🔇');
      if (kinds.has('slowPct')) icons.push('❄');
      if (kinds.has('dot')) icons.push('☠');
      if (kinds.has('speedPct')) icons.push('💨');
      if (kinds.has('skillDmgPct')) icons.push('🔥');
      v.status.setText(icons.join(' '));
    }
    // 疾风/闪避残影
    if ((kinds.has('speedPct') || p.dodging) && Math.abs(p.vx) > 120 && time > v.ghostAt) {
      v.ghostAt = time + (this.quality === 0 ? 160 : 90);
      this.spawnGhost(v, kinds.has('speedPct') ? 0x69f0ae : 0x54f2ff);
    }
    if (kinds.has('dot') && time > (v.dotAt || 0)) {
      v.dotAt = time + 420;
      this.rise(v.cont.x + 22, v.cont.y + 44, 'risePoison', 3);
    }
  }
  update(time, delta) {
    // 帧率自适应质量
    if (delta > 0) this.fpsEma = this.fpsEma * 0.95 + (1000 / delta) * 0.05;
    if (time > this.qualityCheckAt) {
      this.qualityCheckAt = time + 2000;
      this.quality = this.fpsEma >= 50 ? 2 : (this.fpsEma >= 34 ? 1 : 0);
    }
    // 输入心跳（按住期间持续同步，防丢包卡键）
    if (time - this.lastSentAt > 50 && (this.inputState.move !== 0 || this.inputState.jump || this.inputState.dodge)) this.sendInput(true);
    // 技能缓冲到期释放
    if (this.castBuffer && performance.now() >= this.castBuffer.at) {
      const slot = this.castBuffer.slot; this.castBuffer = null;
      net.call('skill', { slot });
    }
    const latest = net.snapshot; if (!latest) return;
    // 插值渲染：延迟自适应（约 2.2 个快照间隔，夹在 66~150ms）
    const delay = Math.max(66, Math.min(150, net.snapIntervalEma * 2.2));
    const snap = net.sample(performance.now() - delay) || latest;
    if (this.bg) {
      const cam = this.cameras.main;
      this.bg.x = this.bgW / 2 - (cam.scrollX - 560) * 0.09;
      this.bg.y = this.bgH / 2 - (cam.scrollY - 160) * 0.06;
    }
    for (const p of snap.players) {
      const v = this.playerView(p);
      v.cont.x = p.x; v.cont.y = p.y;
      const moving = Math.abs(p.vx) > 35;
      const attacking = time < v.attackUntil;
      if (!attacking) this.setState(v, !p.onGround ? 'jump' : (moving ? 'run' : 'idle'));
      v.spr.setFlipX(p.facing < 0);
      let bob = 0, rot = 0, sx = 1, sy = 1;
      if (attacking) {
        // 普攻前冲感（纯表现层偏移/前倾，不改服务器位置）: 段数越高冲得越猛
        const lungeProg = v.lungeAt ? (time - v.lungeAt) / 250 : 1;
        if (lungeProg < 1) {
          const amp = v.lungeStage === 3 ? 17 : v.lungeStage === 2 ? 12 : 10;
          v.lungeX = v.lungeDir * Math.sin(lungeProg * Math.PI) * amp;
          rot = v.lungeDir * (v.lungeStage === 2 ? -0.05 : 0.1) * Math.sin(lungeProg * Math.PI);
        } else { v.lungeX = 0; rot = p.facing * 0.06; }
      } else {
        v.lungeX = 0;
        if (!p.onGround) rot = Phaser.Math.Clamp(p.vy / 2600, -0.16, 0.2) * p.facing;
      }
      if (time < v.flipUntil) { // 二段跳小翻滚：后仰一圈的倾斜弧线
        const prog = 1 - (v.flipUntil - time) / 380;
        rot += -v.flipDir * Math.sin(prog * Math.PI) * 0.85;
        bob -= Math.sin(prog * Math.PI) * 6;
      }
      else if (moving) { bob = -Math.abs(Math.sin(time / 100 + v.phase)) * 2.5; rot = p.facing * 0.05; }
      else bob = Math.sin(time / 480 + v.phase) * 2.2;
      if (time < v.squashUntil) { sy = 1 - v.squashAmt; sx = 1 + v.squashAmt * 0.8; }
      else if (time < v.stretchUntil) { sy = 1.1; sx = 0.93; }
      if (time < v.punchUntil) { sx *= 1.07; sy *= 0.95; }
      v.spr.y = 68 + bob;
      // 受击方向击退动画：沿伤害方向短暂偏移后回弹
      const hurtProg = v.hurtAt ? (time - v.hurtAt) / 190 : 1;
      v.spr.x = 22 + (v.lungeX || 0) + (hurtProg < 1 ? (v.hurtDir || 0) * Math.sin(hurtProg * Math.PI) * 11 : 0);
      v.spr.rotation = rot + (hurtProg < 1 ? (v.hurtDir || 0) * Math.sin(hurtProg * Math.PI) * 0.14 : 0);
      const baseScaleX = (SPRITE_H * 288 / 272) / 288, baseScaleY = SPRITE_H / 272;
      v.spr.setScale(baseScaleX * sx, baseScaleY * sy);
      if (time < v.hurtUntil) v.spr.setTintFill(0xffffff);
      else if (v.tintDirty) { v.spr.clearTint(); v.spr.setTint(SEAT_TINTS[v.seat % 4]); v.tintDirty = false; }
      if (time < v.hurtUntil) v.tintDirty = true;
      v.bar.width = 58 * Math.max(0, p.hp / p.maxHp);
      v.bar.fillColor = p.hp / p.maxHp > 0.35 ? 0x69f0ae : 0xff5252;
      v.cont.setAlpha(p.alive ? (p.connected ? 1 : 0.45) : 0.18);
      this.updateAuras(v, p, time);
      if (p.id === net.playerId) {
        const cam = this.cameras.main;
        const tx = Phaser.Math.Clamp(v.cont.x + 22 - cam.width / 2, 0, Math.max(0, 2400 - cam.width));
        const ty = Phaser.Math.Clamp(Math.min(620, v.cont.y + 80) - cam.height / 2, 0, Math.max(0, 1100 - cam.height));
        cam.scrollX += (tx - cam.scrollX) * 0.14;
        cam.scrollY += (ty - cam.scrollY) * 0.14;
      }
    }
    // 投射物（按技能差异化外观与拖尾）
    const seen = new Set();
    for (const pr of snap.projectiles) {
      seen.add(pr.id);
      let c = this.projViews.get(pr.id);
      if (!c) {
        const colors = fxColors(pr.skillId);
        const halo = this.add.circle(0, 0, pr.r * 1.9, colors[0], 0.3);
        let core;
        if (pr.skillId === 'ice-shard') core = this.add.triangle(0, 0, 16, 0, -12, -8, -12, 8, 0xe6fbff, 1).setStrokeStyle(2, 0x8be9ff, 1);
        else if (pr.skillId === 'arc-bolt') core = this.add.star(0, 0, 6, 5, 15, 0xe3f2fd, 1).setStrokeStyle(2, 0x82b1ff, 1);
        else core = this.add.circle(0, 0, pr.r * 0.72, colors[1], 1).setStrokeStyle(2, colors[0], 1);
        c = this.add.container(pr.x, pr.y, [halo, core]).setDepth(30);
        c.core = core; c.skillId = pr.skillId; c.lastTrail = 0; c.lastX = pr.x;
        this.projViews.set(pr.id, c);
      }
      const dir = Math.sign(pr.x - c.lastX) || 1;
      c.lastX = pr.x;
      c.x = pr.x; c.y = pr.y;
      c.setScale(1 + Math.sin(time / 55) * 0.13);
      if (pr.skillId === 'ice-shard') c.core.setRotation(dir > 0 ? 0 : Math.PI);
      if (pr.skillId === 'arc-bolt') c.core.rotation += 0.35;
      const trailGap = this.quality === 0 ? 70 : 34;
      if (time - c.lastTrail > trailGap) {
        c.lastTrail = time;
        const colors = fxColors(pr.skillId);
        this.spawnTrail(c.x - dir * 8, c.y + (Math.random() - 0.5) * 8, pr.r * 0.55, colors[0], 300);
        if (pr.skillId === 'arc-bolt' && this.quality > 0) {
          const g = this.add.graphics().setDepth(44);
          g.lineStyle(2.5, 0x82b1ff, 0.95);
          let px = c.x, py = c.y;
          g.beginPath(); g.moveTo(px, py);
          for (let i = 0; i < 3; i++) { px -= dir * (16 + Math.random() * 14); py += (Math.random() - 0.5) * 26; g.lineTo(px, py); }
          g.strokePath();
          this.tweens.add({ targets: g, alpha: 0, duration: 170, onComplete: () => g.destroy() });
        }
      }
    }
    for (const [id, c] of this.projViews) if (!seen.has(id)) {
      this.burst(c.x, c.y, this.paletteFor(c.skillId), 10);
      c.destroy(); this.projViews.delete(id);
    }
    // HUD / 技能按钮低频更新（避免每帧文本重排）
    if (time - this.hudAt > 200) {
      this.hudAt = time;
      const mm = String(Math.floor(latest.timeLeft / 60)), ss = String(Math.floor(latest.timeLeft % 60)).padStart(2, '0');
      const hudText = `⏱ ${mm}:${ss}   ${latest.players.map(p => `${p.isAI ? '🤖' : ''}${p.name} ❤${p.hp} ⚔${p.kills}`).join('   ')}`;
      if (hudText !== this.hudCache) { this.hudCache = hudText; this.hud.setText(hudText); }
      const me = latest.players.find(p => p.id === net.playerId);
      if (me) {
        const selfText = `生命 ${me.hp}/${me.maxHp}  法力 ${me.mp}/${me.maxMp}  体力 ${me.stamina}/${me.maxStamina}  防御 ${me.defense}${me.silenced ? '  🔇沉默' : ''}  · ${Math.round(this.fpsEma)}fps`;
        if (selfText !== this.selfCache) { this.selfCache = selfText; this.selfHud.setText(selfText); }
        // 低血警告：边缘呼吸泛光 + 心跳（节流）
        const low = me.alive && me.hp / me.maxHp < 0.3;
        if (low !== this.lowHpOn) {
          this.lowHpOn = low;
          document.getElementById('lowhp-vignette')?.classList.toggle('on', low);
        }
        if (low && time > this.heartbeatAt) { this.heartbeatAt = time + 1150; audio.sfx('heartbeat'); }
      }
    }
    if (time - this.btnAt > 100) {
      this.btnAt = time;
      const me = latest.players.find(p => p.id === net.playerId);
      if (me) this.updateSkillButtons(me);
    }
  }
}
