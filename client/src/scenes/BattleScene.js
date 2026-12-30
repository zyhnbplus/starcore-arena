// 战斗场景：精灵角色 + 星空视差背景 + 快照插值 + DOM 多点触控 + 差异化技能特效。
// 只发送输入与技能请求，服务器权威不变。
import { net } from '../net.js';
import { viewport } from '../viewport.js';
import { audio } from '../audio.js';
import { SKILLS, SKILL_BY_ID } from '/shared/data/skills.js';
import { CONFIG } from '/shared/data/config.js';
import { stepMovement } from '/shared/movement.js';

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
const PALETTE_BY_SKILL = { fireball: 'fire', meteor: 'fire', 'heavy-smash': 'fire', rage: 'red', 'uppercut': 'gold',
  'frost-nova': 'ice', 'ice-shard': 'ice', heal: 'green', swift: 'green', 'mana-surge': 'blue',
  silence: 'purple', 'gravity-well': 'purple', blink: 'purple', 'shadow-step': 'purple',
  poison: 'poison', 'star-rain': 'gold', 'iron-skin': 'gold', 'arc-bolt': 'blue' };
// 粒子预算（低/中/高画质）：弱机先保帧率，爽感靠动作帧与播报补
const FX_SCALE = [0.25, 0.55, 0.85];
const AURA_BITS = { defense: 1, slowPct: 2, dot: 4, silence: 8, speedPct: 16, skillDmgPct: 32 };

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
    this.inputState = { move: 0, jump: false, dodge: false, down: false };
    this.touchMove = 0; this.keyMove = 0;
    this.touchJump = false; this.keyJump = false; this.touchDodge = false; this.keyDodge = false;
    this.touchDown = false; this.keyDown = false; // 下+跳跃 = 下落穿台
    this.jumpDownAt = 0; this.dodgeDownAt = 0; this.jumpReleaseTimer = null; this.dodgeReleaseTimer = null;
    this.lastSentAt = 0; this.ended = false; this.castBuffer = null;
    this.fpsEma = 60; this.qualityCheckAt = 0; this.goodChecks = 0; // 2高 1中 0低
    this.quality = (window.matchMedia && matchMedia('(pointer:coarse)').matches) ? 1 : 2;
    this.pred = null; // 本地玩家客户端预测状态（与服务器共用 shared/movement.js 物理）
    this.predOffset = { x: 0, y: 0 }; // 校正误差平滑偏移（渐进衰减，不瞬移）
    this.predErr = 0; this.inputSeq = 0; this.inputHistory = []; this.lastAck = 0;
    this.sendTimer = null; this.predFxAt = { jump2: 0, land: 0 };
    this.predBasic = { stage: 0, cdUntil: 0, comboUntil: 0, at: 0 }; // 普攻本地预测
    this.predCastAt = 0; this.predJumpAt = 0; this.btnCache = null;
    this.hudAt = 0; this.btnAt = 0; this.hudCache = ''; this.selfCache = '';
    this.killStreaks = new Map(); // playerId -> {count, at} 连杀播报
    this.comboCount = 0; this.comboUntil = 0; // 自己连续命中连击
    this.lowHpOn = false; this.heartbeatAt = 0; this.slowTimer = null;
    audio.setBgm('battle'); audio.sfx('start');
    const map = net.map;
    this.mapW = map.width; this.mapH = map.height + 200;
    this.cameras.main.setBounds(0, 0, this.mapW, this.mapH);
    this.cameras.main.setBackgroundColor('#0a0f2e');
    // 视野扩大：相机 zoom 缩小（手机 0.72 / 桌面 0.85），一屏看到更大范围与多层平台。
    // HUD 在 DOM 层，不随 zoom 缩放；按钮同为 DOM，保持手指尺寸。
    const coarse = window.matchMedia && matchMedia('(pointer:coarse)').matches;
    this.zoom = (coarse || this.scale.height <= 500) ? 0.72 : 0.85;
    this.cameras.main.setZoom(this.zoom);
    this.camCenter = null; // 相机中心平滑跟随（世界坐标）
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
    // HUD 全在 DOM 层（属性条/计时器/玩家条/播报/连击），不随相机 zoom 缩放
    this.hudDom = {
      root: document.getElementById('battle-hud'),
      hp: document.getElementById('bar-hp'), hpGhost: document.getElementById('bar-hp-ghost'), hpVal: document.getElementById('val-hp'),
      mp: document.getElementById('bar-mp'), mpGhost: document.getElementById('bar-mp-ghost'), mpVal: document.getElementById('val-mp'),
      st: document.getElementById('bar-st'), stGhost: document.getElementById('bar-st-ghost'), stVal: document.getElementById('val-st'),
      chips: document.getElementById('hud-chips'),
      timer: document.getElementById('hud-timer'),
      players: document.getElementById('hud-players'),
      fps: document.getElementById('hud-fps'),
      banner: document.getElementById('hud-banner'),
      combo: document.getElementById('hud-combo'),
      toast: document.getElementById('hud-toast'),
    };
    this.hudDom.bannerMain = this.hudDom.banner.querySelector('.main');
    this.hudDom.bannerSub = this.hudDom.banner.querySelector('.sub');
    this.hudDom.root.classList.add('on');
    this.pchipCache = new Map(); this.chipsCache = ''; this.timerCache = ''; this.fpsCache = '';
    this.setupKeyboard();
    this.bindTouchControls();
    document.getElementById('touch-controls').classList.add('on');
    this.layout();
    this._onViewport = () => this.layout();
    viewport.listeners.push(this._onViewport);
    this._offs = [
      net.on('snapshot', (snap) => this.reconcile(snap)),
      net.on('events', (evs) => evs.forEach(e => this.onEvent(e))),
      net.on('matchEnd', (r) => this.onMatchEnd(r)),
    ];
    this.events.once('shutdown', () => this.cleanup());
    this.sendInput(true);
  }
  cleanup() {
    document.getElementById('touch-controls').classList.remove('on');
    document.getElementById('battle-hud')?.classList.remove('on');
    document.getElementById('lowhp-vignette')?.classList.remove('on');
    document.getElementById('result-panel')?.classList.remove('on');
    clearTimeout(this.slowTimer);
    if (this.tweens) this.tweens.timeScale = 1;
    viewport.listeners = viewport.listeners.filter(f => f !== this._onViewport);
    (this._offs || []).forEach(off => off());
    clearTimeout(this.jumpReleaseTimer); clearTimeout(this.dodgeReleaseTimer); clearTimeout(this.sendTimer);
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
    const sx = wv ? wv.cont.x + 22 : this.cameras.main.midPoint.x;
    const sy = wv ? wv.cont.y : this.cameras.main.midPoint.y;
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
    // DOM 播报：靠上 17% 处，不遮中心战斗区；重启动画靠移除/加回 class
    const b = this.hudDom.banner;
    this.hudDom.bannerMain.textContent = main;
    this.hudDom.bannerMain.style.color = color;
    this.hudDom.bannerSub.textContent = sub || '';
    b.classList.remove('show'); void b.offsetWidth; b.classList.add('show');
  }
  showCombo(n) {
    const c = this.hudDom.combo;
    c.textContent = `🔥 ${n} 连击`;
    c.classList.remove('show'); void c.offsetWidth; c.classList.add('show');
  }
  toast(text) {
    const t = this.hudDom.toast;
    t.textContent = text; t.classList.add('on');
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => t.classList.remove('on'), 900);
  }
  slowMo() {
    // 击杀慢动作：只放慢特效补间（不拖角色动画/输入反馈），幅度小、时间短
    this.tweens.timeScale = 0.55;
    clearTimeout(this.slowTimer);
    this.slowTimer = setTimeout(() => { if (this.tweens) this.tweens.timeScale = 1; }, 350);
  }
  playerName(id) {
    const p = net.snapshot?.players.find(x => x.id === id);
    return p ? (p.isAI ? '🤖 ' : '') + p.name : '???';
  }
  layout() {
    const W = this.scale.width, H = this.scale.height, safe = viewport.safe;
    // 尺寸变化时重算 zoom（手机横屏 0.72 / 桌面 0.85）
    const coarse = window.matchMedia && matchMedia('(pointer:coarse)').matches;
    this.zoom = (coarse || H <= 500) ? 0.72 : 0.85;
    this.cameras.main.setZoom(this.zoom);
    if (this.bg) {
      // 背景 scrollFactor=0 但仍受 zoom 影响：放大 1/zoom 补偿，保证铺满不露边
      const ts = Math.max(W / 1600, H / 900) * 1.22 / this.zoom;
      this.bg.setScale(ts); this.bgW = W; this.bgH = H;
      this.bg.x = W / 2; this.bg.y = H / 2;
    }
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
        // 单向平台岩体半透明（可从下方穿过），地面保持实心不透明
        g.fillGradientStyle(0x2a3568, 0x232c5c, 0x11173d, 0x0c1130, pl.ground ? 1 : 0.72);
        g.fillRoundedRect(pl.x, pl.y, pl.w, h, 7);
        if (!pl.ground) {
          // 顶部发光边下方的上行箭头：提示可跳穿上顶、站上按 下+跳 穿台下落
          g.fillStyle(0x9ff7ff, 0.75);
          for (let x = pl.x + 34; x < pl.x + pl.w - 20; x += 72) {
            g.fillTriangle(x, pl.y + 8, x - 6, pl.y + 16, x + 6, pl.y + 16);
          }
          g.lineStyle(2, 0x54f2ff, 0.4); // 底部虚线边
          for (let x = pl.x + 6; x < pl.x + pl.w - 14; x += 26) {
            g.beginPath(); g.moveTo(x, pl.y + h - 2); g.lineTo(x + 14, pl.y + h - 2); g.strokePath();
          }
        }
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
  paletteFor(skillId) { return PALETTE_BY_SKILL[skillId] || 'cyan'; }
  burst(x, y, palette, count = 14) {
    const em = this.emitters.get(palette) || this.emitters.get('cyan');
    const n = Math.max(2, Math.round(count * FX_SCALE[this.quality]));
    em.explode(n, x, y);
  }
  rise(x, y, palette, count = 12) {
    const em = this.emitters.get(palette);
    if (em) em.explode(Math.max(2, Math.round(count * FX_SCALE[this.quality])), x, y);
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
    // 伤害数字池（Text 新建要生成纹理，是命中瞬间的卡顿源）
    this.dmgTexts = [];
    for (let i = 0; i < 14; i++) {
      const t = this.add.text(-999, -999, '', { fontSize: '24px', color: '#ff8a5e', fontStyle: 'bold', stroke: '#2a0505', strokeThickness: 4 })
        .setOrigin(0.5).setDepth(60).setVisible(false);
      this.dmgTexts.push(t);
    }
    this.dmgIdx = 0;
    // 光环圈池（替代每次 add.circle + destroy）
    this.rings = [];
    for (let i = 0; i < 16; i++) {
      const c = this.add.circle(-999, -999, 10, 0xffffff, 0.1).setDepth(6).setVisible(false);
      this.rings.push(c);
    }
    this.ringIdx = 0;
    // 剑弧预渲染贴图 + 精灵池（替代每次 Graphics 描弧）
    if (!this.textures.exists('slash-arc')) {
      const g = this.make.graphics({ x: 0, y: 0 }, false);
      g.lineStyle(13, 0xffffff, 0.9);
      g.beginPath(); g.arc(100, 100, 84, -1.15, 0.75, false); g.strokePath();
      g.lineStyle(5, 0xffffff, 1);
      g.beginPath(); g.arc(100, 100, 72, -1.0, 0.6, false); g.strokePath();
      g.generateTexture('slash-arc', 200, 200); g.destroy();
    }
    this.arcs = [];
    for (let i = 0; i < 8; i++) {
      const a = this.add.sprite(-999, -999, 'slash-arc').setDepth(46).setVisible(false);
      this.arcs.push(a);
    }
    this.arcIdx = 0;
  }
  spawnDmgText(x, y, label, size, color) {
    const t = this.dmgTexts[this.dmgIdx++ % this.dmgTexts.length];
    this.tweens.killTweensOf(t);
    t.setText(label).setFontSize(size).setColor(color).setPosition(x, y).setAlpha(1).setScale(1.35).setVisible(true);
    this.tweens.add({ targets: t, scale: 1, duration: 140, ease: 'Back.easeOut' });
    this.tweens.add({ targets: t, y: y - 56, alpha: 0, duration: 850,
      onComplete: () => t.setVisible(false) });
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
    const c = this.rings[this.ringIdx++ % this.rings.length];
    this.tweens.killTweensOf(c);
    c.setPosition(x, y).setRadius(Math.max(8, r * 0.25)).setFillStyle(color, fillAlpha)
      .setStrokeStyle(width, color, 0.95).setAlpha(1).setVisible(true);
    this.tweens.add({ targets: c, radius: r, alpha: 0, duration: dur, ease: 'Cubic.easeOut',
      onComplete: () => c.setVisible(false) });
    return c;
  }
  slashArc(x, y, facing, color, big = false) {
    const a = this.arcs[this.arcIdx++ % this.arcs.length];
    this.tweens.killTweensOf(a);
    const sc = big ? 1.18 : 0.95;
    a.setPosition(x, y).setTint(color).setFlipX(facing < 0).setAlpha(1)
      .setScale(sc).setVisible(true);
    this.tweens.add({ targets: a, alpha: 0, scaleX: sc * 1.14, scaleY: sc * 1.14,
      x: x + facing * 14, duration: 240, ease: 'Cubic.easeOut',
      onComplete: () => a.setVisible(false) });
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
      this.spawnDmgText(e.x + 22, e.y - 52, tier.label, tier.size, tier.color);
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
        if (this.comboCount >= 2) this.showCombo(this.comboCount);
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
      const predicted = e.playerId === net.playerId
        && performance.now() - this.predBasic.at < 400 && this.predBasic.stage === stage;
      const v = this.views.get(e.playerId);
      if (v && !predicted) {
        v.attackUntil = this.time.now + (stage === 3 ? 430 : 310);
        v.state = 'basic' + stage;
        v.spr.play('hero-basic' + stage, true);
        v.lungeAt = this.time.now; v.lungeDir = e.facing || 1; v.lungeStage = stage;
      }
      if (!predicted) audio.sfx('swing', { stage });
      // 剑弧与动作帧同步: 横斩平、 上挑高、 下劈低
      const arcY = e.y + (stage === 2 ? -30 : stage === 3 ? 20 : 0);
      this.slashArc(e.x + (e.facing || 1) * 40, arcY, e.facing || 1,
        stage === 3 ? 0xffd54f : 0x54f2ff, stage === 3);
      if (stage === 3) this.ring(e.x + (e.facing || 1) * 66, e.y + 16, 58, 0xffd54f, 340, 5, 0.1);
    } else if (e.type === 'skill') {
      const v = this.views.get(e.playerId);
      const predicted = e.playerId === net.playerId && performance.now() - this.predCastAt < 400;
      if (v && !predicted) { v.attackUntil = this.time.now + 380; v.state = 'attack'; v.spr.play('hero-attack', true); }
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
      if (e.playerId === net.playerId && performance.now() - this.predJumpAt > 350) {
        audio.sfx(e.stage === 2 ? 'doubleJump' : 'jump');
      }
      const v = this.views.get(e.playerId);
      const predShown = e.playerId === net.playerId && e.stage === 2
        && performance.now() - this.predFxAt.jump2 < 450;
      if (v && !predShown) {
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
      const predShown = e.playerId === net.playerId && performance.now() - this.predFxAt.land < 450;
      if (v && !predShown) {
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
  liveInput() {
    return {
      move: this.keyMove || this.touchMove,
      jump: this.inputState.jump, dodge: this.inputState.dodge,
      down: !!(this.keyDown || this.touchDown),
    };
  }
  sendInput(force = false) {
    const now = performance.now();
    const input = this.liveInput();
    this.inputState.move = input.move; this.inputState.down = input.down;
    if (input.down !== this.lastSentDown) force = true; // 下拉状态变化立即发（下落穿台要跟手）
    if (!force) {
      const changed = Math.abs(input.move - (this.lastSentMove ?? 0)) >= 0.02;
      if (!changed) return;
      if (now - this.lastSentAt < 8) {
        // 合并高频 pointermove，但尾随补发最后值，避免摇杆停在中间值不发
        if (!this.sendTimer) this.sendTimer = setTimeout(() => { this.sendTimer = null; this.sendInput(true); }, 8);
        return;
      }
    }
    clearTimeout(this.sendTimer); this.sendTimer = null;
    this.lastSentAt = now; this.lastSentMove = input.move; this.lastSentDown = input.down;
    const seq = ++this.inputSeq;
    this.inputHistory.push({ seq, t: now, input: { ...input } });
    while (this.inputHistory.length > 240) this.inputHistory.shift();
    net.send('input', { ...input, seq });
  }
  // ===== 本地玩家客户端预测 =====
  // 与服务器共用 shared/movement.js 物理：输入按下当帧就动，不等快照回包；
  // 快照回来按 ack 输入序号回放到当前，误差用偏移量渐进衰减融合（不橡皮筋瞬移）。
  // 伤害/技能/胜负判定仍完全服务器权威，预测只影响本地角色的渲染位置与动画。
  supportPlatform(x, y) {
    const bottom = y + CONFIG.player.h;
    return net.map.platforms.find(pl => Math.abs(bottom - pl.y) <= 12 && x < pl.x + pl.w && x + CONFIG.player.w > pl.x) || null;
  }
  initPred(me, snap) {
    this.pred = {
      id: me.id, x: me.x, y: me.y, vx: me.vx, vy: me.vy, facing: me.facing,
      onGround: me.onGround, stamina: me.stamina, maxStamina: me.maxStamina,
      airJumpsLeft: me.airJumpsLeft ?? 1, t: snap.elapsed,
      support: me.onGround ? this.supportPlatform(me.x, me.y) : null,
      dropPlatform: null, dropUntil: -9,
      dodgeUntil: me.dodging ? snap.elapsed + 0.12 : -9, dodgeCdUntil: -9,
      lastGroundedAt: me.onGround ? snap.elapsed : -9,
      jumpBufferUntil: -9, jumpCutDone: true, jumpDeniedNotified: false,
      wasOnGround: me.onGround, prevInput: { ...this.liveInput() },
    };
    this.predOffset = { x: 0, y: 0 };
    this.lastAck = me.ack || 0;
  }
  stepPred(dtMs, input, collectFx = true) {
    const pred = this.pred; if (!pred) return;
    const me = net.snapshot?.players.find(x => x.id === net.playerId);
    const speed = me?.speed || CONFIG.base.speed;
    let remain = Math.min(50, Math.max(0, dtMs)) / 1000;
    const events = collectFx ? [] : null;
    while (remain > 0) {
      const dt = Math.min(remain, 1 / 120); // 细步长积分，位移逐帧连续
      pred.stamina = Math.min(pred.maxStamina, pred.stamina + CONFIG.regen.staminaPerSec * dt);
      stepMovement(pred, input, dt, { platforms: net.map.platforms, now: pred.t, speed, events });
      pred.t += dt; remain -= dt;
    }
    if (events) for (const e of events) {
      const v = this.views.get(net.playerId);
      if (!v) break;
      if (e.type === 'jump' && e.stage === 2) { // 二段跳表现即时触发，服务器事件回来不重复
        this.predFxAt.jump2 = performance.now();
        v.flipUntil = this.time.now + 380; v.flipDir = e.facing || 1;
        this.ring(pred.x + 22, pred.y + 68, 56, 0x54f2ff, 420, 5, 0.1);
        this.spawnGhost(v, 0x54f2ff);
      } else if (e.type === 'landed' && e.impact > 260) {
        this.predFxAt.land = performance.now();
        v.squashUntil = this.time.now + (e.impact > 700 ? 220 : 150);
        v.squashAmt = e.impact > 700 ? 0.2 : 0.12;
      }
    }
  }
  reconcile(snap) {
    const me = snap?.players.find(x => x.id === net.playerId);
    if (!me || !net.map) return;
    if (!me.alive) { this.pred = null; this.predOffset = { x: 0, y: 0 }; return; }
    if (!this.pred) { this.initPred(me, snap); return; }
    const ack = me.ack || 0;
    if (ack < this.lastAck) return;
    const renderX = this.pred.x + this.predOffset.x;
    const renderY = this.pred.y + this.predOffset.y;
    const prevPredX = this.pred.x, prevPredY = this.pred.y;
    // 回退到服务器权威状态，再回放 ack 之后未确认的输入段到当前时刻
    const keepDodgeCd = this.pred.dodgeCdUntil;
    this.initPred(me, snap);
    this.pred.dodgeCdUntil = Math.max(keepDodgeCd, this.pred.dodgeCdUntil);
    const acked = this.inputHistory.filter(h => h.seq <= ack).at(-1);
    if (acked) this.pred.prevInput = { ...acked.input };
    const now = performance.now();
    // 单程延迟估计：ack 输入往返时间取近期最小值（扣半个 tick 等待），
    // 快照状态对应约 now-oneWay 时刻，只回放这一小段，避免按发送时刻回放导致预测过冲。
    if (acked && ack > (this.rttAckSeen || 0)) {
      this.rttAckSeen = ack;
      const rtt = now - acked.t;
      this.rttMin = this.rttMin == null ? rtt : Math.min(rtt, this.rttMin + 2);
    }
    const oneWay = Math.max(0, Math.min(120, ((this.rttMin ?? 22) - 11) / 2));
    const pending = this.inputHistory.filter(h => h.seq > ack);
    // 从快照时刻回放到现在：每个时刻生效的输入 = 发送时刻+oneWay 已到达服务器的最新一段
    let cursor = now - oneWay;
    while (cursor < now) {
      const stepMs = Math.min(4, now - cursor);
      let active = acked?.input || this.liveInput();
      for (const h of pending) if (h.t + oneWay <= cursor) active = h.input;
      this.stepPred(stepMs, active, false);
      cursor += stepMs;
    }
    this.inputHistory = this.inputHistory.filter(h => h.seq > ack - 1);
    this.lastAck = ack;
    this.predErr = Math.hypot(this.pred.x - prevPredX, this.pred.y - prevPredY);
    // 误差融合：渲染位置不跳变，偏移量在 update 里指数衰减；大位移（闪现/击飞）直接吸附
    const ox = renderX - this.pred.x, oy = renderY - this.pred.y;
    this.predOffset = Math.hypot(ox, oy) > 160 ? { x: 0, y: 0 } : { x: ox, y: oy };
  }
  setJump(held) {
    const want = held;
    if (want === this.inputState.jump) return;
    if (want) {
      clearTimeout(this.jumpReleaseTimer);
      this.inputState.jump = true; this.jumpDownAt = performance.now();
      this.sendInput(true);
      // 本地即时反馈：按下就响+拉伸（服务器事件回来不重复播音）
      const me = net.snapshot?.players.find(p => p.id === net.playerId);
      const dropping = (this.keyDown || this.touchDown) && me?.onPlatform; // 下+跳=下落穿台，不播跳跃反馈
      if (me && me.alive && !dropping) {
        this.predJumpAt = performance.now();
        audio.sfx(me.onGround ? 'jump' : 'doubleJump');
        const v = this.views.get(net.playerId);
        if (v) v.stretchUntil = this.time.now + 160;
      }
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
    if (me && me.alive && cd <= 0) { // 本地预测动作帧，按下立刻挥（判定仍服务器权威）
      const v = this.views.get(net.playerId);
      if (v) { v.attackUntil = this.time.now + 380; v.state = 'attack'; v.spr.play('hero-attack', true); }
      this.predCastAt = performance.now();
    }
    if (cd > 0 && cd <= 0.4) { // 技能输入缓冲：冷却将结束时提前按不吞
      this.castBuffer = { slot, at: performance.now() + cd * 1000 };
      return;
    }
    const r = await net.call('skill', { slot });
    if (r && !r.ok && r.error && r.error !== '冷却中') this.toast(r.error);
  }
  basic() {
    // 普攻本地预测：按下立刻播对应段动作帧+挥砍音+剑弧，伤害判定仍服务器权威；
    // 服务器事件回来时识别为已预测，不重复播放（见 onEvent basicAttack）。
    const now = performance.now(), pb = this.predBasic;
    if (now >= pb.cdUntil) {
      const stage = (now <= pb.comboUntil && pb.stage >= 1 && pb.stage < 3) ? pb.stage + 1 : 1;
      pb.stage = stage; pb.at = now;
      pb.comboUntil = now + 950;
      pb.cdUntil = now + (stage === 3 ? 560 : 340);
      const me = net.snapshot?.players.find(p => p.id === net.playerId);
      const v = this.views.get(net.playerId);
      if (me && me.alive && v) {
        v.attackUntil = this.time.now + (stage === 3 ? 430 : 310);
        v.state = 'basic' + stage;
        v.spr.play('hero-basic' + stage, true);
        v.lungeAt = this.time.now; v.lungeDir = me.facing || 1; v.lungeStage = stage;
        audio.sfx('swing', { stage });
        const cx = v.cont.x + 22, cy = v.cont.y + 32;
        this.slashArc(cx + (me.facing || 1) * 40, cy + (stage === 2 ? -30 : stage === 3 ? 20 : 0),
          me.facing || 1, stage === 3 ? 0xffd54f : 0x54f2ff, stage === 3);
        if (stage === 3) this.ring(cx + (me.facing || 1) * 66, cy + 16, 58, 0xffd54f, 340, 5, 0.1);
      }
    }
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
    kb.on('keydown-S', (e) => { if (!e.repeat) { this.keyDown = true; this.sendInput(true); } }); // S/↓+空格=下落穿台
    kb.on('keyup-S', () => { this.keyDown = false; this.sendInput(true); });
    kb.on('keydown-DOWN', (e) => { if (!e.repeat) { this.keyDown = true; this.sendInput(true); } });
    kb.on('keyup-DOWN', () => { this.keyDown = false; this.sendInput(true); });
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
      const dead = 7;
      const norm = Math.min(1, Math.max(0, (Math.abs(dx) - dead) / 38));
      activeBattle.touchMove = Math.abs(dx) < dead ? 0
        : Math.sign(dx) * Math.pow(norm, 1.12); // 模拟量曲线：轻推精细慢走，重推满速
      activeBattle.touchDown = dy > 30; // 摇杆下拉+跳跃 = 下落穿台
      activeBattle.sendInput();
    });
    const joyEnd = (e) => {
      if (e.pointerId !== joyPid) return;
      joyPid = null;
      knob.style.transform = 'translate(-50%,-50%)';
      if (activeBattle) {
        activeBattle.joyActive = false;
        activeBattle.touchMove = 0;
        activeBattle.touchDown = false;
        activeBattle.sendInput(true);
        activeBattle.layout();
      }
    };
    zone.addEventListener('pointerup', joyEnd);
    zone.addEventListener('pointercancel', joyEnd);
    zone.addEventListener('lostpointercapture', joyEnd);
  }
  updateSkillButtons(me) {
    if (!this.btnCache) {
      const q = (id) => {
        const el = document.getElementById(id);
        return { el, img: el.querySelector('img'), cd: el.querySelector('.cd'),
          shade: el.querySelector('.shade'), name: el.querySelector('.sk-name'), last: '' };
      };
      this.btnCache = { atk: document.getElementById('btn-attack'),
        combo: document.querySelector('#btn-attack .combo'), comboLast: '',
        skills: [q('btn-skill-0'), q('btn-skill-1'), q('btn-skill-2'), q('btn-skill-3')] };
    }
    const bc = this.btnCache;
    const combo = me.basicCombo || 0;
    const comboText = '●'.repeat(combo) + '○'.repeat(3 - combo);
    if (comboText !== bc.comboLast) { bc.comboLast = comboText; bc.combo.textContent = comboText; }
    me.skills.forEach((id, i) => {
      const sk = SKILL_BY_ID[id], cd = me.cooldowns[i], b = bc.skills[i];
      if (b.el.dataset.skillId !== id) {
        b.el.dataset.skillId = id;
        b.img.src = '/assets/icons/' + id + '.png';
        b.name.textContent = sk.name;
        b.last = '';
      }
      const noMp = me.mp < sk.mpCost;
      // 只在显示内容变化时写 DOM，避免每 100ms 重绘 4 个按钮（conic-gradient 很贵）
      const key = cd > 0 ? 'cd' + cd.toFixed(1) : (noMp ? 'mp' : 'ok');
      if (key === b.last) return;
      b.last = key;
      b.el.classList.toggle('no-mp', noMp && cd <= 0);
      if (cd > 0) {
        b.cd.textContent = cd.toFixed(1);
        b.cd.style.color = '#fff';
        const frac = Math.min(1, cd / sk.cooldownSec);
        b.shade.style.background = `conic-gradient(rgba(2,4,15,.62) ${frac * 360}deg, transparent ${frac * 360}deg)`;
      } else {
        b.cd.textContent = noMp ? `蓝${sk.mpCost}` : '';
        b.cd.style.color = noMp ? '#ff8a7a' : '#fff';
        b.shade.style.background = 'transparent';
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
    // 头顶只留名字 + 细血条 + 更细法力条（zoom 缩小后字号放大补偿，保持清晰）
    const status = this.add.text(22, -88, '', { fontSize: '16px', stroke: '#05081f', strokeThickness: 3 }).setOrigin(0.5);
    const name = this.add.text(22, -68, p.isAI ? `🤖 ${p.name}` : p.name, { fontSize: '17px', color: SEAT_COLORS[seat % 4], fontStyle: 'bold', stroke: '#05081f', strokeThickness: 4 }).setOrigin(0.5);
    const barBg = this.add.rectangle(22, -51, 66, 9, 0x05081f, 0.72).setStrokeStyle(1, 0x9ff7ff, 0.55);
    const bar = this.add.rectangle(22 - 32, -51, 64, 7, 0x69f0ae).setOrigin(0, 0.5);
    const mpBar = this.add.rectangle(22 - 32, -44, 64, 3.5, 0x54c8ff).setOrigin(0, 0.5);
    const cont = this.add.container(p.x, p.y, [glow, shadow, aura, spr, status, name, barBg, bar, mpBar]).setDepth(20);
    v = { cont, spr, bar, mpBar, name, status, aura, seat, attackUntil: 0, hurtUntil: 0, squashUntil: 0, squashAmt: 0.12,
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
    // 位掩码代替 Set+sort：每帧每玩家零分配
    let mask = 0;
    for (const e of p.effects) {
      if (e.kind === 'defense' && e.value > 0) mask |= 1;
      else if (e.kind === 'slowPct') mask |= 2;
      else if (e.kind === 'dot') mask |= 4;
      else if (e.kind === 'silence') mask |= 8;
      else if (e.kind === 'speedPct') mask |= 16;
      else if (e.kind === 'skillDmgPct') mask |= 32;
    }
    const kinds = { has: (k) => !!(mask & AURA_BITS[k]) };
    const key = mask;
    if (key !== v.auraKey) {
      v.auraKey = key;
      v.aura.clear();
      if (kinds.has('defense')) {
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
      v.ghostAt = time + [220, 140, 100][this.quality];
      this.spawnGhost(v, kinds.has('speedPct') ? 0x69f0ae : 0x54f2ff);
    }
    if (kinds.has('dot') && time > (v.dotAt || 0)) {
      v.dotAt = time + 420;
      this.rise(v.cont.x + 22, v.cont.y + 44, 'risePoison', 3);
    }
  }
  // DOM HUD：自己三条属性条 + 次要属性芯片 + 顶部计时器/玩家条 + 角落 fps
  updateHud(latest, time) {
    const d = this.hudDom;
    const mm = String(Math.floor(latest.timeLeft / 60)), ss = String(Math.floor(latest.timeLeft % 60)).padStart(2, '0');
    const timerText = `⏱ ${mm}:${ss}`;
    if (timerText !== this.timerCache) { this.timerCache = timerText; d.timer.textContent = timerText; }
    const fpsText = `${Math.round(this.fpsEma / 5) * 5}fps · ${['低', '中', '高'][this.quality]}`;
    if (fpsText !== this.fpsCache) { this.fpsCache = fpsText; d.fps.textContent = fpsText; }
    // 顶部玩家条：色点 + 名字 + 细血条 + 击杀（DOM 节点缓存复用）
    const seen = new Set();
    for (const p of latest.players) {
      seen.add(p.id);
      let chip = this.pchipCache.get(p.id);
      if (!chip) {
        const el = document.createElement('div');
        el.className = 'pchip';
        el.innerHTML = `<span class="dot"></span><span class="pname"></span><span class="pbar"><i></i></span><span class="pkills"></span>`;
        chip = { el, dot: el.querySelector('.dot'), name: el.querySelector('.pname'),
          bar: el.querySelector('.pbar i'), kills: el.querySelector('.pkills'), last: '' };
        chip.dot.style.background = SEAT_COLORS[(p.seat ?? 0) % 4];
        this.pchipCache.set(p.id, chip);
        d.players.appendChild(el);
      }
      const frac = Math.max(0, Math.min(1, p.hp / p.maxHp));
      const key = `${p.name}|${Math.round(frac * 50)}|${p.kills}|${p.alive}|${p.isAI}`;
      if (key !== chip.last) {
        chip.last = key;
        chip.name.textContent = (p.isAI ? '🤖' : '') + p.name;
        chip.bar.style.width = (frac * 100) + '%';
        chip.bar.classList.toggle('low', frac <= 0.35);
        chip.kills.textContent = '⚔' + p.kills;
        chip.el.classList.toggle('dead', !p.alive);
      }
    }
    for (const [id, chip] of this.pchipCache) {
      if (!seen.has(id)) { chip.el.remove(); this.pchipCache.delete(id); }
    }
    const me = latest.players.find(p => p.id === net.playerId);
    if (!me) return;
    const setBar = (fill, ghost, val, cur, max) => {
      const pct = Math.max(0, Math.min(100, cur / max * 100));
      fill.style.width = pct + '%';
      ghost.style.width = pct + '%'; // ghost 有延迟 transition，掉血时形成白色残影
      const text = `${cur}/${max}`;
      if (val.textContent !== text) val.textContent = text;
    };
    setBar(d.hp, d.hpGhost, d.hpVal, me.hp, me.maxHp);
    d.hp.classList.toggle('low', me.hp / me.maxHp < 0.3);
    setBar(d.mp, d.mpGhost, d.mpVal, me.mp, me.maxMp);
    setBar(d.st, d.stGhost, d.stVal, me.stamina, me.maxStamina);
    // 次要属性收进小芯片；状态只在生效时出现
    const chips = [`🛡 ${me.defense}`, `💨 ${me.speed}`];
    if (me.silenced) chips.push('🔇'); // 只留图标，避免芯片换行撑高面板
    const chipsKey = chips.join('|');
    if (chipsKey !== this.chipsCache) {
      this.chipsCache = chipsKey;
      d.chips.innerHTML = chips.map((c, i) =>
        `<span class="chip${i >= 2 ? ' warn' : ''}">${c}</span>`).join('');
    }
    // 低血警告：边缘呼吸泛光 + 心跳（节流）
    const low = me.alive && me.hp / me.maxHp < 0.3;
    if (low !== this.lowHpOn) {
      this.lowHpOn = low;
      document.getElementById('lowhp-vignette')?.classList.toggle('on', low);
    }
    if (low && time > this.heartbeatAt) { this.heartbeatAt = time + 1150; audio.sfx('heartbeat'); }
  }
  update(time, delta) {
    // 帧率自适应质量：掉帧快速降档（700ms 一查），升档需连续 3 次达标防抖动
    if (delta > 0) this.fpsEma = this.fpsEma * 0.92 + (1000 / delta) * 0.08;
    if (time > this.qualityCheckAt) {
      this.qualityCheckAt = time + 700;
      if (this.fpsEma < 34 && this.quality > 0) { this.quality--; this.goodChecks = 0; }
      else if (this.fpsEma < 48 && this.quality > 1) { this.quality = 1; this.goodChecks = 0; }
      else if (this.fpsEma >= 56 && this.quality < 2) {
        if (++this.goodChecks >= 3) { this.quality++; this.goodChecks = 0; }
      } else this.goodChecks = 0;
    }
    // 输入心跳（50ms 同步，防丢包卡键 + 让服务器 ack 持续推进预测校正）
    if (time - this.lastSentAt > 50) this.sendInput(true);
    // 技能缓冲到期释放
    if (this.castBuffer && performance.now() >= this.castBuffer.at) {
      const slot = this.castBuffer.slot; this.castBuffer = null;
      net.call('skill', { slot });
    }
    const latest = net.snapshot; if (!latest) return;
    // 插值渲染（远程玩家）：延迟约 1.55 个快照间隔，夹在 34~90ms；迟到时 net.sample 外推不冻结
    const delay = Math.max(34, Math.min(90, net.snapIntervalEma * 1.55));
    const snap = net.sample(performance.now() - delay) || latest;
    if (this.bg && this.quality > 0 && this.camCenter) { // 低画质背景静止，省全屏重绘位移
      // 视差偏移除以 zoom 补偿（scrollFactor=0 对象仍受 zoom 影响）
      this.bg.x = this.bgW / 2 - (this.camCenter.x - 1200) * 0.055 / this.zoom;
      this.bg.y = this.bgH / 2 - (this.camCenter.y - 450) * 0.04 / this.zoom;
    }
    // 本地预测：当帧输入当帧移动（与服务器同一套物理），校正偏移渐进衰减融合
    const meLatest = latest.players.find(x => x.id === net.playerId);
    if (meLatest?.alive && !this.pred) this.initPred(meLatest, latest);
    if (this.pred && meLatest?.alive) {
      this.stepPred(delta, this.liveInput());
      const decay = Math.exp(-Math.max(1, delta) / 180); // 慢衰减：校正融合不产生速度脉动
      this.predOffset.x *= decay; this.predOffset.y *= decay;
      if (Math.abs(this.predOffset.x) < 0.05) this.predOffset.x = 0;
      if (Math.abs(this.predOffset.y) < 0.05) this.predOffset.y = 0;
    }
    for (let p of snap.players) {
      const v = this.playerView(p);
      if (p.id === net.playerId && this.pred) {
        v.cont.x = this.pred.x + this.predOffset.x;
        v.cont.y = this.pred.y + this.predOffset.y;
        // 动画状态跟预测走（朝向/速度/空中），按下立刻有反应
        p = { ...p, vx: this.pred.vx, vy: this.pred.vy, facing: this.pred.facing, onGround: this.pred.onGround };
      } else { v.cont.x = p.x; v.cont.y = p.y; }
      const moving = Math.abs(p.vx) > 35;
      const attacking = time < v.attackUntil;
      if (!attacking) this.setState(v, !p.onGround ? 'jump' : (moving ? 'run' : 'idle'));
      if (v.state === 'run') v.spr.anims.timeScale = Phaser.Math.Clamp(Math.abs(p.vx) / 200, 0.55, 1.7);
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
      v.bar.width = 64 * Math.max(0, p.hp / p.maxHp);
      v.bar.fillColor = p.hp / p.maxHp > 0.35 ? 0x69f0ae : 0xff5252;
      v.mpBar.width = 64 * Math.max(0, p.mp / p.maxMp);
      v.cont.setAlpha(p.alive ? (p.connected ? 1 : 0.45) : 0.18);
      this.updateAuras(v, p, time);
      if (p.id === net.playerId) {
        // 相机中心平滑跟随 + 按 zoom 可见范围钳制（不露黑边）
        const cam = this.cameras.main;
        const viewW = cam.width / this.zoom, viewH = cam.height / this.zoom;
        // 前瞻：朝移动方向多看一点；软死区：小幅移动相机少动，消除跟随抖动感
        const lookX = Phaser.Math.Clamp((this.pred?.vx ?? p.vx) * 0.14, -72, 72);
        let tx = v.cont.x + 22 + lookX;
        let ty = Math.min(620, v.cont.y + 60);
        if (this.camCenter) {
          const dx = tx - this.camCenter.x, dy = ty - this.camCenter.y;
          if (Math.abs(dx) < 36) tx = this.camCenter.x + dx * 0.3;
          if (Math.abs(dy) < 28) ty = this.camCenter.y + dy * 0.3;
        }
        tx = Phaser.Math.Clamp(tx, viewW / 2, Math.max(viewW / 2, this.mapW - viewW / 2));
        ty = Phaser.Math.Clamp(ty, viewH / 2, Math.max(viewH / 2, this.mapH - viewH / 2));
        if (!this.camCenter) this.camCenter = { x: tx, y: ty };
        const cax = 1 - Math.exp(-Math.max(1, delta) / 65);  // 帧率无关，横轴跟手
        const cay = 1 - Math.exp(-Math.max(1, delta) / 105); // 纵轴更稳，跳跃不晃
        this.camCenter.x += (tx - this.camCenter.x) * cax;
        this.camCenter.y += (ty - this.camCenter.y) * cay;
        cam.centerOn(this.camCenter.x, this.camCenter.y);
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
      const trailGap = [90, 60, 44][this.quality];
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
    // HUD / 技能按钮低频更新（避免每帧 DOM 重排）；属性条靠 CSS transition 平滑
    if (time - this.hudAt > 100) {
      this.hudAt = time;
      this.updateHud(latest, time);
    }
    if (time - this.btnAt > 120) {
      this.btnAt = time;
      const me = latest.players.find(p => p.id === net.playerId);
      if (me) this.updateSkillButtons(me);
    }
  }
}
