import test from 'node:test';
import assert from 'node:assert/strict';
import { replay, serveStats, formatCall, isGameOver, DEFAULT_SETUP } from './liveScoring.js';

// These fixtures play win by 2 with 2 timeouts (the defaults are now sudden
// death and no timeouts; see the sudden death test below).
const doubles = { ...DEFAULT_SETUP, winBy: 2, timeouts: 2, type: 'doubles', firstServer: 'A', startRight: { A: 0, B: 0 } };
const singles = { ...DEFAULT_SETUP, winBy: 2, timeouts: 2, type: 'singles', firstServer: 'A' };

test('defaults: game to 11, sudden death, no timeouts', () => {
  assert.equal(DEFAULT_SETUP.target, 11);
  assert.equal(DEFAULT_SETUP.winBy, 1);
  assert.equal(DEFAULT_SETUP.timeouts, 0);
});
const R = (str) => str.split('').map((w) => ({ winner: w }));

test('doubles opens at 0-0-2 with the right-court player serving', () => {
  const s = replay(doubles, []);
  assert.equal(s.call, '0-0-2');
  assert.equal(s.servingTeam, 'A');
  assert.equal(s.serverNumber, 2);
  assert.equal(s.serverPlayer, 0);
  assert.equal(s.side, 'right');
  assert.equal(s.opening, true);
});

test('losing the opening rally is a side-out straight to the other team\'s server 1', () => {
  const s = replay(doubles, R('B'));
  assert.equal(s.servingTeam, 'B');
  assert.equal(s.serverNumber, 1);
  assert.equal(s.call, '0-0-1');
  assert.equal(s.opening, false);
  assert.equal(s.annotated[0].outcome, 'side_out');
});

test('server 1 loss goes to server 2, then server 2 loss is a side-out', () => {
  const s1 = replay(doubles, R('BA')); // side-out to B, then B's server 1 loses
  assert.equal(s1.servingTeam, 'B');
  assert.equal(s1.serverNumber, 2);
  assert.equal(s1.annotated[1].outcome, 'to_second_server');
  assert.equal(s1.serverPlayer, 1); // the partner
  const s2 = replay(doubles, R('BAA'));
  assert.equal(s2.servingTeam, 'A');
  assert.equal(s2.serverNumber, 1);
  assert.equal(s2.annotated[2].outcome, 'side_out');
});

test('serving team swaps sides on each point; server stays the same player', () => {
  const s = replay(doubles, R('A')); // A scores on the opening serve
  assert.equal(s.score.A, 1);
  assert.deepEqual(s.positions.A, [1, 0]);
  assert.deepEqual(s.positions.B, [0, 1]); // receivers never move
  assert.equal(s.serverPlayer, 0);
  assert.equal(s.side, 'left'); // odd score → left court
  assert.equal(s.call, '1-0-2');
});

test('after a side-out the new server 1 is whoever stands in the right court', () => {
  // B gets serve, scores once (B players swap), loses twice → A serves.
  // A scored once on the opening so A's player 1 is now on the right.
  const s = replay(doubles, R('ABBAA'));
  assert.equal(s.servingTeam, 'A');
  assert.equal(s.serverNumber, 1);
  assert.equal(s.serverPlayer, 1);
  assert.equal(s.side, 'right');
});

test('singles has no server 2 and serves by score parity', () => {
  let s = replay(singles, []);
  assert.equal(s.serverNumber, 1);
  assert.equal(s.call, '0-0');
  assert.equal(formatCall({ ...s, type: 'singles' }), '0-0');
  s = replay(singles, R('A'));
  assert.equal(s.side, 'left');
  s = replay(singles, R('AB'));
  assert.equal(s.servingTeam, 'B');
  assert.equal(s.side, 'right');
  assert.equal(s.annotated[1].outcome, 'side_out');
});

test('game over needs the target and a 2-point lead', () => {
  assert.equal(isGameOver({ A: 11, B: 9 }, doubles), true);
  assert.equal(isGameOver({ A: 11, B: 10 }, doubles), false);
  assert.equal(isGameOver({ A: 12, B: 10 }, doubles), true);
  // Singles: A wins every rally from the start → 11-0 after 11 rallies
  const s = replay(singles, R('A'.repeat(11)));
  assert.equal(s.gameOver, true);
  assert.equal(s.winner, 'A');
  const near = replay(singles, R('A'.repeat(10)));
  assert.equal(near.gamePoint, true);
  // rallies after the end are ignored
  assert.equal(replay(singles, R('A'.repeat(13))).score.A, 11);
});

test('undo is just replaying one fewer rally', () => {
  const log = R('ABBABAAB');
  const full = replay(doubles, log);
  const undone = replay(doubles, log.slice(0, -1));
  assert.equal(undone.annotated.length, full.annotated.length - 1);
  assert.deepEqual(undone.score, replay(doubles, log.slice(0, 7)).score);
});

test('serve stats split server 1, server 2, opening and receiving', () => {
  // A opening: wins 1, loses 1 (side-out)          → A opening 1/2
  // B s1: wins 1, loses 1; B s2: wins 1, loses 1    → B s1 1/2, s2 1/2, one s2 hold
  // A s1: loses; A s2: loses                        → A s1 0/1, s2 0/1
  const st = serveStats(replay(doubles, R('AB' + 'BA' + 'BA' + 'BB')).annotated);
  assert.deepEqual(st.A.opening, { played: 2, won: 1 });
  assert.deepEqual(st.B.s1, { played: 2, won: 1 });
  assert.deepEqual(st.B.s2, { played: 2, won: 1 });
  assert.equal(st.B.s2Turns, 1);
  assert.equal(st.B.s2Holds, 1);
  assert.deepEqual(st.A.s1, { played: 1, won: 0 });
  assert.deepEqual(st.A.s2, { played: 1, won: 0 });
  assert.equal(st.A.s2Holds, 0);
  assert.equal(st.A.sideOuts, 1); // took serve back from B once
  assert.equal(st.B.sideOuts, 2);
  assert.equal(st.A.serviceTurns, 2);
  assert.equal(st.B.serviceTurns, 1);
  assert.equal(st.A.receive.played, 4);
  assert.equal(st.A.receive.won, 2);
  assert.equal(st.B.s1Pct, 50);
});

// ---- Umpire events and spoken calls ---------------------------------------
import { spokenCall, scoreCall, numberWord } from './liveScoring.js';

const named = { ...doubles, teams: { A: { name: 'Team A', players: ['Ana', 'Bea'] }, B: { name: 'Team B', players: ['Cy', 'Dan'] } } };

test('old rally-only logs replay exactly as before', () => {
  const log = R('AABAB');
  assert.deepEqual(replay(doubles, log).score, replay(doubles, log.map((r) => ({ ...r, type: 'rally' }))).score);
});

test('a fault never scores the receiving team: server 1 → server 2 → side-out', () => {
  // A serves 0-0-2; B wins → side-out to B server 1; A wins (fault) → B server 2; fault → side-out.
  const s = replay(doubles, R('BAA'));
  assert.deepEqual(s.score, { A: 0, B: 0 });
  assert.equal(s.servingTeam, 'A');
  assert.equal(s.serverNumber, 1);
});

test('timeouts are counted and capped', () => {
  const t = (team) => ({ type: 'timeout', team });
  const s = replay(doubles, [t('A'), t('A'), t('A'), t('B')]);
  assert.deepEqual(s.timeouts, { A: 2, B: 1 });
  assert.deepEqual(s.timeoutsLeft, { A: 0, B: 1 });
  assert.equal(s.score.A, 0);
});

test('switch ends is due once at the midpoint and clears after switching', () => {
  const six = R('AAAAAA'); // A serves 0-0-2 and scores six
  const due = replay(doubles, six);
  assert.equal(due.score.A, 6);
  assert.equal(due.switchDue, true);
  assert.equal(due.switchJustDue, true);
  const switched = replay(doubles, [...six, { type: 'switch_ends' }]);
  assert.equal(switched.switchDue, false);
  assert.equal(switched.endsSwapped, true);
  const later = replay(doubles, [...six, { type: 'switch_ends' }, ...R('A')]);
  assert.equal(later.switchDue, false); // only once per game
});

test('forced side-out hands the serve to the other team\'s server 1', () => {
  const s = replay(doubles, [{ type: 'side_out' }]);
  assert.equal(s.servingTeam, 'B');
  assert.equal(s.serverNumber, 1);
  assert.equal(s.opening, false);
});

test('moving the serve swaps the pair so the chosen player serves from the same court', () => {
  const s = replay(doubles, [{ type: 'set_server', player: 1 }]);
  assert.equal(s.serverPlayer, 1);
  assert.equal(s.side, 'right');
  assert.deepEqual(s.positions.A, [1, 0]);
});

test('the receiver is diagonal from the server', () => {
  const s = replay(doubles, []);
  assert.equal(s.receivingTeam, 'B');
  assert.equal(s.receiverPlayer, s.positions.B[0]); // right court serves to right court
  const s2 = replay(doubles, R('A')); // A scores, server now in the left court
  assert.equal(s2.side, 'left');
  assert.equal(s2.receiverPlayer, s2.positions.B[1]);
});

test('undo is just dropping the last event, of any kind', () => {
  const log = [...R('AB'), { type: 'timeout', team: 'A' }];
  assert.deepEqual(replay(doubles, log.slice(0, -1)).timeouts, { A: 0, B: 0 });
});

test('spoken calls', () => {
  assert.equal(numberWord(0), 'zero');
  assert.equal(numberWord(21), 'twenty-one');
  assert.equal(spokenCall(replay(named, []), named), 'Players ready.');
  assert.equal(spokenCall(replay(named, R('A')), named), 'Point.');
  assert.equal(spokenCall(replay(named, R('B')), named), 'Side out.');
  assert.equal(spokenCall(replay(named, R('BA')), named), 'Second server.');
  assert.equal(spokenCall(replay(named, [{ type: 'timeout', team: 'B' }]), named), 'Timeout, Team B.');
  assert.equal(spokenCall(replay(named, R('AAAAAA')), named), 'Point. Switch ends.');
  assert.equal(spokenCall(replay(named, [{ type: 'set_server', player: 1 }]), named), 'Bea to serve.');
  assert.equal(spokenCall(replay(named, R('AAAAAAAAAAA')), named), 'Game. Team A wins, eleven to zero.');
});

test('score call before each serve', () => {
  assert.equal(scoreCall(replay(named, []), named), 'Zero. Zero. Two. Serve.');
  assert.equal(scoreCall(replay(named, R('BAA')), named), 'Zero. Zero. One. Serve.');
  assert.equal(scoreCall(replay(named, R('AAAAAAAAAA')), named), 'Ten. Zero. Two. Game point. Serve.');
  assert.equal(scoreCall(replay({ ...named, type: 'singles' }, R('AB')), { ...named, type: 'singles' }), 'Zero. One. Serve.');
});

test('stacking only changes where the team plays, never the serve order', () => {
  const plain = replay(named, R('A'));
  const stacked = replay(named, [{ type: 'stack', team: 'A', right: 0 }, ...R('A')]);
  assert.deepEqual(stacked.stack, { A: 0, B: null });
  assert.equal(stacked.serverPlayer, plain.serverPlayer);
  assert.equal(stacked.side, plain.side);
  assert.deepEqual(stacked.positions, plain.positions);
  assert.equal(spokenCall(replay(named, [{ type: 'stack', team: 'A', right: 0 }]), named), 'Team A stacking.');
  const off = replay(named, [{ type: 'stack', team: 'A', right: 0 }, { type: 'stack', team: 'A', right: null }]);
  assert.equal(off.stack.A, null);
  assert.equal(spokenCall(off, named), 'Team A, stacking off.');
});

import { shortName, teamLabel, spokenTeam } from './liveScoring.js';

test('first names keep long tournament names short on a phone', () => {
  assert.equal(shortName('Dane Tethony Paul Y. Mansing'), 'Dane');
  assert.equal(shortName('Cee-Jay Cabauatan'), 'Cee-Jay');
  assert.equal(shortName('Player 1'), 'Player 1');
  assert.equal(shortName('Team A #2'), 'Team A #2');
  const t = {
    type: 'doubles',
    teams: {
      A: { name: 'Eugenio Catadman Ii & Cee-Jay Cabauatan', players: ['Eugenio Catadman Ii', 'Cee-Jay Cabauatan'] },
      B: { name: 'Sharks', players: ['Ana Cruz', 'Bea Lim'] },
    },
  };
  assert.equal(teamLabel(t, 'A'), 'Eugenio & Cee-Jay');
  assert.equal(spokenTeam(t, 'A'), 'Eugenio and Cee-Jay');
  assert.equal(teamLabel(t, 'B'), 'Sharks');
  assert.equal(teamLabel({ type: 'singles', teams: { A: { name: 'Dane Mansing', players: ['Dane Mansing'] } } }, 'A'), 'Dane');
  assert.equal(teamLabel({ teams: { A: { name: '', players: [] } } }, 'A'), 'Team A');
  assert.equal(spokenCall(replay(t, [{ type: 'timeout', team: 'A' }]), t), 'Timeout, Eugenio and Cee-Jay.');
});

test('sudden death ends at the target; slide 2 needs a 2-point lead', () => {
  const sd = { ...named, type: 'singles', target: 11, winBy: 1 };
  const s2 = { ...sd, winBy: 2 };
  // A wins 10 serving points, B side-outs and wins 10, then A side-outs and serves.
  const to1010 = [...R('AAAAAAAAAA'), ...R('BBBBBBBBBBB'), ...R('A')];
  const a = replay(sd, [...to1010]);
  assert.deepEqual(a.score, { A: 10, B: 10 });
  assert.equal(a.gamePoint, true);
  const sdEnd = replay(sd, [...to1010, ...R('A')]);
  assert.equal(sdEnd.gameOver, true);
  assert.equal(sdEnd.winner, 'A');
  const s2Mid = replay(s2, [...to1010, ...R('A')]);
  assert.equal(s2Mid.gameOver, false);
  assert.deepEqual(s2Mid.score, { A: 11, B: 10 });
  assert.equal(replay(s2, [...to1010, ...R('AA')]).gameOver, true);
});
