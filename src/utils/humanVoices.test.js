import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allHumanVoices, cleanTtsText, humanIdOf, isHumanChoice, parseExtraVoices, HUMAN_VOICES } from './humanVoices.js';

test('cleanTtsText allows umpire calls and names, refuses anything else', () => {
  assert.equal(cleanTtsText('Zero, zero, two. Serve.'), 'Zero, zero, two. Serve.');
  assert.equal(cleanTtsText('  Game.   Team Nuñez wins, eleven to nine. '), 'Game. Team Nuñez wins, eleven to nine.');
  assert.equal(cleanTtsText("Timeout, O'Brien-Cruz."), "Timeout, O'Brien-Cruz.");
  assert.equal(cleanTtsText(''), null);
  assert.equal(cleanTtsText('<speak>hi</speak>'), null);
  assert.equal(cleanTtsText('a'.repeat(141)), null);
  assert.equal(cleanTtsText('visit https://x.y'), null);
});

test('extra voices parse from "id:Name" pairs and skip bad ids', () => {
  assert.deepEqual(parseExtraVoices('abcDEF123456:Coach Ben, bad id:X, :Nope'), [{ id: 'abcDEF123456', name: 'Coach Ben', gender: '', note: 'added' }]);
  assert.equal(allHumanVoices('').length, HUMAN_VOICES.length);
  assert.equal(allHumanVoices(`${HUMAN_VOICES[0].id}:Dup`).length, HUMAN_VOICES.length);
});

test('saved choice tells human voices from device voices', () => {
  assert.equal(isHumanChoice('el:abc'), true);
  assert.equal(humanIdOf('el:abc'), 'abc');
  assert.equal(isHumanChoice('com.apple.voice.Samantha'), false);
  assert.equal(humanIdOf(''), null);
});
