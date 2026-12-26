import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestFixSwap, drawPartners, levelCheck } from './partnerDraw.js';
import {
  allCombos,
  blockedOf,
  blockedPairMessage,
  entryLevels,
  groupByLevel,
  isBlockedCombo,
  levelsOf,
  levelsOfEntry,
  matchingPreset,
  pairBreaks,
  presetBlocked,
  rulesSummary,
  toggleCombo,
} from './partnerLevels.js';

const levels2 = levelsOf({ partner_levels: [{ name: 'Beginner' }, { name: 'Novice' }] });
const levels3 = levelsOf({ partner_levels: [{ name: 'Beginner' }, { name: 'Novice' }, { name: 'Intermediate' }] });
let seq = 0;
const p = (level, rating = null, club = null) => {
  seq += 1;
  return { id: `p${String(seq).padStart(4, '0')}`, player_name: `Player ${seq}`, player_level: level, player_rating: rating, club_name: club };
};
const many = (level, n, rating) => Array.from({ length: n }, () => p(level, rating));
const breaks = (pairs, levels, blocked) => pairs.filter((x) => pairBreaks(x, levels, blocked)).length;
const allPaired = (pairs, players) => {
  const ids = pairs.flatMap((x) => [x.a.id, x.b.id]);
  assert.equal(ids.length, players.length);
  assert.equal(new Set(ids).size, players.length);
};

test('levelsOf drops blanks and duplicates, keeps order', () => {
  const ls = levelsOf({ partner_levels: [{ name: ' Beginner ' }, { name: '' }, 'Novice', { name: 'beginner' }] });
  assert.deepEqual(ls.map((l) => l.name), ['Beginner', 'Novice']);
  assert.deepEqual(levelsOf({}), []);
});

test('blockedOf keeps only combinations of existing levels, once, lower first', () => {
  const b = blockedOf({ partner_blocked: [['Novice', 'Novice'], ['Novice', 'Beginner'], ['Beginner', 'Novice'], ['Pro', 'Pro']] }, levels2);
  assert.deepEqual(b, [['Novice', 'Novice'], ['Beginner', 'Novice']]);
});

test('toggleCombo and isBlockedCombo are symmetric', () => {
  let b = toggleCombo([], 'Novice', 'Beginner');
  assert.ok(isBlockedCombo(b, 'Beginner', 'Novice'));
  b = toggleCombo(b, 'Beginner', 'Novice');
  assert.deepEqual(b, []);
  assert.equal(isBlockedCombo([['Novice', 'Novice']], null, 'Novice'), false);
});

test('presets and their summaries', () => {
  assert.deepEqual(presetBlocked('top', levels2), [['Novice', 'Novice']]);
  assert.equal(matchingPreset([['Novice', 'Novice']], levels2), 'top');
  assert.equal(matchingPreset(presetBlocked('mix', levels3), levels3), 'mix');
  assert.equal(matchingPreset([], levels3), 'all');
  assert.equal(rulesSummary([['Novice', 'Novice']], levels2), 'Two Novice players won’t be partners. Every other pair is allowed.');
  assert.match(rulesSummary(presetBlocked('mix', levels2), levels2), /always paired with someone from another level/);
  assert.equal(rulesSummary([], levels2), 'Any two players can be partners.');
  const { same, mixed } = allCombos(levels3);
  assert.equal(same.length, 3);
  assert.equal(mixed.length, 3);
});

test('Novice + Novice blocked: no Novice pairs, Beginner + Beginner still allowed', () => {
  const blocked = [['Novice', 'Novice']];
  for (let run = 0; run < 200; run++) {
    const players = [...many('Novice', 4), ...many('Beginner', 8)];
    const pairs = drawPartners(players, { levels: levels2, blocked });
    allPaired(pairs, players);
    assert.equal(breaks(pairs, levels2, blocked), 0);
    assert.ok(pairs.every((x) => !x.breaksRule));
    const bb = pairs.filter((x) => x.a.player_level === 'Beginner' && x.b.player_level === 'Beginner').length;
    assert.equal(bb, 2);
  }
});

test('mix levels: every pair has two levels when the counts allow it', () => {
  const blocked = presetBlocked('mix', levels3);
  for (let run = 0; run < 200; run++) {
    const players = [...many('Beginner', 5), ...many('Novice', 3), ...many('Intermediate', 2)];
    const pairs = drawPartners(players, { levels: levels3, blocked, balance: run % 2 === 0 });
    allPaired(pairs, players);
    assert.equal(breaks(pairs, levels3, blocked), 0);
  }
});

test('a blocked cross-level combination is kept apart', () => {
  const blocked = [['Beginner', 'Intermediate']];
  for (let run = 0; run < 200; run++) {
    const players = [...many('Beginner', 4), ...many('Novice', 4), ...many('Intermediate', 4)];
    const pairs = drawPartners(players, { levels: levels3, blocked });
    assert.equal(breaks(pairs, levels3, blocked), 0);
  }
});

test('uneven counts flag exactly the forced pairs', () => {
  const blocked = [['Novice', 'Novice']];
  const players = [...many('Novice', 11), ...many('Beginner', 9)];
  for (let run = 0; run < 100; run++) {
    const pairs = drawPartners(players, { levels: levels2, blocked, balance: run % 2 === 0 });
    allPaired(pairs, players);
    assert.equal(pairs.filter((x) => x.breaksRule).length, 1);
  }
  const check = levelCheck(players, { levels: levels2, blocked });
  assert.equal(check.breaking, 1);
  assert.deepEqual(check.breakingCombos, [['Novice', 'Novice']]);
  assert.equal(check.suggestion.from, 'Novice');
  assert.equal(check.suggestion.to, 'Beginner');
  assert.equal(check.suggestion.after, 0);
});

test('the suggested move goes to the weakest player of the level', () => {
  const blocked = [['Novice', 'Novice']];
  const players = [p('Novice', 3.5), p('Novice', 3.0), p('Novice', 3.25), p('Beginner', 2.5)];
  const check = levelCheck(players, { levels: levels2, blocked });
  assert.equal(check.breaking, 1);
  assert.equal(check.suggestion.player.player_rating, 3.0);
});

test('levelCheck reports nothing when there are no rules', () => {
  const players = [...many('Novice', 4)];
  assert.equal(levelCheck(players, { levels: levels2, blocked: [] }).breaking, 0);
  assert.equal(levelCheck(players, { levels: levels2, blocked: [] }).suggestion, null);
});

test('rules with balance and clubs: clubs never undo a rule', () => {
  const blocked = [['Novice', 'Novice']];
  for (let run = 0; run < 200; run++) {
    const players = [
      p('Novice', 3.5, 'Alpha'), p('Novice', 3.25, 'Beta'), p('Novice', 3.0, 'Alpha'),
      p('Beginner', 2.5, 'Alpha'), p('Beginner', 2.25, 'Beta'), p('Beginner', 2.0, 'Gamma'),
    ];
    const pairs = drawPartners(players, { levels: levels2, blocked, balance: true, avoidSameClub: true });
    allPaired(pairs, players);
    assert.equal(breaks(pairs, levels2, blocked), 0);
  }
});

test('bestFixSwap fixes the pair without breaking another', () => {
  const blocked = [['Novice', 'Novice']];
  const [n1, n2, b1, b2] = [p('Novice', 3.5), p('Novice', 3.0), p('Beginner', 2.5), p('Beginner', 2.0)];
  const pairs = [{ a: n1, b: n2, breaksRule: true }, { a: b1, b: b2 }];
  const fixed = bestFixSwap(pairs, 0, { levels: levels2, blocked });
  assert.ok(fixed);
  assert.equal(breaks(fixed, levels2, blocked), 0);
  assert.ok(fixed.every((x) => !x.breaksRule));
  // Nothing to swap with: no clean swap.
  assert.equal(bestFixSwap([{ a: n1, b: n2 }, { a: p('Novice'), b: p('Novice') }], 0, { levels: levels2, blocked }), null);
});

test('bestFixSwap never creates a new break', () => {
  const blocked = presetBlocked('mix', levels3);
  for (let run = 0; run < 300; run++) {
    const players = [...many('Beginner', 3), ...many('Novice', 3), ...many('Intermediate', 2)];
    const pairs = drawPartners(players, { levels: levels3, blocked: [] });
    const before = breaks(pairs, levels3, blocked);
    const i = pairs.findIndex((x) => pairBreaks(x, levels3, blocked));
    if (i < 0) continue;
    const fixed = bestFixSwap(pairs, i, { levels: levels3, blocked });
    if (!fixed) continue;
    assert.ok(breaks(fixed, levels3, blocked) < before);
    assert.equal(pairBreaks(fixed[i], levels3, blocked), false);
  }
});

test('no levels or no rules: the draw behaves as before', () => {
  const players = many(null, 10, 3);
  const pairs = drawPartners(players, { levels: [], blocked: [['Novice', 'Novice']] });
  allPaired(pairs, players);
  assert.ok(pairs.every((x) => !x.breaksRule));
});

test('groupByLevel keeps level order and adds No level', () => {
  const groups = groupByLevel([p('Novice'), p(null), p('Beginner'), p('Gone')], levels2);
  assert.deepEqual(groups.map((g) => [g.name, g.players.length]), [['Beginner', 1], ['Novice', 1], ['No level', 2]]);
});

test('entryLevels: random partner always, pairs with two or more, nothing else', () => {
  const two = [{ name: 'Novice' }, { name: 'Intermediate' }];
  const names = (c) => entryLevels(c).map((l) => l.name);
  assert.deepEqual(names({ match_type: 'Doubles', partner_levels: two }), ['Novice', 'Intermediate']);
  assert.deepEqual(names({ match_type: 'Doubles', partner_levels: [{ name: 'Beginner' }] }), []);
  assert.deepEqual(names({ match_type: 'Doubles', random_partner: true, partner_levels: [{ name: 'Beginner' }] }), ['Beginner']);
  assert.deepEqual(names({ match_type: 'Singles', partner_levels: two }), []);
  assert.deepEqual(names({ match_type: 'Team Event', partner_levels: two }), []);
  assert.deepEqual(names(undefined), []);
});

test('levelsOfEntry gives one level per player, blank when unset', () => {
  const levels = levelsOf({ partner_levels: ['Novice', 'Intermediate'] });
  assert.deepEqual(levelsOfEntry({ player_name: 'A', player2_name: 'B', player_level: 'novice', player2_level: 'Intermediate' }, levels), ['Novice', 'Intermediate']);
  assert.deepEqual(levelsOfEntry({ player_name: 'A', player2_name: 'B', player_level: 'Gone' }, levels), ['', '']);
  assert.deepEqual(levelsOfEntry({ player_name: 'A', player_level: 'Novice' }, levels), ['Novice']);
});

test('blockedPairMessage names the levels, only when the pair is blocked', () => {
  const blocked = [['Intermediate', 'Intermediate'], ['Beginner', 'Intermediate']];
  assert.match(blockedPairMessage(blocked, 'Intermediate', 'Intermediate'), /^Two Intermediate players/);
  assert.match(blockedPairMessage(blocked, 'Intermediate', 'Beginner'), /^Intermediate and Beginner players/);
  assert.equal(blockedPairMessage(blocked, 'Novice', 'Intermediate'), '');
  assert.equal(blockedPairMessage(blocked, 'Intermediate', ''), '');
});
