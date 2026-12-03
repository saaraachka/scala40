// A plain, honest Scala 40 bot. It only sees what a player would: its own
// hand, the table and the top of the discard pile. Pure; every move it makes
// goes through the same engine checks as a human's.

import { isJoker, rankOf, suitOf, handPoints, SUITS } from '../game/cards.js';
import { analyzeMeld, simulateTurn, checkEndOfTurn, tryAdd, canSwap, takeFrom, OPEN_POINTS } from '../game/rules.js';
import { turnContext } from '../game/engine.js';

/** Best set of separate melds the bot can see in a hand (greedy by points). */
export function findMelds(hand, minRun = 3) {
  const nat = hand.filter((c) => !isJoker(c));
  const jokers = hand.filter(isJoker);
  const cands = [];
  // Sets: one card per suit of a rank.
  const byRank = new Map();
  for (const c of nat) {
    const r = rankOf(c);
    if (!byRank.has(r)) byRank.set(r, new Map());
    const m = byRank.get(r);
    if (!m.has(suitOf(c))) m.set(suitOf(c), c);
  }
  for (const m of byRank.values()) {
    const cards = [...m.values()];
    if (cards.length >= 3) {
      cands.push(cards);
      if (cards.length === 4) for (let i = 0; i < 4; i++) cands.push(cards.filter((_, j) => j !== i));
    }
  }
  // Runs: every stretch of 3+ in a suit (aces both low and high).
  for (const s of SUITS) {
    const at = new Map();
    for (const c of nat) if (suitOf(c) === s && !at.has(rankOf(c))) at.set(rankOf(c), c);
    if (at.has(14)) at.set(1, at.get(14));
    for (let lo = 1; lo <= 12; lo++) {
      if (!at.has(lo)) continue;
      const run = [];
      for (let r = lo; r <= 14 && at.has(r); r++) {
        if (r === 14 && lo === 1) break;
        run.push(at.get(r));
        if (run.length >= minRun) cands.push(run.slice());
      }
    }
  }
  const scored = cands
    .map((cards) => ({ cards, r: analyzeMeld(cards, { minRun }) }))
    .filter((x) => x.r.ok)
    .map((x) => ({ cards: x.r.meld.cards, points: x.r.meld.points }))
    .sort((a, b) => b.points - a.points || b.cards.length - a.cards.length);
  const used = new Set();
  const melds = [];
  for (const m of scored) {
    if (m.cards.some((c) => used.has(c))) continue;
    melds.push(m);
    m.cards.forEach((c) => used.add(c));
  }
  // Each joker completes the best pair (or, with 4-card runs, the best trio) left over.
  for (const j of jokers) {
    const left = nat.filter((c) => !used.has(c));
    let best = null;
    const consider = (cards) => {
      const r = analyzeMeld([...cards, j], { minRun });
      if (r.ok && (!best || r.meld.points > best.points)) best = { cards: r.meld.cards, points: r.meld.points };
    };
    for (let i = 0; i < left.length; i++) {
      for (let k = i + 1; k < left.length; k++) {
        consider([left[i], left[k]]);
        if (minRun > 3) for (let m = k + 1; m < left.length; m++) consider([left[i], left[k], left[m]]);
      }
    }
    if (best) {
      melds.push(best);
      best.cards.forEach((c) => used.add(c));
    }
  }
  return melds;
}

/** How much a card is worth keeping: partners nearby, minus its penalty. */
function keepScore(c, hand) {
  if (isJoker(c)) return 1000;
  let partners = 0;
  for (const o of hand) {
    if (o === c || isJoker(o)) continue;
    if (rankOf(o) === rankOf(c) && suitOf(o) !== suitOf(c)) partners++;
    else if (suitOf(o) === suitOf(c)) {
      const d = Math.abs(rankOf(o) - rankOf(c));
      const dLowAce = Math.abs((rankOf(o) === 14 ? 1 : rankOf(o)) - (rankOf(c) === 14 ? 1 : rankOf(c)));
      if (d === 1 || dLowAce === 1) partners += 1;
      else if (d === 2 || dLowAce === 2) partners += 0.5;
    }
  }
  return partners * 20 - handPoints(c);
}

export function chooseDiscard(hand, avoid = []) {
  const pool = hand.filter((c) => !avoid.includes(c));
  const list = pool.length ? pool : hand;
  return list.slice().sort((a, b) => keepScore(a, hand) - keepScore(b, hand))[0];
}

/** Build this turn's ops for the bot. Returns {ops} or {putBack:true}. */
function plan(ctx) {
  const ops = [];
  const sim = () => simulateTurn(ctx, ops);
  const tryOp = (op) => {
    ops.push(op);
    const r = sim();
    if (!r.ok || r.hand.length < 1) { ops.pop(); return false; }
    return true;
  };
  const minRun = ctx.rules?.minRun ?? 3;
  const melds = findMelds(ctx.hand, minRun);
  if (!ctx.opened) {
    let chosen = melds.slice();
    // Never meld every last card: one has to be left to discard.
    while (chosen.length && chosen.reduce((n, m) => n + m.cards.length, 0) >= ctx.hand.length) chosen.pop();
    const pts = chosen.reduce((t, m) => t + m.points, 0);
    const usesTook = !ctx.took || chosen.some((m) => m.cards.includes(ctx.took));
    if (pts < OPEN_POINTS || !usesTook) return ctx.took ? { putBack: true } : { ops: [] };
    for (const m of chosen) tryOp({ op: 'meld', cards: m.cards });
    return { ops };
  }
  for (const m of melds) tryOp({ op: 'meld', cards: m.cards });
  // Lay off single cards wherever they fit, until nothing more goes.
  for (let changed = true; changed;) {
    changed = false;
    const r = sim();
    for (const c of r.hand) {
      if (isJoker(c)) continue;
      const target = r.melds.find((m) => tryAdd(m, [c], minRun).ok);
      if (target && tryOp({ op: 'add', meld: target.id, cards: [c] })) { changed = true; break; }
    }
  }
  // House rules: borrow a card from the table to finish a pair (or trio) in hand.
  if (ctx.rules?.steal) {
    for (let found = true; found;) {
      found = false;
      const r = sim();
      const hand = r.hand.filter((c) => !isJoker(c));
      if (hand.length < 3) break; // keep at least one card to discard
      outer: for (const m of r.melds) {
        for (const t of m.cards) {
          if (isJoker(t) || !takeFrom(m, t, minRun, r.nextMeldId).ok) continue;
          for (let i = 0; i < hand.length; i++) {
            for (let k = i + 1; k < hand.length; k++) {
              const groups = [[hand[i], hand[k], t]];
              if (minRun > 3) for (let q = k + 1; q < hand.length; q++) groups.push([hand[i], hand[k], hand[q], t]);
              for (const g of groups) {
                if (g.length - 1 >= r.hand.length) continue;
                if (!analyzeMeld(g, { minRun }).ok) continue;
                ops.push({ op: 'take', meld: m.id, card: t });
                if (tryOp({ op: 'meld', cards: g })) { found = true; break outer; }
                ops.pop();
              }
            }
          }
        }
      }
    }
  }
  // Win a joker back when it can be put straight to use.
  for (const c of sim().hand) {
    if (isJoker(c)) continue;
    const r = sim();
    if (!r.hand.includes(c)) continue;
    const m = r.melds.find((x) => canSwap(x, c));
    if (!m) continue;
    ops.push({ op: 'swap', meld: m.id, card: c });
    const after = sim();
    const joker = after.swapped[after.swapped.length - 1];
    const home = after.ok && after.melds.find((x) => x.id !== m.id && tryAdd(x, [joker], minRun).ok);
    if (home) {
      ops.push({ op: 'add', meld: home.id, cards: [joker] });
      const fin = sim();
      if (fin.ok && fin.hand.length >= 1) continue;
      ops.pop();
    }
    ops.pop();
  }
  return { ops };
}

/** The bot's move right now, or null if it isn't its turn. */
export function chooseBotAction(s, pid) {
  if (s.phase !== 'playing' || s.turn?.pid !== pid) return null;
  const ctx = turnContext(s, pid);
  if (!s.turn.drawn) {
    const top = s.discard[s.discard.length - 1];
    if (top && (ctx.opened || ctx.rules.discardBeforeOpen)) {
      const withTop = { ...ctx, hand: [...ctx.hand, top], took: top };
      const p = plan(withTop);
      if (p.ops?.length) {
        const r = simulateTurn(withTop, p.ops);
        const used = r.ok && !r.hand.includes(top);
        if (used && !checkEndOfTurn(withTop, r, chooseDiscard(r.hand, [top, ...r.swapped]))) return { type: 'draw', from: 'discard' };
      }
    }
    return { type: 'draw', from: 'stock' };
  }
  const p = plan(ctx);
  if (p.putBack) return { type: 'putBack' };
  let ops = p.ops;
  let r = simulateTurn(ctx, ops);
  let discard = chooseDiscard(r.hand, [ctx.took, ...r.swapped].filter(Boolean));
  if (checkEndOfTurn(ctx, r, discard)) {
    // Something about the plan doesn't hold: play safe and just discard.
    if (ctx.took && !ctx.opened) return { type: 'putBack' };
    ops = [];
    r = simulateTurn(ctx, ops);
    discard = chooseDiscard(r.hand, [ctx.took].filter(Boolean));
  }
  return { type: 'turn', ops, discard };
}
