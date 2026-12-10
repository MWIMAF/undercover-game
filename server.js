const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const WORD_PAIRS = require('./words');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));

/** code -> room */
const rooms = new Map();

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const makeCode = () => {
  let c;
  do c = Math.random().toString(36).slice(2, 6).toUpperCase(); while (rooms.has(c));
  return c;
};
const alive = (room) => room.players.filter((p) => p.alive);
const clean = (s, n) => String(s || '').trim().slice(0, n);

function newRoom(hostId) {
  const room = {
    code: makeCode(), hostId, players: [], phase: 'lobby', round: 0,
    settings: { undercovers: 1, mrWhite: false },
    order: [], turnIdx: 0, clues: [], votes: {}, log: [],
    words: null, winner: null, guesserId: null,
  };
  rooms.set(room.code, room);
  return room;
}

// ---------- game flow ----------
function startGame(room) {
  const n = room.players.length;
  const { undercovers, mrWhite } = room.settings;
  const bad = undercovers + (mrWhite ? 1 : 0);
  if (n < 3) return 'Need at least 3 players.';
  if (bad >= n - bad) return 'Too many undercovers for this many players.';

  let [civ, und] = WORD_PAIRS[Math.floor(Math.random() * WORD_PAIRS.length)];
  if (Math.random() < 0.5) [civ, und] = [und, civ];
  room.words = { civilian: civ, undercover: und };

  const roles = [
    ...Array(undercovers).fill('undercover'),
    ...(mrWhite ? ['mrwhite'] : []),
    ...Array(n - bad).fill('civilian'),
  ];
  shuffle(roles);
  room.players.forEach((p, i) => {
    p.alive = true;
    p.role = roles[i];
    p.word = p.role === 'civilian' ? civ : p.role === 'undercover' ? und : null;
  });
  room.round = 0;
  room.clues = [];
  room.log = ['Game started! Give a one-word clue about your word — without saying it.'];
  room.winner = null;
  room.guesserId = null;
  nextRound(room);
  return null;
}

function nextRound(room) {
  room.round++;
  room.phase = 'clues';
  room.votes = {};
  room.order = shuffle(alive(room).map((p) => p.id));
  // Mr. White never speaks first
  const first = room.players.find((p) => p.id === room.order[0]);
  if (first.role === 'mrwhite' && room.order.length > 1) room.order.push(room.order.shift());
  room.turnIdx = 0;
  skipDisconnected(room);
}

function currentSpeaker(room) {
  return room.phase === 'clues' ? room.order[room.turnIdx] : null;
}

function skipDisconnected(room) {
  while (room.phase === 'clues') {
    const id = room.order[room.turnIdx];
    if (id === undefined) { room.phase = 'vote'; room.votes = {}; return; }
    const p = room.players.find((x) => x.id === id);
    if (p && p.alive && p.connected) return;
    room.turnIdx++;
  }
}

function voters(room) {
  return alive(room).filter((p) => p.connected);
}

function tallyIfReady(room) {
  if (room.phase !== 'vote') return;
  const vs = voters(room);
  if (!vs.length || !Object.keys(room.votes).length) return;
  if (!vs.every((p) => room.votes[p.id])) return;

  const count = {};
  Object.values(room.votes).forEach((t) => (count[t] = (count[t] || 0) + 1));
  const max = Math.max(...Object.values(count));
  const top = Object.keys(count).filter((id) => count[id] === max);
  if (top.length > 1) {
    room.log.push(`Round ${room.round}: tie vote — nobody is eliminated.`);
    return nextRound(room);
  }
  const out = room.players.find((p) => p.id === top[0]);
  out.alive = false;
  room.log.push(`Round ${room.round}: ${out.name} was eliminated — they were ${roleName(out.role)}.`);
  if (out.role === 'mrwhite') {
    room.phase = 'guess';
    room.guesserId = out.id;
    return;
  }
  afterElimination(room);
}

function afterElimination(room) {
  const a = alive(room);
  const civ = a.filter((p) => p.role === 'civilian').length;
  const bad = a.length - civ;
  if (bad === 0) return endGame(room, 'Civilians');
  if (civ <= 1) return endGame(room, 'Undercover side'); // impostors survived to the end
  nextRound(room);
}

function endGame(room, winner) {
  room.phase = 'over';
  room.winner = winner;
  room.log.push(`${winner} win! Civilian word: "${room.words.civilian}", undercover word: "${room.words.undercover}".`);
}

const roleName = (r) => ({ civilian: 'a Civilian', undercover: 'an Undercover', mrwhite: 'Mr. White' }[r]);

// ---------- per-player view (hides secrets) ----------
function view(room, pid) {
  const me = room.players.find((p) => p.id === pid);
  const over = room.phase === 'over';
  return {
    code: room.code, phase: room.phase, round: room.round, hostId: room.hostId, you: pid,
    settings: room.settings, clues: room.clues, log: room.log, winner: room.winner,
    turn: currentSpeaker(room), guesserId: room.guesserId,
    myWord: me && room.phase !== 'lobby' ? me.word : null,
    amMrWhite: !!me && room.phase !== 'lobby' && me.role === 'mrwhite',
    myVote: room.votes[pid] || null,
    players: room.players.map((p) => ({
      id: p.id, name: p.name, alive: p.alive, connected: p.connected,
      role: over || (!p.alive && room.phase !== 'lobby') ? p.role : null,
      word: over ? p.word : null,
      voted: !!room.votes[p.id],
    })),
  };
}

function broadcast(room) {
  for (const p of room.players) {
    if (p.socketId) io.to(p.socketId).emit('state', view(room, p.id));
  }
}

// ---------- sockets ----------
io.on('connection', (socket) => {
  let room = null;
  let pid = null;
  const err = (m) => socket.emit('errorMsg', m);

  socket.on('join', ({ name, code, playerId }) => {
    name = clean(name, 16);
    pid = clean(playerId, 40);
    if (!name || !pid) return err('Enter a name.');
    code = clean(code, 4).toUpperCase();

    room = code ? rooms.get(code) : newRoom(pid);
    if (!room) return err('Room not found.');

    let p = room.players.find((x) => x.id === pid);
    if (!p) {
      if (room.phase !== 'lobby') return err('Game already in progress.');
      if (room.players.length >= 20) return err('Room is full.');
      p = { id: pid, name, alive: true, role: null, word: null };
      room.players.push(p);
    }
    p.connected = true;
    p.socketId = socket.id;
    clearTimeout(room.cleanup);
    socket.join(room.code);
    broadcast(room);
  });

  const guard = (fn) => (...args) => { if (room && pid) { fn(...args); broadcast(room); } };

  socket.on('settings', guard(({ undercovers, mrWhite }) => {
    if (room.hostId !== pid || room.phase !== 'lobby') return;
    room.settings.undercovers = Math.max(1, Math.min(5, parseInt(undercovers) || 1));
    room.settings.mrWhite = !!mrWhite;
  }));

  socket.on('start', guard(() => {
    if (room.hostId !== pid || !['lobby', 'over'].includes(room.phase)) return;
    const e = startGame(room);
    if (e) err(e);
  }));

  socket.on('backToLobby', guard(() => {
    if (room.hostId !== pid || room.phase !== 'over') return;
    room.phase = 'lobby';
    room.players = room.players.filter((p) => p.connected);
    room.players.forEach((p) => { p.alive = true; p.role = p.word = null; });
  }));

  socket.on('clue', guard((text) => {
    if (room.phase !== 'clues' || currentSpeaker(room) !== pid) return;
    text = clean(text, 40);
    if (!text) return;
    const me = room.players.find((p) => p.id === pid);
    if (me.word && text.toLowerCase().includes(me.word.toLowerCase())) return err("You can't say your own word!");
    room.clues.push({ round: room.round, name: me.name, text });
    room.turnIdx++;
    skipDisconnected(room);
  }));

  socket.on('vote', guard((targetId) => {
    if (room.phase !== 'vote' || targetId === pid) return;
    const me = room.players.find((p) => p.id === pid);
    const t = room.players.find((p) => p.id === targetId);
    if (!me?.alive || !t?.alive) return;
    room.votes[pid] = targetId;
    tallyIfReady(room);
  }));

  socket.on('guess', guard((text) => {
    if (room.phase !== 'guess' || room.guesserId !== pid) return;
    const g = clean(text, 40).toLowerCase();
    if (g && g === room.words.civilian.toLowerCase()) {
      room.log.push(`Mr. White guessed "${room.words.civilian}" correctly!`);
      endGame(room, 'Mr. White');
    } else {
      room.log.push(`Mr. White guessed "${clean(text, 40)}" — wrong!`);
      room.guesserId = null;
      afterElimination(room);
    }
  }));

  socket.on('disconnect', () => {
    if (!room) return;
    const p = room.players.find((x) => x.id === pid);
    if (!p || p.socketId !== socket.id) return;
    p.connected = false;
    p.socketId = null;
    if (room.phase === 'lobby') room.players = room.players.filter((x) => x !== p);
    if (room.hostId === pid) {
      const next = room.players.find((x) => x.connected);
      if (next) room.hostId = next.id;
    }
    skipDisconnected(room);
    tallyIfReady(room);
    broadcast(room);
    if (!room.players.some((x) => x.connected)) {
      const r = room;
      r.cleanup = setTimeout(() => rooms.delete(r.code), 10 * 60 * 1000);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Undercover running on http://localhost:${PORT}`));
