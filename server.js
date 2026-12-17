const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const WORDS = require('./words');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, 'public')));

/** code -> room */
const rooms = new Map();

const LANGS = Object.keys(WORDS); // id, en, es
const AVATARS = ['🦊', '🐼', '🐸', '🐙', '🦉', '🐯', '🐨', '🦄', '🐵', '🐧', '🦁', '🐰', '🐻', '🐲', '🦈', '🐝', '🦀', '🐢', '🦜', '🐺'];
const PACKS = ['mix', 'normal', 'funny'];
const CLUE_TIMES = [0, 30, 45, 60, 90];
const VOTE_TIMES = [0, 30, 60, 90];
// Points at the end of a game
const POINTS = { civilian: 2, undercover: 10, mrwhite: 6, mrwhiteGuess: 12, catch: 1 };

const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const makeCode = () => {
  let c;
  do c = Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[01OI]/g, 'X'); while (rooms.has(c));
  return c;
};
const alive = (room) => room.players.filter((p) => p.alive);
const clean = (s, n) => String(s || '').trim().replace(/\s+/g, ' ').slice(0, n);
// lowercase, no accents, no spaces/dashes: "Lumba-lumba" == "lumba lumba"
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
const findP = (room, id) => room.players.find((p) => p.id === id);

function newRoom(hostId, lang) {
  const room = {
    code: makeCode(), hostId, players: [], phase: 'lobby', round: 0, game: 0,
    settings: { undercovers: 1, mrWhite: false, lang: LANGS.includes(lang) ? lang : 'id', pack: 'mix', clueTime: 45, voteTime: 60 },
    order: [], turnIdx: 0, clues: [], votes: {}, log: [], lastVote: null,
    words: null, winner: null, guesserId: null, deadline: null, timer: null, used: new Set(), wordNo: 0,
  };
  rooms.set(room.code, room);
  return room;
}

// ---------- timers ----------
function setTimer(room, seconds, fn) {
  clearTimeout(room.timer);
  room.timer = null;
  room.deadline = null;
  if (!seconds) return;
  room.deadline = Date.now() + seconds * 1000;
  room.timer = setTimeout(() => { room.timer = null; fn(); broadcast(room); }, seconds * 1000);
}

// ---------- game flow ----------
// Picks a pair this room hasn't had yet and randomly decides which side gets which word.
function pickWords(room) {
  const { lang, pack } = room.settings;
  const pairs = pack === 'mix' ? [...WORDS[lang].normal, ...WORDS[lang].funny] : WORDS[lang][pack];
  const key = (p) => lang + ':' + p.join('/');
  let free = pairs.filter((p) => !room.used.has(key(p)));
  if (!free.length) { // all used: start over, but never repeat the pair in play
    pairs.forEach((p) => room.used.delete(key(p)));
    free = pairs.filter((p) => !room.words || !p.includes(room.words.civilian));
  }
  const pair = free[Math.floor(Math.random() * free.length)];
  room.used.add(key(pair));
  const [civilian, undercover] = Math.random() < 0.5 ? pair : [pair[1], pair[0]];
  room.words = { civilian, undercover };
  room.wordNo++;
}

const dealWords = (room) => room.players.forEach((p) => { p.word = room.words[p.role] ?? null; }); // Mr. White gets none

// New words, same roles. Old clues describe the old words, so they go and the round restarts.
function rerollWords(room) {
  pickWords(room);
  dealWords(room);
  room.clues = [];
  room.votes = {};
  room.phase = 'clues';
  room.turnIdx = 0;
  room.log.push({ k: 'reroll', round: room.round });
  advanceTurn(room);
}

function startGame(room) {
  const n = room.players.length;
  const { undercovers, mrWhite } = room.settings;
  const bad = undercovers + (mrWhite ? 1 : 0);
  if (n < 3) return 'needPlayers';
  if (bad >= n - bad) return 'tooManyBad';

  pickWords(room);

  const roles = shuffle([
    ...Array(undercovers).fill('undercover'),
    ...(mrWhite ? ['mrwhite'] : []),
    ...Array(n - bad).fill('civilian'),
  ]);
  room.players.forEach((p, i) => {
    p.alive = true;
    p.role = roles[i];
    p.gained = 0;
  });
  dealWords(room);
  room.game++;
  room.round = 0;
  room.clues = [];
  room.log = [{ k: 'started' }];
  room.lastVote = null;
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
  if (findP(room, room.order[0]).role === 'mrwhite' && room.order.length > 1) room.order.push(room.order.shift());
  room.turnIdx = 0;
  advanceTurn(room);
}

const currentSpeaker = (room) => (room.phase === 'clues' ? room.order[room.turnIdx] : null);

// Moves to the next connected speaker, or to voting when everyone has spoken.
function advanceTurn(room) {
  while (room.phase === 'clues') {
    const id = room.order[room.turnIdx];
    if (id === undefined) return startVote(room);
    const p = findP(room, id);
    if (p && p.alive && p.connected) {
      return setTimer(room, room.settings.clueTime, () => {
        room.clues.push({ round: room.round, id: p.id, text: null }); // skipped: ran out of time
        room.turnIdx++;
        advanceTurn(room);
      });
    }
    room.turnIdx++;
  }
}

function startVote(room) {
  room.phase = 'vote';
  room.votes = {};
  setTimer(room, room.settings.voteTime, () => tally(room, true));
}

const voters = (room) => alive(room).filter((p) => p.connected);

function tally(room, force) {
  if (room.phase !== 'vote') return;
  const vs = voters(room);
  if (!force && (!vs.length || !vs.every((p) => room.votes[p.id]))) return;
  setTimer(room, 0);

  const count = {};
  Object.values(room.votes).forEach((t) => (count[t] = (count[t] || 0) + 1));
  const max = Math.max(0, ...Object.values(count));
  const top = Object.keys(count).filter((id) => count[id] === max);
  room.lastVote = { round: room.round, votes: { ...room.votes }, out: null };

  if (top.length !== 1) {
    room.log.push({ k: 'tie', round: room.round });
    return nextRound(room);
  }
  const out = findP(room, top[0]);
  out.alive = false;
  room.lastVote.out = out.id;
  room.log.push({ k: 'out', round: room.round, id: out.id, role: out.role });
  // Detective points: everyone who voted for an impostor that got caught
  if (out.role !== 'civilian') {
    for (const [voter, target] of Object.entries(room.votes)) {
      if (target === out.id) { const v = findP(room, voter); if (v) { v.gained += POINTS.catch; v.catches = (v.catches || 0) + 1; } }
    }
  }
  if (out.role === 'mrwhite') {
    room.phase = 'guess';
    room.guesserId = out.id;
    setTimer(room, 45, () => resolveGuess(room, ''));
    return;
  }
  afterElimination(room);
}

function resolveGuess(room, text) {
  setTimer(room, 0);
  const g = clean(text, 40);
  if (g && norm(g) === norm(room.words.civilian)) {
    room.log.push({ k: 'guessRight', id: room.guesserId, guess: g });
    const mw = findP(room, room.guesserId);
    if (mw) mw.gained += POINTS.mrwhiteGuess;
    return endGame(room, 'mrwhite', true);
  }
  room.log.push({ k: 'guessWrong', id: room.guesserId, guess: g });
  room.guesserId = null;
  afterElimination(room);
}

function afterElimination(room) {
  const a = alive(room);
  const civ = a.filter((p) => p.role === 'civilian').length;
  if (civ === a.length) return endGame(room, 'civilians');
  if (civ <= 1) return endGame(room, 'impostors'); // impostors survived to the end
  nextRound(room);
}

function endGame(room, winner, guessed) {
  setTimer(room, 0);
  room.phase = 'over';
  room.winner = winner;
  for (const p of room.players) {
    const won = winner === 'civilians' ? p.role === 'civilian' : winner === 'mrwhite' ? p.role === 'mrwhite' : p.role !== 'civilian';
    if (won && !guessed) p.gained += POINTS[p.role];
    p.score = (p.score || 0) + p.gained;
    p.games = (p.games || 0) + 1;
    if (won) { p.wins = (p.wins || 0) + 1; p.streak = (p.streak || 0) + 1; } else p.streak = 0;
    p.won = won;
  }
  room.log.push({ k: 'end', winner });
}

// ---------- per-player view (hides secrets) ----------
function view(room, pid) {
  const me = findP(room, pid);
  const over = room.phase === 'over';
  const inGame = room.phase !== 'lobby';
  return {
    code: room.code, phase: room.phase, round: room.round, game: room.game, hostId: room.hostId, you: pid,
    settings: room.settings, clues: room.clues, log: room.log, winner: room.winner,
    turn: currentSpeaker(room), order: room.phase === 'clues' ? room.order : [], guesserId: room.guesserId,
    deadline: room.deadline, now: Date.now(), wordNo: room.wordNo,
    myWord: me && inGame ? me.word : null,
    amMrWhite: !!me && inGame && me.role === 'mrwhite',
    myVote: room.votes[pid] || null,
    lastVote: room.lastVote,
    words: over ? room.words : null,
    counts: inGame ? {
      alive: alive(room).length,
      impostors: room.settings.undercovers + (room.settings.mrWhite ? 1 : 0),
    } : null,
    players: room.players.map((p) => ({
      id: p.id, name: p.name, avatar: p.avatar, alive: p.alive, connected: p.connected,
      role: over || (!p.alive && inGame) ? p.role : null,
      word: over ? p.word : null,
      voted: !!room.votes[p.id],
      score: p.score || 0, gained: over ? p.gained : 0, wins: p.wins || 0, games: p.games || 0,
      streak: p.streak || 0, catches: p.catches || 0, won: over ? p.won : null,
    })),
  };
}

function broadcast(room) {
  for (const p of room.players) if (p.socketId) io.to(p.socketId).emit('state', view(room, p.id));
}

// ---------- sockets ----------
io.on('connection', (socket) => {
  let room = null;
  let pid = null;
  let lastReact = 0;
  const err = (code) => socket.emit('errorMsg', code);

  socket.on('join', ({ name, code, playerId, avatar, lang }) => {
    name = clean(name, 16);
    pid = clean(playerId, 40);
    if (!name || !pid) return err('needName');
    code = clean(code, 4).toUpperCase();

    const r = code ? rooms.get(code) : newRoom(pid, lang);
    if (!r) return err('noRoom');
    let p = findP(r, pid);
    if (!p) {
      if (r.phase !== 'lobby') return err('inProgress');
      if (r.players.length >= 20) return err('full');
      const taken = new Set(r.players.map((x) => x.avatar));
      const free = AVATARS.filter((a) => !taken.has(a));
      p = { id: pid, name, alive: true, role: null, word: null, gained: 0,
        avatar: AVATARS.includes(avatar) && !taken.has(avatar) ? avatar : free[Math.floor(Math.random() * free.length)] || '🙂' };
      r.players.push(p);
    }
    if (room && room !== r) socket.leave(room.code);
    room = r;
    p.connected = true;
    p.socketId = socket.id;
    clearTimeout(p.leaveTimer);
    clearTimeout(room.cleanup);
    socket.join(room.code);
    // a returning speaker gets their turn back
    if (room.phase === 'clues' && !room.timer) advanceTurn(room);
    broadcast(room);
  });

  const guard = (fn) => (...args) => { if (room && pid && findP(room, pid)) { fn(...args); broadcast(room); } };

  socket.on('settings', guard((s = {}) => {
    if (room.hostId !== pid || room.phase !== 'lobby') return;
    const st = room.settings;
    if (s.undercovers !== undefined) st.undercovers = Math.max(1, Math.min(5, parseInt(s.undercovers) || 1));
    if (s.mrWhite !== undefined) st.mrWhite = !!s.mrWhite;
    if (LANGS.includes(s.lang)) st.lang = s.lang;
    if (PACKS.includes(s.pack)) st.pack = s.pack;
    if (CLUE_TIMES.includes(+s.clueTime)) st.clueTime = +s.clueTime;
    if (VOTE_TIMES.includes(+s.voteTime)) st.voteTime = +s.voteTime;
  }));

  socket.on('avatar', guard((a) => {
    const me = findP(room, pid);
    if (room.phase !== 'lobby' || !AVATARS.includes(a) || room.players.some((x) => x !== me && x.avatar === a)) return;
    me.avatar = a;
  }));

  socket.on('kick', guard((id) => {
    if (room.hostId !== pid || room.phase !== 'lobby' || id === pid) return;
    const k = findP(room, id);
    if (!k) return;
    if (k.socketId) io.to(k.socketId).emit('kicked');
    room.players = room.players.filter((x) => x !== k);
  }));

  socket.on('start', guard(() => {
    if (room.hostId !== pid || !['lobby', 'over'].includes(room.phase)) return;
    const e = startGame(room);
    if (e) err(e);
  }));

  socket.on('reroll', guard(() => {
    if (room.hostId !== pid || !['clues', 'vote'].includes(room.phase)) return;
    rerollWords(room);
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
    const me = findP(room, pid);
    if (me.word && norm(text).includes(norm(me.word))) return err('ownWord');
    room.clues.push({ round: room.round, id: pid, text });
    room.turnIdx++;
    advanceTurn(room);
  }));

  socket.on('vote', guard((targetId) => {
    if (room.phase !== 'vote' || targetId === pid) return;
    const me = findP(room, pid);
    const t = findP(room, targetId);
    if (!me?.alive || !t?.alive) return;
    room.votes[pid] = targetId; // can change your vote until everyone has voted
    tally(room);
  }));

  socket.on('guess', guard((text) => {
    if (room.phase !== 'guess' || room.guesserId !== pid || !clean(text, 40)) return;
    resolveGuess(room, text);
  }));

  // quick emoji reactions, not stored
  socket.on('react', (emoji) => {
    if (!room || !pid || !['👍', '😂', '🤔', '😱', '🕵️', '🔥'].includes(emoji)) return;
    if (Date.now() - lastReact < 800) return;
    lastReact = Date.now();
    io.to(room.code).emit('reaction', { id: pid, emoji });
  });

  socket.on('disconnect', () => {
    if (!room) return;
    const p = findP(room, pid);
    if (!p || p.socketId !== socket.id) return;
    p.connected = false;
    p.socketId = null;
    // a refresh or a short network drop keeps your seat and the host role
    const r = room;
    clearTimeout(p.leaveTimer);
    p.leaveTimer = setTimeout(() => {
      if (p.connected) return;
      if (r.phase === 'lobby') r.players = r.players.filter((x) => x !== p);
      if (r.hostId === p.id) {
        const next = r.players.find((x) => x.connected);
        if (next) r.hostId = next.id;
      }
      broadcast(r);
    }, 20000);
    if (currentSpeaker(room) === pid) { room.turnIdx++; advanceTurn(room); }
    tally(room);
    broadcast(room);
    if (!room.players.some((x) => x.connected)) {
      setTimer(r, 0);
      r.cleanup = setTimeout(() => rooms.delete(r.code), 10 * 60 * 1000);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Undercover running on http://localhost:${PORT}`));
