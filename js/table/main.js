// The table (TV) is the authoritative host: it owns the game state, checks
// every move with the pure engine, and sends each phone the public state plus
// that phone's own hand.

import { APP_ID, SOUNDS, SITE_ROOT, peerOptions } from '../config.js';
import { createSoundPlayer } from '../audio/player.js';
import { tableCues } from '../audio/cues.js';
import { hostRoom } from '../net/room.js';
import { transportFromUrl } from '../net/transports.js';
import {
  createGame, addPlayer, renamePlayer, removePlayer, setSetting, startGame, nextHand, act, timeout, resetToLobby,
  publicView, playerView, pending, restoreGame, cleanOps, timerLabel, targetLabel, rulesLabel, rulesFor, RULE_OPTIONS,
  MIN_PLAYERS, MAX_PLAYERS, TIMER_OPTIONS, TARGET_OPTIONS,
} from '../game/engine.js';
import { cardLabel, isCardId } from '../game/cards.js';
import { meldName } from '../game/rules.js';
import { chooseBotAction } from '../bot/bot.js';
import { cardHtml, backHtml, fanHtml, meldHtml, escapeHtml, BOT_ICON } from '../ui/card-view.js';
import qrcode from '../../vendor/qrcode.mjs';

const params = new URLSearchParams(location.search);
const forcedCode = params.get('code');
// Watch mode (?bots=2..6): an all-bot game for testing. No room, nothing saved.
const WATCH = Math.min(MAX_PLAYERS, Number(params.get('bots')) || 0) >= 2 ? Math.min(MAX_PLAYERS, Number(params.get('bots'))) : 0;
const STORE_KEY = `${APP_ID}:host${forcedCode ? ':' + forcedCode : ''}`;
const BOT_NAMES = ['Robo Gino', 'Robo Lucia', 'Robo Marco', 'Robo Sofia', 'Robo Paolo', 'Robo Chiara'];
const OFFLINE_GRACE_MS = 120000; // a disconnected player the game is waiting on is timed out after this
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ state

let game = createGame();
let seats = {}; // clientId -> playerId
let nextPid = 0;
let room = null;
let deadline = 0; // when whoever we're waiting on times out (0 = never)
let deadlineSeq = -1;
let deadlineTotal = 0;
let warned = 0;

function save() {
  if (WATCH) return;
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ code: room?.code, game, seats, nextPid })); } catch {}
}
function load() {
  if (params.has('fresh')) return null;
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch { return null; }
}

const playerOf = (pid) => game.players.find((p) => p.id === pid);
const nameOf = (pid) => playerOf(pid)?.name ?? 'Someone';
const isBot = (pid) => !!playerOf(pid)?.bot;
const clientOf = (pid) => Object.keys(seats).find((c) => seats[c] === pid);
const isOnline = (pid) => isBot(pid) || WATCH || !!(clientOf(pid) && room?.isConnected(clientOf(pid)));

// ------------------------------------------------------------------ boot

async function boot() {
  if (WATCH) return bootWatch();
  const saved = load();
  if (saved?.game) {
    game = restoreGame(saved.game);
    seats = saved.seats || {};
    nextPid = saved.nextPid || 0;
  }
  try {
    room = await hostRoom({
      appId: APP_ID,
      code: forcedCode || saved?.code,
      transport: transportFromUrl(location.search, peerOptions()),
      accept: (clientId) => {
        if (seats[clientId]) return true;
        if (game.phase !== 'lobby') return 'This game has already started. Ask the table to go back to the lobby to join.';
        if (game.players.length >= MAX_PLAYERS) return `The table is full (${MAX_PLAYERS} players).`;
        return true;
      },
    });
  } catch (e) {
    $('boot').textContent = `Couldn't open the room: ${e.message}. Check your internet connection and reload.`;
    $('boot').classList.add('error');
    return;
  }
  $('boot').hidden = true;
  room.on('join', onJoin);
  room.on('leave', () => commit());
  room.on('message', onMessage);
  room.on('status', (s) => {
    $('netStatus').hidden = s === 'online';
    $('netStatus').textContent = 'Reconnecting to the internet… players already in can keep playing';
  });
  setupLobby();
  commit();
  setInterval(tick, 250);
}

function bootWatch() {
  $('boot').hidden = true;
  for (let i = 0; i < WATCH; i++) game = addPlayer(game, { id: `b${i + 1}`, name: BOT_NAMES[i], bot: 'normal' });
  if (params.has('target')) game = setSetting(game, 'target', Number(params.get('target')));
  setupLobbyControls();
  $('sideCode').textContent = 'watch mode';
  game = startGame(game).state;
  commit();
  setInterval(tick, 250);
}

// ------------------------------------------------------------------ network

function onJoin(clientId, hello) {
  const name = hello?.name;
  if (!seats[clientId]) {
    const pid = `p${++nextPid}`;
    seats[clientId] = pid;
    game = addPlayer(game, { id: pid, name });
  } else if (name && name !== nameOf(seats[clientId])) {
    game = renamePlayer(game, seats[clientId], name);
  }
  commit();
}

function onMessage(clientId, msg) {
  const pid = seats[clientId];
  if (!pid || !msg) return;
  switch (msg.type) {
    case 'act': {
      const a = sanitize(msg.action);
      const r = a ? act(game, pid, a) : { ok: false, error: 'Unknown move.' };
      if (!r.ok) {
        room.send(clientId, { type: 'error', message: r.error });
        sendState(clientId); // resync their view
        return;
      }
      game = r.state;
      commit();
      break;
    }
    case 'sync':
      sendState(clientId);
      break;
    case 'leave':
      if (game.phase === 'lobby') {
        game = removePlayer(game, pid);
        delete seats[clientId];
        room.kick(clientId, 'You left the table.');
        commit();
      }
      break;
  }
}

function sanitize(a) {
  if (!a || typeof a !== 'object') return null;
  switch (a.type) {
    case 'draw': return { type: 'draw', from: a.from === 'discard' ? 'discard' : 'stock' };
    case 'putBack': return { type: 'putBack' };
    case 'turn': {
      const ops = cleanOps(a.ops);
      if (!ops || !isCardId(a.discard)) return null;
      return { type: 'turn', ops, discard: a.discard };
    }
  }
  return null;
}

function sendState(clientId) {
  const pid = seats[clientId];
  if (!pid || !room) return;
  room.send(clientId, { type: 'state', state: playerView(game, pid), remainingMs: deadline ? Math.max(0, deadline - Date.now()) : null, totalMs: deadlineTotal });
}

/** After every change: clock, save, redraw, tell every phone, nudge the bots. */
function commit() {
  updateDeadline();
  save();
  render();
  if (room) for (const c of Object.keys(seats)) sendState(c);
  scheduleBots();
}

// ------------------------------------------------------------------ clock

function updateDeadline() {
  // The clock covers a whole turn: drawing doesn't reset it.
  const p = pending(game);
  const turnKey = p ? `${game.matchNumber}:${game.round}:${game.turn.n}` : null;
  if (deadlineSeq === turnKey && !settingsChanged) return;
  settingsChanged = false;
  deadlineSeq = turnKey;
  warned = 0;
  const t = game.settings.timer;
  if (!p) { deadline = 0; deadlineTotal = 0; return; }
  if (t) {
    deadlineTotal = t * 1000;
    deadline = Date.now() + deadlineTotal;
  } else if (p.actors.every((a) => !isOnline(a))) {
    // No timer, but everyone we're waiting on is offline: don't stall forever.
    deadlineTotal = OFFLINE_GRACE_MS;
    deadline = Date.now() + OFFLINE_GRACE_MS;
  } else {
    deadline = 0;
    deadlineTotal = 0;
  }
}
let settingsChanged = false;

function tick() {
  // A player dropping offline with the timer off starts the grace clock.
  if (game.phase === 'playing' && !game.settings.timer) {
    const p = pending(game);
    const allOff = !!p?.actors.length && p.actors.every((a) => !isOnline(a));
    if (allOff && !deadline) { settingsChanged = true; updateDeadline(); }
    else if (!allOff && deadline) { deadline = 0; deadlineTotal = 0; }
  }
  if (deadline && game.phase === 'playing') {
    const left = deadline - Date.now();
    if (left <= 0) {
      deadline = 0;
      game = timeout(game);
      commit();
      return;
    }
    const secs = Math.ceil(left / 1000);
    if (game.settings.timer && secs <= 5 && warned !== secs && secs % 2 === 1) {
      warned = secs;
      sfx.play('timerWarning');
    }
  }
  renderClock();
}

function renderClock() {
  const el = $('clock');
  if (!deadline || game.phase !== 'playing') return (el.hidden = true);
  const secs = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  el.hidden = false;
  el.textContent = secs >= 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : `0:${String(secs).padStart(2, '0')}`;
  el.classList.toggle('low', secs <= 10);
  el.title = game.settings.timer ? '' : 'Waiting on a disconnected player';
}

// ------------------------------------------------------------------ bots

let botTimer = null;
let botSeq = -1;
function scheduleBots() {
  if (game.phase !== 'playing') return;
  const p = pending(game);
  const bot = p?.actors.find(isBot);
  if (!bot || botSeq === game.seq) return;
  botSeq = game.seq;
  clearTimeout(botTimer);
  // Unhurried, roughly human pace so everyone can follow what the bot did.
  const base = p.kind === 'draw' ? 1500 : 2600;
  botTimer = setTimeout(() => {
    if (game.seq !== botSeq || game.phase !== 'playing') return;
    const a = chooseBotAction(game, bot);
    if (!a) return;
    const r = act(game, bot, a);
    if (r.ok) game = r.state;
    else game = timeout(game); // should never happen; never let a bot stall the table
    commit();
  }, base + Math.random() * 1000);
}

// ------------------------------------------------------------------ lobby

function setupLobby() {
  setupLobbyControls();
  if (!room) return;
  const url = new URL('../play/', location.href);
  url.searchParams.set('room', room.code);
  if (params.get('net') === 'local') url.searchParams.set('net', 'local');
  if (params.get('relay') === '1') url.searchParams.set('relay', '1');
  const qr = qrcode(0, 'M');
  qr.addData(url.href);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true, alt: `Join link ${url.href}` });
  $('qr').innerHTML = svg;
  $('settingsQr').innerHTML = svg; // same code in the in-game settings, for anyone who lost the link
  const short = new URL('../play/', location.href);
  $('joinUrl').textContent = short.host + short.pathname;
  $('settingsJoinUrl').textContent = short.host + short.pathname;
  $('settingsCode').textContent = room.code;
  $('roomCode').innerHTML = [...room.code].map((c) => `<span>${c}</span>`).join('');
  $('sideCode').textContent = room.code;
}

function setupLobbyControls() {
  const timerButtons = TIMER_OPTIONS.map((s) => `<button role="radio" data-s="${s}">${timerLabel(s)}</button>`).join('');
  $('timerOptions').innerHTML = timerButtons;
  $('gameTimerOptions').innerHTML = timerButtons;
  for (const id of ['timerOptions', 'gameTimerOptions']) {
    $(id).addEventListener('click', (e) => {
      const b = e.target.closest('button[data-s]');
      if (!b) return;
      game = setSetting(game, 'timer', Number(b.dataset.s));
      settingsChanged = true;
      commit();
    });
  }
  $('rulesOptions').innerHTML = RULE_OPTIONS.map((r) => `<button role="radio" data-v="${r}">${r === 'house' ? 'House' : 'Classic'}</button>`).join('');
  $('rulesOptions').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    game = setSetting(game, 'rules', b.dataset.v);
    commit();
  });
  $('targetOptions').innerHTML = TARGET_OPTIONS.map((t) => `<button role="radio" data-v="${t}">${t ? t : 'One hand'}</button>`).join('');
  $('targetOptions').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]');
    if (!b) return;
    game = setSetting(game, 'target', Number(b.dataset.v));
    commit();
  });
  $('addBotBtn').addEventListener('click', () => {
    if (game.players.length >= MAX_PLAYERS) return;
    const used = new Set(game.players.map((p) => p.name));
    const name = BOT_NAMES.find((n) => !used.has(n)) || 'Robo';
    game = addPlayer(game, { id: `p${++nextPid}`, name, bot: 'normal' });
    commit();
  });
  $('lobbyPlayers').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-kick]');
    if (!b) return;
    const pid = b.dataset.kick;
    const c = clientOf(pid);
    if (c) { room?.kick(c, 'The table removed you.'); delete seats[c]; }
    game = removePlayer(game, pid);
    commit();
  });
  $('startBtn').addEventListener('click', () => {
    enableSound();
    const r = startGame(game);
    if (!r.ok) return banner(r.error, 'bad');
    game = r.state;
    requestWakeLock();
    commit();
  });
  $('resetBtn').addEventListener('click', () => {
    if (!confirmTwice($('resetBtn'), 'Tap again for a new code')) return;
    try { localStorage.removeItem(STORE_KEY); } catch {}
    const u = new URL(location.href);
    u.searchParams.set('fresh', '1');
    location.replace(u.href);
  });
  $('nextBtn').addEventListener('click', () => {
    const r = game.phase === 'over' ? startGame(game) : nextHand(game);
    if (r.ok) { game = r.state; commit(); }
  });
  $('toLobbyBtn').addEventListener('click', () => {
    if (game.phase === 'roundOver' && !confirmTwice($('toLobbyBtn'), 'Tap again: end this match')) return;
    game = resetToLobby(game);
    commit();
  });
  $('menuBtn').addEventListener('click', () => {
    if (!confirmTwice($('menuBtn'), 'Tap again: end this game')) return;
    $('settingsPanel').hidden = true;
    game = resetToLobby(game);
    commit();
  });
  $('settingsBtn').addEventListener('click', () => {
    const p = $('settingsPanel');
    p.hidden = !p.hidden;
    $('settingsBtn').setAttribute('aria-expanded', String(!p.hidden));
    clearTimeout(p._t);
    if (!p.hidden) p._t = setTimeout(() => (p.hidden = true), 30000); // long enough to scan the QR
  });
}

/** Destructive buttons need a second tap within 4 seconds. */
function confirmTwice(btn, armedText) {
  if (btn.dataset.armed) {
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.label;
    return true;
  }
  btn.dataset.label = btn.textContent;
  btn.dataset.armed = '1';
  btn.textContent = armedText;
  setTimeout(() => {
    if (!btn.dataset.armed) return;
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.label;
  }, 4000);
  return false;
}

let wakeLock = null;
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    }
  } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && game.phase !== 'lobby') requestWakeLock();
});
document.addEventListener('click', requestWakeLock, { once: true });

// ------------------------------------------------------------------ render

let lastView = null;
let seenCards = new Set(); // cards already on the table at the last render
let glowMelds = new Set(); // melds touched by the last turn
let glowTimer = null;

function render() {
  const v = publicView(game);
  const inLobby = v.phase === 'lobby';
  $('lobby').hidden = !inLobby || WATCH;
  $('game').hidden = inLobby;
  if (inLobby) renderLobby(v);
  else renderGame(v);
  renderHandOver(v);
  announce(lastView, v);
  for (const c of tableCues(lastView, v)) sfx.play(c.sound, { delay: c.delay ?? 0 });
  lastView = v;
}

function setSeg(id, value) {
  for (const b of $(id).querySelectorAll('button')) b.setAttribute('aria-checked', String(b.dataset.v === value || b.dataset.s === value));
}

function renderLobby(v) {
  const n = v.players.length;
  $('playerCount').textContent = `${n}/${MAX_PLAYERS}`;
  const rows = v.players.map((p) => {
    const online = isOnline(p.id);
    const icon = p.bot ? BOT_ICON : `<span class="dot ${online ? 'on' : 'off'}"></span>`;
    const score = p.wins ? `<span class="score">${p.wins} win${p.wins === 1 ? '' : 's'}</span>` : '';
    return `<li class="${p.bot ? 'bot-row' : ''}">${icon}<span class="pname">${escapeHtml(p.name)}</span>${score}<button class="kick" data-kick="${p.id}" aria-label="Remove ${escapeHtml(p.name)}">✕</button></li>`;
  });
  if (n < MIN_PLAYERS) rows.push(`<li class="empty">Waiting for players…</li>`);
  const html = rows.join('');
  if ($('lobbyPlayers').dataset.html !== html) {
    $('lobbyPlayers').innerHTML = html;
    $('lobbyPlayers').dataset.html = html;
  }
  setSeg('targetOptions', String(v.settings.target));
  setSeg('rulesOptions', v.settings.rules);
  $('rulesHelp').textContent = v.settings.rules === 'house'
    ? 'Runs need 4+. After you open you can take cards off the table for new melds. No taking the discard until the turn after you open.'
    : 'Runs need 3+. No taking cards off the table. You can take the discard before opening only to open with it.';
  setSeg('timerOptions', String(v.settings.timer));
  $('addBotBtn').disabled = n >= MAX_PLAYERS;
  $('startBtn').disabled = n < MIN_PLAYERS;
  $('lobbyHint').textContent = n < MIN_PLAYERS
    ? 'Scala 40 needs 2 to 6 players. Short on people? Add a bot.'
    : `Two decks and four jokers. 13 cards each; open with 40 points. ${rulesLabel(v.settings.rules)}.`;
}

function renderGame(v) {
  renderSide(v);
  renderFelt(v);
  renderPiles(v);
  renderStatus(v);
  $('rulesTag').textContent = `${rulesLabel(v.settings.rules)} · Hand ${v.round} · ${targetLabel(v.settings.target)}`;
  const R = rulesFor(v.settings.rules);
  $('legend').innerHTML = `Open with <b>40</b> · sets 3+ · runs <b>${R.minRun}+</b> · aces 11 (1 in A-2-3) · J Q K 10${R.steal ? ' · after opening you can take table cards for new melds' : ''}`;
  $('targetTag').textContent = v.settings.target ? `· out at ${v.settings.target}` : '';
  setSeg('gameTimerOptions', String(v.settings.timer));
}

function renderSide(v) {
  const target = v.settings.target;
  $('sideSeats').classList.toggle('compact', v.order.length > 4);
  $('sideSeats').innerHTML = v.order.map((pid) => {
    const p = v.players.find((x) => x.id === pid);
    const turn = v.turn?.pid === pid;
    const icon = p.bot ? BOT_ICON : `<span class="dot ${isOnline(pid) ? 'on' : 'off'}"></span>`;
    const badge = p.out ? '<span class="role out">Out</span>'
      : p.opened ? '<span class="role opened">✓ Opened</span>'
        : '<span class="role closed">Needs 40</span>';
    const pct = target ? Math.min(100, Math.round((p.score / target) * 100)) : 0;
    const bar = target ? `<div class="bar" title="${p.score} of ${target}"><i style="width:${pct}%"></i></div>` : '';
    const doing = turn ? `<span class="doing">${v.turn.drawn ? 'melding' : 'drawing'}</span>` : '';
    return `<div class="side-seat ${turn ? 'acting' : ''} ${p.out ? 'is-out' : ''} ${isOnline(pid) ? '' : 'offline'}">`
      + `<div class="name">${icon}<span>${escapeHtml(p.name)}</span>${doing}</div>`
      + `<div class="meta">${badge}<span class="score">${p.score}${target ? `<small>/${target}</small>` : ''} pts</span></div>`
      + bar
      + (p.out ? '' : `<div class="count-row">${fanHtml(p.count)}<span class="n">${p.count} card${p.count === 1 ? '' : 's'}</span></div>`)
      + `</div>`;
  }).join('');
}

function renderFelt(v) {
  const now = new Set(v.melds.flatMap((m) => m.cards));
  const fresh = new Set([...now].filter((c) => lastView?.phase === 'playing' && lastView.round === v.round && !seenCards.has(c)));
  seenCards = now;
  const e = v.lastEvent;
  if (lastView && e && e.seq !== lastView.lastEvent?.seq && e.type === 'turn' && e.touched?.length) {
    glowMelds = new Set(e.touched);
    clearTimeout(glowTimer);
    glowTimer = setTimeout(() => { glowMelds = new Set(); for (const el of document.querySelectorAll('.felt .meld.glow')) el.classList.remove('glow'); }, 4000);
  }
  const zones = v.active.map((pid) => {
    const p = v.players.find((x) => x.id === pid);
    const mine = v.melds.filter((m) => m.owner === pid);
    const body = mine.length
      ? mine.map((m) => meldHtml(m, { fresh, cls: glowMelds.has(m.id) ? 'glow' : '' })).join('')
      : `<div class="zone-empty">${p.opened ? 'No melds' : 'Not open yet'}</div>`;
    return `<section class="zone ${v.turn?.pid === pid ? 'acting' : ''}"><h5>${escapeHtml(p.name)}</h5><div class="zone-melds">${body}</div></section>`;
  });
  const felt = $('felt');
  felt.style.setProperty('--cols', v.active.length <= 2 ? 1 : v.active.length <= 4 ? 2 : 3);
  felt.innerHTML = zones.join('');
  fitFelt();
}

/** Shrink the cards until every meld fits on screen. */
function fitFelt() {
  const felt = $('felt');
  const vh = window.innerHeight / 100;
  let cw = 9.5;
  felt.style.setProperty('--cw', `${cw * vh}px`);
  while (cw > 3.6 && (felt.scrollHeight > felt.clientHeight + 2 || [...felt.querySelectorAll('.zone')].some((z) => z.scrollWidth > z.clientWidth + 2))) {
    cw -= 0.4;
    felt.style.setProperty('--cw', `${cw * vh}px`);
  }
}
window.addEventListener('resize', () => { if (game.phase !== 'lobby') fitFelt(); });

function renderPiles(v) {
  const stack = Math.min(3, v.stockCount);
  $('stock').innerHTML = v.stockCount
    ? Array.from({ length: stack }, (_, i) => backHtml(`s${i}`)).join('') + `<div class="count">${v.stockCount}</div>`
    : '<div class="empty-pile">Empty</div>';
  $('discard').innerHTML = v.discardTop
    ? (v.discardCount > 1 ? backHtml('under') : '') + cardHtml(v.discardTop, { cls: lastView?.discardTop !== v.discardTop ? 'fresh top' : 'top' })
    : '<div class="empty-pile">Empty</div>';
  $('lastMove').innerHTML = lastMoveText(v);
}

function lastMoveText(v) {
  const e = v.lastEvent;
  if (!e) return '';
  const n = (pid) => `<b>${escapeHtml(nameOf(pid))}</b>`;
  if (e.type === 'deal') return `Hand ${e.round} dealt · ${n(e.pid)} goes first`;
  if (e.type === 'draw') return e.from === 'discard' ? `${n(e.pid)} took ${cardLabel(e.card)} from the discard pile` : `${n(e.pid)} drew from the deck`;
  if (e.type === 'putBack') return `${n(e.pid)} put ${cardLabel(e.card)} back`;
  if (e.type === 'turn') {
    const bits = [];
    if (e.opened) bits.push(`opened with ${e.openPoints} points`);
    else if (e.newMelds?.length) bits.push(`laid ${e.newMelds.length === 1 ? 'a meld' : `${e.newMelds.length} melds`}`);
    if (e.added) bits.push(`added ${e.added} card${e.added === 1 ? '' : 's'}`);
    if (e.swaps) bits.push(`swapped ${e.swaps === 1 ? 'a joker' : `${e.swaps} jokers`}`);
    if (e.taken) bits.push(`took ${e.taken} card${e.taken === 1 ? '' : 's'} from the table`);
    bits.push(`discarded ${cardLabel(e.discard)}`);
    return `${n(e.pid)} ${bits.join(', ')}${e.timedOut ? ' (time ran out)' : ''}`;
  }
  return '';
}

function renderStatus(v) {
  let s = '';
  if (v.phase === 'playing' && v.turn) {
    const who = `<em>${escapeHtml(nameOf(v.turn.pid))}</em>`;
    const p = v.players.find((x) => x.id === v.turn.pid);
    const steps = ['Draw', 'Meld', 'Discard'].map((t, i) => `<span class="st ${(v.turn.drawn ? 1 : 0) === i ? 'now' : (v.turn.drawn && i === 0) ? 'done' : ''}">${i + 1} ${t}</span>`).join('');
    const sub = v.turn.drawn && !p.opened ? 'needs 40 to open' : '';
    s = `${who} <span class="steps-inline">${steps}</span> <span class="sub">${sub}</span>`;
  } else if (v.phase === 'roundOver') s = 'Hand over';
  else if (v.phase === 'over') s = 'Match over';
  $('status').innerHTML = s;
}

function renderHandOver(v) {
  const show = v.phase === 'roundOver' || v.phase === 'over';
  $('handOver').hidden = !show;
  if (!show) return;
  const r = v.roundResult;
  const over = v.phase === 'over';
  const target = v.settings.target;
  $('hoIcon').textContent = over ? '🏆' : r?.winner ? '🎉' : '🤝';
  if (over) {
    $('hoTitle').textContent = v.champion ? `${nameOf(v.champion)} wins!` : 'Match over';
    $('hoText').textContent = target
      ? `Last one standing under ${target}.${r?.winner ? ` ${nameOf(r.winner)} went out in the final hand.` : ''}`
      : r?.winner ? `${nameOf(r.winner)} went out first.` : 'The deck ran out.';
  } else {
    $('hoTitle').textContent = r?.winner ? `${nameOf(r.winner)} went out!` : 'The deck ran out';
    const ko = r?.knocked?.length ? ` ${r.knocked.map(nameOf).join(' and ')} reached ${target} and ${r.knocked.length > 1 ? 'are' : 'is'} out.` : '';
    $('hoText').textContent = `Hand ${r?.round ?? v.round} scores.${ko}`;
  }
  $('hoRows').innerHTML = (r?.rows || []).slice().sort((a, b) => a.total - b.total).map((row) => {
    const knocked = r.knocked.includes(row.pid);
    const cards = row.why === 'never opened'
      ? `<span class="muted">never opened · ${row.hand.length} cards</span>`
      : row.hand.length && row.pid !== r.winner
        ? `<div class="left-cards">${row.hand.map((c) => cardHtml(c)).join('')}</div>`
        : `<span class="muted">${escapeHtml(row.why)}</span>`;
    return `<tr class="${row.pid === r.winner ? 'winner' : ''} ${knocked ? 'knocked' : ''} ${row.pid === v.champion ? 'champ' : ''}">`
      + `<td>${escapeHtml(nameOf(row.pid))}${knocked ? ' <small>out</small>' : ''}</td>`
      + `<td>${cards}</td>`
      + `<td>${row.pen ? `+${row.pen}` : '0'}</td><td>${target ? `${row.total}` : row.total}</td></tr>`;
  }).join('');
  $('nextBtn').textContent = over ? 'New match' : 'Next hand';
  $('toLobbyBtn').textContent = 'Back to lobby';
  delete $('toLobbyBtn').dataset.armed;
}

// ------------------------------------------------------------------ banners

let bannerTimer = null;
function banner(text, tone = '') {
  const el = $('banner');
  el.textContent = text;
  el.className = `banner show ${tone}`;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => (el.className = `banner ${tone}`), 2600);
}

function announce(prev, v) {
  const e = v.lastEvent;
  if (!prev || !e || e.seq === prev.lastEvent?.seq || v.phase === 'lobby') return;
  const n = (pid) => nameOf(pid);
  if (e.type === 'deal') banner(`Hand ${e.round} · ${n(e.pid)} goes first`, 'good');
  else if (e.type === 'turn' && !e.handOver) {
    if (e.opened) banner(`${n(e.pid)} opens with ${e.openPoints}!`, 'good');
    else if (e.swaps) banner(`${n(e.pid)} grabbed a joker!`, 'good');
    else if (e.taken) banner(`${n(e.pid)} stole from the table!`, 'good');
    else if (e.timedOut) banner(`${n(e.pid)} ran out of time`, 'bad');
  }
}

// ------------------------------------------------------------------ sound

const sfx = createSoundPlayer({ manifest: SOUNDS, baseUrl: SITE_ROOT, where: 'table', storageKey: `${APP_ID}:sound:table` });

async function enableSound() {
  await sfx.unlock();
  renderSoundCtl();
}
function renderSoundCtl() {
  const ctl = $('soundCtl');
  ctl.classList.toggle('locked', !sfx.unlocked);
  ctl.classList.toggle('muted', sfx.unlocked && sfx.muted);
  $('soundBtn').title = !sfx.unlocked ? 'Enable sound' : sfx.muted ? 'Unmute' : 'Mute';
  $('volume').value = String(sfx.volume);
}
$('soundBtn').addEventListener('click', async () => {
  if (!sfx.unlocked) { await enableSound(); sfx.setMuted(false); }
  else sfx.setMuted(!sfx.muted);
  renderSoundCtl();
  sfx.play('place');
});
$('volume').addEventListener('input', (e) => sfx.setVolume(Number(e.target.value)));
$('volume').addEventListener('change', () => sfx.play('place'));
function firstTap(e) {
  if (e.target.closest?.('#soundBtn')) return;
  window.removeEventListener('pointerdown', firstTap, true);
  enableSound();
}
window.addEventListener('pointerdown', firstTap, true);
renderSoundCtl();
window.__sounds = sfx;

boot();
