// Socket.IO 客户端封装（全局 io 由 /socket.io/socket.io.js 提供）
import { CONFIG } from '/shared/data/config.js';

// Hermite 样条：用两端位置+速度插值，速度连续，远程角色不再一格一格顿挫
function hermite(p0, v0, p1, v1, dt, f) {
  const f2 = f * f, f3 = f2 * f;
  return (2 * f3 - 3 * f2 + 1) * p0 + (f3 - 2 * f2 + f) * dt * v0
    + (-2 * f3 + 3 * f2) * p1 + (f3 - f2) * dt * v1;
}

export const net = {
  socket: null, playerId: null, lobby: null, map: null, snapshot: null,
  listeners: {},
  snapBuffer: [],        // [{t, snap}] 供渲染插值
  snapIntervalEma: 22,   // 快照到达间隔 EMA（ms），自适应插值延迟（45Hz≈22ms）
  lastSnapAt: 0,
  connect() {
    if (this.socket) return this.socket;
    this.socket = window.io();
    this.socket.on('connect', () => { this.playerId = this.socket.id; this.emit('connect'); });
    this.socket.on('lobby', (s) => { this.lobby = s; this.emit('lobby', s); });
    this.socket.on('matchStart', (d) => {
      this.map = d.map; this.snapshot = d.snapshot;
      this.snapBuffer = [{ t: performance.now(), snap: d.snapshot }];
      this.lastSnapAt = performance.now();
      this.snapIntervalEma = 1000 / CONFIG.tickRate;
      this.emit('matchStart', d);
    });
    this.socket.on('snapshot', (s) => {
      const now = performance.now();
      if (this.lastSnapAt) {
        const gap = now - this.lastSnapAt;
        if (gap > 5 && gap < 500) this.snapIntervalEma = this.snapIntervalEma * 0.85 + gap * 0.15;
      }
      this.lastSnapAt = now;
      this.snapshot = s;
      this.snapBuffer.push({ t: now, snap: s });
      while (this.snapBuffer.length > 16) this.snapBuffer.shift();
      this.emit('snapshot', s);
    });
    this.socket.on('events', (e) => this.emit('events', e));
    this.socket.on('matchEnd', (r) => this.emit('matchEnd', r));
    return this.socket;
  },
  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); return () => this.off(ev, fn); },
  off(ev, fn) { this.listeners[ev] = (this.listeners[ev] || []).filter(f => f !== fn); },
  emit(ev, data) { (this.listeners[ev] || []).slice().forEach(fn => fn(data)); },
  call(ev, payload) { return new Promise(res => this.socket.emit(ev, payload ?? {}, res)); },
  send(ev, payload) { this.socket.emit(ev, payload); },
  // 插值采样（远程玩家/投射物）：Hermite 速度连续插值；
  // 快照迟到时按速度+重力短时外推（≤90ms），丢包/抖动不冻结顿挫。
  sample(renderTime) {
    const buf = this.snapBuffer;
    if (!buf.length) return null;
    if (buf.length === 1 || renderTime <= buf[0].t) return buf[0].snap;
    const last = buf[buf.length - 1];
    if (renderTime >= last.t) {
      const dt = Math.min(0.09, (renderTime - last.t) / 1000);
      if (dt <= 0.001) return last.snap;
      const players = last.snap.players.map(p => {
        if (!p.alive) return p;
        const x = p.x + p.vx * dt;
        const y = p.onGround ? p.y : p.y + p.vy * dt + 0.5 * CONFIG.gravity * dt * dt;
        return { ...p, x, y };
      });
      const projectiles = last.snap.projectiles.map(pr => ({ ...pr }));
      return { players, projectiles };
    }
    let i = buf.length - 1;
    while (i > 0 && buf[i - 1].t > renderTime) i--;
    const a = buf[i - 1], b = buf[i];
    const dt = Math.max(0.001, (b.t - a.t) / 1000);
    const f = Math.max(0, Math.min(1, (renderTime - a.t) / (b.t - a.t)));
    const lerp = (u, v) => u + (v - u) * f;
    const players = a.snap.players.map(pa => {
      const pb = b.snap.players.find(p => p.id === pa.id);
      if (!pb) return pa;
      // 瞬移类技能位移过大时不插值，避免滑行穿墙
      if (Math.abs(pb.x - pa.x) > 180 || Math.abs(pb.y - pa.y) > 220) return pb;
      return {
        ...pb,
        x: hermite(pa.x, pa.vx || 0, pb.x, pb.vx || 0, dt, f),
        y: pa.onGround && pb.onGround ? pb.y : hermite(pa.y, pa.vy || 0, pb.y, pb.vy || 0, dt, f),
      };
    });
    const projectiles = a.snap.projectiles.map(pa => {
      const pb = b.snap.projectiles.find(p => p.id === pa.id);
      return pb ? { ...pb, x: lerp(pa.x, pb.x), y: lerp(pa.y, pb.y) } : pa;
    });
    return { players, projectiles };
  },
};
