import { test } from 'node:test';
import assert from 'node:assert/strict';
import { podiumFromStandings, podiumFromTree } from './podium.js';

const side = (label) => ({ label, isPlaceholder: false });
const box = (a, b, winnerSide, status = 'completed') => ({ teamA: side(a), teamB: side(b), winnerSide, status });
const pending = (a, b) => box(a, b, null, 'scheduled');
const names = (p) => p.places.map((x) => [x.label, x.names.join(' / '), Boolean(x.pending)]);

test('single elimination: final + both semifinal losers when there is no 3rd-place match', () => {
  const tree = {
    key: 'A',
    title: 'Bracket A',
    rounds: [
      { matches: [box('A', 'B', 'a'), box('C', 'D', 'b')] },
      { matches: [box('A', 'D', 'b')] },
    ],
  };
  assert.deepEqual(names(podiumFromTree(tree)), [
    ['Champion', 'D', false],
    ['1st runner-up', 'A', false],
    ['2nd runner-up', 'B / C', false],
  ]);
});

test('single elimination: nothing until the final is decided', () => {
  const tree = { key: 'A', title: 'A', rounds: [{ matches: [box('A', 'B', 'a'), box('C', 'D', 'b')] }, { matches: [pending('A', 'D')] }] };
  assert.equal(podiumFromTree(tree), null);
});

test('playoffs with a Fight for 3rd: its winner, pending until played', () => {
  const rounds = [{ matches: [box('A', 'B', 'a'), box('C', 'D', 'a')] }, { matches: [box('A', 'C', 'a')] }];
  assert.deepEqual(names(podiumFromTree({ key: 'PO', title: 'Playoffs', rounds, thirdPlace: pending('B', 'D') })).at(-1), ['2nd runner-up', '', true]);
  assert.deepEqual(names(podiumFromTree({ key: 'PO', title: 'Playoffs', rounds, thirdPlace: box('B', 'D', 'b') })).at(-1), ['2nd runner-up', 'D', false]);
});

test('double elimination: reset decides, losers-final loser is 2nd runner-up', () => {
  const tree = {
    key: 'A',
    title: 'Bracket A',
    kind: 'double',
    champion: 'Tina & Queenie',
    rounds: [],
    losers: [{ matches: [box('Zeny & Vina', 'Sam & Rico', 'a')] }, { matches: [box('Uriel & Xandra', 'Tina & Queenie', 'b')] }],
    finals: [
      { label: 'Grand Final', match: box('Wes & Paolo', 'Tina & Queenie', 'b') },
      { label: 'Grand Final 2', match: box('Wes & Paolo', 'Tina & Queenie', 'b') },
    ],
  };
  assert.deepEqual(names(podiumFromTree(tree)), [
    ['Champion', 'Tina & Queenie', false],
    ['1st runner-up', 'Wes & Paolo', false],
    ['2nd runner-up', 'Uriel & Xandra', false],
  ]);
});

test('double elimination: no podium while the reset is still to play', () => {
  const tree = {
    kind: 'double',
    champion: null,
    rounds: [],
    losers: [],
    finals: [{ match: box('W', 'L', 'b') }, { match: pending('W', 'L') }],
  };
  assert.equal(podiumFromTree(tree), null);
});

test('round robin: top three only once every match is finished, ties flagged', () => {
  const ranked = [
    { label: 'A', rank: 1, tiedWithNext: false },
    { label: 'B', rank: 2, tiedWithNext: true },
    { label: 'C', rank: 3, tiedWithNext: false },
    { label: 'D', rank: 4, tiedWithNext: false },
  ];
  assert.equal(podiumFromStandings({ key: 'A', title: 'A', ranked, matches: [{ status: 'completed' }, { status: 'scheduled' }] }), null);
  const p = podiumFromStandings({ key: 'A', title: 'A', ranked, matches: [{ status: 'completed' }, { status: 'cancelled' }] });
  assert.deepEqual(p.places.map((x) => [x.label, x.names[0], x.tied]), [
    ['Champion', 'A', false],
    ['1st runner-up', 'B', true],
    ['2nd runner-up', 'C', true],
  ]);
});

test('split double elimination with a Grand Final: its winner, its loser, then the Upper Final loser; Lower prize line', () => {
  const tree = {
    key: 'A',
    title: 'Bracket A',
    kind: 'double',
    style: 'split',
    grandFinal: true,
    rounds: [{ matches: [box('U1', 'U2', 'a'), box('U3', 'U4', 'a')] }, { matches: [box('U1', 'U3', 'a')] }],
    losers: [{ matches: [box('L1', 'L2', 'b')] }],
    finals: [{ label: 'Grand Final', match: box('U1', 'L2', 'b') }, { label: 'Grand Final 2 (if needed)', match: box('U1', 'L2', 'b') }],
    champion: 'L2',
    lowerChampion: 'L2',
    lowerPrize: 'Plate champion',
  };
  assert.deepEqual(names(podiumFromTree(tree)), [
    ['Champion', 'L2', false],
    ['1st runner-up', 'U1', false],
    ['2nd runner-up', 'U3', false],
    ['Plate champion', 'L2', false],
  ]);
  // Not until the Grand Final has a winner.
  assert.equal(podiumFromTree({ ...tree, champion: null, finals: [{ label: 'Grand Final', match: pending('U1', 'L2') }] }), null);
});
