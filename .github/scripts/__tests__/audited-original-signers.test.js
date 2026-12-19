'use strict';

const { judge, readSigners } = require('../../../src/download/signer');

const signers = readSigners();

test.each([
  ['com.zhiliaoapp.musically', 1],
  ['com.truecaller', 1],
  ['com.audible.application', 1],
  ['com.facebook.katana', 2],
  ['com.brave.browser', 1],
])('enforces the audited signer references for %s', (appId, count) => {
  const { sha256 } = signers[appId];
  expect(new Set(sha256).size).toBe(count);
  for (const digest of sha256) {
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(judge(signers, appId, [digest])).toMatchObject({ ok: true, skipped: false });
  }
  expect(judge(signers, appId, ['0'.repeat(64)])).toMatchObject({ ok: false, skipped: false });
});
