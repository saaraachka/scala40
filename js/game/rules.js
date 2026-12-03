// Meld rules for Scala 40. Pure and shared: the table uses these to check
// every turn, and the phone uses the very same functions to preview a turn
// (opening points, whether a meld is valid) before sending it.
//
//   set  3 or 4 cards of the same rank, all different suits   7♠ 7♥ 7♣
//   run  3+ cards of one suit in a row                        4♥ 5♥ 6♥ 7♥
//        Ace goes low (A-2-3) or high (Q-K-A), never around the corner (K-A-2).
//   A meld may hold at most one joker. On the table it keeps standing for the
//   card it replaced, which is what `jokerRep` records.

import { isJoker, rankOf, suitOf, rankPoints, cardLabel, repLabel, SUITS, rankLabel, SUIT_SYMBOL } from './cards.js';

export const OPEN_POINTS = 40;

/**
 * The two rule sets the lobby offers.
 *   house    runs need 4+ cards; once you've opened (on an earlier turn) you can
 *            take cards off the table to build new melds with your own cards;
 *            the discard pile is off-limits until the turn after you open
 *   classic  runs need 3+; no taking from the table; you may take the discard
 *            before opening only to open with it that turn
 */
export const RULESETS = {
  house: { name: 'House rules', minRun: 4, steal: true, discardBeforeOpen: false },
  classic: { name: 'Classic', minRun: 3, steal: false, discardBeforeOpen: true },
};
export const rulesFor = (key) => RULESETS[key] || RULESETS.house;

const ok = (meld) => ({ ok: true, meld });
const bad = (error) => ({ ok: false, error });

/**
 * Is this group of cards a valid meld? Returns {ok, meld} or {ok:false, error}.
 * The meld is {type, cards (display order), jokerRep, suit|rank, points}.
 * @param {string[]} cards
 * @param {object} [o]
 * @param {'set'|'run'} [o.type]  force a type (adding to a meld can't change it)
 * @param {number} [o.pinJoker]   a run's joker already on the table keeps this rank
 */
export function analyzeMeld(cards, { type = null, pinJoker = null, minRun = 3 } = {}) {
  if (!Array.isArray(cards) || cards.length < 3) return bad('A meld needs at least 3 cards.');
  if (new Set(cards).size !== cards.length) return bad('The same card twice.');
  const jokers = cards.filter(isJoker);
  const nat = cards.filter((c) => !isJoker(c));
  if (jokers.length > 1) return bad('Only one joker per meld.');
  if (nat.length < 2) return bad('A meld needs at least 2 real cards.');
  const sameRank = nat.every((c) => rankOf(c) === rankOf(nat[0]));
  const sameSuit = nat.every((c) => suitOf(c) === suitOf(nat[0]));
  if (type !== 'run' && sameRank) return analyzeSet(nat, jokers[0]);
  if (type !== 'set' && sameSuit) return analyzeRun(nat, jokers[0], pinJoker, minRun);
  if (type === 'set') return bad('A set is one rank in different suits.');
  if (type === 'run') return bad('A run is one suit in a row.');
  return bad('Not a set (same rank) or a run (same suit in a row).');
}

function analyzeSet(nat, joker) {
  const rank = rankOf(nat[0]);
  const suits = nat.map(suitOf);
  if (new Set(suits).size !== suits.length) return bad(`A set can't have two ${SUIT_SYMBOL[suits.find((s, i) => suits.indexOf(s) !== i)]} cards.`);
  const n = nat.length + (joker ? 1 : 0);
  if (n > 4) return bad('A set has at most 4 cards, one per suit.');
  if (n < 3) return bad('A meld needs at least 3 cards.');
  const missing = SUITS.filter((s) => !suits.includes(s));
  const ordered = SUITS.filter((s) => suits.includes(s)).map((s) => nat.find((c) => suitOf(c) === s));
  const cards = joker ? [...ordered, joker] : ordered;
  return ok({
    type: 'set', rank, cards,
    jokerRep: joker ? { rank, suit: null, suits: missing } : null,
    points: rankPoints(rank) * n,
  });
}

function analyzeRun(nat, joker, pinJoker, minRun = 3) {
  const suit = suitOf(nat[0]);
  const hasAce = nat.some((c) => rankOf(c) === 14);
  // Try the ace high first, then low.
  const tries = hasAce ? [false, true] : [false];
  let lastErr = null;
  for (const aceLow of tries) {
    const r = runWith(nat, joker, pinJoker, aceLow, suit, minRun);
    if (r.ok) return r;
    lastErr = r.error;
  }
  return bad(lastErr);
}

function runWith(nat, joker, pinJoker, aceLow, suit, minRun) {
  const rankIn = (c) => (aceLow && rankOf(c) === 14 ? 1 : rankOf(c));
  const slots = nat.map((c) => ({ card: c, rank: rankIn(c) }));
  if (joker && pinJoker != null) {
    const pr = aceLow && pinJoker === 14 ? 1 : pinJoker;
    slots.push({ card: joker, rank: pr });
  }
  slots.sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < slots.length; i++) if (slots[i].rank === slots[i - 1].rank) return bad(`Two ${rankLabel(slots[i].rank)}${SUIT_SYMBOL[suit]} in one run.`);
  let lo = slots[0].rank;
  let hi = slots[slots.length - 1].rank;
  const gaps = hi - lo + 1 - slots.length;
  const freeJoker = joker && pinJoker == null;
  let jokerRank = pinJoker != null && joker ? slots.find((x) => x.card === joker).rank : null;
  if (gaps > (freeJoker ? 1 : 0)) return bad(gaps === 1 && !joker ? 'There’s a gap in that run.' : 'There are gaps in that run.');
  if (freeJoker) {
    if (gaps === 1) {
      for (let r = lo; r <= hi; r++) if (!slots.some((x) => x.rank === r)) jokerRank = r;
    } else if (hi < 14 && !(lo === 1 && hi + 1 === 14)) {
      jokerRank = ++hi;
    } else if (lo > 1 && !(hi === 14 && lo - 1 === 1)) {
      jokerRank = --lo;
    } else {
      return bad('No room for the joker in that run.');
    }
    slots.push({ card: joker, rank: jokerRank });
    slots.sort((a, b) => a.rank - b.rank);
  }
  if (lo < 1 || hi > 14) return bad('A run goes from A up to A, no further.');
  if (lo === 1 && hi === 14) return bad('A run can’t go around the corner (K-A-2).');
  if (slots.length < minRun) return bad(`A run needs at least ${minRun} cards.`);
  const points = slots.reduce((t, x) => t + rankPoints(x.rank), 0);
  return ok({
    type: 'run', suit, cards: slots.map((x) => x.card),
    low: lo, high: hi,
    jokerRep: joker ? { rank: jokerRank, suit } : null,
    points,
  });
}

/** Short human name for a meld, e.g. "run 5♥–8♥" or "set of 7s". */
export function meldName(m) {
  if (m.type === 'set') return `set of ${rankLabel(m.rank)}${m.rank === 6 ? 'es' : 's'}`;
  return `run ${rankLabel(m.low)}${SUIT_SYMBOL[m.suit]}–${rankLabel(m.high)}${SUIT_SYMBOL[m.suit]}`;
}

/** What a meld's joker stands for, for labels. */
export function jokerStandsFor(m) {
  if (!m.jokerRep) return '';
  if (m.type === 'run') return repLabel(m.jokerRep);
  return `${rankLabel(m.rank)} (${m.jokerRep.suits.map((s) => SUIT_SYMBOL[s]).join(' or ')})`;
}

/** Add cards to a meld already on the table. Returns {ok, meld} or {ok:false, error}. */
export function tryAdd(meld, cards, minRun = 3) {
  if (!cards?.length) return bad('Pick cards to add.');
  const addsJoker = cards.some(isJoker);
  if (addsJoker && meld.jokerRep) return bad('That meld already has a joker.');
  const pin = meld.type === 'run' && meld.jokerRep ? meld.jokerRep.rank : null;
  const r = analyzeMeld([...meld.cards, ...cards], { type: meld.type, pinJoker: pin, minRun });
  if (!r.ok) return bad(cards.length === 1 ? `${cardLabel(cards[0])} doesn’t fit that ${meld.type}.` : `Those cards don’t fit that ${meld.type}.`);
  return ok({ ...meld, ...r.meld, id: meld.id, owner: meld.owner });
}

/** Can `card` take the place of the joker in this meld? */
export function canSwap(meld, card) {
  if (!meld.jokerRep || isJoker(card)) return false;
  const rep = meld.jokerRep;
  if (meld.type === 'run') {
    const r = rankOf(card);
    return suitOf(card) === meld.suit && (r === rep.rank || (r === 14 && rep.rank === 1));
  }
  return rankOf(card) === meld.rank && rep.suits.includes(suitOf(card));
}

/** Put `card` in place of the joker; the joker comes back to your hand. */
export function swapJoker(meld, card) {
  if (!canSwap(meld, card)) return bad(meld.jokerRep ? `${cardLabel(card)} isn’t the card the joker stands for (${jokerStandsFor(meld)}).` : 'That meld has no joker.');
  const joker = meld.cards.find(isJoker);
  const cards = meld.cards.map((c) => (c === joker ? card : c));
  const r = analyzeMeld(cards, { type: meld.type });
  if (!r.ok) return bad(r.error);
  return { ok: true, meld: { ...meld, ...r.meld, id: meld.id, owner: meld.owner }, joker };
}

/**
 * Take one card off a meld (house rules). What's left must still be valid:
 * a set keeps 3, a run keeps `minRun`. Taking from the middle of a long run
 * splits it into two runs, and each half must be long enough on its own.
 * Returns {ok, melds:[what replaces this meld], nextId} or {ok:false, error}.
 */
export function takeFrom(meld, card, minRun = 3, nextId = 1) {
  if (!meld.cards.includes(card)) return bad('That card isn’t in that meld.');
  if (isJoker(card)) return bad('You can’t take a joker. Swap the real card in for it instead.');
  const rest = meld.cards.filter((c) => c !== card);
  const keep = (cards, id) => {
    const pin = meld.type === 'run' && meld.jokerRep && cards.some(isJoker) ? meld.jokerRep.rank : null;
    const r = analyzeMeld(cards, { type: meld.type, pinJoker: pin, minRun: meld.type === 'run' ? minRun : 3 });
    return r.ok ? { ...r.meld, id, owner: meld.owner } : null;
  };
  if (meld.type === 'set') {
    const m = keep(rest, meld.id);
    if (!m) return bad('A set has to keep at least 3 cards. Only a set of 4 can give one up.');
    return { ok: true, melds: [m], nextId };
  }
  const i = meld.cards.indexOf(card);
  if (i === 0 || i === meld.cards.length - 1) {
    const m = keep(rest, meld.id);
    if (!m) return bad(`A run has to keep at least ${minRun} cards.`);
    return { ok: true, melds: [m], nextId };
  }
  const left = meld.cards.slice(0, i);
  const right = meld.cards.slice(i + 1);
  const a = keep(left, meld.id);
  const b = keep(right, `m${nextId}`);
  if (!a || !b) return bad(`Taking from the middle splits the run in two, and each part needs at least ${minRun} cards.`);
  return { ok: true, melds: [a, b], nextId: nextId + 1 };
}

// ------------------------------------------------------------------ a whole turn

/**
 * Play out a turn's melds, additions, joker swaps and (house rules) cards
 * taken off the table, without committing them. Ops (in order):
 *   {op:'meld', cards:[...]}           lay a new meld (hand cards, plus any cards taken this turn)
 *   {op:'add',  meld:id, cards:[...]}  add cards from your hand to a meld on the table
 *   {op:'swap', meld:id, card}         put a card in place of a joker, take the joker
 *   {op:'take', meld:id, card}         take a card off the table (it must go into a new meld)
 *
 * ctx: {pid, hand, melds, opened, nextMeldId, rules}
 * Returns {ok, error, failedAt, hand, loose, melds, openPoints, swapped, touched, newMelds, nextMeldId}.
 */
export function simulateTurn(ctx, ops) {
  const rules = ctx.rules || RULESETS.classic;
  const minRun = rules.minRun;
  let hand = ctx.hand.slice();
  let loose = []; // taken off the table, not yet in a new meld
  let melds = ctx.melds.map((m) => ({ ...m }));
  let nextId = ctx.nextMeldId || 1;
  let openPoints = 0;
  const swapped = [];
  const touched = new Set();
  const newMelds = [];
  const out = (error, i) => ({ ok: false, error, failedAt: i, hand, loose, melds, openPoints, swapped, touched, newMelds, nextMeldId: nextId });
  for (let i = 0; i < (ops || []).length; i++) {
    const op = ops[i];
    const cards = op.op === 'swap' || op.op === 'take' ? [op.card] : op.cards;
    if (!Array.isArray(cards) || !cards.length) return out('Pick some cards first.', i);
    if (new Set(cards).size !== cards.length) return out('The same card twice.', i);
    if (op.op !== 'take') {
      for (const c of cards) if (!hand.includes(c) && !(op.op === 'meld' && loose.includes(c))) {
        return out(loose.includes(c) ? 'Cards you take from the table have to go into a new meld with your own cards.' : 'That card isn’t in your hand.', i);
      }
    }
    if (op.op === 'meld') {
      const r = analyzeMeld(cards, { minRun });
      if (!r.ok) return out(r.error, i);
      if (cards.some((c) => loose.includes(c)) && !cards.some((c) => hand.includes(c))) {
        return out('A meld made from table cards needs at least one card from your hand.', i);
      }
      const m = { ...r.meld, id: `m${nextId++}`, owner: ctx.pid };
      melds.push(m);
      newMelds.push(m.id);
      touched.add(m.id);
      if (!ctx.opened) openPoints += m.points;
      hand = hand.filter((c) => !cards.includes(c));
      loose = loose.filter((c) => !cards.includes(c));
      continue;
    }
    if (!ctx.opened) return out('You can change melds on the table from your next turn, once you’ve opened.', i);
    const idx = melds.findIndex((m) => m.id === op.meld);
    if (idx < 0) return out('That meld isn’t on the table.', i);
    if (op.op === 'add') {
      const r = tryAdd(melds[idx], cards, minRun);
      if (!r.ok) return out(r.error, i);
      melds[idx] = r.meld;
      hand = hand.filter((c) => !cards.includes(c));
    } else if (op.op === 'swap') {
      const r = swapJoker(melds[idx], op.card);
      if (!r.ok) return out(r.error, i);
      melds[idx] = r.meld;
      hand = hand.filter((c) => c !== op.card);
      hand.push(r.joker);
      swapped.push(r.joker);
    } else if (op.op === 'take') {
      if (!rules.steal) return out('Taking cards off the table isn’t allowed with Classic rules.', i);
      const r = takeFrom(melds[idx], op.card, minRun, nextId);
      if (!r.ok) return out(r.error, i);
      melds.splice(idx, 1, ...r.melds);
      nextId = r.nextId;
      loose.push(op.card);
      for (const m of r.melds) touched.add(m.id);
    } else {
      return out('Unknown move.', i);
    }
    touched.add(op.meld);
  }
  return { ok: true, error: null, failedAt: -1, hand, loose, melds, openPoints, swapped, touched, newMelds, nextMeldId: nextId };
}

/**
 * Checks that only apply when the turn ends (with a discard). `sim` is the
 * result of simulateTurn; ctx also carries `took` (card taken from the
 * discard pile this turn, if any).
 */
export function checkEndOfTurn(ctx, sim, discard) {
  if (!sim.ok) return sim.error;
  const opening = !ctx.opened && sim.newMelds.length > 0;
  if (opening && sim.openPoints < OPEN_POINTS) return `To open you need ${OPEN_POINTS} points in new melds. You have ${sim.openPoints}.`;
  if (sim.loose?.length) return 'Put the cards you took from the table into a new meld (with at least one of your own cards), or Undo.';
  if (ctx.took && !ctx.opened && sim.hand.includes(ctx.took)) {
    return `You took ${cardLabel(ctx.took)} from the discard pile, so you have to open with it this turn. Use it in a meld, or put it back.`;
  }
  for (const j of sim.swapped) if (sim.hand.includes(j)) return 'Use the joker you took back in a meld this turn.';
  if (!sim.hand.length) return 'Keep one card to discard: you always end your turn by discarding.';
  if (!discard) return 'Pick a card to discard.';
  if (!sim.hand.includes(discard)) return 'That card isn’t in your hand.';
  if (ctx.took && discard === ctx.took && sim.hand.length > 1) return 'You can’t throw back the card you just took.';
  return null;
}

/** Where could these cards go on the table? (Used for phone highlights and bots.) */
export function fitsOn(melds, cards, minRun = 3) {
  const res = [];
  for (const m of melds) {
    if (tryAdd(m, cards, minRun).ok) res.push({ meld: m.id, op: 'add' });
    if (cards.length === 1 && canSwap(m, cards[0])) res.push({ meld: m.id, op: 'swap' });
  }
  return res;
}
