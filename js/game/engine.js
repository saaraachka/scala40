// Scala 40 game state machine. Pure: every function takes a state and returns
// a new one (or {ok, state, error}); nothing here touches the DOM or network.
//
// Vocabulary
//   match   a series of hands played until everyone but one is knocked out
//           (or a single hand, if the table chose "One hand")
//   hand    deal 13 each, play until someone goes out
//   turn    draw (deck or discard pile) → lay melds / add / swap jokers → discard
//   open    your first melds, which must add up to 40 points in one turn
//
// Rules as implemented are listed in README.md.

import { makeDeck, shuffle, handPoints, cardLabel, isCardId, isJoker } from './cards.js';
import { simulateTurn, checkEndOfTurn, rulesFor, RULESETS, OPEN_POINTS } from './rules.js';

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const HAND_SIZE = 13;
export const NOT_OPENED_PENALTY = 100;
export const MAX_REFILLS = 2; // the discard pile is shuffled back in at most this often per hand
export const TARGET_OPTIONS = [101, 201, 0]; // 0 = one hand only
export const TIMER_OPTIONS = [0, 60, 90, 120]; // seconds per turn; 0 = off
export const RULE_OPTIONS = ['house', 'classic'];

export function timerLabel(t) {
  return t ? (t % 60 === 0 ? `${t / 60} min` : `${t}s`) : 'Off';
}
export function rulesLabel(r) {
  return rulesFor(r).name;
}
export function targetLabel(t) {
  return t ? `Out at ${t}` : 'One hand';
}

const clone = (s) => JSON.parse(JSON.stringify(s));
const fail = (state, error) => ({ ok: false, state, error });

// ------------------------------------------------------------------ lobby

export function createGame() {
  return {
    phase: 'lobby', // lobby | playing | roundOver | over
    players: [], // {id, name, bot}
    settings: { rules: 'house', target: 101, timer: 0 },
    wins: {}, // pid -> matches won
    matchNumber: 0,
    round: 0,
    seq: 0, // bumps on every change the clock cares about
    lastEvent: null,
  };
}

export function addPlayer(state, { id, name, bot = null }) {
  const s = clone(state);
  if (s.players.some((p) => p.id === id)) return s;
  s.players.push({ id, name: cleanName(name), bot });
  s.wins[id] ??= 0;
  return s;
}

export function renamePlayer(state, id, name) {
  const s = clone(state);
  const p = s.players.find((x) => x.id === id);
  if (p) p.name = cleanName(name);
  return s;
}

/** Only between matches: removing a player mid-match would break the deal. */
export function removePlayer(state, id) {
  if (state.phase !== 'lobby') return state;
  const s = clone(state);
  s.players = s.players.filter((p) => p.id !== id);
  delete s.wins[id];
  return s;
}

export function setSetting(state, key, value) {
  const s = clone(state);
  if (key === 'rules') {
    if (s.phase !== 'lobby' || !RULE_OPTIONS.includes(value)) return state;
    s.settings.rules = value;
  } else if (key === 'target') {
    if (s.phase !== 'lobby' || !TARGET_OPTIONS.includes(Number(value))) return state;
    s.settings.target = Number(value);
  } else if (key === 'timer') {
    if (!TIMER_OPTIONS.includes(Number(value))) return state;
    s.settings.timer = Number(value);
    s.seq++; // restart the clock with the new length
  }
  return s;
}

function cleanName(n) {
  return String(n || 'Player').replace(/\s+/g, ' ').trim().slice(0, 16) || 'Player';
}

const MATCH_KEYS = ['order', 'scores', 'out', 'dealer', 'hands', 'stock', 'discard', 'melds', 'nextMeldId',
  'opened', 'turn', 'roundResult', 'champion', 'refills', 'turnNo'];

export function resetToLobby(state) {
  const s = clone(state);
  s.phase = 'lobby';
  for (const k of MATCH_KEYS) delete s[k];
  s.round = 0;
  s.lastEvent = { seq: ++s.seq, type: 'lobby' };
  return s;
}

// ------------------------------------------------------------------ deal

/** Start a new match (scores back to 0) and deal the first hand. */
export function startGame(state, rng = Math.random) {
  if (state.players.length < MIN_PLAYERS) return fail(state, `Scala 40 needs at least ${MIN_PLAYERS} players.`);
  if (state.players.length > MAX_PLAYERS) return fail(state, `At most ${MAX_PLAYERS} players.`);
  const s = clone(state);
  s.matchNumber++;
  s.round = 0;
  s.order = s.players.map((p) => p.id);
  s.scores = Object.fromEntries(s.order.map((p) => [p, 0]));
  s.out = []; // knocked out (reached the target score)
  s.champion = null;
  // The "dealer" is the seat before whoever plays first; it moves on each hand.
  s.dealer = s.order[(Math.floor(rng() * s.order.length) + s.order.length - 1) % s.order.length];
  deal(s, rng);
  return { ok: true, state: s };
}

/** After the scores of a hand: deal the next one. */
export function nextHand(state, rng = Math.random) {
  if (state.phase !== 'roundOver') return fail(state, 'The hand isn’t over.');
  const s = clone(state);
  s.dealer = nextActive(s, s.dealer);
  deal(s, rng);
  return { ok: true, state: s };
}

export const activeOrder = (s) => s.order.filter((p) => !s.out.includes(p));

/** Next player still in the match, clockwise. */
export function nextActive(s, pid) {
  const n = s.order.length;
  const i = s.order.indexOf(pid);
  for (let k = 1; k <= n; k++) {
    const q = s.order[(i + k) % n];
    if (!s.out.includes(q)) return q;
  }
  return pid;
}

function deal(s, rng) {
  s.phase = 'playing';
  s.round++;
  const active = activeOrder(s);
  s.hands = Object.fromEntries(s.order.map((p) => [p, []]));
  s.stock = shuffle(makeDeck(), rng);
  const first = nextActive(s, s.dealer);
  const seats = [];
  for (let p = first, k = 0; k < active.length; k++, p = nextActive(s, p)) seats.push(p);
  for (let i = 0; i < HAND_SIZE; i++) for (const p of seats) s.hands[p].push(s.stock.pop());
  s.discard = [s.stock.pop()];
  s.melds = [];
  s.nextMeldId = 1;
  s.refills = 0;
  s.opened = Object.fromEntries(active.map((p) => [p, false]));
  s.turnNo = 1;
  s.turn = { pid: first, drawn: false, from: null, card: null, n: s.turnNo };
  s.roundResult = null;
  s.seq++;
  s.lastEvent = { seq: s.seq, type: 'deal', pid: first, round: s.round };
}

// ------------------------------------------------------------------ turns

export function pending(s) {
  if (s.phase !== 'playing' || !s.turn) return null;
  return { kind: s.turn.drawn ? 'play' : 'draw', actors: [s.turn.pid] };
}

/** Everything a phone needs to preview its own turn with simulateTurn(). */
export function turnContext(s, pid) {
  return {
    pid,
    hand: s.hands[pid].slice(),
    melds: s.melds,
    opened: !!s.opened[pid],
    nextMeldId: s.nextMeldId,
    took: s.turn?.pid === pid && s.turn.from === 'discard' ? s.turn.card : null,
    rules: rulesFor(s.settings.rules),
  };
}

/**
 * Apply one player's move.
 *   {type:'draw', from:'stock'|'discard'}
 *   {type:'putBack'}                       return the card taken from the discard pile
 *   {type:'turn', ops:[...], discard}      melds/additions/swaps, then discard (ends the turn)
 */
export function act(state, pid, action, rng = Math.random) {
  if (state.phase !== 'playing') return fail(state, 'No hand is being played.');
  if (!action || typeof action !== 'object') return fail(state, 'Unknown move.');
  if (state.turn.pid !== pid) return fail(state, `It’s ${nameIn(state, state.turn.pid)}’s turn.`);
  const s = clone(state);
  const t = s.turn;
  switch (action.type) {
    case 'draw': {
      if (t.drawn) return fail(state, 'You already drew this turn.');
      if (action.from === 'discard') {
        if (!s.discard.length) return fail(state, 'The discard pile is empty.');
        if (!rulesFor(s.settings.rules).discardBeforeOpen && !s.opened[pid]) {
          return fail(state, 'You can take from the discard pile starting the turn after you open. Draw from the deck.');
        }
        const card = s.discard.pop();
        s.hands[pid].push(card);
        Object.assign(t, { drawn: true, from: 'discard', card });
        s.lastEvent = { seq: ++s.seq, type: 'draw', pid, from: 'discard', card };
        return { ok: true, state: s };
      }
      if (!s.stock.length && s.refills < MAX_REFILLS) refillStock(s, rng);
      if (!s.stock.length) {
        // The deck ran out for good (rare: usually two jokers nobody can place).
        // Nobody wins this hand and everyone counts what they hold.
        endHand(s, null);
        return { ok: true, state: s };
      }
      const card = s.stock.pop();
      s.hands[pid].push(card);
      Object.assign(t, { drawn: true, from: 'stock', card });
      s.lastEvent = { seq: ++s.seq, type: 'draw', pid, from: 'stock' };
      return { ok: true, state: s };
    }
    case 'putBack': {
      if (!t.drawn || t.from !== 'discard') return fail(state, 'Nothing to put back.');
      const i = s.hands[pid].indexOf(t.card);
      if (i < 0) return fail(state, 'That card is no longer in your hand.');
      s.hands[pid].splice(i, 1);
      s.discard.push(t.card);
      s.lastEvent = { seq: ++s.seq, type: 'putBack', pid, card: t.card };
      Object.assign(t, { drawn: false, from: null, card: null });
      return { ok: true, state: s };
    }
    case 'turn': {
      if (!t.drawn) return fail(state, 'Draw a card first.');
      const ops = cleanOps(action.ops);
      if (!ops) return fail(state, 'Unknown move.');
      const ctx = turnContext(s, pid);
      const sim = simulateTurn(ctx, ops);
      const err = checkEndOfTurn(ctx, sim, action.discard);
      if (err) return fail(state, err);
      const justOpened = !ctx.opened && sim.newMelds.length > 0;
      s.hands[pid] = sim.hand.filter((c) => c !== action.discard);
      s.melds = sim.melds;
      s.nextMeldId = sim.nextMeldId;
      if (justOpened) s.opened[pid] = true;
      s.discard.push(action.discard);
      const added = ops.filter((o) => o.op === 'add').reduce((n, o) => n + o.cards.length, 0);
      const swaps = ops.filter((o) => o.op === 'swap').length;
      const taken = ops.filter((o) => o.op === 'take').length;
      const ev = {
        type: 'turn', pid, discard: action.discard, newMelds: sim.newMelds, touched: [...sim.touched],
        added, swaps, taken, opened: justOpened, openPoints: justOpened ? sim.openPoints : 0, timedOut: !!action.timedOut,
      };
      if (!s.hands[pid].length) {
        endHand(s, pid, ev);
      } else {
        s.turn = { pid: nextActive(s, pid), drawn: false, from: null, card: null, n: ++s.turnNo };
        s.lastEvent = { ...ev, seq: ++s.seq };
      }
      return { ok: true, state: s };
    }
  }
  return fail(state, 'Unknown move.');
}

function nameIn(s, pid) {
  return s.players.find((p) => p.id === pid)?.name ?? 'someone';
}

/** Keep only well-formed ops from the network. */
export function cleanOps(ops) {
  if (ops == null) return [];
  if (!Array.isArray(ops) || ops.length > 40) return null;
  const outOps = [];
  for (const o of ops) {
    if (!o || typeof o !== 'object') return null;
    if (o.op === 'meld' || o.op === 'add') {
      if (!Array.isArray(o.cards) || !o.cards.length || o.cards.length > 14 || !o.cards.every(isCardId)) return null;
      const x = { op: o.op, cards: o.cards.slice() };
      if (o.op === 'add') { if (typeof o.meld !== 'string') return null; x.meld = o.meld; }
      outOps.push(x);
    } else if (o.op === 'swap' || o.op === 'take') {
      if (typeof o.meld !== 'string' || !isCardId(o.card)) return null;
      outOps.push({ op: o.op, meld: o.meld, card: o.card });
    } else return null;
  }
  return outOps;
}

/** The deck ran out: shuffle the discard pile (except its top card) back in. */
function refillStock(s, rng) {
  if (s.discard.length <= 1) return;
  s.refills = (s.refills || 0) + 1;
  const top = s.discard.pop();
  s.stock = shuffle(s.discard, rng);
  s.discard = [top];
}

/** The clock ran out on whoever's turn it is: draw if needed, then discard. */
export function timeout(state, rng = Math.random) {
  if (state.phase !== 'playing') return state;
  const pid = state.turn.pid;
  let s = state;
  if (s.turn.drawn && s.turn.from === 'discard' && !s.opened[pid]) s = act(s, pid, { type: 'putBack' }).state;
  if (!s.turn.drawn) {
    const r = act(s, pid, { type: 'draw', from: 'stock' }, rng);
    s = r.state;
    if (s.phase !== 'playing') return s;
  }
  const hand = s.hands[pid];
  const took = s.turn.from === 'discard' ? s.turn.card : null;
  const choices = hand.filter((c) => c !== took);
  // Throw away the card just drawn, unless it's a joker: then the priciest other card.
  let discard = s.turn.from === 'stock' && !isJoker(s.turn.card) ? s.turn.card : null;
  if (!discard) {
    const pool = choices.filter((c) => !isJoker(c));
    discard = (pool.length ? pool : choices).slice().sort((a, b) => handPoints(b) - handPoints(a))[0];
  }
  const r = act(s, pid, { type: 'turn', ops: [], discard, timedOut: true }, rng);
  return r.ok ? r.state : s;
}

// ------------------------------------------------------------------ scoring

function endHand(s, winner, ev = null) {
  const active = activeOrder(s);
  const rows = active.map((pid) => {
    const hand = s.hands[pid];
    let pen = 0;
    let why = '';
    if (pid === winner) { pen = 0; why = 'went out'; }
    else if (!s.opened[pid]) { pen = NOT_OPENED_PENALTY; why = 'never opened'; }
    else { pen = hand.reduce((t, c) => t + handPoints(c), 0); why = `${hand.length} card${hand.length === 1 ? '' : 's'} left`; }
    s.scores[pid] += pen;
    return { pid, pen, why, total: s.scores[pid], hand: hand.slice() };
  });
  const target = s.settings.target;
  const knocked = target ? active.filter((p) => s.scores[p] >= target) : [];
  s.out.push(...knocked);
  const alive = activeOrder(s);
  let champion = null;
  let over = false;
  if (!target) {
    over = true;
    champion = winner ?? lowest(s, active);
  } else if (alive.length <= 1) {
    over = true;
    champion = alive[0] ?? lowest(s, active);
  }
  s.roundResult = { winner, rows, knocked, round: s.round };
  s.turn = null;
  if (over) {
    s.phase = 'over';
    s.champion = champion;
    if (champion) s.wins[champion] = (s.wins[champion] || 0) + 1;
  } else {
    s.phase = 'roundOver';
  }
  s.seq++;
  s.lastEvent = { ...(ev || {}), seq: s.seq, type: ev ? 'turn' : 'stuck', pid: ev?.pid ?? null, handOver: true, winner, knocked, matchOver: over, champion };
}

function lowest(s, pids) {
  return pids.slice().sort((a, b) => s.scores[a] - s.scores[b])[0] ?? null;
}

// ------------------------------------------------------------------ views

/** What everyone may see (the TV and every phone). No hands. */
export function publicView(s) {
  const v = {
    phase: s.phase,
    settings: s.settings,
    players: s.players.map((p) => ({
      id: p.id,
      name: p.name,
      bot: p.bot,
      count: s.hands?.[p.id]?.length ?? 0,
      opened: !!s.opened?.[p.id],
      score: s.scores?.[p.id] ?? 0,
      out: !!s.out?.includes(p.id),
      wins: s.wins[p.id] || 0,
    })),
    matchNumber: s.matchNumber,
    round: s.round,
    seq: s.seq,
    lastEvent: s.lastEvent,
  };
  if (s.phase === 'lobby') return v;
  Object.assign(v, {
    order: s.order,
    active: activeOrder(s),
    dealer: s.dealer,
    melds: s.melds,
    stockCount: s.stock.length,
    refills: s.refills || 0,
    discardTop: s.discard[s.discard.length - 1] ?? null,
    discardCount: s.discard.length,
    turn: s.turn ? { pid: s.turn.pid, n: s.turn.n, drawn: s.turn.drawn, from: s.turn.from, card: s.turn.from === 'discard' ? s.turn.card : null } : null,
    pending: pending(s),
    roundResult: s.roundResult,
    champion: s.champion ?? null,
    nextMeldId: s.nextMeldId,
  });
  return v;
}

/** One phone's view: the public view plus their own hand. */
export function playerView(s, pid) {
  const v = publicView(s);
  v.you = pid;
  if (s.phase !== 'lobby' && s.hands?.[pid]) v.hand = s.hands[pid].slice();
  // The card you just drew, so your phone can point it out (only you see it).
  v.drew = s.phase === 'playing' && s.turn?.pid === pid && s.turn.drawn ? s.turn.card : null;
  return v;
}

/** Old saves get any newer fields filled in. */
export function restoreGame(saved) {
  const s = { ...createGame(), ...saved };
  s.settings = { ...createGame().settings, ...(saved.settings || {}) };
  return s;
}

export { OPEN_POINTS, RULESETS, rulesFor, cardLabel };
