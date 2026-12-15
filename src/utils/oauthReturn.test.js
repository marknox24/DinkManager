import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oauthErrorFromUrl, safeReturnPath } from './oauthReturn.js';

test('no error in the URL', () => {
  assert.equal(oauthErrorFromUrl('', ''), null);
  assert.equal(oauthErrorFromUrl('?plan=pro', '#access_token=x'), null);
});

test('cancelled at Google', () => {
  assert.equal(oauthErrorFromUrl('?error=access_denied&error_description=User+denied', ''), 'Google sign-in was cancelled.');
  assert.equal(oauthErrorFromUrl('', '#error=access_denied'), 'Google sign-in was cancelled.');
});

test('other errors show the description', () => {
  assert.equal(
    oauthErrorFromUrl('?error=server_error&error_description=Unable+to+exchange+external+code', ''),
    'Google sign-in failed: Unable to exchange external code'
  );
  assert.equal(oauthErrorFromUrl('', '#error=server_error'), 'Google sign-in failed. Please try again.');
});

test('return path stays inside the app', () => {
  assert.equal(safeReturnPath('/events/abc/brackets'), '/events/abc/brackets');
  assert.equal(safeReturnPath('//evil.com'), null);
  assert.equal(safeReturnPath('/\\evil.com'), null);
  assert.equal(safeReturnPath('https://evil.com'), null);
  assert.equal(safeReturnPath(null), null);
  assert.equal(safeReturnPath(42), null);
});
