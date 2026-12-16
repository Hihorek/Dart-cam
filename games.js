// Darts games: rules text and scoring. No DOM here, so it can be tested in Node.
// Each game works out the current turn from scratch from its darts (so fixing or removing a
// dart just re-runs it), and only changes the match when the turn is committed.
(function (root) {
  'use strict';

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isBull = (d) => d.number === 25;
  const isDouble = (d) => d.multiplier === 2; // includes the bullseye (double 25)
  const label = (n) => (n === 25 ? 'Bull' : String(n));

  // ---------- Checkout suggestions (double out) ----------
  const ALL_THROWS = [];
  for (let n = 20; n >= 1; n--) for (const m of [3, 1, 2]) ALL_THROWS.push({ n, m, v: n * m, t: (m === 3 ? 'T' : m === 2 ? 'D' : '') + n });
  ALL_THROWS.push({ n: 25, m: 1, v: 25, t: '25' }, { n: 25, m: 2, v: 50, t: 'Bull' });
  const FINISHES = ALL_THROWS.filter((t) => t.m === 2);
  function checkout(rem, darts) {
    if (rem > 170 || rem < 2) return null;
    if (darts >= 1) for (const f of FINISHES) if (f.v === rem) return [f.t];
    if (darts >= 2) for (const a of ALL_THROWS) for (const f of FINISHES) if (a.v + f.v === rem) return [a.t, f.t];
    if (darts >= 3) {
      for (const a of ALL_THROWS) for (const b of ALL_THROWS) for (const f of FINISHES) {
        if (a.v + b.v + f.v === rem) return [a.t, b.t, f.t];
      }
    }
    return null;
  }

  // ---------- Games ----------
  const X01 = {
    id: 'x01',
    name: '301 / 501 / 701',
    blurb: 'Count down to exactly zero. The classic.',
    minPlayers: 1,
    options: [
      { key: 'start', label: 'Starting score', choices: [[501, '501'], [301, '301'], [701, '701']], def: 501 },
      { key: 'out', label: 'Finish on', choices: [['double', 'A double (standard)'], ['any', 'Anything']], def: 'double' },
      { key: 'in', label: 'Start scoring', choices: [['any', 'Straight away'], ['double', 'After hitting a double']], def: 'any' },
    ],
    rules: [
      'Everyone starts on the same score (usually 501) and takes turns of three darts. Whatever you hit is taken off your score.',
      'The first player to reach exactly zero wins.',
      'Standard rules: your last dart must be a double (the thin outer ring) or the bullseye. Going below zero, landing on exactly 1, or reaching zero without a double is a "bust": your score goes back to what it was at the start of that turn, and your turn ends.',
      'With "After hitting a double" turned on, nothing counts until you hit a double; that double and everything after it counts.',
      'When you can finish, the app suggests a way to check out.',
    ],
    setup(m) { for (const p of m.players) { p.score = m.opts.start; p.opened = m.opts.in !== 'double'; } },
    evalTurn(m, darts) {
      const p = m.players[m.current];
      let rem = p.score, opened = p.opened, counted = 0, bust = false, won = false;
      for (const d of darts) {
        if (!opened && isDouble(d)) opened = true;
        if (!opened) continue;
        rem -= d.points;
        counted += d.points;
        if (rem < 0 || (m.opts.out === 'double' && (rem === 1 || (rem === 0 && !isDouble(d))))) { bust = true; break; }
        if (rem === 0) { won = true; break; }
      }
      const done = bust || won || darts.length >= 3;
      return {
        locked: done,
        bust, won, opened,
        remaining: bust ? p.score : rem,
        summary: bust ? 'Bust' : String(counted),
        message: bust ? 'Bust! Pull your darts.' : won ? `${p.name} checks out!` : null,
      };
    },
    commit(m, darts, ev) {
      const p = m.players[m.current];
      if (ev.bust) return;
      p.score = ev.remaining;
      p.opened = ev.opened;
      if (ev.won) m.winner = p.name;
    },
    hint(m, ev, darts) {
      if (m.opts.out !== 'double' || !ev.opened) return '';
      const c = checkout(ev.remaining, 3 - darts.length);
      return c ? `Checkout: ${c.join(' ')}` : '';
    },
    view(m, ev) {
      return cards(m, (p, i) => ({
        big: i === m.current && !m.winner ? ev.remaining : p.score,
        small: !p.opened ? 'Needs a double to start' : '',
      }));
    },
  };

  const CRICKET_NUMS = [20, 19, 18, 17, 16, 15, 25];
  const Cricket = {
    id: 'cricket',
    name: 'Cricket',
    blurb: 'Close 15 to 20 and the bull, and score on the ones others haven’t closed.',
    minPlayers: 1,
    options: [
      { key: 'points', label: 'Scoring', choices: [['yes', 'With points (standard)'], ['no', 'No points, just close them']], def: 'yes' },
    ],
    rules: [
      'Only 15, 16, 17, 18, 19, 20 and the bull count. You need three "marks" on a number to close it: a single is one mark, a double two, a treble three. The outer bull is one mark and the bullseye two.',
      'Once you have closed a number, any more marks on it score points (the number times the marks) as long as at least one other player hasn’t closed it yet. When everyone has closed a number, it’s dead.',
      'You win by closing all seven targets while having at least as many points as everyone else. If you’ve closed everything but are behind on points, keep scoring on numbers the others haven’t closed.',
      'On the board, / is one mark, X is two and ⊗ means closed.',
    ],
    setup(m) { for (const p of m.players) { p.marks = Object.fromEntries(CRICKET_NUMS.map((n) => [n, 0])); p.points = 0; } },
    simulate(m, darts) {
      const players = m.players.map((p) => ({ marks: { ...p.marks }, points: p.points }));
      const me = players[m.current];
      let marks = 0;
      for (const d of darts) {
        if (!CRICKET_NUMS.includes(d.number)) continue;
        const hits = d.multiplier;
        marks += hits;
        const before = me.marks[d.number];
        const extra = Math.max(0, before + hits - 3);
        me.marks[d.number] = Math.min(3, before + hits);
        const othersOpen = players.some((q, i) => i !== m.current && q.marks[d.number] < 3);
        if (extra && othersOpen && m.opts.points === 'yes') me.points += extra * d.number;
      }
      const closedAll = CRICKET_NUMS.every((n) => me.marks[n] >= 3);
      const best = Math.max(...players.map((q, i) => (i === m.current ? -Infinity : q.points)));
      const won = closedAll && (m.opts.points === 'no' || players.length === 1 || me.points >= best);
      return { players, marks, won };
    },
    evalTurn(m, darts) {
      const s = this.simulate(m, darts);
      return {
        locked: s.won || darts.length >= 3,
        won: s.won,
        sim: s.players,
        summary: `${s.marks} mark${s.marks === 1 ? '' : 's'}`,
        message: s.won ? `${m.players[m.current].name} wins!` : null,
      };
    },
    commit(m, darts, ev) {
      ev.sim.forEach((q, i) => { m.players[i].marks = q.marks; m.players[i].points = q.points; });
      if (ev.won) m.winner = m.players[m.current].name;
    },
    hint(m, ev) {
      const me = ev.sim[m.current];
      const open = CRICKET_NUMS.filter((n) => me.marks[n] < 3);
      return open.length ? `Still to close: ${open.map(label).join(', ')}` : 'All closed: score points to win';
    },
    view(m, ev) {
      const sim = m.winner ? m.players : ev.sim;
      const sym = (k) => ['', '/', 'X', '⊗'][Math.min(3, k)];
      const head = m.players.map((p, i) => `<th class="${i === m.current && !m.winner ? 'on' : ''}">${esc(p.name)}</th>`).join('');
      const rows = CRICKET_NUMS.map((n) => {
        const dead = sim.every((q) => q.marks[n] >= 3);
        return `<tr class="${dead ? 'dead' : ''}"><td class="num">${label(n)}</td>${sim.map((q) => `<td>${sym(q.marks[n])}</td>`).join('')}</tr>`;
      }).join('');
      const pts = m.opts.points === 'yes' ? `<tr class="pts"><td class="num">Points</td>${sim.map((q) => `<td>${q.points}</td>`).join('')}</tr>` : '';
      return `<table class="cricket"><thead><tr><th></th>${head}</tr></thead><tbody>${rows}${pts}</tbody></table>`;
    },
  };

  const AroundClock = {
    id: 'clock',
    name: 'Around the Clock',
    blurb: 'Hit 1, then 2, then 3… all the way round. Great practice.',
    minPlayers: 1,
    options: [
      { key: 'skip', label: 'Doubles and trebles', choices: [['no', 'Count as one'], ['yes', 'Skip ahead 2 or 3']], def: 'no' },
      { key: 'bull', label: 'Finish with', choices: [['yes', 'The bull after 20'], ['no', 'Number 20']], def: 'yes' },
    ],
    rules: [
      'Hit the numbers in order: 1, 2, 3 and so on up to 20. Any part of the number counts (single, double or treble). You can’t move on until you’ve hit the number you’re on.',
      'With "Skip ahead" turned on, a double moves you on two numbers and a treble three.',
      'If finishing with the bull is on, you also need to hit the bull (outer or bullseye) after 20.',
      'The first player to finish wins.',
    ],
    setup(m) { for (const p of m.players) p.next = 1; },
    target(n, m) { return n > 20 ? (m.opts.bull === 'yes' && n === 21 ? 25 : null) : n; },
    evalTurn(m, darts) {
      const p = m.players[m.current];
      let next = p.next, hits = 0, won = false;
      const last = m.opts.bull === 'yes' ? 21 : 20;
      for (const d of darts) {
        const t = this.target(next, m);
        if (t != null && d.number === t) {
          hits++;
          next += m.opts.skip === 'yes' && t !== 25 ? d.multiplier : 1;
          if (next > last) { won = true; break; }
        }
      }
      return {
        locked: won || darts.length >= 3, won, next,
        summary: `${hits} hit${hits === 1 ? '' : 's'}`,
        message: won ? `${p.name} wins!` : null,
      };
    },
    commit(m, darts, ev) {
      m.players[m.current].next = ev.next;
      if (ev.won) m.winner = m.players[m.current].name;
    },
    hint(m, ev) { const t = this.target(ev.next, m); return t ? `Aim for ${label(t)}` : ''; },
    view(m, ev) {
      return cards(m, (p, i) => {
        const n = i === m.current && !m.winner ? ev.next : p.next;
        const t = this.target(n, m);
        return { big: t ? label(t) : '✓', small: t ? 'Next target' : 'Finished' };
      });
    },
  };

  const Shanghai = {
    id: 'shanghai',
    name: 'Shanghai',
    blurb: 'Round 1 aim at 1, round 2 at 2… Single, double and treble in one turn wins outright.',
    minPlayers: 1,
    options: [{ key: 'rounds', label: 'Rounds', choices: [[7, '7 rounds'], [20, '20 rounds']], def: 7 }],
    rules: [
      'Each round has a target: 1 in round one, 2 in round two, and so on. Only darts in that number score, worth the number times single, double or treble.',
      'Hit a single, a double and a treble of the target in the same turn (any order) and that’s a "Shanghai": you win on the spot.',
      'Otherwise the highest score after the last round wins.',
    ],
    setup(m) { for (const p of m.players) p.score = 0; },
    evalTurn(m, darts) {
      const p = m.players[m.current];
      const target = p.turns + 1;
      let pts = 0;
      const kinds = new Set();
      for (const d of darts) if (d.number === target) { pts += d.points; kinds.add(d.multiplier); }
      const shanghai = kinds.has(1) && kinds.has(2) && kinds.has(3);
      return {
        locked: shanghai || darts.length >= 3, won: shanghai, pts, target,
        summary: shanghai ? 'Shanghai!' : String(pts),
        message: shanghai ? `Shanghai! ${p.name} wins!` : null,
      };
    },
    commit(m, darts, ev) {
      const p = m.players[m.current];
      p.score += ev.pts;
      if (ev.won) m.winner = p.name;
    },
    isOver(m) { return m.players.every((p) => p.turns >= m.opts.rounds); },
    finalWinner: (m) => highest(m, 'score'),
    hint(m, ev) { return `Round ${ev.target} of ${m.opts.rounds}: aim for ${ev.target}`; },
    view(m, ev) {
      return cards(m, (p, i) => ({ big: i === m.current && !m.winner ? p.score + ev.pts : p.score, small: `Round ${Math.min(p.turns + 1, m.opts.rounds)}` }));
    },
  };

  const Killer = {
    id: 'killer',
    name: 'Killer',
    blurb: 'Hit your own double to become a killer, then take out everyone else.',
    minPlayers: 2,
    options: [{ key: 'lives', label: 'Lives', choices: [[3, '3 lives'], [5, '5 lives']], def: 3 }],
    rules: [
      'Each player gets their own number (the app picks them at random). Everyone starts with the same number of lives.',
      'First, hit the double of your own number. That makes you a "killer".',
      'Once you are a killer, every double you hit on another player’s number takes a life off them. Careful: if you hit your own double again as a killer, you lose a life yourself.',
      'A player with no lives left is out. The last player standing wins.',
    ],
    setup(m) {
      const pool = Array.from({ length: 20 }, (_, i) => i + 1);
      for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
      m.players.forEach((p, i) => { p.num = pool[i]; p.lives = m.opts.lives; p.killer = false; p.out = false; });
    },
    simulate(m, darts) {
      const players = m.players.map((p) => ({ lives: p.lives, killer: p.killer, out: p.out, num: p.num }));
      const me = players[m.current];
      for (const d of darts) {
        if (!isDouble(d) || isBull(d)) continue;
        if (d.number === me.num) {
          if (!me.killer) me.killer = true;
          else me.lives--;
        } else if (me.killer) {
          const victim = players.find((q) => q.num === d.number && !q.out);
          if (victim) victim.lives--;
        }
        for (const q of players) if (q.lives <= 0) { q.lives = 0; q.out = true; }
        if (me.out) break;
      }
      const alive = players.filter((q) => !q.out);
      return { players, won: alive.length === 1 ? m.players[players.indexOf(alive[0])].name : null, meOut: me.out };
    },
    evalTurn(m, darts) {
      const s = this.simulate(m, darts);
      const before = m.players.reduce((a, p) => a + p.lives, 0), after = s.players.reduce((a, q) => a + q.lives, 0);
      return {
        locked: !!s.won || s.meOut || darts.length >= 3,
        won: !!s.won, sim: s.players, winnerName: s.won,
        summary: before === after ? (s.players[m.current].killer && !m.players[m.current].killer ? 'Killer!' : '–') : `${before - after} life${before - after === 1 ? '' : 's'}`,
        message: s.won ? `${s.won} wins!` : s.meOut ? `${m.players[m.current].name} is out!` : null,
      };
    },
    commit(m, darts, ev) {
      ev.sim.forEach((q, i) => Object.assign(m.players[i], { lives: q.lives, killer: q.killer, out: q.out }));
      if (ev.won) m.winner = ev.winnerName;
    },
    hint(m, ev) {
      const me = ev.sim[m.current];
      return me.killer ? 'You’re a killer: hit the others’ doubles' : `Hit double ${me.num} to become a killer`;
    },
    view(m, ev) {
      const sim = m.winner ? m.players : ev.sim;
      return cards(m, (p, i) => ({
        big: p.num,
        small: sim[i].out ? 'Out' : `${'♥'.repeat(sim[i].lives)}${sim[i].killer ? ' · Killer' : ''}`,
        out: sim[i].out,
      }));
    },
  };

  const Bobs27 = {
    id: 'bobs27',
    name: 'Bob’s 27',
    blurb: 'Doubles practice: start on 27, hit doubles 1 to 20 and the bull to stay alive.',
    minPlayers: 1,
    options: [],
    rules: [
      'You start with 27 points. There are 21 rounds: double 1, double 2, and so on up to double 20, then the bullseye.',
      'In each round throw all three darts at that double. Every hit adds the double’s value (double 5 = 10 points; the bullseye = 50).',
      'If none of your three darts hit, you lose the double’s value instead.',
      'If your score falls below zero you’re out. The highest score at the end wins. A perfect game is 1,437.',
    ],
    setup(m) { for (const p of m.players) { p.score = 27; p.out = false; } },
    target(p) { return p.turns >= 20 ? 25 : p.turns + 1; },
    evalTurn(m, darts) {
      const p = m.players[m.current];
      const t = this.target(p);
      const value = t === 25 ? 50 : t * 2;
      const hits = darts.filter((d) => d.number === t && isDouble(d)).length;
      const final = darts.length >= 3;
      const change = hits ? hits * value : final ? -value : 0;
      return {
        locked: final, t, change, score: p.score + change,
        summary: hits ? `+${change}` : final ? `−${value}` : '0',
        message: final && p.score + change < 0 ? `${p.name} is out!` : null,
      };
    },
    commit(m, darts, ev) {
      const p = m.players[m.current];
      p.score += ev.change;
      if (p.score < 0) p.out = true;
    },
    isOver(m) { return m.players.every((p) => p.out || p.turns >= 21); },
    finalWinner: (m) => highest(m, 'score', (p) => !p.out),
    hint(m, ev) { return `Aim for ${ev.t === 25 ? 'the bullseye' : 'double ' + ev.t}`; },
    view(m, ev) {
      return cards(m, (p, i) => ({
        big: i === m.current && !m.winner ? ev.score : p.score,
        small: p.out ? 'Out' : `Target: ${this.target(p) === 25 ? 'Bull' : 'D' + this.target(p)}`,
        out: p.out,
      }));
    },
  };

  const HighScore = {
    id: 'highscore',
    name: 'High Score',
    blurb: 'Score as many points as you can in a set number of rounds.',
    minPlayers: 1,
    options: [{ key: 'rounds', label: 'Rounds', choices: [[7, '7 rounds'], [10, '10 rounds'], [3, '3 rounds']], def: 7 }],
    rules: [
      'Simple: every dart scores what it hits, and the scores add up.',
      'After the last round, the highest total wins. A good way to warm up or to practise treble 20.',
    ],
    setup(m) { for (const p of m.players) p.score = 0; },
    evalTurn(m, darts) {
      const pts = darts.reduce((a, d) => a + d.points, 0);
      return { locked: darts.length >= 3, pts, summary: String(pts) };
    },
    commit(m, darts, ev) { m.players[m.current].score += ev.pts; },
    isOver(m) { return m.players.every((p) => p.turns >= m.opts.rounds); },
    finalWinner: (m) => highest(m, 'score'),
    hint(m) { return `Round ${Math.min(m.players[m.current].turns + 1, m.opts.rounds)} of ${m.opts.rounds}`; },
    view(m, ev) {
      return cards(m, (p, i) => ({ big: i === m.current && !m.winner ? p.score + ev.pts : p.score, small: `${p.turns} of ${m.opts.rounds} rounds` }));
    },
  };

  // ---------- Shared helpers ----------
  function highest(m, key, eligible = () => true) {
    const ps = m.players.filter(eligible);
    if (!ps.length) return 'Nobody';
    const top = Math.max(...ps.map((p) => p[key]));
    const names = ps.filter((p) => p[key] === top).map((p) => p.name);
    return names.length > 1 ? `${names.join(' and ')} (tie)` : names[0];
  }

  // Player cards: fn(player, index) -> {big, small, out}
  function cards(m, fn) {
    return `<div class="cards">${m.players.map((p, i) => {
      const c = fn(p, i);
      const cls = ['player'];
      if (i === m.current && !m.winner) cls.push('active');
      if (c.out) cls.push('out');
      return `<div class="${cls.join(' ')}"><div class="name">${esc(p.name)}</div><div class="score">${esc(c.big)}</div>${c.small ? `<div class="sub">${esc(c.small)}</div>` : ''}</div>`;
    }).join('')}</div>`;
  }

  const GAMES = [X01, Cricket, AroundClock, Shanghai, Killer, Bobs27, HighScore];
  const byId = Object.fromEntries(GAMES.map((g) => [g.id, g]));

  // ---------- Match engine ----------
  function newMatch(gameId, names, opts) {
    const def = byId[gameId];
    const o = {};
    for (const opt of def.options) {
      const v = opts && opts[opt.key] != null ? opts[opt.key] : opt.def;
      // Keep numbers as numbers.
      o[opt.key] = typeof opt.def === 'number' ? Number(v) : v;
    }
    const m = { game: gameId, opts: o, players: names.map((name) => ({ name, turns: 0 })), current: 0, darts: [], history: [], winner: null };
    def.setup(m);
    return m;
  }

  const gameOf = (m) => byId[m.game];
  const scores = (m) => m.darts.map((d) => d.score);
  function evalTurn(m) { return gameOf(m).evalTurn(m, scores(m)); }

  // Finish the current player's turn and move on.
  function commitTurn(m) {
    if (m.winner) return;
    const def = gameOf(m);
    const ev = evalTurn(m);
    const snapshot = JSON.stringify({ players: m.players, current: m.current, winner: m.winner });
    m.history.push({ snapshot, darts: m.darts });
    def.commit(m, scores(m), ev);
    m.players[m.current].turns++;
    if (!m.winner && def.isOver && def.isOver(m)) m.winner = def.finalWinner(m);
    m.darts = [];
    if (m.winner) return;
    // Next player still in the game.
    for (let k = 1; k <= m.players.length; k++) {
      const i = (m.current + k) % m.players.length;
      if (!m.players[i].out) { m.current = i; break; }
    }
  }

  // Take back the last dart, or if the turn is empty, go back into the previous turn.
  function undo(m) {
    if (m.darts.length) { m.darts.pop(); return; }
    const h = m.history.pop();
    if (!h) return;
    Object.assign(m, JSON.parse(h.snapshot));
    m.darts = h.darts;
  }

  const api = { GAMES, byId, newMatch, evalTurn, commitTurn, undo, checkout, gameOf, esc };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DartGames = api;
})(typeof window !== 'undefined' ? window : globalThis);
