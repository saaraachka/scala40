import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededRng } from '../js/game/cards.js';
import {
  createGame, addPlayer, startGame, nextHand, act, setSetting, timeout, publicView, playerView, NOT_OPENED_PENALTY,
} from '../js/game/engine.js';

function lobby(n = 2, settings = {}) {
  let s = createGame();
  s = setSetting(s, 'rules', settings.rules || 'classic');
  for (let i = 1; i <= n; i++) s = addPlayer(s, { id: `p${i}`, name: `P${i}` });
  for (const [k, v] of Object.entries(settings)) s = setSetting(s, k, v);
  return s;
}

/** A started hand with cards set by hand; p1 to play. */
function rigged({ hands, discard = ['2Cb'], melds = [], opened = {}, settings = {} }) {
  let s = startGame(lobby(Object.keys(hands).length, settings), seededRng(3)).state;
  const used = new Set([...Object.values(hands).flat(), ...discard, ...melds.flatMap((m) => m.cards)]);
  s.stock = s.stock.concat(Object.values(s.hands).flat(), s.discard).filter((c) => !used.has(c));
  s.hands = JSON.parse(JSON.stringify(hands));
  s.discard = discard.slice();
  s.melds = melds;
  s.opened = { ...Object.fromEntries(Object.keys(hands).map((p) => [p, false])), ...opened };
  s.turn = { pid: 'p1', drawn: false, from: null, card: null };
  return s;
}

test('deal: 13 cards each, one face up, the rest in the deck', () => {
  const s = startGame(lobby(4), seededRng(7)).state;
  for (const p of s.order) assert.equal(s.hands[p].length, 13);
  assert.equal(s.discard.length, 1);
  assert.equal(s.stock.length, 108 - 52 - 1);
  assert.equal(s.turn.pid, s.order[(s.order.indexOf(s.dealer) + 1) % 4]);
});

test('only the player whose turn it is can move, and must draw first', () => {
  const s = rigged({ hands: { p1: ['3Ha', '9Sa'], p2: ['4Ha'] } });
  assert.equal(act(s, 'p2', { type: 'draw', from: 'stock' }).ok, false);
  assert.equal(act(s, 'p1', { type: 'turn', ops: [], discard: '3Ha' }).ok, false);
  const r = act(s, 'p1', { type: 'draw', from: 'stock' });
  assert.equal(r.ok, true);
  assert.equal(r.state.hands.p1.length, 3);
});

test('taking the discard and putting it back', () => {
  const s = rigged({ hands: { p1: ['3Ha', '9Sa'], p2: ['4Ha'] }, discard: ['8Ca', '5Da'] });
  let r = act(s, 'p1', { type: 'draw', from: 'discard' });
  assert.ok(r.state.hands.p1.includes('5Da'));
  assert.equal(act(r.state, 'p1', { type: 'turn', ops: [], discard: '3Ha' }).ok, false); // must open with it
  r = act(r.state, 'p1', { type: 'putBack' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.state.discard, ['8Ca', '5Da']);
  assert.equal(r.state.turn.drawn, false);
});

test('opening with 40 and going out ends the hand with penalties', () => {
  const s = rigged({
    hands: { p1: ['12Ha', '13Ha', '14Ha', '9Sa', '9Ca', '9Da', '4Sa'], p2: ['5Ha', '14Sa', 'X1'], p3: ['2Ha'] },
    discard: ['2Cb'],
    opened: { p3: true },
  });
  let r = act(s, 'p1', { type: 'draw', from: 'discard' }); // 2♣, can't use it -> put back
  r = act(r.state, 'p1', { type: 'putBack' });
  r = act(r.state, 'p1', { type: 'draw', from: 'stock' });
  const drawn = r.state.turn.card;
  const ops = [{ op: 'meld', cards: ['12Ha', '13Ha', '14Ha'] }, { op: 'meld', cards: ['9Sa', '9Ca', '9Da'] }];
  // Discarding the drawn card leaves 4♠: not out yet.
  r = act(r.state, 'p1', { type: 'turn', ops, discard: drawn });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.state.opened.p1, true);
  assert.equal(r.state.lastEvent.openPoints, 58);
  assert.equal(r.state.turn.pid, 'p2');

  // Rig a finish: p1 holds one card next turn and discards to go out.
  let t = r.state;
  t.turn = { pid: 'p1', drawn: true, from: 'stock', card: '4Sa' };
  t.hands.p1 = ['4Sa'];
  const end = act(t, 'p1', { type: 'turn', ops: [], discard: '4Sa' });
  assert.equal(end.ok, true, end.error);
  const res = end.state.roundResult;
  assert.equal(res.winner, 'p1');
  assert.equal(res.rows.find((x) => x.pid === 'p2').pen, NOT_OPENED_PENALTY);
  assert.equal(res.rows.find((x) => x.pid === 'p3').pen, 2);
  assert.equal(end.state.phase, 'roundOver');
  const nx = nextHand(end.state, seededRng(9));
  assert.equal(nx.ok, true);
  assert.equal(nx.state.round, 2);
});

test('reaching the target knocks you out; last one standing wins', () => {
  const s = rigged({ hands: { p1: ['4Sa'], p2: ['5Ha'] }, settings: { target: 101 } });
  s.scores = { p1: 0, p2: 50 };
  s.turn = { pid: 'p1', drawn: true, from: 'stock', card: '4Sa' };
  const r = act(s, 'p1', { type: 'turn', ops: [], discard: '4Sa' });
  assert.equal(r.state.phase, 'over');
  assert.equal(r.state.champion, 'p1');
  assert.deepEqual(r.state.out, ['p2']);
  assert.equal(r.state.wins.p1, 1);
});

test('one-hand match ends after a single hand', () => {
  const s = rigged({ hands: { p1: ['4Sa'], p2: ['5Ha'] }, settings: { target: 0 } });
  s.turn = { pid: 'p1', drawn: true, from: 'stock', card: '4Sa' };
  const r = act(s, 'p1', { type: 'turn', ops: [], discard: '4Sa' });
  assert.equal(r.state.phase, 'over');
  assert.equal(r.state.champion, 'p1');
});

test('timeout draws and discards for you', () => {
  const s = rigged({ hands: { p1: ['3Ha', '9Sa'], p2: ['4Ha'] } });
  const t = timeout(s, seededRng(1));
  assert.equal(t.hands.p1.length, 2);
  assert.equal(t.turn.pid, 'p2');
  assert.equal(t.lastEvent.timedOut, true);
});

test('views never leak other hands', () => {
  const s = startGame(lobby(3), seededRng(2)).state;
  const v = publicView(s);
  assert.equal(v.hand, undefined);
  const json = JSON.stringify(v);
  for (const c of s.hands.p2) assert.equal(json.includes(`"${c}"`), false, `${c} leaked`);
  const pv = playerView(s, 'p1');
  assert.deepEqual(pv.hand, s.hands.p1);
  assert.equal(pv.stockCount, s.stock.length);
});

test('house rules: no taking the discard until the turn after opening', () => {
  const s = rigged({ hands: { p1: ['3Ha', '9Sa'], p2: ['4Ha'] }, discard: ['8Ca', '5Da'], settings: { rules: 'house' } });
  assert.match(act(s, 'p1', { type: 'draw', from: 'discard' }).error, /after you open/);
  s.opened.p1 = true;
  assert.equal(act(s, 'p1', { type: 'draw', from: 'discard' }).ok, true);
});
