# Scala 40

The Italian rummy for playing in person. One shared screen is the **table** (a TV, an iPad AirPlayed to a TV, or a laptop), and everyone holds their cards on their own **phone**. It is a fully static site: plain HTML, CSS and JavaScript with no build step, no backend you run, and no accounts. It shares its networking, sound and haptics with [Durak](https://github.com/saaraachka/durak) and [Tile Rummy](https://github.com/saaraachka/rummikub), so joining, reconnecting and the test bench work the same way in all three.

## How a game goes

1. Open `/table/` on the TV screen. It shows a 4-letter room code and a QR code.
2. Everyone scans the QR code (or opens `/play/` and types the code) and enters a name. Short on people? Tap **＋ Add bot**.
3. Pick the rules in the lobby:
   - **Rules**: **House** (the default: runs need 4 cards, and after you open you can take cards off the table) or **Classic** (official Scala 40). See below.
   - **Play to**: 101 (classic), 201 (a longer match) or **One hand**.
   - **Timer**: off, 1 minute, 90 seconds or 2 minutes per turn.
4. Tap **Start game**. Everyone gets 13 cards; the TV says who goes first.
5. Play on the phones. When it's your turn your phone flashes, vibrates and plays a sound.
6. When someone goes out, the TV shows what everyone had left and the running scores. **Next hand** deals again; once only one player is left under the limit, they win the match.

### What the TV shows

- **Middle:** every meld on the table, grouped under the player who laid it. Melds that just changed glow for a few seconds, and a joker shows the card it stands for (for example a purple **7♥**).
- **Bottom:** the deck with how many cards are left, the discard pile with its top card face up, and a plain sentence about the last move ("Ana opened with 46 points, discarded 9♣").
- **Right side:** each player with their card count, whether they've opened (**✓ Opened** or **Needs 40**), and their score with a bar towards the limit. Whoever's turn it is is outlined in yellow.

The TV never shows anyone's hand.

### On your phone

You plan the whole turn on your phone and nothing is sent until you discard, so you can try things and undo freely. A strip at the top always shows where you are: **1 Draw › 2 Meld › 3 Discard**, with the current step in yellow and finished steps ticked. The TV header shows the same three steps for whoever's turn it is.

1. **Draw.** Tap **Draw from deck**, or **Take** the top discard (House rules: only from the turn after you open). The card you drew drops into your hand with a green edge and a **NEW** tag (it keeps that for the rest of your turn), and the Draw step says which card it was. Before you've opened, you may only take the discard if you open with it this turn; if it doesn't work out, **Put it back** and draw from the deck instead.
2. **Meld.** Tap cards in your hand to select them (they lift up with a blue edge). A line under the table tells you right away whether they make a valid meld and what it's worth ("✓ run 5♥–8♥ · 26 pts"). Tap **Lay down** to put it on your table.
3. **Opening meter.** Until you've opened, a bar shows your points so far: **Opening: 27 / 40**.
4. **Add to the table** (from the turn after you open). Select cards and every meld they'd fit on glows green; tap one to add them. Selecting the real card a joker stands for lets you **swap it for the joker**, which then has to go into a meld that same turn (it's tagged **use it** in your hand).
5. **Take from the table** (House rules, from the turn after you open). With nothing selected, tap a card in any meld on the table to take it. It moves to a "From the table" row above your hand. Select it together with your own cards and lay down a new meld. A set has to keep 3 cards and a run 4, so you can only take a card a meld can spare; the phone tells you if it can't.
6. **Discard** to end your turn: select one card and tap **Discard**. The Discard button only appears when that discard is actually allowed. If it isn't (melds under 40, a swapped joker not used yet, the card you just took), the Discard step stays greyed out and the phone says exactly what's missing.
7. **↶ Undo** takes back the last thing you staged. **Sort by rank / suit** reorders your hand.

## Rules as implemented

There are two rule sets, picked in the lobby. **House rules** (the default) are how Sarah learned it; **Classic** is the official game. Everything below applies to both unless it says otherwise.

| | House | Classic |
|---|---|---|
| Shortest run | 4 cards | 3 cards |
| Shortest set | 3 cards | 3 cards |
| Take cards off the table | Yes, from the turn after you open | No |
| Take the top discard | Only from the turn after you open | Any time, but before opening only to open with it that turn |

**Taking from the table (House).** From the turn after you open, you can take cards out of any meld on the table, as long as what's left is still valid: a set keeps at least 3 cards, a run at least 4. Taking from the middle of a long run splits it in two, and each half needs 4+. You can't take a joker (swap the real card in for it instead). Every card you take must go into a new meld that also uses at least one card from your hand, in that same turn; taken cards can't go into your hand or onto another meld.

- **Cards.** Two 52-card decks plus 4 jokers (108 cards). 2 to 6 players, 13 cards each. One card starts the discard pile; the rest is the deck. Each hand, the first player moves one seat to the left.
- **Melds.** A **set** is 3 or 4 cards of the same rank in different suits (no two of the same suit). A **run** is 4 or more (House) or 3 or more (Classic) cards of one suit in a row. Aces go low (A-2-3) or high (Q-K-A) but never around the corner (K-A-2).
- **Jokers.** Each meld may hold at most one joker. On the table it keeps standing for the card it replaced.
- **Points.** In melds, aces are worth 11 (1 in A-2-3), J/Q/K 10, number cards their value; a joker is worth the card it stands for.
- **Opening.** Your first melds must add up to at least **40 points in one turn**. Only your own new melds count. In the turn you open you can't yet add to other melds or swap jokers; from the next turn on you can lay new melds of any value and add to any meld on the table.
- **Taking the discard.** Instead of drawing you may take the top discard: with House rules only from the turn after you open; with Classic rules any time, but before opening you must open with it that same turn (or put it back). You can't discard the card you just took.
- **Swapping a joker.** Once you've opened, you can put the real card in place of a joker on the table and take the joker, but you must use that joker in a meld in the same turn.
- **Discarding.** Every turn ends with a discard, so you always keep one card back. Discarding your last card goes out and ends the hand.
- **Deck runs out.** The discard pile (minus its top card) is shuffled back in, at most twice per hand. If it runs out after that (rare: usually jokers nobody can place), the hand ends with no winner and everyone counts their cards.
- **Scoring.** The player who goes out scores 0. Everyone else adds up the cards left in their hand (joker 25, ace 11, J/Q/K 10, others face value). If you never opened, you take a flat **100**.
- **Winning.** With "Play to 101" (or 201), anyone who reaches that total is out of the match; the last player left wins. With "One hand", whoever goes out wins.
- **Timer.** The clock covers a whole turn. If it runs out, you draw from the deck (if you hadn't yet) and discard the card you drew; anything you'd planned on your phone is dropped.
- **Disconnected players.** If the game is waiting on a player whose phone has dropped off (a locked phone counts), a 2-minute clock starts even with the timer off, so the game can't stall forever. Their seat and hand are kept; reopening the join link on the same phone puts them straight back in.

Not included (yet): the "chiusura in mano" bonus (going out all at once), re-entering a match after being knocked out, and house rules like forbidding a discard that could be added to the table.

## Deploying to GitHub Pages

The repository root is the site, so there is nothing to build.

1. Create a new repository on GitHub called `scala40` and push this folder to it.
2. Open the repository's **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to "Deploy from a branch", choose `main` and the `/ (root)` folder, and save.
4. After a minute the site is live at `https://<your-username>.github.io/scala40/`. The table is at `…/table/` and phones join at `…/play/` (the QR code links there with the room code filled in).

## Testing locally

```sh
npm test            # meld rules, the engine, and 60 simulated all-bot matches (every card accounted for, every match ends)
npm run serve       # static server on http://localhost:8080
```

- **One-page test bench:** open `http://localhost:8080/dev.html`. It shows the table and 2–6 phones side by side, already joined, talking over `BroadcastChannel` instead of the internet.
- **Watch mode:** `http://localhost:8080/table/?bots=4` plays an all-bot game on the table (add `&target=0` for a single hand).
- **Separate tabs as phones:** table at `/table/?net=local`, phones at `/play/?net=local&room=CODE&slot=1`, `slot=2`, and so on.
- **Real phones on your Wi-Fi:** `npm run serve` prints your LAN address; open the table there and scan the QR code.
- Table URL flags: `fresh=1` ignores the saved game, `code=ABCD` asks for a specific room code. On any page, `relay=1` forces traffic through TURN.
- `BOT_SIM_GAMES=500 npm test` runs a longer bot soak.

If phones can't connect on some networks (guest Wi-Fi, office networks), see the STUN/TURN notes in `js/config.js`; the setup is identical to Durak's and Tile Rummy's.

## How it works

```
index.html            landing page
table/  play/         the two entry points (TV and phone)
dev.html              offline test bench
js/config.js          app id, WebRTC STUN/TURN servers, sound manifest
js/game/cards.js      card ids (two decks + jokers), points, sorting        (pure)
js/game/rules.js      what's a set or a run, adding, joker swaps, and
                      simulating a whole turn                               (pure)
js/game/engine.js     deal, draw, turns, scoring, matches, timeouts          (pure)
js/bot/bot.js         heuristic bot                                          (pure)
js/audio/cues.js      which sound or vibration goes with which event         (pure)
js/table/main.js      host: room, clock, bots, TV rendering
js/play/main.js       phone: hand, turn planning, action buttons
js/net/               room layer and transports (shared with Durak / Tile Rummy)
js/audio/ js/ui/      sound player, haptics, card markup
vendor/               PeerJS 1.5.5 and qrcode-generator 2.0.4 (both MIT)
```

The table is the only source of truth. It keeps the full game state and sends each phone a view with the public state and that phone's own hand. A phone sends a whole turn at once (the list of melds, additions and swaps plus the discard); the table replays it with the same `simulateTurn()` the phone used for its preview and only accepts it if every step is legal. Phones never see each other's cards. The table saves the game to `localStorage`, so reloading the TV mid-game picks up where it left off.

Sounds are short samples in `/sounds` (shared with the other games); any missing file falls back to a synthesized placeholder. Swap in your own by editing the `SOUNDS` list in `js/config.js`.
