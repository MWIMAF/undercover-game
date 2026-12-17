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

// ---------- state ----------
const socket = io();
let S = null, clockOffset = 0, wordShown = false, wordTimer = null;
let seen = { reveal: null, over: null, turn: null, clues: 0 };
let flash = null; // overlay to show: {type, ...}
let rerollArmed = false, rerollTimer = null; // reroll needs a second tap
let focusInput = false; // focus the clue box once when your turn starts
let logOpen = false, lastScreen = null;
// each of these plays an animation on the next redraw only
let firstHome = true, wipeWord = false, newClue = false;

// ---------- socket ----------
function nameError(msg) {
  const el = $('#nameErr');
  if (!el) return;
  el.textContent = msg;
  $('#name').setAttribute('aria-invalid', !!msg);
  if (msg) $('#name').focus();
}
function join(code) {
  const name = ($('#name')?.value ?? pref.name).trim();
  if (!name) return nameError(t('err_needName'));
  pref.name = name; localStorage.setItem('name', name);
  sessionStorage.setItem('room', code || '');
  socket.emit('join', { name, code, playerId, avatar: pref.avatar, lang: pref.lang });
}
function joinTyped() {
  const code = $('#code').value.trim();
  if (!code) { $('#code').focus(); return toast(t('err_needCode'), true); } // an empty code would create a room
  join(code);
}
let netTimer = null;
function offline() { clearTimeout(netTimer); netTimer = setTimeout(() => $('#net').classList.remove('hidden'), 800); }
socket.on('disconnect', offline);
socket.on('connect_error', offline);
socket.on('connect', () => {
  clearTimeout(netTimer); $('#net').classList.add('hidden');
  const code = S?.code || sessionStorage.getItem('room') || '';
  if (code && pref.name) socket.emit('join', { name: pref.name, code, playerId, avatar: pref.avatar, lang: pref.lang });
});
socket.on('errorMsg', (code) => {
  if (code === 'noRoom' || code === 'inProgress') {
    sessionStorage.removeItem('room');
    S = null; flash = null;
    history.replaceState(null, '', location.pathname);
    render();
  }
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
  else if (s.wordNo !== prev.wordNo) { // the host rerolled the words
    wordShown = false; seen.clues = 0; seen.turn = null; rerollArmed = false;
    if ($('#clue')) $('#clue').value = ''; // a half-typed clue was about the old word
    toast(t('rerolled')); SFX.pop(); buzz(80);
  }
  const turnKey = `${s.game}-${s.round}`;
  if (s.turn === s.you && seen.turn !== turnKey) { seen.turn = turnKey; focusInput = true; SFX.turn(); }
  if (s.phase === 'guess' && s.guesserId === s.you) focusInput = true;
  if (s.clues.length > seen.clues) { if (seen.clues) SFX.pop(); seen.clues = s.clues.length; newClue = true; }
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
const winText = (w) => ({ civilians: t('winCivilians'), impostors: t('winImpostors'), mrwhite: t('winMrwhite') })[w];
const secText = (n) => (n ? t('sec', { n }) : t('off'));

const ICONS = {
  share: '<path d="M12 15V3M7 8l5-5 5 5M5 13v8h14v-8"/>',
  sound: '<path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M17 9v6M21 6v12"/>',
  muted: '<path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M17 9.5l5 5M22 9.5l-5 5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M4 13l5 5L20 6"/>',
  minus: '<path d="M5 12h14"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
};
const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;

function toast(msg, bad) {
  $$('.toast').forEach((x) => x.remove());
  const el = document.createElement('div');
  el.className = 'toast' + (bad ? ' bad' : '');
  el.setAttribute('role', bad ? 'alert' : 'status');
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 3200);
}

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = document.createElement('div');
  box.className = 'confetti';
  const colors = ['#e3e2da', '#f5b83d', '#9fc7b8'];
  for (let i = 0; i < 60; i++) {
    const c = document.createElement('i');
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 1.8 + Math.random() * 1.4 + 's';
    c.style.animationDelay = Math.random() * .5 + 's';
    box.append(c);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 4000);
}

function floatReaction(id, emoji) {
  if (!S) return;
  const anchor = $(`[data-pid="${CSS.escape(id)}"]`);
  const r = anchor ? anchor.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight - 160, width: 0 };
  const el = document.createElement('div');
  el.className = 'floaty';
  el.innerHTML = `${emoji}<small>${esc(nameOf(id))}</small>`;
  document.body.append(el);
  el.style.left = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, r.left + r.width / 2 - el.offsetWidth / 2)) + 'px';
  el.style.top = Math.max(150, Math.min(innerHeight - 160, r.top)) + 'px';
  setTimeout(() => el.remove(), 2100);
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
  document.body.classList.toggle('has-chip', !!S && S.phase !== 'lobby');
  $('#skipLink').textContent = t('skip');
  $('#net').textContent = t('reconnecting');
  const sel = $('#langSel');
  sel.innerHTML = LANGS.map((l) => `<option value="${l}" ${l === pref.lang ? 'selected' : ''}>${l.toUpperCase()}</option>`).join('');
  sel.setAttribute('aria-label', 'Language / Bahasa');
  const sb = $('#soundBtn');
  sb.innerHTML = icon(pref.sound ? 'sound' : 'muted');
  sb.setAttribute('aria-pressed', pref.sound);
  sb.setAttribute('aria-label', t('sound'));
  const chip = $('#codeChip');
  chip.classList.toggle('hidden', !S || S.phase === 'lobby'); // the lobby already shows the code large
  if (S) { chip.innerHTML = `<b>${S.code}</b>${icon('share')}`; chip.setAttribute('aria-label', `${t('shareLink')} ${S.code}`); }
}
$('#langSel').onchange = (e) => { pref.lang = e.target.value; localStorage.setItem('lang', pref.lang); render(); };
$('#soundBtn').onclick = () => { pref.sound = !pref.sound; localStorage.setItem('sound', pref.sound ? 'on' : 'off'); renderHeader(); SFX.pop(); };
$('#codeChip').onclick = () => S && shareRoom();

// ---------- screens ----------
function avatarPicker(current, taken = new Set()) {
  return `<div class="sec tight"><div class="label" id="avLabel">${t('pickAvatar')}</div>
    <div class="avatars" role="group" aria-labelledby="avLabel">${AVATARS.map((a) => `<button type="button" data-av="${a}" aria-pressed="${a === current}" ${taken.has(a) ? 'disabled' : ''} aria-label="${a}">${a}</button>`).join('')}</div></div>`;
}

function homeView() {
  const code = location.hash.slice(1, 5).toUpperCase();
  const hand = [[t('exSame'), 'civilian'], [t('exSame'), 'civilian'], [t('exOdd'), 'undercover']];
  return `<div class="cols home">
    <section class="head hero">
      <h1>${t('heroTitle')}</h1>
      <p class="dim lead">${t('tagline')}</p>
      <div class="hand" role="img" aria-label="${esc(t('exLabel'))}">${hand.map(([w, r], i) => `
        <div class="paper ${r === 'undercover' ? 'odd' : ''}"><div class="word"><span class="bar ${firstHome ? 'wipe' : ''}" style="--n:${i}">${w}</span></div><div class="note">${role(r)}</div></div>`).join('')}</div>
    </section>
    <section class="col entry" aria-label="${t('createRoom')} / ${t('join')}">
      <div class="field"><label for="name">${t('yourName')}</label>
        <input class="input" id="name" maxlength="16" autocomplete="nickname" value="${esc(pref.name)}" aria-describedby="nameErr" />
        <p class="err" id="nameErr" role="alert"></p></div>
      ${avatarPicker(pref.avatar)}
      ${code ? `
        <button type="button" class="btn block big" id="joinHash">${t('joinRoom', { code: esc(code) })}</button>
        <div class="or">${t('or')}</div>
        <button type="button" class="btn alt block" id="create">${t('createRoom')}</button>` : `
        <button type="button" class="btn block big" id="create">${t('createRoom')}</button>
        <div class="or">${t('or')}</div>
        <div class="row"><div class="field grow"><label for="code">${t('roomCode')}</label>
          <input class="input code-in" id="code" maxlength="4" autocapitalize="characters" autocomplete="off" spellcheck="false" /></div>
          <button type="button" class="btn alt" id="joinBtn">${t('join')}</button></div>`}
    </section>
    <section class="sec rulebox"><h2>${t('howTo')}</h2>
      <ol class="rules"><li>${t('how1')}</li><li>${t('how2')}</li><li>${t('how3')}</li><li>${t('how4')}</li></ol></section>
  </div>`;
}

function playerList(opts = {}) {
  const s = S, isHost = s.hostId === s.you;
  return `<ul class="rows">${s.players.map((p) => {
    const facts = [
      p.id === s.hostId && `<span>${t('host')}</span>`,
      !p.connected && `<span>${t('offline')}</span>`,
      p.id === s.turn && `<span class="now">${t('speaking')}</span>`,
      s.phase === 'vote' && p.voted && `<span>${t('voted')}</span>`,
      p.role && `<span class="${p.role}">${role(p.role)}${p.word ? ': ' + esc(p.word) : ''}</span>`,
      p.streak >= 2 && `<span>${t('streak', { n: p.streak })}</span>`,
    ].filter(Boolean).join('');
    return `<li class="${p.alive || s.phase === 'lobby' ? '' : 'out'}">
      <span class="av" data-pid="${esc(p.id)}" aria-hidden="true">${p.avatar}</span>
      <div class="who"><div class="pname">${esc(p.name)}${p.id === s.you ? ` <span class="dim">(${t('you')})</span>` : ''}</div>
        ${facts ? `<div class="facts">${facts}</div>` : ''}</div>
      ${s.game ? `<span class="pts">${t('pts', { n: p.score })}</span>` : ''}
      ${opts.kick && isHost && p.id !== s.you ? `<button type="button" class="kick" data-kick="${esc(p.id)}" aria-label="${esc(t('kick', { name: p.name }))}">${icon('close')}</button>` : opts.kick && isHost ? '<span class="kick"></span>' : ''}
    </li>`;
  }).join('')}</ul>`;
}

function seg(name, values, current, label) {
  return `<div class="seg" role="group" aria-label="${esc(label)}">${values.map(([v, l]) =>
    `<button type="button" data-set="${name}" data-val="${v}" aria-pressed="${String(v) === String(current)}">${esc(l)}</button>`).join('')}</div>`;
}

function lobbyView() {
  const s = S, st = s.settings, isHost = s.hostId === s.you;
  const n = s.players.length, bad = st.undercovers + (st.mrWhite ? 1 : 0);
  const canStart = n >= 3 && bad < n - bad;
  const taken = new Set(s.players.filter((p) => p.id !== s.you).map((p) => p.avatar));
  const wide = (label, name, values) => `<div class="setting wide"><span>${label}</span>${seg(name, values, st[name], label)}</div>`;
  const times = (key, name, values) => wide(t('inSeconds', { label: t(key) }), name, values.map((v) => [v, v || t('off')]));
  const fact = (key, value) => `<div class="setting"><span class="dim">${t(key)}</span><span class="label">${value}</span></div>`;
  return `<div class="cols">
    <div class="col">
      <div class="paper ticket">
        <div><div class="note">${t('roomCode')}</div><div class="code">${s.code}</div></div>
        <button type="button" class="btn onpaper" id="share">${icon('share')}${t('shareLink')}</button>
      </div>
      <section class="sec tight"><h1 class="plain">${t(canStart ? 'lobbyReady' : 'lobbyTitle')} <span class="dim">${n}/20</span></h1>${playerList({ kick: true })}</section>
      <div class="dock"><div class="inner">
        ${isHost ? `${canStart ? '' : `<div class="wait">${n < 3 ? t('lobbyNeed') : t('err_tooManyBad')}</div>`}
          <button type="button" class="btn block big" id="start" ${canStart ? '' : 'disabled'}>${t('start')}</button>`
          : `<div class="wait">${t('waitingHost')}</div>`}
      </div></div>
    </div>
    <div class="col">
      ${avatarPicker(P(s.you)?.avatar, taken)}
      <section class="sec"><h2>${t('settings')}</h2><div>
        ${isHost ? `
        <div class="setting"><span>${t('undercovers')}</span>
          <span class="stepper"><button type="button" data-step="-1" aria-label="${t('fewer')}">${icon('minus')}</button><output aria-live="polite">${st.undercovers}</output><button type="button" data-step="1" aria-label="${t('more')}">${icon('plus')}</button></span></div>
        <div class="setting"><span>${t('mrWhite')}<br><span class="dim small">${t('mrWhiteHint')}</span></span>
          <button type="button" class="switch" role="switch" id="mw" aria-checked="${st.mrWhite}" aria-label="${t('mrWhite')}"></button></div>
        ${wide(t('wordPack'), 'pack', ['mix', 'normal', 'funny'].map((p) => [p, t('pack_' + p)]))}
        ${wide(t('wordLang'), 'lang', LANGS.map((l) => [l, I18N[l].langName]))}
        ${times('clueTimer', 'clueTime', [0, 30, 45, 60, 90])}
        ${times('voteTimer', 'voteTime', [0, 30, 60, 90])}`
      : fact('undercovers', st.undercovers) + fact('mrWhite', t(st.mrWhite ? 'on' : 'off')) + fact('wordPack', t('pack_' + st.pack))
        + fact('wordLang', I18N[st.lang].langName) + fact('clueTimer', secText(st.clueTime)) + fact('voteTimer', secText(st.voteTime))}
      </div></section>
      <button type="button" class="btn alt block" id="leave">${t('leave')}</button>
    </div>
  </div>`;
}

function secretCard() {
  const s = S;
  if (s.amMrWhite) {
    return `<div class="paper secret"><div class="note">${t('youAre')}</div><div class="word">Mr. White</div>${s.phase === 'guess' ? '' : `<div class="note">${t('mrWhiteHint2')}</div>`}</div>`;
  }
  return `<button type="button" class="paper secret" id="secret" aria-pressed="${wordShown}">
    <span class="note">${t('yourWord')}</span>
    <span class="word"><span class="bar ${wordShown ? (wipeWord ? 'wipe' : '') : 'on'}">${wordShown ? esc(s.myWord) : '&nbsp;'}</span></span>
    <span class="do">${t(wordShown ? 'tapHide' : 'tapReveal')}</span>
  </button>`;
}

// one row per player with their clues across rounds, so they are easy to compare
function cluesBoard() {
  const s = S;
  const speakers = s.players.filter((p) => s.clues.some((c) => c.id === p.id));
  const last = s.clues[s.clues.length - 1];
  const body = speakers.length ? `<ul class="rows clues">${speakers.map((p) => `
    <li class="${p.alive ? '' : 'out'}"><span class="av" aria-hidden="true">${p.avatar}</span>
      <div class="who"><div class="pname">${esc(p.name)}</div>
        <div class="said">${s.clues.filter((c) => c.id === p.id).map((c) =>
          `<span class="${c.text === null ? 'late' : ''} ${c === last && newClue ? 'new' : ''}"><small aria-label="${t('round', { n: c.round })}">${c.round}</small>${c.text === null ? t('skipped') : esc(c.text)}</span>`).join('')}</div></div></li>`).join('')}</ul>`
    : `<p class="dim">${t('noClues')}</p>`;
  return `<section class="sec tight"><h2>${t('clues')}</h2>${body}</section>`;
}

function statusBar() {
  const s = S;
  const phase = { clues: t('phaseClues'), vote: t('phaseVote'), guess: t('phaseGuess'), over: t('phaseOver') }[s.phase];
  return `<div class="status" id="status">
    <div class="where">${t('round', { n: s.round })}: ${phase}</div>
    ${s.deadline ? `<div class="secs" role="timer" aria-label="${t('timeLeft')}"></div>` : ''}
    ${s.counts && s.phase !== 'over' ? `<div class="dim small">${t('aliveCount', { a: s.counts.alive, b: s.counts.impostors })}</div>` : ''}
    ${s.deadline ? '<div class="track"><i></i></div>' : ''}
  </div>`;
}

function reactBar() {
  return `<div class="reacts" role="group" aria-label="${t('reactions')}">${REACTIONS.map((e) => `<button type="button" data-react="${e}" aria-label="${e}">${e}</button>`).join('')}</div>`;
}

function answerForm(formId, inputId, label, button, enterHint) {
  return `<form class="row" id="${formId}"><div class="field grow"><label for="${inputId}">${label}</label>
    <input class="input" id="${inputId}" maxlength="40" autocomplete="off" enterkeyhint="${enterHint}" /></div><button class="btn">${button}</button></form>`;
}

function gameView() {
  const s = S, me = P(s.you), isHost = s.hostId === s.you;
  const head = (title, text) => `<div class="head"><h1>${title}</h1>${text ? `<p class="dim">${text}</p>` : ''}</div>`;
  let main = '', dock = '';

  if (s.phase === 'clues') {
    const mine = s.turn === s.you;
    const spoke = new Set(s.clues.filter((c) => c.round === s.round).map((c) => c.id));
    main = `<section class="sec">
      ${mine ? head(t('yourTurn'), t('yourTurnHint')) : head(esc(t('waitingFor', { name: nameOf(s.turn) })))}
      <div class="order" aria-hidden="true">${s.order.map((id) => `<span class="av ${id === s.turn ? 'now' : spoke.has(id) ? 'done' : ''}" data-pid="${esc(id)}" title="${esc(nameOf(id))}">${avatarOf(id)}</span>`).join('')}</div>
    </section>`;
    dock = mine ? answerForm('clueForm', 'clue', t('clue'), t('send'), 'send') : reactBar();
  } else if (s.phase === 'vote') {
    const canVote = !!me?.alive;
    main = `<section class="sec">
      ${head(t('voteTitle'), !canVote ? t('youAreOut') : s.myVote ? esc(t('votedFor', { name: nameOf(s.myVote) })) : t('voteHint'))}
      <div class="ballot">${s.players.filter((p) => p.alive).map((p) => `
        <button type="button" data-vote="${esc(p.id)}" aria-pressed="${s.myVote === p.id}" ${!canVote || p.id === s.you ? 'disabled' : ''}>
          ${s.myVote === p.id ? `<span class="mark">${icon('check')}</span>` : ''}
          <span class="av lg" data-pid="${esc(p.id)}" aria-hidden="true">${p.avatar}</span>
          <span class="pname">${esc(p.name)}${p.id === s.you ? ` (${t('you')})` : ''}</span>
          <span class="facts">${p.voted ? t('voted') : ''}</span>
        </button>`).join('')}</div>
    </section>`;
    dock = reactBar();
  } else if (s.phase === 'guess') {
    const mine = s.guesserId === s.you;
    main = head(t('guessTitle'), mine ? t('guessMine') : esc(t('guessOther', { name: nameOf(s.guesserId) })));
    dock = mine ? answerForm('guessForm', 'guess', t('guess'), t('guessBtn'), 'go') : reactBar();
  } else if (s.phase === 'over') {
    main = `<section class="sec result">${head(winText(s.winner), t(me?.won ? 'youWon' : 'youLost'))}
      <div class="paper">${wordPair()}</div></section>
    ${scoreboard()}`;
    dock = isHost
      ? `<div class="row"><button type="button" class="btn big grow" id="again">${t('playAgain')}</button><button type="button" class="btn alt big" id="lobby">${t('backLobby')}</button></div>`
      : `<div class="wait">${t('waitHostNext')}</div>${reactBar()}`;
  }

  const playing = s.phase !== 'over', voting = s.phase === 'vote';
  return `<div class="cols">
    <div class="col">
      ${statusBar()}
      ${playing && me && !voting ? secretCard() : ''}
      ${main}
      <div class="dock" id="dock"><div class="inner">${dock}</div></div>
      ${playing ? cluesBoard() : ''}
      ${me && voting ? secretCard() : ''}
    </div>
    <div class="col">
      ${playing ? `<section class="sec tight"><h2>${t('players')}</h2>${playerList()}</section>` : cluesBoard()}
      <details id="log" ${logOpen ? 'open' : ''}><summary>${t('log')}</summary><div class="log">${s.log.slice().reverse().map(logLine).join('')}</div></details>
      <div class="sec">
        ${isHost && (s.phase === 'clues' || voting) ? `<button type="button" class="btn alt block ${rerollArmed ? 'armed' : ''}" id="reroll">${t(rerollArmed ? 'rerollConfirm' : 'reroll')}</button>` : ''}
        <button type="button" class="btn alt block" id="leave">${t('leave')}</button>
      </div>
    </div>
  </div>`;
}

function wordPair() {
  return `<dl class="words"><div><dt>${t('role_civilian')}</dt><dd>${esc(S.words.civilian)}</dd></div><div><dt>${t('role_undercover')}</dt><dd>${esc(S.words.undercover)}</dd></div></dl>`;
}

function scoreboard() {
  const ranked = S.players.slice().sort((a, b) => b.score - a.score);
  const topCatch = Math.max(0, ...S.players.map((p) => p.catches));
  const best = S.players.filter((p) => topCatch > 0 && p.catches === topCatch); // no badge on a tie
  return `<section class="sec tight"><h2>${t('scoreboard')}</h2><ol class="rows board">${ranked.map((p, i) => `
    <li><span class="rank">${i + 1}</span>
      <span class="av" data-pid="${esc(p.id)}" aria-hidden="true">${p.avatar}</span>
      <div class="who"><div class="pname">${esc(p.name)}${p.id === S.you ? ` <span class="dim">(${t('you')})</span>` : ''}</div>
        <div class="facts">${[
          p.role && `<span class="${p.role}">${role(p.role)}</span>`,
          `<span>${t('wins', { w: p.wins, g: p.games })}</span>`,
          p.streak >= 2 && `<span>${t('streak', { n: p.streak })}</span>`,
          best.length === 1 && p === best[0] && `<span>${t('badgeTip')}</span>`,
        ].filter(Boolean).join('')}</div></div>
      <span class="pts">${t('pts', { n: p.score })}${p.gained ? `<span class="plus">${t('gained', { n: p.gained })}</span>` : ''}</span>
    </li>`).join('')}</ol></section>`;
}

function logLine(e) {
  return `<div>${esc(t('log_' + e.k, { round: e.round, name: e.id ? nameOf(e.id) : '', role: e.role ? role(e.role) : '', guess: e.guess || '...', winner: winText(e.winner) }))}</div>`;
}

// ---------- overlay ----------
function tally(votes) {
  const byTarget = {};
  for (const [from, to] of Object.entries(votes)) (byTarget[to] = byTarget[to] || []).push(nameOf(from));
  const rows = Object.entries(byTarget).sort((a, b) => b[1].length - a[1].length);
  if (!rows.length) return '';
  return `<div class="tally"><p class="note">${t('voteBreakdown')}</p>${rows.map(([id, from]) =>
    `<div><b>${from.length}</b><b>${esc(nameOf(id))}</b><span class="note">${esc(t('votedBy', { names: from.join(', ') }))}</span></div>`).join('')}</div>`;
}

function overlayHtml() {
  if (!flash || !S) return '';
  let body = '';
  if (flash.type === 'reveal') {
    const out = flash.vote.out && P(flash.vote.out);
    body = (out ? `<div><h2 id="ovTitle">${esc(t('wasOut', { name: out.name }))}</h2>
        <div class="big ${out.role}"><span class="bar wipe">${role(out.role)}</span></div></div>`
      : `<h2 id="ovTitle" class="big">${t('tie')}</h2>`) + tally(flash.vote.votes);
  } else {
    const me = P(S.you);
    body = `<div><h2 id="ovTitle" class="big">${winText(S.winner)}</h2>
      <p class="label">${t(me?.won ? 'youWon' : 'youLost')}${me?.gained ? ` (${t('gained', { n: me.gained })})` : ''}</p></div>${wordPair()}`;
  }
  return `<div class="overlay" id="overlay" role="dialog" aria-modal="true" aria-labelledby="ovTitle"><div class="paper sheet">${body}
    <button type="button" class="btn onpaper block" id="ovClose">${t(flash.then === 'over' ? 'seeResult' : 'tapClose')}</button></div></div>`;
}

function closeOverlay() {
  flash = flash?.then === 'over' ? { type: 'over' } : null;
  render();
  if (!flash && document.activeElement === document.body) $('#main').focus({ preventScroll: true });
}

// ---------- render ----------
// finds the same control again after a redraw, so keyboard players keep their place
function focusSelector(el) {
  if (!el || el.id === 'main') return null;
  if (el.id) return '#' + CSS.escape(el.id);
  const data = [...el.attributes].filter((a) => a.name.startsWith('data-'));
  return data.length ? data.map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join('') : null;
}

function render() {
  const main = $('#main');
  const focused = main.contains(document.activeElement) ? focusSelector(document.activeElement) : null;
  const kept = {};
  for (const id of ['name', 'code', 'clue', 'guess']) { const el = $('#' + id); if (el) kept[id] = el.value; }
  const scrollY = window.scrollY, strip = $('.avatars')?.scrollLeft;
  const screen = S ? S.phase : 'home';

  renderHeader();
  main.innerHTML = !S ? homeView() : S.phase === 'lobby' ? lobbyView() : gameView();
  tickTimer(); // before anything measures the page, or the time bar would slide down from full
  // redraw the pop-up only when it changes, so its entrance doesn't replay on every update
  const layer = $('#layer'), key = flash ? JSON.stringify(flash) + pref.lang : '';
  if (layer.dataset.key !== key) {
    layer.dataset.key = key; layer.innerHTML = overlayHtml();
    $('#ovClose')?.addEventListener('click', closeOverlay);
    $('#overlay')?.addEventListener('click', (e) => e.target.id === 'overlay' && closeOverlay());
  }
  main.inert = $('#top').inert = !!flash;

  for (const id in kept) { const el = $('#' + id); if (el) el.value = kept[id]; }
  const answer = $('#clue') || $('#guess');
  if (focusInput && !flash && answer) { answer.focus({ preventScroll: true }); focusInput = false; }
  else if (focused && !flash) $(focused, main)?.focus({ preventScroll: true });
  const picker = $('.avatars'), picked = picker && $('[aria-pressed="true"]', picker);
  if (picker && strip !== undefined && screen === lastScreen) picker.scrollLeft = strip;
  else if (picked) picker.scrollLeft = picked.offsetLeft - picker.clientWidth / 2;
  window.scrollTo(0, screen === lastScreen ? scrollY : 0);
  lastScreen = screen;
  if (key && document.activeElement?.id !== 'ovClose') $('#ovClose')?.focus();
  firstHome = wipeWord = newClue = false;
  bind();
}

function bind() {
  const on = (sel, ev, fn) => $$(sel, $('#main')).forEach((el) => el.addEventListener(ev, fn));
  on('#create', 'click', () => join(''));
  on('#joinBtn', 'click', joinTyped);
  on('#code', 'keydown', (e) => e.key === 'Enter' && joinTyped());
  on('#joinHash', 'click', () => join(location.hash.slice(1, 5)));
  on('#name', 'input', (e) => { pref.name = e.target.value; localStorage.setItem('name', pref.name); nameError(''); });
  on('[data-av]', 'click', (e) => {
    pref.avatar = e.currentTarget.dataset.av; localStorage.setItem('avatar', pref.avatar);
    if (S) socket.emit('avatar', pref.avatar); else render();
    SFX.pop();
  });
  on('#share', 'click', shareRoom);
  on('#log', 'toggle', (e) => { logOpen = e.target.open; });
  on('[data-kick]', 'click', (e) => socket.emit('kick', e.currentTarget.dataset.kick));
  on('[data-step]', 'click', (e) => socket.emit('settings', { undercovers: S.settings.undercovers + +e.currentTarget.dataset.step }));
  on('#mw', 'click', () => socket.emit('settings', { mrWhite: !S.settings.mrWhite }));
  on('[data-set]', 'click', (e) => socket.emit('settings', { [e.currentTarget.dataset.set]: e.currentTarget.dataset.val }));
  on('#start', 'click', () => socket.emit('start'));
  on('#again', 'click', () => socket.emit('start'));
  on('#reroll', 'click', () => {
    clearTimeout(rerollTimer);
    rerollArmed = !rerollArmed;
    if (rerollArmed) rerollTimer = setTimeout(() => { rerollArmed = false; render(); }, 4000);
    else socket.emit('reroll');
    render();
  });
  on('#lobby', 'click', () => socket.emit('backToLobby'));
  on('#leave', 'click', leave);
  on('#secret', 'click', () => {
    wordShown = wipeWord = !wordShown;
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
  const el = $('#status');
  if (!el || !S?.deadline) return;
  const total = S.phase === 'vote' ? S.settings.voteTime : S.phase === 'guess' ? 45 : S.settings.clueTime;
  const left = Math.max(0, (S.deadline - (Date.now() + clockOffset)) / 1000);
  const secs = Math.ceil(left);
  $('.secs', el).textContent = secs;
  $('.track i', el).style.transform = `scaleX(${Math.min(1, left / total)})`;
  el.classList.toggle('low', secs <= 10);
  const myMoment = (S.phase === 'clues' && S.turn === S.you) || (S.phase === 'vote' && P(S.you)?.alive && !S.myVote) || (S.phase === 'guess' && S.guesserId === S.you);
  if (myMoment && secs <= 5 && secs > 0 && secs !== lastSec) SFX.tick();
  lastSec = secs;
}
setInterval(tickTimer, 250);

render();
})();
