// Game rules tests: node tests/test_games.js
const G = require('../games.js');
const V = require('../vision.js');
let fails = 0;
const eq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) { fails++; console.log('FAIL', msg, JSON.stringify(a), '!=', JSON.stringify(b)); } };
// Dart from a label like T20, D16, 5, 25, BULL, MISS.
const dart = (t) => {
  if (t === 'MISS') return { score: { number: 0, multiplier: 0, points: 0, label: 'MISS' } };
  if (t === 'BULL') return { score: { number: 25, multiplier: 2, points: 50, label: 'BULL' } };
  const m = t[0] === 'T' ? 3 : t[0] === 'D' ? 2 : 1;
  const n = +(m > 1 ? t.slice(1) : t);
  return { score: { number: n, multiplier: m, points: n * m, label: V.throwLabel(n, m) } };
};
const turn = (m, ...ts) => { for (const t of ts) m.darts.push(dart(t)); const ev = G.evalTurn(m); G.commitTurn(m); return ev; };

// X01
let m = G.newMatch('x01', ['A', 'B'], { start: 101 });
turn(m, 'T20', '1', '20');            // A 101 -> 20
eq(m.players[0].score, 20, 'x01 subtract');
turn(m, 'T20', 'T20', 'MISS');        // B 101 -> -19 bust
eq(m.players[1].score, 101, 'x01 bust stays');
m.darts.push(dart('20'));             // A on 20 hits single 20 -> 0 without double = bust
eq(G.evalTurn(m).bust, true, 'x01 must finish on double');
m.darts = [];
m.darts.push(dart('D10'));
eq(G.evalTurn(m).won, true, 'x01 checkout');
G.commitTurn(m);
eq(m.winner, 'A', 'x01 winner');
G.undo(m);
eq([m.winner, m.current, m.players[0].score, m.darts.length], [null, 0, 20, 1], 'undo restores turn');
eq(G.checkout(170, 3), ['T20', 'T20', 'Bull'], 'checkout 170');
eq(G.checkout(40, 1), ['D20'], 'checkout 40');
m = G.newMatch('x01', ['A'], { start: 301, in: 'double' });
turn(m, 'T20', 'D10', '5');
eq(m.players[0].score, 301 - 25, 'double in counts from the double');

// Cricket
m = G.newMatch('cricket', ['A', 'B'], {});
turn(m, 'T20', '20', 'D20');          // A closes 20 and scores 3*20
eq([m.players[0].marks[20], m.players[0].points], [3, 60], 'cricket scoring');
turn(m, 'T20', '5', '5');             // B closes 20
turn(m, 'T20', 'MISS', 'MISS');       // A: 20 dead, no points
eq(m.players[0].points, 60, 'cricket dead number');
m = G.newMatch('cricket', ['Solo'], {});
for (const n of [20, 19, 18, 17, 16, 15]) turn(m, 'T' + n, 'MISS', 'MISS');
turn(m, 'BULL', '25', 'MISS');
eq(m.winner, 'Solo', 'cricket solo win');

// Around the clock
m = G.newMatch('clock', ['A'], { skip: 'yes', bull: 'yes' });
turn(m, '1', 'D2', 'T5');             // 1 -> 2, D2 -> 4 (skip 2), T5 misses (need 4)
eq(m.players[0].next, 4, 'clock skip');
m = G.newMatch('clock', ['A'], { skip: 'no', bull: 'no' });
m.players[0].next = 20;
turn(m, 'D20');
eq(m.winner, 'A', 'clock finish on 20');

// Shanghai
m = G.newMatch('shanghai', ['A', 'B'], { rounds: 7 });
turn(m, '1', 'D1', 'T1');
eq(m.winner, 'A', 'shanghai instant win');
m = G.newMatch('shanghai', ['A', 'B'], { rounds: 2 });
turn(m, '1', '1', 'MISS'); turn(m, 'T1', 'MISS', 'MISS'); // round 1: A 2, B 3
turn(m, 'D2', 'MISS', 'MISS'); turn(m, 'MISS', 'MISS', 'MISS'); // round 2: A 6, B 3
eq(m.winner, 'A', 'shanghai rounds winner');

// Killer
m = G.newMatch('killer', ['A', 'B'], { lives: 3 });
m.players[0].num = 5; m.players[1].num = 9;
turn(m, 'D5', 'D9', 'D9');            // A becomes killer, takes 2 lives from B
eq([m.players[0].killer, m.players[1].lives], [true, 1], 'killer basics');
turn(m, 'MISS', 'MISS', 'MISS');
turn(m, 'D9', 'MISS', 'MISS');
eq(m.winner, 'A', 'killer winner');

// Bob's 27
m = G.newMatch('bobs27', ['A'], {});
turn(m, 'D1', 'D1', 'MISS');          // +4
eq(m.players[0].score, 31, 'bobs hits');
turn(m, '2', 'MISS', 'MISS');         // -4
eq(m.players[0].score, 27, 'bobs miss');

// High score
m = G.newMatch('highscore', ['A', 'B'], { rounds: 1 });
turn(m, 'T20', 'T20', 'T20'); turn(m, '1', '1', '1');
eq([m.players[0].score, m.winner], [180, 'A'], 'high score');

// Every game renders and has rules.
for (const g of G.GAMES) {
  const mm = G.newMatch(g.id, ['A', 'B'], {});
  const ev = G.evalTurn(mm);
  if (!g.view(mm, ev).includes('A') || !g.rules.length || !g.name) { fails++; console.log('FAIL render', g.id); }
  if (g.hint) g.hint(mm, ev, []);
}
console.log(fails ? fails + ' failures' : 'ALL PASS');
