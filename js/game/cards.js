// Cards for Scala 40: two French decks plus four jokers, 108 cards.
// Every card id is unique so the two copies of a card never get mixed up:
//   "7Ha"  = seven of hearts from deck a, "7Hb" = the same card from deck b
//   "14Sa" = ace of spades (aces are 14; in A-2-3 they count as 1)
//   "X1".."X4" = jokers
// Pure; no DOM.

export const SUITS = ['S', 'H', 'C', 'D']; // spades, hearts, clubs, diamonds (alternating colors)
export const SUIT_SYMBOL = { S: '♠', C: '♣', D: '♦', H: '♥' };
export const SUIT_NAME = { S: 'spades', C: 'clubs', D: 'diamonds', H: 'hearts' };
export const RED = new Set(['D', 'H']);
export const JOKER_POINTS = 25;

const CARD_RE = /^(\d{1,2})([SCDH])([ab])$/;
export const isCardId = (c) => typeof c === 'string' && (CARD_RE.test(c) || /^X[1-4]$/.test(c));
export const isJoker = (c) => typeof c === 'string' && c[0] === 'X';
export const rankOf = (c) => (isJoker(c) ? 0 : Number(c.match(CARD_RE)[1]));
export const suitOf = (c) => (isJoker(c) ? null : c.match(CARD_RE)[2]);

export function rankLabel(r) {
  return { 1: 'A', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || String(r);
}
export const cardLabel = (c) => (isJoker(c) ? 'Joker' : `${rankLabel(rankOf(c))}${SUIT_SYMBOL[suitOf(c)]}`);
export const repLabel = (rep) => `${rankLabel(rep.rank)}${rep.suit ? SUIT_SYMBOL[rep.suit] : ''}`;

/** Points a rank is worth inside a meld (ace low = 1, ace high = 11). */
export function rankPoints(r) {
  if (r === 1) return 1;
  if (r === 14) return 11;
  if (r >= 11) return 10;
  return r;
}

/** Penalty points a card left in your hand costs at the end of a hand. */
export const handPoints = (c) => (isJoker(c) ? JOKER_POINTS : rankPoints(rankOf(c)));

export function makeDeck() {
  const deck = [];
  for (const copy of ['a', 'b']) for (const s of SUITS) for (let r = 2; r <= 14; r++) deck.push(`${r}${s}${copy}`);
  for (let i = 1; i <= 4; i++) deck.push(`X${i}`);
  return deck;
}

export function shuffle(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Hand order: grouped by suit, low to high, jokers at the end. */
export function sortBySuit(hand) {
  return hand.slice().sort((a, b) => {
    if (isJoker(a) || isJoker(b)) return isJoker(a) - isJoker(b) || a.localeCompare(b);
    return SUITS.indexOf(suitOf(a)) - SUITS.indexOf(suitOf(b)) || rankOf(a) - rankOf(b) || a.localeCompare(b);
  });
}

/** Hand order: low to high by rank (good for spotting sets), jokers at the end. */
export function sortByRank(hand) {
  return hand.slice().sort((a, b) => {
    if (isJoker(a) || isJoker(b)) return isJoker(a) - isJoker(b) || a.localeCompare(b);
    return rankOf(a) - rankOf(b) || SUITS.indexOf(suitOf(a)) - SUITS.indexOf(suitOf(b)) || a.localeCompare(b);
  });
}

/** Deterministic RNG for tests and replays. */
export function seededRng(seed = 1) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}
