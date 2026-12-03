// Phone controller. You plan your whole turn on the phone (lay melds, add to
// the table, swap jokers) using the same rules the table uses, so mistakes
// show up right away; nothing is sent until you discard. The table still
// checks the whole turn before accepting it.

import { APP_ID, SOUNDS, SITE_ROOT, peerOptions } from '../config.js';
import { createSoundPlayer } from '../audio/player.js';
import { phoneCues, isMyTurn } from '../audio/cues.js';
import { createHaptics } from '../ui/haptics.js';
import { transportFromUrl } from '../net/transports.js';
import { diagnose } from './diagnose.js';
import { joinRoom, normalizeCode } from '../net/room.js';
import { cardLabel, sortBySuit, sortByRank, isJoker } from '../game/cards.js';
import { analyzeMeld, simulateTurn, checkEndOfTurn, tryAdd, canSwap, meldName, jokerStandsFor, rulesFor, OPEN_POINTS } from '../game/rules.js';
import { timerLabel, rulesLabel } from '../game/engine.js';
import { cardHtml, meldHtml, escapeHtml, BOT_ICON } from '../ui/card-view.js';

const params = new URLSearchParams(location.search);
const slot = params.get('slot') || ''; // lets several tabs in one browser be different players
const SESSION_KEY = `${APP_ID}:session${slot ? ':' + slot : ''}`;
const NAME_KEY = `${APP_ID}:name${slot ? ':' + slot : ''}`;
const SORT_KEY = `${APP_ID}:sort`;
const $ = (id) => document.getElementById(id);

const sfx = createSoundPlayer({ manifest: SOUNDS, baseUrl: SITE_ROOT, where: 'phone', storageKey: `${APP_ID}:sound:phone` });
const haptics = createHaptics({ storageKey: `${APP_ID}:haptics` });
function cue(c) {
  if (!c) return;
  if (c.sound) sfx.play(c.sound, { delay: c.delay ?? 0 });
  if (c.haptic) haptics.fire(c.haptic);
  if (c.flash) flashYourTurn(c.flashText);
}
const unlockAudio = () => sfx.unlock();
window.addEventListener('pointerdown', unlockAudio, { once: true, capture: true });

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

let conn = null;
let S = null; // latest view from the table
let stateAt = 0;
let remainingAtReceipt = null;
let sortMode = store.get(SORT_KEY) || 'suit';
let sel = []; // selected cards, in the order you tapped them
let ops = []; // this turn's plan, not sent until you discard
let opsKey = ''; // which turn the plan belongs to
let choice = null; // a meld where your card could be added OR swapped for the joker
let message = null; // {text, tone}
let messageTimer = null;
let sentAt = 0; // a move is on its way to the table
let lastDrewShown = null; // so the drawn card only bounces once

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

// ------------------------------------------------------------------ join

function initJoin() {
  const session = store.get(SESSION_KEY);
  const roomParam = normalizeCode(params.get('room'));
  const nameParam = params.get('name');
  $('codeInput').value = roomParam || session?.room || '';
  $('nameInput').value = nameParam || store.get(NAME_KEY) || '';

  $('joinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = normalizeCode($('codeInput').value);
    const name = $('nameInput').value.trim();
    if (code.length !== 4) return ($('joinError').textContent = 'Room codes are 4 letters.');
    if (!name) return ($('joinError').textContent = 'Enter your name.');
    unlockAudio();
    start(code, name);
  });
  $('codeInput').addEventListener('input', (e) => (e.target.value = normalizeCode(e.target.value)));
  $('cancelJoin').addEventListener('click', () => {
    conn?.close();
    conn = null;
    store.del(SESSION_KEY);
    showDiag({ tone: 'wait', text: '' });
    setJoining(false);
  });

  show('join');
  if (session?.room && (!roomParam || roomParam === session.room)) return start(session.room, session.name);
  if (roomParam && nameParam && params.has('autojoin')) return start(roomParam, nameParam);
  if (roomParam) $('nameInput').focus();
}

function setJoining(on) {
  $('codeInput').disabled = on;
  $('nameInput').disabled = on;
  $('joinBtn').disabled = on;
  $('joinBtn').textContent = on ? 'Connecting…' : 'Join table';
  $('cancelJoin').hidden = !on;
  if (!on) $('diag').hidden = !$('diag').classList.contains('bad');
}

function start(code, name) {
  store.set(NAME_KEY, name);
  store.set(SESSION_KEY, { room: code, name });
  const u = new URL(location.href);
  u.searchParams.set('room', code);
  u.searchParams.delete('autojoin');
  history.replaceState(null, '', u);
  $('codeInput').value = code;
  $('nameInput').value = name;
  $('joinError').textContent = '';
  show('join');
  setJoining(true);
  conn = joinRoom({ appId: APP_ID, code, hello: { name }, slot, transport: transportFromUrl(location.search, peerOptions()) });
  conn.on('status', onStatus);
  conn.on('message', onMessage);
  showDiag(diagnose('connecting', null, { code }));
}

function leave() {
  store.del(SESSION_KEY);
  conn?.send({ type: 'leave' });
  setTimeout(() => conn?.close(), 150);
  const u = new URL(location.href);
  u.searchParams.delete('room');
  setTimeout(() => location.replace(u.href), 200);
}
$('leaveBtn').addEventListener('click', leave);

function showDiag(d) {
  for (const id of ['diag', 'waitDiag']) {
    const el = $(id);
    el.className = `diag ${d.tone}`;
    el.querySelector('.dot').className = `dot ${d.tone === 'ok' ? 'on' : d.tone === 'bad' ? 'off' : 'wait'}`;
    el.lastElementChild.textContent = d.text;
  }
  $('diag').hidden = !d.text;
  $('waitDiag').hidden = !d.text || d.tone === 'ok';
  $('offline').textContent = d.tone === 'bad' ? d.text : 'Reconnecting… your cards are safe.';
}

function onStatus(status, detail) {
  if (!conn) return;
  const online = status === 'connected';
  showDiag(diagnose(status, detail, { code: conn.code, lastError: conn.lastError, attempt: conn.attempt }));
  $('connDot').className = `dot ${online ? 'on' : status === 'rejected' ? 'off' : 'wait'}`;
  $('offline').hidden = online || !S;
  if (status === 'rejected') {
    store.del(SESSION_KEY);
    S = null;
    conn = null;
    show('join');
    setJoining(false);
    $('joinError').textContent = typeof detail === 'string' ? detail : '';
    return;
  }
  if (online) conn.send({ type: 'sync' });
  render();
}

function onMessage(msg) {
  if (msg.type === 'state') {
    const prev = S;
    S = msg.state;
    stateAt = Date.now();
    remainingAtReceipt = msg.remainingMs;
    sentAt = 0;
    syncPlan();
    render();
    for (const c of phoneCues(prev, S)) cue(c);
    noticeFromEvent(prev, S);
  } else if (msg.type === 'error') {
    sentAt = 0;
    say(msg.message, 'err', 6000);
    cue({ sound: 'commitError', haptic: 'double' });
    render();
  }
}

// ------------------------------------------------------------------ helpers

const me = () => S?.players.find((p) => p.id === S.you);
const nameOf = (pid) => (pid === S?.you ? 'You' : S?.players.find((p) => p.id === pid)?.name ?? 'Someone');
const turnKey = () => (S?.turn ? `${S.matchNumber}:${S.round}:${S.turn.n}` : '');
const myDraw = () => isMyTurn(S) && !S.turn.drawn;
const myPlay = () => isMyTurn(S) && S.turn.drawn;
const opened = () => !!me()?.opened;
const took = () => (myPlay() && S.turn.from === 'discard' ? S.turn.card : null);

const rules = () => rulesFor(S?.settings?.rules);
const minRun = () => rules().minRun;
/** House rules: you may take cards off the table this turn. */
const canSteal = () => myPlay() && opened() && rules().steal;
/** May you take the top discard right now? */
const canTakeDiscard = () => myDraw() && !!S.discardTop && (opened() || rules().discardBeforeOpen);

function ctx() {
  return { pid: S.you, hand: S.hand || [], melds: S.melds || [], opened: opened(), nextMeldId: S.nextMeldId, took: took(), rules: rules() };
}

/** The table as it would look with your planned moves (or as it is). */
function preview() {
  if (!S || S.phase !== 'playing') return null;
  if (!myPlay()) return { ok: true, hand: S.hand || [], loose: [], melds: S.melds || [], openPoints: 0, swapped: [], touched: new Set(), newMelds: [] };
  return simulateTurn(ctx(), ops);
}

/** Keep the plan only while it's still the same turn and still makes sense. */
function syncPlan() {
  if (!myPlay() || opsKey !== turnKey()) { ops = []; choice = null; }
  opsKey = turnKey();
  if (ops.length && !simulateTurn(ctx(), ops).ok) { ops = []; choice = null; }
  const pv = preview();
  const hand = [...(pv?.hand || S.hand || []), ...(pv?.loose || [])];
  sel = sel.filter((c) => hand.includes(c));
}

function send(action) {
  if (!conn || sentAt) return;
  sentAt = Date.now();
  conn.send({ type: 'act', action });
  choice = null;
  cue({ sound: 'snap', haptic: 'tick' });
  render();
  // If the table never answers (connection hiccup), unlock the buttons.
  setTimeout(() => { if (sentAt && Date.now() - sentAt >= 2900) { sentAt = 0; render(); } }, 3000);
}

function say(text, tone = 'note', ms = 4000) {
  message = { text, tone };
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { message = null; renderInfo(); }, ms);
  renderInfo();
}

function noticeFromEvent(prev, v) {
  const e = v.lastEvent;
  if (!prev || !e || e.seq === prev.lastEvent?.seq || v.phase !== 'playing') return;
  if (e.type === 'draw' && e.pid === v.you && v.drew) say(`You drew ${cardLabel(v.drew)}. It's marked NEW in your hand.`);
  else if (e.type === 'deal') say(e.pid === v.you ? 'New hand: you go first.' : `New hand: ${nameOf(e.pid)} goes first.`);
  else if (e.type === 'turn' && e.pid !== v.you && e.opened) say(`${nameOf(e.pid)} opened with ${e.openPoints}.`);
  else if (e.type === 'turn' && e.pid === v.you && e.timedOut) say('Time ran out: a card was drawn and discarded for you.', 'err', 6000);
  else if (e.type === 'turn' && e.pid === v.you && e.opened) say(`You opened with ${e.openPoints}! From your next turn you can add to any meld.`, 'note', 6000);
}

/** Why `card` can't be discarded right now (null = it can). */
function discardError(card) {
  if (!myPlay()) return 'It’s not your turn.';
  const c = ctx();
  return checkEndOfTurn(c, simulateTurn(c, ops), card);
}

/** Can you end your turn at all with what you've planned? If not, why not. */
function endTurnState(pv) {
  if (!myPlay() || !pv?.ok) return { ok: false, why: '' };
  const tk = took();
  const errs = pv.hand.map((card) => discardError(card));
  if (errs.some((e) => !e)) return { ok: true, why: '' };
  // Prefer a reason about the turn itself over "you can't throw back the card you took".
  const i = pv.hand.findIndex((card) => card !== tk);
  return { ok: false, why: errs[i >= 0 ? i : 0] || '' };
}

function stage(op) {
  ops.push(op);
  const r = simulateTurn(ctx(), ops);
  if (!r.ok) {
    ops.pop();
    say(r.error, 'err');
    cue({ sound: 'commitError', haptic: 'double' });
    return render();
  }
  sel = [];
  choice = null;
  message = null;
  cue({ sound: 'snap', haptic: 'tick' });
  if (op.op === 'swap') say(`Joker's yours. Use it in a meld this turn.`);
  if (op.op === 'take') say(`Took ${cardLabel(op.card)}. Use it in a new meld with your own cards.`);
  render();
}

// ------------------------------------------------------------------ render

function render() {
  if (!S) return;
  if (S.phase === 'lobby') return renderLobby();
  if (S.phase === 'roundOver' || S.phase === 'over') return renderOver();
  show('game');
  renderGame();
}

function renderLobby() {
  sel = [];
  ops = [];
  show('wait');
  $('waitIcon').className = 'spinner done';
  $('waitTitle').textContent = "You're in!";
  $('waitText').textContent = S.players.length < 2 ? 'Waiting for more players…' : 'Waiting for the table to start the game…';
  $('waitPlayers').innerHTML = S.players.map((p) => `<li class="${p.id === S.you ? 'me' : ''}">${p.bot ? BOT_ICON : '<span class="dot on"></span>'}${escapeHtml(p.name)}${p.id === S.you ? ' <small class="muted">(you)</small>' : ''}<span class="right">${p.wins ? `${p.wins} win${p.wins === 1 ? '' : 's'}` : ''}</span></li>`).join('');
  const st = S.settings;
  $('waitRules').textContent = `${rulesLabel(st.rules)} · ${st.target ? `play to ${st.target}` : 'one hand'} · timer ${timerLabel(st.timer).toLowerCase()} · open with ${OPEN_POINTS}`;
}

function renderOver() {
  show('over');
  const r = S.roundResult;
  const over = S.phase === 'over';
  const mine = r?.rows.find((x) => x.pid === S.you);
  if (over) {
    const won = S.champion === S.you;
    $('overIcon').textContent = won ? '🏆' : '🎉';
    $('overTitle').textContent = won ? 'You win the match!' : `${nameOf(S.champion)} wins the match`;
  } else {
    $('overIcon').textContent = r?.winner === S.you ? '🎉' : '🃏';
    $('overTitle').textContent = r?.winner === S.you ? 'You went out!' : r?.winner ? `${nameOf(r.winner)} went out` : 'The deck ran out';
  }
  const knocked = r?.knocked?.includes(S.you);
  $('overText').textContent = mine
    ? mine.pid === r.winner ? 'No points for you this hand.'
      : `${mine.why === 'never opened' ? 'You never opened: ' : ''}+${mine.pen} points this hand.${knocked ? ` You reached ${S.settings.target}, so you're out.` : ''}`
    : me()?.out ? "You're out of this match. Watching the rest." : '';
  $('overList').innerHTML = (r?.rows || []).slice().sort((a, b) => a.total - b.total).map((row) => `<li class="${row.pid === S.you ? 'me' : ''} ${r.knocked.includes(row.pid) ? 'knocked' : ''}">${escapeHtml(nameOf(row.pid))}<span class="right">${row.pen ? `+${row.pen}` : '—'} · <b>${row.total}</b></span></li>`).join('');
  $('overWait').textContent = over ? 'Waiting for the table to start a new match…' : 'Waiting for the table to deal the next hand…';
}

function renderGame() {
  const pv = preview();
  const g = $('game');
  g.classList.toggle('must-act', myDraw());
  g.classList.toggle('my-play', myPlay());
  $('offline').hidden = !conn || conn.status === 'connected';

  // One line about what YOU should do right now.
  let title = '';
  let sub = '';
  if (me()?.out) { title = "You're out of this match"; sub = 'Watching the rest'; }
  else if (myDraw()) { title = 'Your turn'; sub = 'Draw from the deck or take the discard'; }
  else if (myPlay()) {
    if (opened()) { title = 'Your turn'; sub = 'Meld or add to the table, then discard'; }
    else { title = `Open with ${OPEN_POINTS}`; sub = 'Lay melds worth 40, or just discard'; }
  } else if (S.turn) {
    title = `${nameOf(S.turn.pid)}’s turn`;
    sub = S.turn.drawn ? 'Playing…' : 'Drawing…';
  }
  $('turnText').textContent = title;
  $('subText').textContent = sub;

  renderSteps(pv);
  renderOthers();
  renderPiles();
  renderMelds(pv);
  renderInfo(pv);
  renderHand(pv);
  renderActions(pv);
  renderTimer();
}

/** Draw → Meld → Discard, with where you are right now. */
function renderSteps(pv) {
  const el = $('steps');
  if (!isMyTurn(S) || me()?.out) {
    const who = S.turn ? nameOf(S.turn.pid) : '';
    el.className = 'steps idle';
    el.innerHTML = S.turn ? `<span class="idle-txt"><b>${escapeHtml(who)}</b> is ${S.turn.drawn ? 'playing' : 'drawing'}</span>` : '';
    return;
  }
  const end = endTurnState(pv);
  const discardReady = myPlay() && sel.length === 1 && !discardError(sel[0]);
  const step = myDraw() ? 'draw' : discardReady ? 'discard' : 'meld';
  let meldSub = 'optional';
  if (myPlay() && !opened()) meldSub = pv.openPoints ? `${pv.openPoints} / ${OPEN_POINTS}` : `need ${OPEN_POINTS}`;
  else if (myPlay() && pv.loose?.length) meldSub = 'use taken card';
  else if (myPlay() && ops.length) meldSub = `${ops.length} move${ops.length === 1 ? '' : 's'}`;
  const discSub = myDraw() ? 'ends turn' : end.ok ? (discardReady ? 'tap Discard' : 'pick 1 card') : 'not yet';
  const pill = (key, n, label, sub, state) => `<div class="step ${state}"><span class="num">${state === 'done' ? '✓' : n}</span><span class="txt"><b>${label}</b><small>${escapeHtml(sub)}</small></span></div>`;
  const order = ['draw', 'meld', 'discard'];
  const at = order.indexOf(step);
  const st = (k) => (order.indexOf(k) < at ? 'done' : k === step ? 'now' : '');
  el.className = 'steps';
  el.innerHTML = pill('draw', 1, 'Draw', myDraw() ? 'deck or discard' : S.drew ? `${S.turn.from === 'discard' ? 'took' : 'got'} ${cardLabel(S.drew)}` : 'done', st('draw'))
    + '<span class="arrow">›</span>'
    + pill('meld', 2, 'Meld', meldSub, st('meld'))
    + '<span class="arrow">›</span>'
    + pill('discard', 3, 'Discard', discSub, `${st('discard')} ${myPlay() && !end.ok ? 'locked' : ''}`);
}

function renderOthers() {
  const n = S.order.length;
  const start = S.order.indexOf(S.you);
  const html = [];
  for (let k = 1; k < n; k++) {
    const pid = S.order[(start + k) % n];
    const pl = S.players.find((x) => x.id === pid);
    const turn = S.turn?.pid === pid;
    const tag = pl.out ? '<span class="tag">out</span>' : pl.opened ? '<span class="tag done">✓</span>' : '';
    html.push(`<div class="opp ${turn ? 'acting' : ''} ${pl.out ? 'out' : ''}">${pl.bot ? BOT_ICON : ''}${escapeHtml(pl.name)} <span class="n">${pl.count}</span>${tag}<span class="pts">${pl.score}</span></div>`);
  }
  const mine = me();
  $('others').innerHTML = `<div class="opp you">You${mine?.opened ? ' <span class="tag done">✓</span>' : ''}<span class="pts">${mine?.score ?? 0}</span></div>` + html.join('');
}

function renderPiles() {
  const top = S.discardTop;
  const canTake = canTakeDiscard() && !sentAt;
  const takeNote = myDraw() && top && !canTake ? 'After you open' : null;
  $('piles').innerHTML = `<button class="pile-btn deck ${myDraw() ? 'live' : ''}" data-do="draw" ${myDraw() && !sentAt ? '' : 'disabled'}><span class="mini-back"></span><span><b>Deck</b><small>${S.stockCount} cards</small></span></button>`
    + `<button class="pile-btn disc ${canTake ? 'live' : ''}" data-do="take" ${canTake ? '' : 'disabled'}>${top ? cardHtml(top) : '<span class="mini-empty"></span>'}<span><b>Discard</b><small>${canTake ? (opened() ? 'Tap to take' : 'Take only to open with it') : takeNote || `${S.discardCount} card${S.discardCount === 1 ? '' : 's'}`}</small></span></button>`;
}

/** Which melds the selected cards could go on (only once you're open). */
function targetsFor(melds) {
  const out = new Map();
  if (!myPlay() || !opened() || !sel.length) return out;
  const loose = preview()?.loose || [];
  if (sel.some((c) => loose.includes(c))) return out; // table cards only go into new melds
  for (const m of melds) {
    const add = tryAdd(m, sel, minRun()).ok;
    const swap = sel.length === 1 && canSwap(m, sel[0]);
    if (add || swap) out.set(m.id, { add, swap });
  }
  return out;
}

function renderMelds(pv) {
  const melds = pv.melds;
  const targets = targetsFor(melds);
  const staged = new Set(pv.newMelds);
  const touched = pv.touched;
  const vw = Math.min(window.innerWidth, 560);
  // Bigger cards while the table is quiet, smaller as it fills up.
  const cards = melds.reduce((n, m) => n + m.cards.length, 0);
  const base = cards <= 12 ? vw / 8.5 : cards <= 24 ? vw / 10.5 : vw / 13;
  $('melds').style.setProperty('--cw', `${Math.round(Math.max(28, Math.min(52, base)))}px`);
  if (!melds.length) {
    $('melds').innerHTML = `<div class="table-empty">No melds on the table yet.<br><small>Sets: 3–4 of a rank, all different suits. Runs: ${minRun()}+ in a row, one suit. Open with ${OPEN_POINTS} points.</small></div>`;
    return;
  }
  const owners = S.order.filter((pid) => melds.some((m) => m.owner === pid));
  $('melds').innerHTML = owners.map((pid) => {
    const list = melds.filter((m) => m.owner === pid).map((m) => {
      const t = targets.get(m.id);
      const cls = [staged.has(m.id) ? 'staged' : touched.has(m.id) ? 'changed' : '', t ? 'target' : '', sel.length && targets.size && !t ? 'dim' : '', choice?.meld === m.id ? 'chosen' : ''].join(' ');
      return meldHtml(m, { cls });
    }).join('');
    return `<div class="owner"><span class="owner-lbl">${escapeHtml(nameOf(pid))}</span><div class="owner-melds">${list}</div></div>`;
  }).join('');
}

function renderInfo(pv = preview()) {
  const el = $('info');
  if (!S || S.phase !== 'playing') return (el.innerHTML = '');
  if (message) return (el.innerHTML = `<span class="${message.tone === 'err' ? 'err' : 'note'}">${escapeHtml(message.text)}</span>`);
  const bits = [];
  if (myPlay() && !opened()) {
    const pts = pv?.openPoints || 0;
    const pct = Math.min(100, Math.round((pts / OPEN_POINTS) * 100));
    bits.push(`<div class="meter ${pts >= OPEN_POINTS ? 'full' : ''}"><i style="width:${pct}%"></i><span>Opening: <b>${pts}</b> / ${OPEN_POINTS}${pts >= OPEN_POINTS ? ' ✓' : ''}</span></div>`);
  }
  if (sel.length >= 2) {
    const r = analyzeMeld(sel, { minRun: minRun() });
    if (r.ok) bits.push(`<span class="good">✓ ${escapeHtml(meldName(r.meld))} · ${r.meld.points} pts${r.meld.jokerRep ? ` · joker = ${escapeHtml(jokerStandsFor(r.meld))}` : ''}</span>`);
    else if (sel.length >= 3) bits.push(`<span class="warn">${escapeHtml(r.error)}</span>`);
    else bits.push(`<span class="note">Pick at least 3 cards for a meld</span>`);
  } else if (myPlay() && sel.length === 1) {
    const err = discardError(sel[0]);
    const fits = opened() && targetsFor(pv.melds).size;
    if (err) bits.push(`<span class="warn">Can’t discard yet: ${escapeHtml(err)}</span>`);
    else if (fits) bits.push('<span class="note">Tap a glowing meld to add it, or discard it</span>');
  } else if (myPlay() && !sel.length && pv.loose?.length) {
    bits.push(`<span class="warn">Pick the card${pv.loose.length > 1 ? 's' : ''} from the table plus your own to make a new meld</span>`);
  } else if (myPlay() && !sel.length && canSteal() && !ops.length) {
    bits.push(`<span class="note">Tip: tap a card on the table to take it (sets keep 3, runs keep ${minRun()})</span>`);
  } else if (myPlay() && !sel.length) {
    const end = endTurnState(pv);
    if (!end.ok && end.why && (ops.length || took())) bits.push(`<span class="warn">${escapeHtml(end.why)}</span>`);
  }
  el.innerHTML = bits.join('');
}

function renderHand(pv) {
  const hand = pv.hand;
  const sorted = sortMode === 'rank' ? sortByRank(hand) : sortBySuit(hand);
  const vw = Math.min(window.innerWidth, 560);
  const cw = Math.max(46, Math.min(72, Math.floor((vw - 28) / 5.6)));
  const handEl = $('hand');
  handEl.style.setProperty('--cw', `${cw}px`);
  // Squeeze cards together as the hand grows so more fit per row.
  const perRow = (n) => Math.floor((vw - 24 - cw) / (cw * (1 - n))) + 1;
  let overlap = 0.12;
  while (overlap < 0.55 && perRow(overlap) < Math.min(sorted.length, 8)) overlap += 0.04;
  handEl.style.setProperty('--overlap', overlap.toFixed(2));
  $('sortBtn').textContent = sortMode === 'rank' ? 'Sort by suit' : 'Sort by rank';
  $('clearBtn').hidden = sel.length < 2;
  $('handCount').textContent = `${hand.length} card${hand.length === 1 ? '' : 's'}`;
  if (!hand.length) {
    handEl.innerHTML = '<div class="hand-empty">No cards.</div>';
    return;
  }
  const tk = took();
  const swapped = new Set(pv.swapped || []);
  const drew = myPlay() ? S.drew : null;
  const loose = pv.loose || [];
  const looseHtml = loose.length
    ? `<div class="loose-row"><span class="loose-lbl">From the table · use in a new meld</span>${loose.map((c) => cardHtml(c, { cls: `loose ${sel.includes(c) ? 'sel' : ''}`, tag: 'table' })).join('')}</div>`
    : '';
  handEl.innerHTML = looseHtml + sorted.map((c) => cardHtml(c, {
    cls: [sel.includes(c) ? 'sel' : '', c === drew ? `just-drew ${drew !== lastDrewShown ? 'pop' : ''}` : ''].join(' '),
    tag: c === tk ? 'taken' : c === drew ? 'new' : swapped.has(c) ? 'use it' : '',
  })).join('');
  lastDrewShown = drew;
}

function renderActions(pv) {
  const btns = [];
  const busy = !!sentAt;
  if (busy) btns.push('<div class="waiting">Sending…</div>');
  else if (myDraw()) {
    btns.push('<button class="btn primary" data-do="draw">Draw from deck</button>');
    if (canTakeDiscard()) btns.push(`<button class="btn take" data-do="take">Take ${cardLabel(S.discardTop)}</button>`);
  } else if (myPlay()) {
    if (choice) {
      btns.push(`<button class="btn primary" data-do="choiceAdd">Add ${cardLabel(sel[0])}</button>`);
      btns.push(`<button class="btn transfer" data-do="choiceSwap">Swap for joker</button>`);
      btns.push('<button class="btn ghost" data-do="choiceCancel">✕</button>');
    } else {
      const r = sel.length >= 3 ? analyzeMeld(sel, { minRun: minRun() }) : null;
      const end = endTurnState(pv);
      if (r?.ok) btns.push(`<button class="btn primary" data-do="meld">Lay down · ${r.meld.points}</button>`);
      if (sel.length === 1 && !discardError(sel[0])) btns.push(`<button class="btn done" data-do="discard">Discard ${cardLabel(sel[0])}<small>ends turn</small></button>`);
      if (ops.length) btns.push('<button class="btn ghost undo" data-do="undo">↶ Undo</button>');
      else if (took()) btns.push(`<button class="btn ghost undo" data-do="putBack">Put ${cardLabel(took())} back</button>`);
      const hasMain = btns.some((b) => b.includes('data-do="meld"') || b.includes('data-do="discard"'));
      if (!hasMain) {
        let hint;
        if (sel.length === 1) hint = 'This card can’t be discarded yet';
        else if (sel.length === 2) hint = 'Pick one more card for a meld';
        else if (sel.length) hint = 'Not a meld yet';
        else if (!end.ok) hint = !opened() && pv.openPoints ? `Reach ${OPEN_POINTS} to open, or Undo` : took() && !opened() ? `Open with ${cardLabel(took())}, or put it back` : 'Finish your melds first';
        else hint = 'Tap cards to meld, or 1 card to discard';
        btns.unshift(`<div class="waiting">${escapeHtml(hint)}</div>`);
      }
    }
  } else if (me()?.out) {
    btns.push('<div class="waiting">Enjoy the show</div>');
  } else {
    btns.push(`<div class="waiting">Waiting for ${escapeHtml(nameOf(S.turn?.pid))}…</div>`);
  }
  $('actions').innerHTML = btns.join('');
}

function renderTimer() {
  const el = $('timer');
  if (!S || S.phase !== 'playing' || remainingAtReceipt == null) return (el.hidden = true);
  const left = Math.max(0, remainingAtReceipt - (Date.now() - stateAt));
  const s = Math.ceil(left / 1000);
  el.hidden = false;
  el.textContent = s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`;
  el.classList.toggle('low', s <= 10 && isMyTurn(S));
}
setInterval(renderTimer, 250);

// ------------------------------------------------------------------ input

$('hand').addEventListener('click', (e) => {
  const el = e.target.closest('.card[data-card]');
  if (!el || !S || S.phase !== 'playing' || me()?.out) return;
  const c = el.dataset.card;
  choice = null;
  if (sel.includes(c)) sel = sel.filter((x) => x !== c);
  else { sel.push(c); cue({ sound: 'pickup', haptic: 'tick' }); }
  message = null;
  render();
});

$('melds').addEventListener('click', (e) => {
  const el = e.target.closest('.meld[data-meld]');
  if (!el || !myPlay() || sentAt) return;
  if (!sel.length) {
    const cardEl = e.target.closest('.card[data-card]');
    if (canSteal() && cardEl) return stage({ op: 'take', meld: el.dataset.meld, card: cardEl.dataset.card });
    if (rules().steal && !opened()) return say('From the turn after you open, you can tap a card on the table to take it.');
    return say('Pick cards from your hand first, then tap a meld to add them.');
  }
  if (!opened()) return say('You can add to melds on the table from your next turn, once you’ve opened.', 'err');
  const id = el.dataset.meld;
  const m = preview().melds.find((x) => x.id === id);
  if (!m) return;
  const add = tryAdd(m, sel, minRun());
  const swap = sel.length === 1 && canSwap(m, sel[0]);
  if (add.ok && swap) { choice = { meld: id }; return render(); }
  if (swap) return stage({ op: 'swap', meld: id, card: sel[0] });
  if (add.ok) return stage({ op: 'add', meld: id, cards: sel.slice() });
  say(add.error, 'err');
  cue({ sound: 'commitError', haptic: 'double' });
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-do]');
  if (!b || !S || sentAt || b.disabled) return;
  switch (b.dataset.do) {
    case 'draw': if (myDraw()) send({ type: 'draw', from: 'stock' }); return;
    case 'take': if (canTakeDiscard()) send({ type: 'draw', from: 'discard' }); return;
    case 'putBack': sel = []; return send({ type: 'putBack' });
    case 'meld': return stage({ op: 'meld', cards: sel.slice() });
    case 'undo':
      ops.pop();
      choice = null;
      sel = [];
      message = null;
      haptics.fire('tick');
      return render();
    case 'choiceAdd': return stage({ op: 'add', meld: choice.meld, cards: sel.slice() });
    case 'choiceSwap': return stage({ op: 'swap', meld: choice.meld, card: sel[0] });
    case 'choiceCancel': choice = null; return render();
    case 'discard': {
      const c = ctx();
      const sim = simulateTurn(c, ops);
      const err = checkEndOfTurn(c, sim, sel[0]);
      if (err) {
        say(err, 'err', 6000);
        cue({ sound: 'commitError', haptic: 'double' });
        return;
      }
      const action = { type: 'turn', ops: ops.slice(), discard: sel[0] };
      sel = [];
      return send(action);
    }
  }
});

$('sortBtn').addEventListener('click', () => {
  sortMode = sortMode === 'rank' ? 'suit' : 'rank';
  store.set(SORT_KEY, sortMode);
  render();
});
$('clearBtn').addEventListener('click', () => { sel = []; choice = null; render(); });

window.addEventListener('resize', () => render());

let flashTimer = null;
function flashYourTurn(text = 'Your turn') {
  const f = $('turnFlash');
  f.querySelector('.turn-flash-banner').textContent = text;
  f.hidden = false;
  f.classList.remove('go');
  void f.offsetWidth;
  f.classList.add('go');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (f.hidden = true), 1700);
}

function renderToggles() {
  for (const b of document.querySelectorAll('[data-toggle="sound"]')) {
    b.setAttribute('aria-pressed', String(!sfx.muted));
    b.classList.toggle('off', sfx.muted);
    b.title = sfx.muted ? 'Sound off' : 'Sound on';
    const label = b.querySelector('.lbl');
    if (label) label.textContent = sfx.muted ? 'Sound off' : 'Sound on';
  }
  for (const b of document.querySelectorAll('[data-toggle="haptics"]')) {
    b.setAttribute('aria-pressed', String(haptics.enabled));
    b.classList.toggle('off', !haptics.enabled);
    b.title = haptics.enabled ? 'Vibration on' : 'Vibration off';
    const label = b.querySelector('.lbl');
    if (label) label.textContent = haptics.enabled ? 'Vibration on' : 'Vibration off';
  }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-toggle]');
  if (!b) return;
  if (b.dataset.toggle === 'sound') {
    sfx.setMuted(!sfx.muted);
    unlockAudio();
    if (!sfx.muted) sfx.play('snap');
  } else {
    haptics.setEnabled(!haptics.enabled);
    haptics.fire('tick');
  }
  renderToggles();
});
renderToggles();

initJoin();
