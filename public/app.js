/* Undercover client: renders the state the server sends, in the player's language. */
(() => {
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const AVATARS = ['🦊', '🐼', '🐸', '🐙', '🦉', '🐯', '🐨', '🦄', '🐵', '🐧', '🦁', '🐰', '🐻', '🐲', '🦈', '🐝', '🦀', '🐢', '🦜', '🐺'];
const REACTIONS = ['👍', '😂', '🤔', '😱', '🕵️', '🔥'];
const LANGS = Object.keys(I18N);

// ---------- preferences ----------
const pref = {
  lang: localStorage.getItem('lang') || 'id', // Indonesian first; a player's own pick is remembered
  sound: localStorage.getItem('sound') !== 'off',
  name: localStorage.getItem('name') || '',
  avatar: localStorage.getItem('avatar') || AVATARS[Math.floor(Math.random() * AVATARS.length)],
};
if (!LANGS.includes(pref.lang)) pref.lang = 'id';

// one id per browser tab, kept across refreshes so you can reconnect
let playerId = sessionStorage.getItem('pid');
if (!playerId) { playerId = (crypto.randomUUID && crypto.randomUUID()) || String(Math.random()).slice(2) + Date.now(); sessionStorage.setItem('pid', playerId); }

const t = (key, vars = {}) => {
  let s = I18N[pref.lang][key] ?? I18N.id[key] ?? key;
  for (const k in vars) s = s.split('{' + k + '}').join(vars[k]);
  return s;
};

// ---------- sound & haptics (no files: tiny WebAudio beeps) ----------
let actx;
function beep(notes) {
  if (!pref.sound) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    let at = actx.currentTime;
    for (const [f, d] of notes) {
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(.0001, at); g.gain.exponentialRampToValueAtTime(.18, at + .02); g.gain.exponentialRampToValueAtTime(.0001, at + d);
      o.connect(g).connect(actx.destination); o.start(at); o.stop(at + d + .02);
      at += d * .85;
    }
  } catch (_) { /* audio not available */ }
}
const buzz = (p) => pref.sound && navigator.vibrate && navigator.vibrate(p);
const SFX = {
  turn: () => { beep([[660, .12], [880, .18]]); buzz([60, 40, 60]); },
  tick: () => beep([[1200, .05]]),
  out: () => { beep([[440, .15], [330, .15], [220, .3]]); buzz(200); },
  win: () => beep([[523, .12], [659, .12], [784, .12], [1046, .35]]),
  lose: () => beep([[392, .2], [330, .2], [262, .4]]),
  pop: () => beep([[900, .06]]),
};

// ---------- socket ----------
const socket = io();
let S = null, clockOffset = 0, wordShown = false, wordTimer = null;
let seen = { reveal: null, over: null, turn: null, clues: 0 };
let flash = null;
let focusInput = false; // focus the clue box once when your turn starts // overlay to show: {type, ...}

function join(code) {
  const name = ($('#name')?.value ?? pref.name).trim();
  if (!name) return toast(t('err_needName'), true);
  pref.name = name; localStorage.setItem('name', name);
  sessionStorage.setItem('room', code || '');
  socket.emit('join', { name, code, playerId, avatar: pref.avatar, lang: pref.lang });
}
socket.on('connect', () => {
  const code = S?.code || sessionStorage.getItem('room') || '';
  if (code && pref.name) socket.emit('join', { name: pref.name, code, playerId, avatar: pref.avatar, lang: pref.lang });
});
socket.on('errorMsg', (code) => {
  if (code === 'noRoom' || code === 'inProgress') { sessionStorage.removeItem('room'); if (!S) history.replaceState(null, '', location.pathname); }
  toast(t('err_' + code), true);
});
socket.on('kicked', () => { leave(); toast(t('kicked'), true); });
socket.on('reaction', ({ id, emoji }) => floatReaction(id, emoji));
socket.on('state', (s) => {
  const prev = S;
  S = s;
  clockOffset = s.now - Date.now();
  sessionStorage.setItem('room', s.code);
  if (location.hash !== '#' + s.code) history.replaceState(null, '', '#' + s.code);
  detectMoments(prev, s);
  render();
});

function leave() {
  sessionStorage.removeItem('room');
  history.replaceState(null, '', location.pathname);
  S = null; flash = null;
  socket.disconnect(); socket.connect();
  render();
}

// sounds and overlays that fire once per event
function detectMoments(prev, s) {
  if (!prev || prev.code !== s.code) { // first state after (re)joining: don't replay old events
    seen = { reveal: s.lastVote && `${s.game}-${s.lastVote.round}`, over: s.phase === 'over' ? s.game : null, turn: s.turn === s.you ? `${s.game}-${s.round}` : null, clues: s.clues.length };
    return;
  }
  if (s.game !== prev.game) { wordShown = false; seen.clues = 0; }
  const turnKey = `${s.game}-${s.round}`;
  if (s.turn === s.you && seen.turn !== turnKey) { seen.turn = turnKey; focusInput = true; SFX.turn(); }
  if (s.phase === 'guess' && s.guesserId === s.you) focusInput = true;
  if (s.clues.length > seen.clues) { if (seen.clues) SFX.pop(); seen.clues = s.clues.length; }
  const rk = s.lastVote && `${s.game}-${s.lastVote.round}`;
  if (rk && rk !== seen.reveal) {
    seen.reveal = rk;
    flash = { type: 'reveal', vote: s.lastVote };
    if (s.lastVote.out) SFX.out();
  }
  if (s.phase === 'over' && seen.over !== s.game) {
    seen.over = s.game;
    const me = s.players.find((p) => p.id === s.you);
    // show elimination first (if any), then the result
    flash = flash ? { ...flash, then: 'over' } : { type: 'over' };
    if (me?.won) { SFX.win(); confetti(); } else SFX.lose();
  }
}

// ---------- helpers ----------
const P = (id) => S.players.find((p) => p.id === id);
const nameOf = (id) => P(id)?.name ?? '?';
const avatarOf = (id) => P(id)?.avatar ?? '🙂';
const role = (r) => t('role_' + r);

function toast(msg, err) {
  $$('.toast').forEach((x) => x.remove());
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.setAttribute('role', 'status');
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 2600);
}

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  const colors = ['#f5b83d', '#4cc38a', '#ef5b4f', '#dfe3ea', '#5bb8f5'];
  for (let i = 0; i < 90; i++) {
    const c = document.createElement('i');
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 1.8 + Math.random() * 1.6 + 's';
    c.style.animationDelay = Math.random() * .6 + 's';
    box.append(c);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 4500);
}

function floatReaction(id, emoji) {
  if (!S) return;
  const anchor = $(`[data-pid="${CSS.escape(id)}"]`);
  const r = anchor ? anchor.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight - 120, width: 0 };
  const el = document.createElement('div');
  el.className = 'floaty';
  el.innerHTML = `${emoji}<small>${esc(nameOf(id))}</small>`;
  el.style.left = Math.max(8, Math.min(innerWidth - 60, r.left + r.width / 2 - 20)) + 'px';
  el.style.top = Math.max(80, r.top) + 'px';
  document.body.append(el);
  setTimeout(() => el.remove(), 2300);
}

async function shareRoom() {
  const url = location.origin + location.pathname + '#' + S.code;
  const text = t('shareText', { code: S.code });
  if (navigator.share) { try { await navigator.share({ title: 'Undercover', text, url }); return; } catch (_) { return; } }
  try { await navigator.clipboard.writeText(url); toast(t('copied')); } catch (_) { prompt(text, url); }
}

// ---------- header ----------
function renderHeader() {
  document.documentElement.lang = pref.lang;
  document.body.classList.toggle('in-room', !!S);
  $('#skipLink').textContent = t('skip');
  const sel = $('#langSel');
  sel.innerHTML = LANGS.map((l) => `<option value="${l}" ${l === pref.lang ? 'selected' : ''}>${l.toUpperCase()}</option>`).join('');
  sel.setAttribute('aria-label', 'Language / Bahasa');
  const sb = $('#soundBtn');
  sb.textContent = pref.sound ? '🔊' : '🔇';
  sb.setAttribute('aria-pressed', pref.sound);
  sb.setAttribute('aria-label', t('sound'));
  const chip = $('#codeChip');
  chip.classList.toggle('hidden', !S);
  if (S) { chip.innerHTML = `<b>${S.code}</b> <span aria-hidden="true">↗</span>`; chip.setAttribute('aria-label', t('share') + ' ' + S.code); }
}
$('#langSel').onchange = (e) => { pref.lang = e.target.value; localStorage.setItem('lang', pref.lang); render(); };
$('#soundBtn').onclick = () => { pref.sound = !pref.sound; localStorage.setItem('sound', pref.sound ? 'on' : 'off'); renderHeader(); SFX.pop(); };
$('#codeChip').onclick = () => S && shareRoom();

// ---------- screens ----------
function homeView() {
  const code = location.hash.slice(1).toUpperCase();
  return `<div class="narrow stack">
    <div><h1>${t('heroTitle')}</h1>
      <p class="dim" style="font-size:16px;margin:0">${t('tagline')}</p></div>
    <div class="card stack">
      <label class="dim" for="name">${t('yourName')}</label>
      <input class="input" id="name" maxlength="16" autocomplete="nickname" value="${esc(pref.name)}" placeholder="${t('yourName')}" />
      <div class="dim" id="avLabel">${t('pickAvatar')}</div>
      <div class="avatars" role="group" aria-labelledby="avLabel">${AVATARS.map((a) => `<button type="button" data-av="${a}" aria-pressed="${a === pref.avatar}" aria-label="${a}">${a}</button>`).join('')}</div>
      ${code ? `
        <button class="btn block big" id="joinHash">${t('join')} · ${esc(code)}</button>
        <div class="dim center">${t('or')}</div>
        <button class="btn ghost block" id="create">${t('createRoom')}</button>` : `
        <button class="btn block big" id="create">${t('createRoom')}</button>
        <div class="dim center">${t('or')}</div>
        <div class="row"><input class="input grow" id="code" maxlength="4" placeholder="${t('roomCode')}" aria-label="${t('roomCode')}" autocapitalize="characters" autocomplete="off" style="text-transform:uppercase;letter-spacing:4px" />
        <button class="btn ghost" id="joinBtn">${t('join')}</button></div>`}
    </div>
    <details class="card"><summary>${t('howTo')}</summary>
      <ol class="how"><li>${t('how1')}</li><li>${t('how2')}</li><li>${t('how3')}</li><li>${t('how4')}</li></ol></details>
  </div>`;
}

function playerList(opts = {}) {
  const s = S, isHost = s.hostId === s.you;
  return `<ul class="plist">${s.players.map((p) => `
    <li class="${p.alive || s.phase === 'lobby' ? '' : 'out'}">
      <span class="av" data-pid="${esc(p.id)}" aria-hidden="true">${p.avatar}</span>
      <div class="grow" style="flex:1;min-width:0">
        <div class="pname">${esc(p.name)}${p.id === s.you ? ` <span class="dim">(${t('you')})</span>` : ''}</div>
        <div class="tags">
          ${p.id === s.hostId ? `<span class="tag gold">👑 ${t('host')}</span>` : ''}
          ${!p.connected ? `<span class="tag">${t('offline')}</span>` : ''}
          ${p.id === s.turn ? `<span class="tag turn">🎙 ${t('speaking')}</span>` : ''}
          ${s.phase === 'vote' && p.voted ? `<span class="tag">✓ ${t('voted')}</span>` : ''}
          ${p.role ? `<span class="tag ${p.role}">${role(p.role)}${p.word ? ': ' + esc(p.word) : ''}</span>` : ''}
          ${p.streak >= 2 ? `<span class="tag gold">🔥 ${t('streak', { n: p.streak })}</span>` : ''}
        </div>
      </div>
      ${s.game ? `<span class="pts">${p.score}</span>` : ''}
      ${opts.kick && isHost && p.id !== s.you ? `<button class="icon-btn" data-kick="${esc(p.id)}" aria-label="${esc(t('kick', { name: p.name }))}">✕</button>` : ''}
    </li>`).join('')}</ul>`;
}

function seg(name, values, current, label) {
  return `<div class="seg" role="group" aria-label="${esc(label)}">${values.map(([v, l]) =>
    `<button type="button" data-set="${name}" data-val="${v}" aria-pressed="${String(v) === String(current)}">${esc(l)}</button>`).join('')}</div>`;
}

function lobbyView() {
  const s = S, st = s.settings, isHost = s.hostId === s.you;
  const n = s.players.length, bad = st.undercovers + (st.mrWhite ? 1 : 0);
  const canStart = n >= 3 && bad < n - bad;
  const timeOpts = (arr) => arr.map((v) => [v, v ? t('sec', { n: v }) : t('off')]);
  const me = P(s.you);
  const taken = new Set(s.players.filter((p) => p.id !== s.you).map((p) => p.avatar));
  return `<div class="grid game">
    <div class="stack">
      <div class="card center stack">
        <div class="dim">${t('room')}</div>
        <div class="code">${s.code}</div>
        <button class="btn ghost" id="share">📤 ${t('share')}</button>
      </div>
      <div class="card">
        <h2>${t('pickAvatar')}</h2>
        <div class="avatars" role="group" aria-label="${t('pickAvatar')}">${AVATARS.map((a) => `<button type="button" data-av="${a}" aria-pressed="${a === me?.avatar}" ${taken.has(a) ? 'disabled' : ''} aria-label="${a}">${a}</button>`).join('')}</div>
      </div>
      <div class="card">
        <h2>${t('settings')}</h2>
        ${isHost ? `
        <div class="setting"><span>${t('undercovers')}</span>
          <span class="stepper"><button type="button" data-step="-1" aria-label="−">−</button><output aria-live="polite">${st.undercovers}</output><button type="button" data-step="1" aria-label="+">+</button></span></div>
        <div class="setting"><span>${t('mrWhite')}<br><span class="dim">${t('mrWhiteHint')}</span></span>
          <button type="button" class="switch" role="switch" id="mw" aria-checked="${st.mrWhite}" aria-label="${t('mrWhite')}"></button></div>
        <div class="setting" style="display:block"><div style="margin-bottom:8px">${t('wordLang')}</div>${seg('lang', LANGS.map((l) => [l, I18N[l].langName]), st.lang, t('wordLang'))}</div>
        <div class="setting" style="display:block"><div style="margin-bottom:8px">${t('clueTimer')}</div>${seg('clueTime', timeOpts([0, 30, 45, 60, 90]), st.clueTime, t('clueTimer'))}</div>
        <div class="setting" style="display:block"><div style="margin-bottom:8px">${t('voteTimer')}</div>${seg('voteTime', timeOpts([0, 30, 60, 90]), st.voteTime, t('voteTimer'))}</div>
        ` : `<p class="dim" style="margin:0">${t('hostSummary', { u: st.undercovers, mw: st.mrWhite ? t('withMrWhite') : '', lang: I18N[st.lang].langName })}<br>
          ${t('clueTimer')}: ${st.clueTime ? t('sec', { n: st.clueTime }) : t('off')} · ${t('voteTimer')}: ${st.voteTime ? t('sec', { n: st.voteTime }) : t('off')}</p>`}
      </div>
    </div>
    <div class="side stack">
      <div class="card"><h2>${t('players')} · ${n}/20</h2>${playerList({ kick: true })}</div>
    </div>
    <div class="dock"><div class="inner">
      ${isHost ? `<button class="btn block big" id="start" ${canStart ? '' : 'disabled'}>▶ ${t('start')}</button>
        ${!canStart ? `<div class="dim center" style="margin-top:6px">${n < 3 ? t('lobbyNeed') : t('err_tooManyBad')}</div>` : ''}`
        : `<div class="center dim" style="padding:12px 0">⏳ ${t('waitingHost')}</div>`}
    </div></div>
  </div>`;
}

function timerHtml() {
  if (!S.deadline) return '';
  return `<div class="timer" id="timer" role="timer" aria-label="${t('timeLeft')}"><div class="bar"><i></i></div><span class="secs"></span></div>`;
}

function secretCard() {
  const s = S;
  if (s.amMrWhite) {
    return `<div class="card center"><div class="dim">${t('youAre')}</div>
      <div class="role-big role-mrwhite" style="font-size:34px;font-weight:900">🎩 Mr. White</div>
      <div class="dim">${t('mrWhiteHint2')}</div></div>`;
  }
  return `<button type="button" class="secret ${wordShown ? 'shown' : ''}" id="secret" aria-pressed="${wordShown}">
    <div class="dim">${t('yourWord')}</div>
    <div class="word ${wordShown ? '' : 'blur'}" aria-hidden="${!wordShown}">${wordShown ? esc(s.myWord) : '••••••'}</div>
    <div class="dim">${wordShown ? t('wordHint') : '👆 ' + t('tapReveal')}</div>
  </button>`;
}

function cluesBoard() {
  const s = S;
  if (!s.clues.length) return `<div class="card"><h2>${t('clues')}</h2><p class="dim" style="margin:0">${t('noClues')}</p></div>`;
  // one row per player, their clues across rounds side by side: easy to compare
  const ids = s.players.filter((p) => s.clues.some((c) => c.id === p.id)).map((p) => p.id);
  const last = s.clues[s.clues.length - 1];
  return `<div class="card"><h2>${t('clues')}</h2>${ids.map((id) => {
    const p = P(id);
    return `<div class="clue-row ${p.alive ? '' : 'out'}">
      <span class="av" data-pid="${esc(id)}" aria-hidden="true">${p.avatar}</span>
      <div style="min-width:0"><div class="pname">${esc(p.name)}</div>
        <div class="clue-chips">${s.clues.filter((c) => c.id === id).map((c) =>
          `<span class="clue-chip ${c.text === null ? 'skip' : ''} ${c === last ? 'new' : ''}"><small>R${c.round}</small>${c.text === null ? t('skipped') : esc(c.text)}</span>`).join('')}</div></div>
    </div>`;
  }).join('')}</div>`;
}

function statusBar() {
  const s = S;
  const phase = { clues: t('phaseClues'), vote: t('phaseVote'), guess: t('phaseGuess'), over: t('phaseOver') }[s.phase];
  return `<div class="status">
    <span class="pill">${t('round', { n: s.round })}</span>
    <span class="pill accent">${phase}</span>
    ${s.counts ? `<span class="dim">${t('aliveCount', { a: s.counts.alive, b: s.counts.impostors })}</span>` : ''}
    ${timerHtml()}
  </div>`;
}

function reactBar() {
  return `<div class="reacts" role="group" aria-label="${t('reactions')}">${REACTIONS.map((e) => `<button type="button" data-react="${e}" aria-label="${e}">${e}</button>`).join('')}</div>`;
}

function gameView() {
  const s = S, me = P(s.you), isHost = s.hostId === s.you;
  let main = '', dock = '';

  if (s.phase === 'clues') {
    const mine = s.turn === s.you;
    const spokenIds = new Set(s.clues.filter((c) => c.round === s.round).map((c) => c.id));
    main = `<div class="card stack">
      <div class="order" aria-hidden="true">${s.order.map((id) => `<span class="av ${id === s.turn ? 'now' : spokenIds.has(id) ? 'done' : ''}" data-pid="${esc(id)}" title="${esc(nameOf(id))}">${avatarOf(id)}</span>`).join('')}</div>
      ${mine ? `<div><b style="font-size:20px">🎙 ${t('yourTurn')}</b><div class="dim">${t('yourTurnHint')}</div></div>`
        : `<div class="dim" aria-live="polite">${avatarOf(s.turn)} ${esc(t('waitingFor', { name: nameOf(s.turn) }))}</div>`}
    </div>`;
    dock = mine
      ? `<form class="row" id="clueForm"><input class="input grow" id="clue" maxlength="40" placeholder="${t('clue')}" aria-label="${t('clue')}" autocomplete="off" enterkeyhint="send" /><button class="btn">${t('send')}</button></form>`
      : reactBar();
  } else if (s.phase === 'vote') {
    const canVote = me.alive;
    main = `<div class="card stack">
      <div><b style="font-size:20px">🗳 ${t('voteTitle')}</b>
      <div class="dim">${!canVote ? t('youAreOut') : s.myVote ? esc(t('votedFor', { name: nameOf(s.myVote) })) : t('voteHint')}</div></div>
      <div class="vote-grid">${s.players.filter((p) => p.alive).map((p) => `
        <button type="button" class="vote-card" data-vote="${esc(p.id)}" aria-pressed="${s.myVote === p.id}" ${!canVote || p.id === s.you ? 'disabled' : ''}>
          <span class="av lg" data-pid="${esc(p.id)}" aria-hidden="true">${p.avatar}</span>
          <span class="pname" style="max-width:100%">${esc(p.name)}${p.id === s.you ? ` (${t('you')})` : ''}</span>
          ${p.voted ? `<span class="check tag">✓</span>` : ''}
        </button>`).join('')}</div>
    </div>`;
    dock = reactBar();
  } else if (s.phase === 'guess') {
    const mine = s.guesserId === s.you;
    main = `<div class="card stack"><div><b style="font-size:20px">🎩 ${t('guessTitle')}</b>
      <div class="dim">${mine ? t('guessMine') : esc(t('guessOther', { name: nameOf(s.guesserId) }))}</div></div></div>`;
    dock = mine
      ? `<form class="row" id="guessForm"><input class="input grow" id="guess" maxlength="40" placeholder="${t('guess')}" aria-label="${t('guess')}" autocomplete="off" enterkeyhint="go" /><button class="btn">${t('guessBtn')}</button></form>`
      : reactBar();
  } else if (s.phase === 'over') {
    const winText = { civilians: t('winCivilians'), impostors: t('winImpostors'), mrwhite: t('winMrwhite') }[s.winner];
    main = `<div class="win ${s.winner}">
      <h3>${winText}</h3>
      <div style="font-weight:700;font-size:18px">${me?.won ? t('youWon') : t('youLost')}</div>
      <div class="dim" style="margin-top:8px">${esc(t('theWords', { c: s.words.civilian, u: s.words.undercover }))}</div>
    </div>
    ${scoreboard(true)}`;
    dock = isHost
      ? `<div class="row"><button class="btn big grow" id="again">🔁 ${t('playAgain')}</button><button class="btn ghost big" id="lobby">${t('backLobby')}</button></div>`
      : `<div class="center dim" style="padding:8px 0">⏳ ${t('waitHostNext')}</div>${reactBar()}`;
  }

  const showSecret = s.phase !== 'over' && me;
  return `<div class="grid game">
    <div class="stack">
      ${statusBar()}
      ${showSecret ? secretCard() : ''}
      ${main}
      ${s.phase !== 'over' ? cluesBoard() : ''}
      <div class="dock" id="dock"><div class="inner stack">${dock}</div></div>
    </div>
    <div class="side stack">
      <div class="card"><h2>${t('players')}</h2>${playerList()}</div>
      ${s.phase === 'over' ? cluesBoard() : ''}
      <details class="card"><summary>${t('log')}</summary><div class="dim stack" style="margin-top:8px">${s.log.slice().reverse().map(logLine).join('')}</div></details>
      <button class="btn ghost block" id="leave">${t('leave')}</button>
    </div>
  </div>`;
}

function scoreboard(withGain) {
  const s = S;
  const ranked = s.players.slice().sort((a, b) => b.score - a.score);
  const topCatch = Math.max(0, ...s.players.map((p) => p.catches));
  return `<div class="card"><h2>🏆 ${t('scoreboard')}</h2>${ranked.map((p, i) => `
    <div class="score-row">
      <span class="rank">${['🥇', '🥈', '🥉'][i] || i + 1}</span>
      <span class="av" data-pid="${esc(p.id)}" aria-hidden="true">${p.avatar}</span>
      <div style="min-width:0">
        <div class="pname">${esc(p.name)}</div>
        <div class="tags">
          ${p.role ? `<span class="tag ${p.role}">${role(p.role)}</span>` : ''}
          <span class="tag">${t('wins', { w: p.wins, g: p.games })}</span>
          ${p.streak >= 2 ? `<span class="tag gold">🔥 ${t('streak', { n: p.streak })}</span>` : ''}
          ${topCatch > 0 && p.catches === topCatch ? `<span class="tag gold" title="${t('badgeTip')}">🔍 ${t('detective')}</span>` : ''}
        </div>
      </div>
      <span class="pts">${t('pts', { n: p.score })}${withGain && p.gained ? `<span class="plus">${t('gained', { n: p.gained })}</span>` : ''}</span>
    </div>`).join('')}</div>`;
}

function logLine(e) {
  const winner = { civilians: t('winCivilians'), impostors: t('winImpostors'), mrwhite: t('winMrwhite') }[e.winner];
  return `<div>${esc(t('log_' + e.k, { round: e.round, name: e.id ? nameOf(e.id) : '', role: e.role ? role(e.role) : '', guess: e.guess || '—', winner }))}</div>`;
}

// ---------- overlay ----------
function overlayHtml() {
  if (!flash || !S) return '';
  if (flash.type === 'reveal') {
    const v = flash.vote, out = v.out && P(v.out);
    const lines = Object.entries(v.votes).map(([a, b]) => `<div>${avatarOf(a)} ${esc(nameOf(a))} → ${avatarOf(b)} ${esc(nameOf(b))}</div>`).join('');
    return `<div class="overlay" id="overlay" role="dialog" aria-modal="true" aria-labelledby="ovTitle"><div class="panel">
      ${out ? `<div class="av lg" style="margin:0 auto">${out.avatar}</div>
        <div id="ovTitle" style="font-size:20px;font-weight:800;margin-top:10px">${esc(t('wasOut', { name: out.name }))}</div>
        <div class="dim">${t('was')}</div>
        <div class="role-big role-${out.role}">${role(out.role)}</div>`
      : `<div style="font-size:48px">🤝</div><div id="ovTitle" style="font-size:22px;font-weight:800;margin:8px 0">${t('tie')}</div>`}
      ${lines ? `<h2 style="margin-top:12px">${t('voteBreakdown')}</h2><div class="vote-lines">${lines}</div>` : ''}
      <button class="btn block" id="ovClose">${t('tapClose')}</button>
    </div></div>`;
  }
  if (flash.type === 'over') {
    const me = P(S.you);
    const winText = { civilians: t('winCivilians'), impostors: t('winImpostors'), mrwhite: t('winMrwhite') }[S.winner];
    return `<div class="overlay" id="overlay" role="dialog" aria-modal="true" aria-labelledby="ovTitle"><div class="panel">
      <div style="font-size:56px">${me?.won ? '🏆' : '💀'}</div>
      <div id="ovTitle" class="role-big">${winText}</div>
      <div style="font-weight:700">${me?.won ? t('youWon') : t('youLost')}${me?.gained ? ` · ${t('gained', { n: me.gained })}` : ''}</div>
      <p class="dim">${esc(t('theWords', { c: S.words.civilian, u: S.words.undercover }))}</p>
      <button class="btn block" id="ovClose">${t('tapClose')}</button>
    </div></div>`;
  }
  return '';
}

function closeOverlay() {
  if (flash?.then === 'over') { flash = { type: 'over' }; }
  else flash = null;
  render();
}

// ---------- render ----------
function render() {
  // keep what the player is typing across re-renders
  const active = document.activeElement?.id;
  const kept = {};
  for (const id of ['name', 'code', 'clue', 'guess']) { const el = $('#' + id); if (el) kept[id] = el.value; }
  const scrollY = window.scrollY;

  renderHeader();
  const main = $('#main');
  if (!S) main.innerHTML = homeView();
  else if (S.phase === 'lobby') main.innerHTML = lobbyView();
  else main.innerHTML = gameView();
  // redraw the pop-up only when it changes, so its entrance doesn't replay on every update
  const layer = $('#layer'), key = flash ? JSON.stringify(flash) + pref.lang : '';
  if (layer.dataset.key !== key) { layer.dataset.key = key; layer.innerHTML = overlayHtml();
    $('#ovClose')?.addEventListener('click', closeOverlay);
    $('#overlay')?.addEventListener('click', (e) => e.target.id === 'overlay' && closeOverlay());
  }

  for (const id in kept) { const el = $('#' + id); if (el) el.value = kept[id]; }
  if (active && $('#' + active)) $('#' + active).focus({ preventScroll: true });
  else if (focusInput && !flash && ($('#clue') || $('#guess'))) { ($('#clue') || $('#guess')).focus({ preventScroll: true }); focusInput = false; }
  window.scrollTo(0, scrollY);
  if (key && document.activeElement?.id !== 'ovClose') $('#ovClose')?.focus();
  bind();
  tickTimer();
}

function bind() {
  const on = (sel, ev, fn) => $$(sel).forEach((el) => el.addEventListener(ev, fn));
  on('#create', 'click', () => join(''));
  on('#joinBtn', 'click', () => join($('#code').value));
  on('#code', 'keydown', (e) => e.key === 'Enter' && join($('#code').value));
  on('#joinHash', 'click', () => join(location.hash.slice(1)));
  on('#name', 'input', (e) => { pref.name = e.target.value; localStorage.setItem('name', pref.name); });
  on('[data-av]', 'click', (e) => {
    pref.avatar = e.currentTarget.dataset.av; localStorage.setItem('avatar', pref.avatar);
    if (S) socket.emit('avatar', pref.avatar); else render();
    SFX.pop();
  });
  on('#share', 'click', shareRoom);
  on('[data-kick]', 'click', (e) => socket.emit('kick', e.currentTarget.dataset.kick));
  on('[data-step]', 'click', (e) => socket.emit('settings', { undercovers: S.settings.undercovers + +e.currentTarget.dataset.step }));
  on('#mw', 'click', () => socket.emit('settings', { mrWhite: !S.settings.mrWhite }));
  on('[data-set]', 'click', (e) => socket.emit('settings', { [e.currentTarget.dataset.set]: e.currentTarget.dataset.val }));
  on('#start', 'click', () => socket.emit('start'));
  on('#again', 'click', () => socket.emit('start'));
  on('#lobby', 'click', () => socket.emit('backToLobby'));
  on('#leave', 'click', leave);
  on('#secret', 'click', () => {
    wordShown = !wordShown;
    clearTimeout(wordTimer);
    if (wordShown) wordTimer = setTimeout(() => { wordShown = false; render(); }, 5000); // hide again for privacy
    render();
  });
  on('#clueForm', 'submit', (e) => { e.preventDefault(); const v = $('#clue').value.trim(); if (v) socket.emit('clue', v); });
  on('#guessForm', 'submit', (e) => { e.preventDefault(); const v = $('#guess').value.trim(); if (v) socket.emit('guess', v); });
  on('[data-vote]', 'click', (e) => { socket.emit('vote', e.currentTarget.dataset.vote); buzz(30); });
  on('[data-react]', 'click', (e) => socket.emit('react', e.currentTarget.dataset.react));
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && flash) closeOverlay(); });

// ---------- countdown (updates in place, no re-render) ----------
let lastSec = null;
function tickTimer() {
  const el = $('#timer');
  if (!el || !S?.deadline) return;
  const total = S.phase === 'vote' ? S.settings.voteTime : S.phase === 'guess' ? 45 : S.settings.clueTime;
  const left = Math.max(0, (S.deadline - (Date.now() + clockOffset)) / 1000);
  const secs = Math.ceil(left);
  $('.secs', el).textContent = secs + 's';
  $('.bar i', el).style.width = Math.min(100, (left / total) * 100) + '%';
  el.classList.toggle('low', secs <= 10);
  const myMoment = (S.phase === 'clues' && S.turn === S.you) || (S.phase === 'vote' && P(S.you)?.alive && !S.myVote) || (S.phase === 'guess' && S.guesserId === S.you);
  if (myMoment && secs <= 5 && secs > 0 && secs !== lastSec) SFX.tick();
  lastSec = secs;
}
setInterval(tickTimer, 250);

render();
})();
