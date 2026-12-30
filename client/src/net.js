// Socket.IO 客户端封装（全局 io 由 /socket.io/socket.io.js 提供）
export const net = {
  socket: null, playerId: null, lobby: null, map: null, snapshot: null,
  listeners: {},
  connect() {
    if (this.socket) return this.socket;
    this.socket = window.io();
    this.socket.on('connect', () => { this.playerId = this.socket.id; this.emit('connect'); });
    this.socket.on('lobby', (s) => { this.lobby = s; this.emit('lobby', s); });
    this.socket.on('matchStart', (d) => { this.map = d.map; this.snapshot = d.snapshot; this.emit('matchStart', d); });
    this.socket.on('snapshot', (s) => { this.snapshot = s; this.emit('snapshot', s); });
    this.socket.on('events', (e) => this.emit('events', e));
    this.socket.on('matchEnd', (r) => this.emit('matchEnd', r));
    return this.socket;
  },
  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); },
  emit(ev, data) { (this.listeners[ev] || []).forEach(fn => fn(data)); },
  call(ev, payload) { return new Promise(res => this.socket.emit(ev, payload ?? {}, res)); },
  send(ev, payload) { this.socket.emit(ev, payload); },
};
