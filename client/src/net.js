// Socket.IO 客户端封装（全局 io 由 /socket.io/socket.io.js 提供）
export const net = {
  socket: null, playerId: null, lobby: null, map: null, snapshot: null,
  listeners: {},
  snapBuffer: [],        // [{t, snap}] 供渲染插值
  snapIntervalEma: 33,   // 快照到达间隔 EMA（ms），自适应插值延迟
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
      while (this.snapBuffer.length > 12) this.snapBuffer.shift();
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
  // 插值采样：返回 renderTime 时刻在两个快照之间线性插值后的玩家/投射物位置
  sample(renderTime) {
    const buf = this.snapBuffer;
    if (!buf.length) return null;
    if (buf.length === 1 || renderTime <= buf[0].t) return buf[0].snap;
    const last = buf[buf.length - 1];
    if (renderTime >= last.t) return last.snap;
    let i = buf.length - 1;
    while (i > 0 && buf[i - 1].t > renderTime) i--;
    const a = buf[i - 1], b = buf[i];
    const f = (renderTime - a.t) / Math.max(1, b.t - a.t);
    const lerp = (u, v) => u + (v - u) * f;
    const bPlayers = new Map(b.snap.players.map(p => [p.id, p]));
    const players = a.snap.players.map(pa => {
      const pb = bPlayers.get(pa.id);
      if (!pb) return pa;
      // 瞬移类技能位移过大时不插值，避免滑行穿墙
      if (Math.abs(pb.x - pa.x) > 180 || Math.abs(pb.y - pa.y) > 220) return pb;
      return { ...pb, x: lerp(pa.x, pb.x), y: lerp(pa.y, pb.y) };
    });
    const bProj = new Map(b.snap.projectiles.map(p => [p.id, p]));
    const projectiles = a.snap.projectiles.map(pa => {
      const pb = bProj.get(pa.id);
      return pb ? { ...pb, x: lerp(pa.x, pb.x), y: lerp(pa.y, pb.y) } : pa;
    });
    return { ...b.snap, players, projectiles };
  },
};
