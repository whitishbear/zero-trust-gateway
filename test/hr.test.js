import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHr } from '../src/lib/hr.js';
import { managerTuples } from '../src/lib/relationships.js';

test('HR feed: managers, finance approvers, leavers left out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hr-'));
  const file = join(dir, 'employees.csv');
  writeFileSync(
    file,
    [
      'username,first,last,dept,title,manager,roles,status',
      'alice.chen,Alice,Chen,epd,VP,,manager,active',
      'bob.martin,Bob,Martin,epd,Engineer,alice.chen,,active',
      'carol.nguyen,Carol,Nguyen,ga,Controller,,manager;finance-approver,active',
      'old.timer,Old,Timer,ga,Clerk,carol.nguyen,finance-approver,leaver',
    ].join('\r\n'),
  );
  const hr = loadHr(file);
  assert.deepEqual(hr.managers, { 'bob.martin': 'alice.chen' });
  assert.deepEqual(hr.finance, ['carol.nguyen']);
  assert.equal(hr.usernames.has('old.timer'), false);
  assert.deepEqual(managerTuples(hr.managers), [{ user: 'user:alice.chen', relation: 'manager', object: 'user:bob.martin' }]);
});
