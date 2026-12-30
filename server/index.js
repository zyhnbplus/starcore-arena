// Express 静态托管 client + shared，Socket.IO 房间联机。
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { Room, rooms } from './game/room.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = express();
app.use(express.static(path.join(root, 'client')));
app.use('/shared', express.static(path.join(root, 'shared')));
app.get('/healthz', (req, res) => res.json({ ok: true, rooms: rooms.size }));

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

io.on('connection', (socket) => {
  const roomOf = () => rooms.get(socket.data.roomCode);
  socket.on('createRoom', ({ name } = {}, ack) => {
    const room = new Room(io, socket, name);
    ack?.({ ok: true, code: room.code, playerId: socket.id });
    room.broadcastLobby();
  });
  socket.on('joinRoom', ({ code, name } = {}, ack) => {
    const room = rooms.get(String(code || '').trim());
    if (!room) return ack?.({ ok: false, error: '房间不存在' });
    if (room.phase === 'battle') return ack?.({ ok: false, error: '对局已开始' });
    if (room.players.size >= 4) return ack?.({ ok: false, error: '房间已满（最多4人）' });
    room.addPlayer(socket, name);
    ack?.({ ok: true, code: room.code, playerId: socket.id });
    room.broadcastLobby();
  });
  socket.on('setLoadout', ({ loadout, skills } = {}) => roomOf()?.setLoadout(socket.id, loadout, skills));
  socket.on('setWinMode', ({ winMode } = {}) => {
    const room = roomOf();
    if (room && socket.id === room.hostId && ['default', 'timeHp', 'kills', 'fall'].includes(winMode)) {
      room.winMode = winMode; room.broadcastLobby();
    }
  });
  socket.on('ready', ({ ready } = {}) => roomOf()?.setReady(socket.id, ready));
  socket.on('addBot', ({ difficulty } = {}, ack) => { const r = roomOf()?.addBot(socket.id, difficulty) || { ok: false, error: '不在房间' }; ack?.(r); });
  socket.on('removeBot', ({ botId } = {}, ack) => { const r = roomOf()?.removeBot(socket.id, botId) || { ok: false, error: '不在房间' }; ack?.(r); });
  socket.on('setBotDifficulty', ({ botId, difficulty } = {}, ack) => { const r = roomOf()?.setBotDifficulty(socket.id, botId, difficulty) || { ok: false, error: '不在房间' }; ack?.(r); });
  socket.on('start', (_payload, ack) => { const r = roomOf()?.start(socket.id) || { ok: false, error: '不在房间' }; ack?.(r); });
  socket.on('restart', (_payload, ack) => { const r = roomOf()?.restart(socket.id) || { ok: false, error: '不在房间' }; ack?.(r); });
  socket.on('input', (input) => roomOf()?.handleInput(socket.id, input));
  socket.on('skill', ({ slot } = {}, ack) => { const r = roomOf()?.handleSkill(socket.id, slot) || { ok: false }; ack?.(r); });
  socket.on('basicAttack', (_payload, ack) => { const r = roomOf()?.handleBasic(socket.id) || { ok: false }; ack?.(r); });
  socket.on('disconnect', () => roomOf()?.disconnect(socket.id));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log(`《星核平台乱斗》已启动：http://localhost:${PORT}`));
