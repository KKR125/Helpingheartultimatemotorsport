const http = require('node:http');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 10000);
const MAX_PLAYERS = 6;
const MAX_MESSAGE_BYTES = 8192;
const rooms = new Map();

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ ok: true, service: 'HelpingHeart Ultimate Motorsport Multiplayer', rooms: rooms.size }));
    return;
  }
  res.writeHead(404);
  res.end('Not found');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
server.on('upgrade', (req, socket, head) => {
  if (req.url !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

function code6() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from(crypto.randomBytes(6), b => alphabet[b % alphabet.length]).join('');
  } while (rooms.has(code));
  return code;
}
function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(room, data, except) {
  for (const player of room.players.values()) if (player.ws !== except) send(player.ws, data);
}
function publicPlayer(p) {
  return { id: p.id, name: p.name, slot: p.slot };
}
function cleanRoom(room) {
  if (room.players.size) return;
  clearTimeout(room.cleanup);
  rooms.delete(room.code);
}
function removePlayer(ws) {
  const p = ws.player;
  if (!p) return;
  ws.player = null;
  const room = rooms.get(p.code);
  if (!room) return;
  room.players.delete(p.id);
  broadcast(room, { type: 'playerLeft', id: p.id, name: p.name });
  if (room.hostId === p.id && room.players.size) {
    const next = room.players.values().next().value;
    room.hostId = next.id;
    next.host = true;
    next.slot = 0;
    send(next.ws, { type: 'hostChanged', host: true, slot: next.slot });
    broadcast(room, { type: 'hostChanged', id: next.id, host: true, slot: next.slot }, next.ws);
  }
  cleanRoom(room);
}
function fail(ws, message) { send(ws, { type: 'error', message }); }

wss.on('connection', ws => {
  ws.isAlive = true;
  ws.lastStateAt = 0;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return fail(ws, 'Invalid message.'); }
    if (!msg || typeof msg.type !== 'string') return fail(ws, 'Invalid message type.');

    if (msg.type === 'createRoom') {
      if (ws.player) return fail(ws, 'You are already in a room.');
      const code = code6();
      const id = crypto.randomUUID();
      const player = {
        id, code, name: String(msg.name || 'Player').replace(/[<>]/g, '').trim().slice(0, 16) || 'Player',
        ws, host: true, slot: 0, state: null
      };
      const room = {
        code, hostId: id, players: new Map([[id, player]]),
        config: {
          track: Number.isInteger(msg.track) ? Math.max(0, Math.min(4, msg.track)) : 0,
          laps: Number.isInteger(msg.laps) ? Math.max(1, Math.min(10, msg.laps)) : 5
        },
        started: false, cleanup: null
      };
      rooms.set(code, room);
      ws.player = player;
      send(ws, { type: 'roomCreated', code, playerId: id, host: true, slot: player.slot, players: [publicPlayer(player)], config: room.config });
      return;
    }

    if (msg.type === 'joinRoom') {
      if (ws.player) return fail(ws, 'You are already in a room.');
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      const room = rooms.get(code);
      if (!room) return fail(ws, 'Room not found. Check the code and try again.');
      if (room.started) return fail(ws, 'This race has already started. Ask the host to create a new room.');
      if (room.players.size >= MAX_PLAYERS) return fail(ws, 'This room is full (maximum 6 players).');
      const id = crypto.randomUUID();
      const usedSlots = new Set([...room.players.values()].map(p => p.slot));
      const slot = Array.from({ length: MAX_PLAYERS }, (_, i) => i).find(i => !usedSlots.has(i));
      const player = {
        id, code, name: String(msg.name || 'Player').replace(/[<>]/g, '').trim().slice(0, 16) || 'Player',
        ws, host: false, slot, state: null
      };
      clearTimeout(room.cleanup);
      room.players.set(id, player);
      ws.player = player;
      send(ws, {
        type: 'roomJoined', code, playerId: id, host: false, slot: player.slot,
        players: [...room.players.values()].map(publicPlayer), config: room.config
      });
      broadcast(room, { type: 'playerJoined', player: publicPlayer(player), count: room.players.size }, ws);
      return;
    }

    const player = ws.player;
    if (!player) return fail(ws, 'Create or join a room first.');
    const room = rooms.get(player.code);
    if (!room) { removePlayer(ws); return fail(ws, 'Room expired. Create a new room.'); }

    if (msg.type === 'leaveRoom') {
      removePlayer(ws);
      send(ws, { type: 'leftRoom' });
      return;
    }

    if (msg.type === 'config') {
      if (room.hostId !== player.id) return fail(ws, 'Only the host can change race settings.');
      room.config = {
        track: Number.isInteger(msg.track) ? Math.max(0, Math.min(4, msg.track)) : room.config.track,
        laps: Number.isInteger(msg.laps) ? Math.max(1, Math.min(10, msg.laps)) : room.config.laps
      };
      broadcast(room, { type: 'config', config: room.config });
      return;
    }

    if (msg.type === 'startRace') {
      if (room.hostId !== player.id) return fail(ws, 'Only the host can start the race.');
      if (room.players.size < 2) return fail(ws, 'Waiting for at least one other real player to join.');
      if (room.started && msg.restart !== true) return;
      room.config = {
        track: Number.isInteger(msg.track) ? Math.max(0, Math.min(4, msg.track)) : room.config.track,
        laps: Number.isInteger(msg.laps) ? Math.max(1, Math.min(10, msg.laps)) : room.config.laps
      };
      room.started = true;
      broadcast(room, { type: 'startRace', config: room.config });
      return;
    }

    if (msg.type === 'state') {
      const now = Date.now();
      if (now - ws.lastStateAt < 35) return;
      ws.lastStateAt = now;
      const s = msg.state || {};
      const fields = ['x', 'z', 'h', 'u', 'w', 'idx', 'prog', 'lap'];
      if (!fields.every(k => Number.isFinite(s[k]))) return;
      player.state = {
        x: Math.max(-2000, Math.min(2000, s.x)),
        z: Math.max(-2000, Math.min(2000, s.z)),
        h: s.h, u: Math.max(-150, Math.min(150, s.u)), w: s.w,
        idx: Math.max(0, Math.min(599, Math.round(s.idx))),
        prog: s.prog, lap: Math.max(1, Math.min(10, Math.round(s.lap))),
        car: Math.max(0, Math.min(6, Math.round(Number(s.car) || 0)))
      };
      broadcast(room, { type: 'playerState', id: player.id, name: player.name, state: player.state }, ws);
    }
  });

  ws.on('close', () => removePlayer(ws));
  ws.on('error', () => removePlayer(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
heartbeat.unref?.();

server.listen(PORT, '0.0.0.0', () => {
  console.log('Multiplayer server listening on ' + PORT);
});
