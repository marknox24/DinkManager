import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  autoLineup,
  eligibleFor,
  isTeamEvent,
  lineupProblem,
  normalizeRoster,
  rosterCounts,
  rosterMax,
  rosterProblems,
  rosterReady,
  rosterShortfall,
  rosterText,
  teamWithLineup,
} from './teamRoster.js';

const FULL = [
  { name: 'Ana Cruz', gender: 'F' },
  { name: 'Bea Reyes', gender: 'F' },
  { name: 'Carl Lim', gender: 'M' },
  { name: 'Dan Tan', gender: 'M' },
];

test('isTeamEvent and rosterMax', () => {
  assert.equal(isTeamEvent({ match_type: 'Team Event' }), true);
  assert.equal(isTeamEvent({ match_type: 'Doubles' }), false);
  assert.equal(rosterMax({}), 6);
  assert.equal(rosterMax({ team_roster_max: 4 }), 4);
  assert.equal(rosterMax({ team_roster_max: 9 }), 6);
});

test('normalizeRoster trims, drops blank rows and bad genders', () => {
  const out = normalizeRoster([{ name: '  Ana   Cruz ', gender: 'F' }, { name: '', gender: 'M' }, { name: 'X', gender: 'Q' }]);
  assert.deepEqual(out, [
    { name: 'Ana Cruz', gender: 'F' },
    { name: 'X', gender: '' },
  ]);
  assert.deepEqual(normalizeRoster(null), []);
});

test('rosterProblems: ready team, short team, too many, duplicates', () => {
  assert.deepEqual(rosterProblems(FULL), []);
  assert.equal(rosterReady(FULL), true);
  const short = FULL.slice(0, 3);
  assert.deepEqual(rosterProblems(short), ['Add 1 more man (2 needed).']);
  assert.equal(rosterShortfall(short), 'Needs 1 more man');
  assert.equal(rosterShortfall([]), 'Needs 2 more men + 2 more women');
  assert.equal(rosterShortfall(FULL), '');
  const big = [...FULL, { name: 'E', gender: 'M' }, { name: 'F', gender: 'F' }, { name: 'G', gender: 'M' }];
  assert.ok(rosterProblems(big, 6).some((p) => /at most 6/.test(p)));
  assert.ok(rosterProblems([...FULL, { name: 'ana cruz', gender: 'F' }]).some((p) => /twice/.test(p)));
  assert.ok(rosterProblems([...FULL, { name: 'Eve', gender: '' }]).some((p) => /man or a woman/.test(p)));
});

test('rosterCounts and rosterText', () => {
  assert.deepEqual(rosterCounts(FULL), { total: 4, men: 2, women: 2 });
  assert.equal(rosterText(FULL.slice(0, 2)), 'Ana Cruz (W), Bea Reyes (W)');
});

test('eligibleFor filters by the seat gender', () => {
  assert.deepEqual(eligibleFor('womens', 0, FULL).map((p) => p.name), ['Ana Cruz', 'Bea Reyes']);
  assert.deepEqual(eligibleFor('mens', 1, FULL).map((p) => p.name), ['Carl Lim', 'Dan Tan']);
  assert.deepEqual(eligibleFor('mixed', 0, FULL).map((p) => p.name), ['Carl Lim', 'Dan Tan']);
  assert.deepEqual(eligibleFor('mixed', 1, FULL).map((p) => p.name), ['Ana Cruz', 'Bea Reyes']);
  assert.deepEqual(eligibleFor('nope', 0, FULL), []);
});

test('autoLineup fills only when one pair is possible', () => {
  assert.deepEqual(autoLineup('womens', FULL), ['Ana Cruz', 'Bea Reyes']);
  assert.deepEqual(autoLineup('mens', FULL), ['Carl Lim', 'Dan Tan']);
  assert.equal(autoLineup('mixed', FULL), null);
  assert.equal(autoLineup('mens', [...FULL, { name: 'Eli', gender: 'M' }]), null);
  assert.deepEqual(autoLineup('mixed', [{ name: 'M1', gender: 'M' }, { name: 'W1', gender: 'F' }]), ['M1', 'W1']);
});

test('lineupProblem checks both seats', () => {
  assert.equal(lineupProblem('womens', ['Ana Cruz', 'Bea Reyes'], FULL), '');
  assert.equal(lineupProblem('womens', ['Ana Cruz', ''], FULL), 'Pick both players.');
  assert.equal(lineupProblem('womens', ['Ana Cruz', 'Ana Cruz'], FULL), 'Pick two different players.');
  assert.equal(lineupProblem('mens', ['Ana Cruz', 'Dan Tan'], FULL), 'Men’s needs two men.');
  assert.equal(lineupProblem('mixed', ['Carl Lim', 'Ana Cruz'], FULL), '');
  assert.equal(lineupProblem('mixed', ['Ana Cruz', 'Carl Lim'], FULL), 'Mixed needs one man and one woman.');
});

test('teamWithLineup', () => {
  assert.equal(teamWithLineup('Team Rivera', ['Ana', 'Bea']), 'Team Rivera (Ana / Bea)');
  assert.equal(teamWithLineup('Team Rivera', null), 'Team Rivera');
});

test('rosterHints: a still-blank row is a calm note, a missing row stays a problem', async () => {
  const { rosterHints } = await import('./teamRoster.js');
  const rows = [
    { name: 'Paolo', gender: 'M' },
    { name: 'Jun', gender: 'M' },
    { name: 'Kaye', gender: 'F' },
    { name: '', gender: 'F' },
  ];
  assert.deepEqual(rosterHints(rows), [{ text: 'Player 4 has no name yet. Type it now, or add it later from your status link.', later: true }]);
  // Player 4 switched to Man: no blank woman's row left, so it's a real problem.
  const hints = rosterHints([...rows.slice(0, 3), { name: '', gender: 'M' }]);
  assert.deepEqual(hints, [{ text: 'Add 1 more woman (2 needed).', later: false }]);
  assert.deepEqual(rosterHints([{ name: 'A', gender: 'M' }, { name: '', gender: 'M' }, { name: '', gender: 'F' }, { name: '', gender: 'F' }]).map((h) => h.later), [true, true]);
});
