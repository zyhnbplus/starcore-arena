// 《星核平台乱斗》合成音频：WebAudio 振荡器 + 噪声缓冲 + 包络，无外部音频文件。
//
// 用法（主代理接入示例）：
//   import { audio } from './audio.js';
//
//   // 1) 首次用户手势（点击/触摸/按键）里解锁，之前不会创建 AudioContext：
//   button.addEventListener('click', () => audio.unlock());
//
//   // 2) 背景音乐：解锁前调用也会记住意图，解锁后自动开始；传 null 停止。
//   audio.setBgm('lobby');            // 大厅：舒缓和弦琶音
//   audio.setBgm('battle');           // 战斗：节奏低音 + 鼓点
//   audio.stopBgm();                  // 等同 setBgm(null)
//
//   // 3) 音效：
//   audio.sfx('swing', { stage: 2 });            // 普攻挥砍，stage 1-3 音高递增
//   audio.sfx('hit'); audio.sfx('hitHeavy');
//   audio.sfx('jump'); audio.sfx('doubleJump'); audio.sfx('land'); audio.sfx('dodge');
//   audio.sfx('skill', { skillId: 'fireball' }); // 按 skillId 关键词分火/冰/电/治疗/增益/毒/重力等音色
//   audio.sfx('hurt'); audio.sfx('kill'); audio.sfx('fall');
//   audio.sfx('click'); audio.sfx('ready'); audio.sfx('countdown'); audio.sfx('start');
//   audio.sfx('victory'); audio.sfx('defeat'); audio.sfx('heartbeat'); audio.sfx('denied');
//   // 通用 opts：{ volume: 0..1.5 音量倍率, pan: -1..1 声像, pitch: 音高倍率,
//   //             stage: swing 段数, skillId/element: 技能标识, final: countdown 最后一声 }
//
//   // 4) 静音 / 音量（静音状态记在 localStorage 的 starcore-audio-muted）：
//   audio.setMuted(true); audio.toggleMute(); audio.muted; audio.setVolume(0.8);
//
// 说明：无 AudioContext / 被浏览器拦截 / 在 Node 中 import 时全部静默降级，不抛错。
// unlock() 之前调用 sfx() 会被丢弃（不提前创建上下文）；setBgm() 则记住意图待解锁后播放。

const STORAGE_KEY = 'starcore-audio-muted';

// 同名音效最小间隔（ms），防止高频触发叠加爆音；heartbeat/fall 设长一些，
// 这样游戏循环里每帧调用也不会叠成一团。
const THROTTLE_MS = {
  swing: 45, hit: 30, hitheavy: 60, jump: 60, doublejump: 60, land: 70,
  dodge: 70, skill: 50, hurt: 70, kill: 120, fall: 600, click: 25,
  ready: 200, countdown: 200, start: 300, victory: 500, defeat: 500,
  heartbeat: 700, denied: 120,
};
// 重要提示音不受全局限流影响（仍受同名限流，避免重复触发）：
// 流程提示、倒计时、低血量心跳、操作被拒都应穿透战斗音效被听见。
const IMPORTANT = new Set(['ready', 'countdown', 'start', 'victory', 'defeat', 'kill', 'heartbeat', 'denied']);
const MAX_SFX_PER_100MS = 8;   // 限制同时发声，避免弱机音频线程抢占
const MAX_VOICES = 18;

export const SFX_NAMES = Object.freeze([
  'swing', 'hit', 'hitHeavy', 'jump', 'doubleJump', 'land', 'dodge', 'skill',
  'hurt', 'kill', 'fall', 'click', 'ready', 'countdown', 'start',
  'victory', 'defeat', 'heartbeat', 'denied',
]);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mtof = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const nowMs = () =>
  (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

function readStoredMuted() {
  try {
    const v = globalThis.localStorage?.getItem(STORAGE_KEY);
    return v === '1' || v === 'true';
  } catch {
    return false; // 无 localStorage（Node / 隐私模式）时默认不静音
  }
}

function storeMuted(muted) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, muted ? '1' : '0');
  } catch {
    /* 静默降级：记不住也不影响本次会话 */
  }
}

// 'hitHeavy' / 'hit-heavy' / 'hit_heavy' / 'HIT HEAVY' 统一成 'hitheavy'
function normalizeName(name) {
  return String(name ?? '').toLowerCase().replace(/[\s_-]+/g, '');
}

const ALIASES = {
  heavyhit: 'hitheavy', crit: 'hitheavy',
  doublejump2: 'doublejump', airjump: 'doublejump',
  dash: 'dodge', roll: 'dodge',
  damage: 'hurt', injured: 'hurt',
  ko: 'kill', death: 'kill',
  falling: 'fall', drop: 'fall',
  ui: 'click', button: 'click', tap: 'click', select: 'click',
  count: 'countdown', beep: 'countdown',
  go: 'start', fight: 'start',
  win: 'victory', lose: 'defeat', lost: 'defeat',
  heart: 'heartbeat', lowhp: 'heartbeat',
  error: 'denied', invalid: 'denied', locked: 'denied',
};

class AudioEngine {
  constructor() {
    this._ctx = null;
    this._master = null;
    this._sfxGain = null;
    this._bgmGain = null;
    this._noiseBuffer = null;
    this._muted = readStoredMuted();
    this._volume = 0.9;
    this._bgmMode = null; // 期望播放的 BGM：'lobby' | 'battle' | null（解锁前也会记住）
    this._bgmTimer = null;
    this._bgmStep = 0;
    this._bgmNextTime = 0;
    this._lastSfxAt = new Map();
    this._recentSfxAt = [];
    this._voices = 0;
    this._lastResumeAt = 0;
  }

  get muted() { return this._muted; }
  get volume() { return this._volume; }
  get bgm() { return this._bgmMode; }
  get unlocked() { return !!this._ctx; }

  // 首次用户手势时调用：懒创建 AudioContext 并恢复。成功返回 true，
  // 环境不支持/被拦截返回 false 且不抛错。可重复调用（幂等，顺带尝试恢复被挂起的上下文）。
  unlock() {
    // 已解锁且在播：快速返回（战斗中每次 pointerdown 都会调用，避免重复调度开销）
    if (this._ctx && this._ctx.state === 'running' && (!this._bgmMode || this._muted || this._bgmTimer)) return true;
    try {
      if (!this._ctx) {
        const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
        if (!AC) return false;
        this._ctx = new AC();
        this._buildGraph();
      }
      this._tryResume(true);
      this._applyMasterGain();
      if (this._bgmMode && !this._muted) this._startBgmScheduler(false);
      return true;
    } catch {
      return false;
    }
  }

  setMuted(muted) {
    this._muted = !!muted;
    storeMuted(this._muted);
    this._applyMasterGain();
    if (this._muted) {
      this._stopBgmScheduler(); // 停调度省电；期望模式保留，取消静音后恢复
    } else if (this._ctx && this._bgmMode) {
      this._tryResume(false);
      this._startBgmScheduler(false);
    }
    return this._muted;
  }

  toggleMute() {
    return this.setMuted(!this._muted);
  }

  setVolume(volume) {
    const v = Number(volume);
    if (Number.isFinite(v)) this._volume = clamp(v, 0, 1);
    this._applyMasterGain();
    return this._volume;
  }

  // mode: 'lobby' | 'battle' | null。解锁前/静音时只记住意图，解锁/取消静音后开始。
  setBgm(mode) {
    const next = mode === 'lobby' || mode === 'battle' ? mode : null;
    if (next === this._bgmMode && (next === null || this._bgmTimer)) return this._bgmMode;
    const changed = next !== this._bgmMode;
    this._bgmMode = next;
    if (!next) {
      this._stopBgmScheduler();
    } else if (this._ctx && !this._muted) {
      this._tryResume(false);
      this._startBgmScheduler(changed);
    }
    return this._bgmMode;
  }

  stopBgm() {
    return this.setBgm(null);
  }

  // 播放音效。成功发出返回 true；未解锁/静音/被限流/未知名称返回 false，不抛错。
  sfx(name, opts = {}) {
    try {
      if (!this._ctx || this._muted) return false;
      const key0 = normalizeName(name);
      const key = ALIASES[key0] || key0;
      if (!(key in THROTTLE_MS)) return false;
      const o = opts && typeof opts === 'object' ? opts : {};

      // 限流：同名（含技能/段数细分）最小间隔 + 全局 100ms 窗口上限 + 并发声部上限
      const stage = clamp(Math.round(Number(o.stage) || 1), 1, 3);
      const throttleKey =
        key === 'skill' ? `skill:${String(o.skillId ?? o.element ?? '')}` :
        key === 'swing' ? `swing:${stage}` : key;
      const t = nowMs();
      if (t - (this._lastSfxAt.get(throttleKey) ?? -Infinity) < THROTTLE_MS[key]) return false;
      this._recentSfxAt = this._recentSfxAt.filter((x) => t - x < 100);
      if (!IMPORTANT.has(key) &&
          (this._recentSfxAt.length >= MAX_SFX_PER_100MS || this._voices >= MAX_VOICES)) {
        return false;
      }
      this._lastSfxAt.set(throttleKey, t);
      this._recentSfxAt.push(t);

      this._tryResume(false);
      const vol = clamp(Number(o.volume ?? o.gain ?? 1) || 0, 0, 1.5) *
        clamp(Number(o.intensity ?? 1) || 1, 0.3, 1.5);
      if (vol <= 0) return false;
      const pitch = clamp(Number(o.pitch ?? o.rate ?? 1) || 1, 0.5, 2);
      const pan = Number.isFinite(Number(o.pan)) ? clamp(Number(o.pan), -1, 1) : 0;
      const startAt = this._ctx.currentTime + 0.001;

      const tone = (p) => this._tone(this._sfxGain, {
        ...p,
        freq: p.freq * pitch,
        freqEnd: p.freqEnd ? p.freqEnd * pitch : undefined,
        gain: (p.gain ?? 0.1) * vol,
        pan,
        when: startAt + (p.delay || 0),
      });
      const noise = (p) => this._noise(this._sfxGain, {
        ...p,
        freq: p.freq ? p.freq * pitch : p.freq,
        freqEnd: p.freqEnd ? p.freqEnd * pitch : undefined,
        gain: (p.gain ?? 0.1) * vol,
        pan,
        when: startAt + (p.delay || 0),
      });

      this._playSfx(key, { tone, noise, stage, opts: o });
      return true;
    } catch {
      return false;
    }
  }

  // sfx 的别名，方便接入方按习惯调用
  play(name, opts) {
    return this.sfx(name, opts);
  }

  // 释放资源（一般不用；测试/页面卸载时可用）
  dispose() {
    this._stopBgmScheduler();
    try { this._ctx?.close?.()?.catch?.(() => {}); } catch { /* 忽略 */ }
    this._ctx = null;
    this._master = this._sfxGain = this._bgmGain = null;
    this._noiseBuffer = null;
    this._voices = 0;
  }

  // ---------- 内部：音频图 ----------

  _buildGraph() {
    const ctx = this._ctx;
    this._master = ctx.createGain();
    this._sfxGain = ctx.createGain();
    this._bgmGain = ctx.createGain();
    this._sfxGain.gain.value = 0.9;
    this._bgmGain.gain.value = 0.8;
    this._sfxGain.connect(this._master);
    this._bgmGain.connect(this._master);
    // 主增益后接压缩器做限幅，防多音效叠加爆音/刺耳
    let tail = this._master;
    if (typeof ctx.createDynamicsCompressor === 'function') {
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 24;
      comp.ratio.value = 8;
      comp.attack.value = 0.003;
      comp.release.value = 0.24;
      this._master.connect(comp);
      tail = comp;
    }
    tail.connect(ctx.destination);
    this._applyMasterGain(true);
  }

  _applyMasterGain(immediate = false) {
    if (!this._ctx || !this._master) return;
    try {
      const target = this._muted ? 0 : this._volume;
      const param = this._master.gain;
      const t = this._ctx.currentTime;
      param.cancelScheduledValues?.(t);
      if (immediate || typeof param.setTargetAtTime !== 'function') {
        param.setValueAtTime?.(target, t);
        param.value = target;
      } else {
        param.setTargetAtTime(target, t, 0.02); // 平滑过渡，避免咔哒声
      }
    } catch { /* 忽略 */ }
  }

  _tryResume(force) {
    if (!this._ctx || this._ctx.state === 'running') return;
    const t = nowMs();
    if (!force && t - this._lastResumeAt < 1000) return;
    this._lastResumeAt = t;
    try {
      this._ctx.resume?.()?.catch?.(() => {});
    } catch { /* 被拦截则静默，等下一次手势 unlock */ }
  }

  _getNoiseBuffer() {
    if (this._noiseBuffer) return this._noiseBuffer;
    const ctx = this._ctx;
    const len = Math.max(1, Math.floor(ctx.sampleRate || 44100)); // 1 秒白噪声，循环取用
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate || 44100);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      // 轻微低通的噪声，比纯白噪声柔和
      const white = Math.random() * 2 - 1;
      last = last * 0.35 + white * 0.65;
      data[i] = last * 1.4;
    }
    this._noiseBuffer = buffer;
    return buffer;
  }

  // 单个振荡器声部：频率滑音 + 增益包络（快起慢落），可选滤波/声像
  _tone(dest, p) {
    const ctx = this._ctx;
    if (!ctx || !dest || !(p.freq > 0)) return;
    const when = Math.max(p.when ?? ctx.currentTime, ctx.currentTime);
    const dur = Math.max(0.02, p.dur ?? 0.15);
    const osc = ctx.createOscillator();
    osc.type = p.type || 'sine';
    osc.frequency.setValueAtTime(p.freq, when);
    if (p.freqEnd && p.freqEnd > 0 && p.freqEnd !== p.freq) {
      osc.frequency.exponentialRampToValueAtTime(p.freqEnd, when + dur);
    }
    this._voiceChain(dest, osc, { ...p, when, dur });
    osc.start(when);
    osc.stop(when + dur + 0.05);
  }

  // 单个噪声声部：带通/低通/高通扫频做出挥砍、打击、鼓点等质感
  _noise(dest, p) {
    const ctx = this._ctx;
    if (!ctx || !dest) return;
    const when = Math.max(p.when ?? ctx.currentTime, ctx.currentTime);
    const dur = Math.max(0.02, p.dur ?? 0.15);
    const src = ctx.createBufferSource();
    src.buffer = this._getNoiseBuffer();
    src.loop = true;
    if (p.playbackRate) src.playbackRate.value = p.playbackRate;
    this._voiceChain(dest, src, {
      filterType: 'bandpass', q: 0.9, ...p, when, dur,
    });
    // 随机偏移起点，避免每次噪声听起来完全一样
    src.start(when, Math.random() * 0.5);
    src.stop(when + dur + 0.05);
  }

  // source -> [filter] -> gain(包络) -> [panner] -> dest，并登记声部数、结束时断开
  _voiceChain(dest, source, p) {
    const ctx = this._ctx;
    const nodes = [source];
    let head = source;
    if (p.filterType && typeof ctx.createBiquadFilter === 'function') {
      const filter = ctx.createBiquadFilter();
      filter.type = p.filterType;
      const f0 = clamp(p.freq ?? p.filterFreq ?? 1000, 30, 16000);
      filter.frequency.setValueAtTime(f0, p.when);
      const f1 = p.freqEnd ?? p.filterFreqEnd;
      if (f1 && f1 > 0 && f1 !== f0) {
        filter.frequency.exponentialRampToValueAtTime(clamp(f1, 30, 16000), p.when + p.dur);
      }
      filter.Q.value = p.q ?? 0.7;
      head.connect(filter);
      head = filter;
      nodes.push(filter);
    }
    const gainNode = ctx.createGain();
    const peak = clamp(p.gain ?? 0.1, 0.0001, 0.6);
    const attack = clamp(p.attack ?? 0.005, 0.001, Math.max(0.001, p.dur * 0.8));
    gainNode.gain.setValueAtTime(0.0001, p.when);
    gainNode.gain.linearRampToValueAtTime(peak, p.when + attack);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, p.when + p.dur);
    head.connect(gainNode);
    head = gainNode;
    nodes.push(gainNode);
    if (p.pan && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(p.pan, -1, 1);
      head.connect(panner);
      head = panner;
      nodes.push(panner);
    }
    head.connect(dest);
    this._voices += 1;
    source.onended = () => {
      this._voices = Math.max(0, this._voices - 1);
      for (const n of nodes) { try { n.disconnect(); } catch { /* 忽略 */ } }
    };
  }

  // ---------- 内部：音效配方 ----------

  _playSfx(key, { tone, noise, stage, opts }) {
    switch (key) {
      case 'swing': {
        // 段数越高，挥砍越尖、越长、越有力
        const base = [850, 1150, 1500][stage - 1];
        noise({ dur: 0.1 + stage * 0.02, gain: 0.1 + stage * 0.02, attack: 0.02,
          filterType: 'bandpass', freq: base * 1.7, freqEnd: base * 0.45, q: 1.4 });
        tone({ type: 'triangle', freq: base * 0.55, freqEnd: base * 0.28,
          dur: 0.09 + stage * 0.015, gain: 0.035, attack: 0.015 });
        if (stage === 3) {
          tone({ type: 'sine', freq: 1560, freqEnd: 2090, dur: 0.14, gain: 0.03, delay: 0.03 });
        }
        break;
      }
      case 'hit':
        noise({ dur: 0.07, gain: 0.14, filterType: 'lowpass', freq: 1800, freqEnd: 500 });
        tone({ type: 'triangle', freq: 190, freqEnd: 95, dur: 0.08, gain: 0.12 });
        break;
      case 'hitheavy':
        noise({ dur: 0.18, gain: 0.2, filterType: 'lowpass', freq: 2600, freqEnd: 300 });
        tone({ type: 'sine', freq: 130, freqEnd: 45, dur: 0.24, gain: 0.24 });
        tone({ type: 'square', freq: 320, freqEnd: 110, dur: 0.12, gain: 0.05,
          filterType: 'lowpass', filterFreq: 900 });
        break;
      case 'jump':
        tone({ type: 'sine', freq: 320, freqEnd: 660, dur: 0.16, gain: 0.09, attack: 0.01 });
        break;
      case 'doublejump':
        tone({ type: 'sine', freq: 540, freqEnd: 1020, dur: 0.15, gain: 0.09, attack: 0.01 });
        tone({ type: 'triangle', freq: 1080, freqEnd: 1560, dur: 0.12, gain: 0.04, delay: 0.03 });
        noise({ dur: 0.09, gain: 0.04, attack: 0.02, filterType: 'bandpass',
          freq: 1400, freqEnd: 2600, q: 1.2 });
        break;
      case 'land':
        noise({ dur: 0.09, gain: 0.1, filterType: 'lowpass', freq: 700, freqEnd: 220 });
        tone({ type: 'sine', freq: 115, freqEnd: 58, dur: 0.1, gain: 0.1 });
        break;
      case 'dodge':
        noise({ dur: 0.16, gain: 0.09, attack: 0.03, filterType: 'bandpass',
          freq: 550, freqEnd: 1900, q: 1.6 });
        break;
      case 'skill':
        this._playSkill({ tone, noise, opts });
        break;
      case 'hurt':
        tone({ type: 'sawtooth', freq: 270, freqEnd: 140, dur: 0.14, gain: 0.07,
          filterType: 'lowpass', filterFreq: 1100 });
        noise({ dur: 0.08, gain: 0.07, filterType: 'lowpass', freq: 1400, freqEnd: 500 });
        break;
      case 'kill':
        noise({ dur: 0.16, gain: 0.16, filterType: 'lowpass', freq: 2400, freqEnd: 350 });
        tone({ type: 'sine', freq: 140, freqEnd: 50, dur: 0.22, gain: 0.2 });
        tone({ type: 'triangle', freq: 740, dur: 0.12, gain: 0.07, delay: 0.05 });
        tone({ type: 'triangle', freq: 1108, dur: 0.2, gain: 0.07, delay: 0.13 });
        break;
      case 'fall':
        tone({ type: 'sine', freq: 720, freqEnd: 170, dur: 0.5, gain: 0.07, attack: 0.03 });
        noise({ dur: 0.45, gain: 0.035, attack: 0.05, filterType: 'bandpass',
          freq: 1600, freqEnd: 420, q: 2.2 });
        break;
      case 'click':
        tone({ type: 'triangle', freq: 880, freqEnd: 760, dur: 0.05, gain: 0.06 });
        break;
      case 'ready':
        tone({ type: 'triangle', freq: 660, dur: 0.12, gain: 0.09 });
        tone({ type: 'triangle', freq: 880, dur: 0.18, gain: 0.09, delay: 0.14 });
        break;
      case 'countdown': {
        const freq = opts.final || opts.count === 0 ? 880 : 523;
        tone({ type: 'square', freq, dur: 0.14, gain: 0.045,
          filterType: 'lowpass', filterFreq: 1600 });
        break;
      }
      case 'start':
        [523, 659, 784, 1046].forEach((f, i) =>
          tone({ type: 'triangle', freq: f, dur: 0.22, gain: 0.09, delay: i * 0.09 }));
        noise({ dur: 0.25, gain: 0.05, attack: 0.04, filterType: 'bandpass',
          freq: 700, freqEnd: 2400, q: 1.1, delay: 0.18 });
        break;
      case 'victory':
        [523, 659, 784, 1046, 784, 1046].forEach((f, i) => {
          const last = i === 5;
          tone({ type: 'triangle', freq: f, dur: last ? 0.55 : 0.2, gain: 0.1, delay: i * 0.14 });
          tone({ type: 'sine', freq: f / 2, dur: last ? 0.55 : 0.2, gain: 0.045, delay: i * 0.14 });
        });
        break;
      case 'defeat':
        [392, 330, 262, 196].forEach((f, i) =>
          tone({ type: 'triangle', freq: f, freqEnd: f * 0.97,
            dur: i === 3 ? 0.6 : 0.26, gain: 0.09, delay: i * 0.2 }));
        break;
      case 'heartbeat':
        // 咚-咚 两下低频心跳
        tone({ type: 'sine', freq: 62, freqEnd: 48, dur: 0.14, gain: 0.22, attack: 0.012 });
        tone({ type: 'sine', freq: 56, freqEnd: 44, dur: 0.16, gain: 0.17, attack: 0.012, delay: 0.19 });
        break;
      case 'denied':
        tone({ type: 'square', freq: 165, freqEnd: 145, dur: 0.11, gain: 0.05,
          filterType: 'lowpass', filterFreq: 700 });
        tone({ type: 'square', freq: 155, freqEnd: 130, dur: 0.14, gain: 0.05,
          filterType: 'lowpass', filterFreq: 700, delay: 0.13 });
        break;
      default:
        break;
    }
  }

  // 技能音色：按 skillId/element 关键词（含中文）映射元素，未知技能用通用魔法音
  _playSkill({ tone, noise, opts }) {
    const id = String(opts.skillId ?? opts.element ?? opts.type ?? '').toLowerCase();
    const has = (...words) => words.some((w) => id.includes(w));

    if (has('fire', 'flame', 'burn', 'explos', '火', '焰', '燃', '爆')) {
      noise({ dur: 0.32, gain: 0.16, attack: 0.02, filterType: 'lowpass', freq: 3200, freqEnd: 400 });
      tone({ type: 'sawtooth', freq: 220, freqEnd: 65, dur: 0.3, gain: 0.08,
        filterType: 'lowpass', filterFreq: 900 });
    } else if (has('ice', 'frost', 'freeze', 'cold', 'snow', '冰', '霜', '冻', '雪')) {
      [1568, 2093, 2637].forEach((f, i) =>
        tone({ type: 'sine', freq: f, freqEnd: f * 0.92, dur: 0.28, gain: 0.055, delay: i * 0.06 }));
      noise({ dur: 0.22, gain: 0.05, attack: 0.02, filterType: 'highpass', freq: 5200 });
    } else if (has('electric', 'lightning', 'thunder', 'shock', 'volt', '电', '雷', '闪')) {
      tone({ type: 'sawtooth', freq: 1800, freqEnd: 240, dur: 0.16, gain: 0.06,
        filterType: 'highpass', filterFreq: 700 });
      noise({ dur: 0.14, gain: 0.1, filterType: 'highpass', freq: 2600 });
      tone({ type: 'square', freq: 1240, freqEnd: 310, dur: 0.1, gain: 0.035, delay: 0.05,
        filterType: 'highpass', filterFreq: 900 });
    } else if (has('heal', 'cure', 'restore', 'regen', '治疗', '回复', '治愈', '疗')) {
      [523, 659, 784].forEach((f, i) =>
        tone({ type: 'sine', freq: f, dur: 0.34, gain: 0.07, attack: 0.03, delay: i * 0.09 }));
    } else if (has('buff', 'shield', 'boost', 'power', 'armor', '增益', '护盾', '强化', '加速')) {
      tone({ type: 'triangle', freq: 392, freqEnd: 784, dur: 0.28, gain: 0.08, attack: 0.02 });
      tone({ type: 'sine', freq: 1175, dur: 0.24, gain: 0.045, delay: 0.16 });
    } else if (has('poison', 'toxic', 'venom', '毒')) {
      tone({ type: 'sine', freq: 620, freqEnd: 880, dur: 0.16, gain: 0.06, attack: 0.02 });
      tone({ type: 'sine', freq: 830, freqEnd: 520, dur: 0.22, gain: 0.055, delay: 0.13 });
      noise({ dur: 0.26, gain: 0.04, attack: 0.04, filterType: 'bandpass',
        freq: 900, freqEnd: 500, q: 2.5 });
    } else if (has('gravity', 'void', 'blackhole', '重力', '引力', '黑洞')) {
      tone({ type: 'sine', freq: 320, freqEnd: 42, dur: 0.5, gain: 0.18, attack: 0.03 });
      tone({ type: 'triangle', freq: 640, freqEnd: 90, dur: 0.45, gain: 0.05, attack: 0.03 });
      noise({ dur: 0.45, gain: 0.05, attack: 0.06, filterType: 'bandpass',
        freq: 1800, freqEnd: 180, q: 1.8 });
    } else if (has('water', 'wave', '水', '浪')) {
      noise({ dur: 0.34, gain: 0.1, attack: 0.05, filterType: 'bandpass',
        freq: 500, freqEnd: 1600, q: 1.1 });
      tone({ type: 'sine', freq: 440, freqEnd: 660, dur: 0.26, gain: 0.045, attack: 0.03 });
    } else if (has('wind', 'air', 'tornado', '风', '旋')) {
      noise({ dur: 0.36, gain: 0.11, attack: 0.07, filterType: 'bandpass',
        freq: 650, freqEnd: 2200, q: 1.5 });
    } else if (has('earth', 'rock', 'stone', '土', '岩', '石')) {
      noise({ dur: 0.24, gain: 0.16, filterType: 'lowpass', freq: 1100, freqEnd: 220 });
      tone({ type: 'sine', freq: 95, freqEnd: 48, dur: 0.3, gain: 0.18 });
    } else if (has('dark', 'shadow', '暗', '影')) {
      tone({ type: 'triangle', freq: 466, freqEnd: 233, dur: 0.36, gain: 0.08, attack: 0.02 });
      tone({ type: 'sine', freq: 58, freqEnd: 46, dur: 0.38, gain: 0.1, attack: 0.02 });
    } else if (has('light', 'holy', 'beam', '光', '圣')) {
      [880, 1175, 1568].forEach((f, i) =>
        tone({ type: 'triangle', freq: f, dur: 0.3, gain: 0.055, attack: 0.015, delay: i * 0.05 }));
      noise({ dur: 0.2, gain: 0.04, attack: 0.02, filterType: 'highpass', freq: 6000 });
    } else {
      // 通用魔法：上行琶音 + 扫频噪声
      [660, 880, 1108].forEach((f, i) =>
        tone({ type: 'triangle', freq: f, dur: 0.2, gain: 0.065, delay: i * 0.06 }));
      noise({ dur: 0.24, gain: 0.055, attack: 0.03, filterType: 'bandpass',
        freq: 900, freqEnd: 2800, q: 1.3 });
    }
  }

  // ---------- 内部：BGM 步进音序器（lookahead 调度） ----------

  _startBgmScheduler(resetStep) {
    if (!this._ctx || !this._bgmMode || this._muted) return;
    if (this._bgmTimer && !resetStep) return;
    this._stopBgmScheduler();
    if (resetStep) this._bgmStep = 0;
    this._bgmNextTime = this._ctx.currentTime + 0.06;
    const tick = () => this._scheduleBgmAhead();
    tick();
    this._bgmTimer = setInterval(tick, 90); // lookahead 调度：90ms 醒一次排 280ms 的音，主线程更省
    this._bgmTimer?.unref?.(); // Node 测试环境里不拖住进程退出
  }

  _stopBgmScheduler() {
    if (this._bgmTimer) {
      clearInterval(this._bgmTimer);
      this._bgmTimer = null;
    }
  }

  _scheduleBgmAhead() {
    if (!this._ctx || !this._bgmMode || this._muted) return;
    try {
      const stepDur = this._bgmMode === 'lobby' ? 0.4 : 0.2;
      // 切后台回来等导致时间大幅落后时直接对齐到现在，避免补播一串音
      if (this._bgmNextTime < this._ctx.currentTime - 0.25) {
        this._bgmNextTime = this._ctx.currentTime + 0.06;
      }
      let guard = 0;
      while (this._bgmNextTime < this._ctx.currentTime + 0.28 && guard++ < 64) {
        if (this._bgmMode === 'lobby') this._lobbyStep(this._bgmStep, this._bgmNextTime);
        else this._battleStep(this._bgmStep, this._bgmNextTime);
        this._bgmStep = (this._bgmStep + 1) % 32; // 4 小节循环
        this._bgmNextTime += stepDur;
      }
    } catch { /* 单步失败不中断调度 */ }
  }

  _bgmTone(when, p) {
    this._tone(this._bgmGain, { ...p, when });
  }

  _bgmNoise(when, p) {
    this._noise(this._bgmGain, { ...p, when });
  }

  // 大厅：Am7 - Fmaj7 - Cmaj7 - G7 和弦垫 + 舒缓琶音
  _lobbyStep(step, when) {
    const chords = [
      { root: 45, notes: [57, 60, 64, 67] },
      { root: 41, notes: [53, 57, 60, 64] },
      { root: 48, notes: [55, 60, 64, 67] },
      { root: 43, notes: [55, 59, 62, 65] },
    ];
    const chord = chords[Math.floor(step / 8) % 4];
    const inChord = step % 8;
    if (inChord === 0) {
      this._bgmTone(when, { type: 'sine', freq: mtof(chord.root), dur: 3.4, gain: 0.05, attack: 0.4 });
      this._bgmTone(when, { type: 'sine', freq: mtof(chord.root + 7), dur: 3.4, gain: 0.028, attack: 0.5 });
      this._bgmTone(when, { type: 'triangle', freq: mtof(chord.notes[1]), dur: 3.2, gain: 0.016, attack: 0.6 });
    }
    const pattern = [0, 1, 2, 3, 2, 1, 2, 3];
    const note = chord.notes[pattern[inChord]] + (inChord === 7 ? 12 : 0);
    this._bgmTone(when, { type: 'triangle', freq: mtof(note), dur: 1.15, gain: 0.038, attack: 0.012 });
    if (inChord % 2 === 0) {
      this._bgmTone(when, { type: 'sine', freq: mtof(note + 12), dur: 0.9, gain: 0.012, attack: 0.02 });
    }
  }

  // 战斗：A 小调节奏低音 + 正弦踢鼓 + 噪声军鼓/踩镲 + 稀疏主音点缀
  _battleStep(step, when) {
    const bar = Math.floor(step / 8) % 4;
    const inBar = step % 8;
    const roots = [45, 45, 41, 43]; // A A F G
    const root = roots[bar];

    if (inBar % 4 === 0) { // 踢鼓
      this._bgmTone(when, { type: 'sine', freq: 150, freqEnd: 46, dur: 0.16, gain: 0.2, attack: 0.003 });
    }
    if (inBar === 4) { // 军鼓
      this._bgmNoise(when, { dur: 0.11, gain: 0.07, filterType: 'bandpass', freq: 1900, q: 0.8 });
      this._bgmTone(when, { type: 'triangle', freq: 190, freqEnd: 130, dur: 0.07, gain: 0.045 });
    }
    if (inBar % 2 === 1 && bar % 2 === 0) { // 踩镲（隔小节，减少声部）
      this._bgmNoise(when, { dur: inBar === 7 ? 0.14 : 0.045, gain: 0.022,
        filterType: 'highpass', freq: 7200 });
    }
    // 低音线：-1 为休止
    const bassPattern = [0, -1, 0, -1, 12, -1, 0, 3];
    const offset = bassPattern[inBar];
    if (offset >= 0) {
      this._bgmTone(when, { type: 'sawtooth', freq: mtof(root + offset), dur: 0.17,
        gain: 0.065, attack: 0.006, filterType: 'lowpass', filterFreq: 720, q: 1.1 });
      if (inBar % 4 === 0) this._bgmTone(when, { type: 'sine', freq: mtof(root + offset - 12), dur: 0.17, gain: 0.04 });
    }
    // 主音点缀（小调五声音阶，稀疏不抢戏）
    const lead = { 0: 69, 3: 72, 6: 76, 11: 74, 14: 72, 16: 69, 19: 67, 22: 72, 27: 76, 30: 79 };
    if (lead[step] !== undefined) {
      this._bgmTone(when, { type: 'triangle', freq: mtof(lead[step]), dur: 0.24,
        gain: 0.032, attack: 0.008, filterType: 'lowpass', filterFreq: 2600 });
    }
  }
}

export const audio = new AudioEngine();
export { AudioEngine };
export default audio;
