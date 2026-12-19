import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChallenge, stepUpChallenge, stepUpReason } from '../src/lib/step-up.js';

const policy = { acr: 'gold', maxAge: 300 };
const now = () => Math.floor(Date.now() / 1000);

test('gold and recent passes', () => {
  assert.equal(stepUpReason({ acr: 'gold', auth_time: now() - 10 }, policy), null);
});

test('silver, stale gold, or no auth_time need step-up', () => {
  assert.match(stepUpReason({ acr: 'silver', auth_time: now() }, policy), /silver, gold needed/);
  assert.match(stepUpReason({ acr: 'gold', auth_time: now() - 900 }, policy), /limit 300s/);
  assert.match(stepUpReason({ acr: 'gold' }, policy), /auth_time/);
});

test('challenge follows RFC 9470 and parses back', () => {
  const header = stepUpChallenge({ acr: 'gold', maxAge: 300, description: 'a "quoted" reason' });
  assert.match(header, /^Bearer error="insufficient_user_authentication"/);
  const parsed = parseChallenge(header);
  assert.equal(parsed.acr_values, 'gold');
  assert.equal(parsed.max_age, '300');
  assert.equal(parsed.error_description, "a 'quoted' reason");
});
