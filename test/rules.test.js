import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMeld, tryAdd, canSwap, swapJoker, simulateTurn, checkEndOfTurn } from '../js/game/rules.js';
import { makeDeck, handPoints } from '../js/game/cards.js';

const okMeld = (cards, o) => {
  const r = analyzeMeld(cards, o);
  assert.equal(r.ok, true, `${cards} -> ${r.error}`);
  return r.meld;
};
const badMeld = (cards) => assert.equal(analyzeMeld(cards).ok, false, `${cards} should be invalid`);

test('deck has 108 unique cards', () => {
  const d = makeDeck();
  assert.equal(d.length, 108);
  assert.equal(new Set(d).size, 108);
});

test('hand penalty points', () => {
  assert.equal(handPoints('14Sa'), 11);
  assert.equal(handPoints('12Ha'), 10);
  assert.equal(handPoints('7Ca'), 7);
  assert.equal(handPoints('X1'), 25);
});

test('sets', () => {
  const m = okMeld(['7Ha', '7Sa', '7Ca']);
  assert.equal(m.type, 'set');
  assert.equal(m.points, 21);
  assert.equal(okMeld(['14Ha', '14Sa', '14Ca', '14Da']).points, 44);
  badMeld(['7Ha', '7Hb', '7Ca']); // two hearts
  badMeld(['7Ha', '7Sa']);
  badMeld(['7Ha', '7Sa', '7Ca', '7Da', 'X1']); // five
  const j = okMeld(['13Ha', 'X2', '13Sa']);
  assert.equal(j.points, 30);
  assert.deepEqual(j.jokerRep.suits.sort(), ['C', 'D']);
});

test('runs, aces low and high', () => {
  assert.equal(okMeld(['5Ha', '7Ha', '6Ha']).points, 18);
  assert.equal(okMeld(['14Sa', '2Sa', '3Sa']).points, 6);
  assert.equal(okMeld(['12Sa', '13Sa', '14Sa']).points, 31);
  badMeld(['13Sa', '14Sa', '2Sa']); // around the corner
  badMeld(['5Ha', '6Ha', '8Ha']); // gap
  badMeld(['5Ha', '6Ha', '7Ca']); // mixed suits
  badMeld(['5Ha', '5Hb', '6Ha']);
});

test('joker in a run fills a gap or extends', () => {
  const gap = okMeld(['5Ha', 'X1', '7Ha']);
  assert.equal(gap.jokerRep.rank, 6);
  assert.deepEqual(gap.cards, ['5Ha', 'X1', '7Ha']);
  const up = okMeld(['5Ha', '6Ha', 'X1']);
  assert.equal(up.jokerRep.rank, 7);
  const down = okMeld(['13Ha', '14Ha', 'X1']);
  assert.equal(down.jokerRep.rank, 12);
  assert.equal(down.points, 31);
  const lowAce = okMeld(['2Ha', '3Ha', 'X1']);
  assert.equal(lowAce.jokerRep.rank, 4);
  badMeld(['5Ha', 'X1', 'X2']);
});

test('adding to melds keeps the joker where it stands', () => {
  const run = { ...okMeld(['5Ha', '6Ha', 'X1']), id: 'm1', owner: 'p1' }; // joker = 7♥
  assert.equal(tryAdd(run, ['7Ha']).ok, false); // that's a swap, not an add
  assert.equal(tryAdd(run, ['8Ha']).ok, true);
  assert.equal(tryAdd(run, ['4Ha']).ok, true);
  assert.equal(tryAdd(run, ['4Sa']).ok, false);
  assert.equal(tryAdd(run, ['X2']).ok, false); // second joker
  const set = { ...okMeld(['9Ha', '9Sa', '9Ca']), id: 'm2', owner: 'p1' };
  assert.equal(tryAdd(set, ['9Da']).ok, true);
  assert.equal(tryAdd(set, ['9Hb']).ok, false);
});

test('swapping a joker', () => {
  const run = { ...okMeld(['5Ha', '6Ha', 'X1']), id: 'm1', owner: 'p1' };
  assert.equal(canSwap(run, '7Hb'), true);
  assert.equal(canSwap(run, '7Sa'), false);
  const r = swapJoker(run, '7Hb');
  assert.equal(r.ok, true);
  assert.equal(r.joker, 'X1');
  assert.deepEqual(r.meld.cards, ['5Ha', '6Ha', '7Hb']);
  const set = { ...okMeld(['9Ha', '9Sa', 'X3']), id: 'm2', owner: 'p1' };
  assert.equal(canSwap(set, '9Da'), true);
  assert.equal(canSwap(set, '9Hb'), false);
});

test('opening needs 40 and the taken discard', () => {
  const ctx = { pid: 'p1', hand: ['12Ha', '13Ha', '14Ha', '5Sa', '5Ca', '5Da', '2Ca'], melds: [], opened: false, nextMeldId: 1, took: null };
  // 31 + 15 = 46
  let sim = simulateTurn(ctx, [{ op: 'meld', cards: ['12Ha', '13Ha', '14Ha'] }, { op: 'meld', cards: ['5Sa', '5Ca', '5Da'] }]);
  assert.equal(sim.openPoints, 46);
  assert.equal(checkEndOfTurn(ctx, sim, '2Ca'), null);
  sim = simulateTurn(ctx, [{ op: 'meld', cards: ['12Ha', '13Ha', '14Ha'] }]);
  assert.match(checkEndOfTurn(ctx, sim, '2Ca'), /40 points/);
  // Took 2♣ from the discard and didn't use it.
  const took = { ...ctx, took: '2Ca' };
  sim = simulateTurn(took, []);
  assert.match(checkEndOfTurn(took, sim, '5Sa'), /discard pile/);
  // Can't add to others' melds before opening.
  const withMeld = { ...ctx, melds: [{ ...okMeld(['8Sa', '9Sa', '10Sa']), id: 'm1', owner: 'p2' }] };
  sim = simulateTurn(withMeld, [{ op: 'add', meld: 'm1', cards: ['2Ca'] }]);
  assert.equal(sim.ok, false);
});

test('a swapped joker must be used and one card must be left to discard', () => {
  const melds = [{ ...okMeld(['5Ha', '6Ha', 'X1']), id: 'm1', owner: 'p2' }];
  const ctx = { pid: 'p1', hand: ['7Ha', '9Sa', '9Ca', '2Da'], melds, opened: true, nextMeldId: 2, took: null };
  let sim = simulateTurn(ctx, [{ op: 'swap', meld: 'm1', card: '7Ha' }]);
  assert.equal(sim.ok, true);
  assert.match(checkEndOfTurn(ctx, sim, '2Da'), /joker/);
  sim = simulateTurn(ctx, [{ op: 'swap', meld: 'm1', card: '7Ha' }, { op: 'meld', cards: ['9Sa', '9Ca', 'X1'] }]);
  assert.equal(checkEndOfTurn(ctx, sim, '2Da'), null);
  sim = simulateTurn(ctx, [{ op: 'swap', meld: 'm1', card: '7Ha' }, { op: 'meld', cards: ['9Sa', '9Ca', 'X1'] }, { op: 'add', meld: 'm1', cards: ['2Da'] }]);
  assert.equal(sim.ok, false);
});

// ------------------------------------------------------------------ house rules

import { takeFrom, RULESETS } from '../js/game/rules.js';
const house = RULESETS.house;

test('house rules: runs need 4, sets still 3', () => {
  assert.equal(analyzeMeld(['5Ha', '6Ha', '7Ha'], { minRun: 4 }).ok, false);
  assert.equal(analyzeMeld(['5Ha', '6Ha', '7Ha', '8Ha'], { minRun: 4 }).ok, true);
  assert.equal(analyzeMeld(['5Ha', '6Ha', 'X1', '8Ha'], { minRun: 4 }).ok, true);
  assert.equal(analyzeMeld(['7Ha', '7Sa', '7Ca'], { minRun: 4 }).ok, true);
});

test('taking from the table leaves valid melds behind', () => {
  const set4 = { ...okMeld(['9Ha', '9Sa', '9Ca', '9Da']), id: 'm1', owner: 'p2' };
  assert.equal(takeFrom(set4, '9Ha', 4).ok, true);
  const set3 = { ...okMeld(['9Ha', '9Sa', '9Ca']), id: 'm1', owner: 'p2' };
  assert.equal(takeFrom(set3, '9Ha', 4).ok, false);
  const run5 = { ...okMeld(['3Sa', '4Sa', '5Sa', '6Sa', '7Sa']), id: 'm2', owner: 'p2' };
  assert.equal(takeFrom(run5, '7Sa', 4).ok, true);
  assert.equal(takeFrom(run5, '5Sa', 4).ok, false); // middle split -> 2 + 2
  const run9 = { ...okMeld(['2Sa', '3Sa', '4Sa', '5Sa', '6Sa', '7Sa', '8Sa', '9Sa', '10Sa']), id: 'm3', owner: 'p2' };
  const split = takeFrom(run9, '6Sa', 4, 7);
  assert.equal(split.ok, true);
  assert.deepEqual(split.melds.map((m) => m.cards.length), [4, 4]);
  assert.equal(split.melds[1].id, 'm7');
  const withJoker = { ...okMeld(['3Sa', '4Sa', 'X1', '6Sa', '7Sa']), id: 'm4', owner: 'p2' };
  assert.equal(takeFrom(withJoker, 'X1', 4).ok, false);
});

test('taken cards must go into a new meld with a hand card', () => {
  const melds = [{ ...okMeld(['9Ha', '9Sa', '9Ca', '9Da']), id: 'm1', owner: 'p2' }];
  const ctx = { pid: 'p1', hand: ['9Hb', '9Sb', '2Ca', '4Da'], melds, opened: true, nextMeldId: 2, took: null, rules: house };
  let sim = simulateTurn(ctx, [{ op: 'take', meld: 'm1', card: '9Ca' }]);
  assert.equal(sim.ok, true);
  assert.match(checkEndOfTurn(ctx, sim, '2Ca'), /took from the table/);
  sim = simulateTurn(ctx, [{ op: 'take', meld: 'm1', card: '9Ca' }, { op: 'meld', cards: ['9Hb', '9Sb', '9Ca'] }]);
  assert.equal(checkEndOfTurn(ctx, sim, '2Ca'), null);
  // Not before opening, and not with classic rules.
  assert.equal(simulateTurn({ ...ctx, opened: false }, [{ op: 'take', meld: 'm1', card: '9Ca' }]).ok, false);
  assert.equal(simulateTurn({ ...ctx, rules: RULESETS.classic }, [{ op: 'take', meld: 'm1', card: '9Ca' }]).ok, false);
  // Can't add a taken card to another meld.
  const two = [...melds, { ...okMeld(['5Ca', '6Ca', '7Ca', '8Ca']), id: 'm2', owner: 'p2' }];
  sim = simulateTurn({ ...ctx, melds: two }, [{ op: 'take', meld: 'm2', card: '8Ca' }, { op: 'add', meld: 'm1', cards: ['8Ca'] }]);
  assert.equal(sim.ok, false);
});
