// Plays many seeded all-bot matches through the real engine and checks that
// every bot move is legal, no card is ever lost or duplicated, and every
// match ends. Set BOT_SIM_GAMES=500 for a longer soak.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededRng } from '../js/game/cards.js';
import { analyzeMeld } from '../js/game/rules.js';
import { createGame, addPlayer, startGame, nextHand, act, pending, setSetting, timeout } from '../js/game/engine.js';
import { chooseBotAction } from '../js/bot/bot.js';

const GAMES = Number(process.env.BOT_SIM_GAMES) || 60;

function allCards(s) {
  return [...s.stock, ...s.discard, ...Object.values(s.hands).flat(), ...s.melds.flatMap((m) => m.cards)];
}

test(`${GAMES} bot matches end with every card accounted for`, () => {
  const stats = { steals: 0, hands: 0, opens: 0, swaps: 0, takes: 0, timeouts: 0, outs: 0 };
  for (let g = 0; g < GAMES; g++) {
    const rng = seededRng(500 + g);
    const n = 2 + (g % 5);
    let s = createGame();
    for (let i = 1; i <= n; i++) s = addPlayer(s, { id: `b${i}`, name: `B${i}`, bot: 'normal' });
    s = setSetting(s, 'target', g % 4 === 3 ? 0 : 101);
    s = setSetting(s, 'rules', g % 2 ? 'classic' : 'house');
    s = startGame(s, rng).state;
    let steps = 0;
    while (s.phase !== 'over') {
      assert.ok(++steps < 40000, `match ${g} did not end`);
      if (s.phase === 'roundOver') {
        s = nextHand(s, rng).state;
        continue;
      }
      const p = pending(s);
      assert.ok(p, 'playing but nothing pending');
      const pid = p.actors[0];
      if (rng() < 0.01) {
        s = timeout(s, rng);
        stats.timeouts++;
      } else {
        const a = chooseBotAction(s, pid);
        assert.ok(a, `bot ${pid} had no move`);
        const r = act(s, pid, a, rng);
        assert.equal(r.ok, true, `match ${g}: ${pid} ${JSON.stringify(a)} -> ${r.error}`);
        if (a.type === 'draw' && a.from === 'discard') stats.takes++;
        if (a.type === 'turn') { stats.swaps += a.ops.filter((o) => o.op === 'swap').length; stats.steals += a.ops.filter((o) => o.op === 'take').length; }
        if (r.state.lastEvent?.opened) stats.opens++;
        s = r.state;
      }
      if (s.phase === 'playing') {
        const cards = allCards(s);
        assert.equal(cards.length, 108, `match ${g}: card count`);
        assert.equal(new Set(cards).size, 108, `match ${g}: duplicate card`);
        for (const m of s.melds) assert.ok(analyzeMeld(m.cards, { type: m.type, pinJoker: m.type === 'run' ? m.jokerRep?.rank : null, minRun: s.settings.rules === 'house' ? 4 : 3 }).ok, `bad meld ${m.cards}`);
      } else {
        stats.hands++;
        if (s.lastEvent.winner) stats.outs++;
      }
    }
    assert.ok(s.champion, `match ${g} has no winner`);
  }
  assert.ok(stats.opens > 0, 'bots never opened');
  assert.ok(stats.takes > 0, 'bots never took the discard');
  assert.ok(stats.steals > 0, 'bots never took from the table');
  assert.ok(stats.outs > stats.hands * 0.9, `most hands should end with someone going out (${stats.outs}/${stats.hands})`);
  console.log(stats);
});
