// The policy cases (policy/cases.json) against Cedar, plus schema validation.
// OpenFGA runs the same cases with: npm run compare (needs OpenFGA running)
// and fga model test --tests policy/openfga/model.fga.yaml
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { cedarDecide, cedarEntities, cedarPolicies, cedarSchema, fgaTuples, loadFixture } from '../policy/engines.js';
import { loadModel } from '../src/lib/fga.js';

const fixture = loadFixture();

test('Cedar policies validate against the schema', () => {
  const result = cedar.validate({
    schema: cedarSchema(),
    policies: { staticPolicies: cedarPolicies() },
    validationSettings: { mode: 'strict' },
  });
  assert.equal(result.type, 'success', JSON.stringify(result));
  assert.deepEqual(result.validationErrors, []);
});

for (const c of fixture.cases) {
  test(`Cedar: ${c.user} ${c.action} ${c.expense} -> ${c.expect ? 'allow' : 'deny'} (${c.why})`, () => {
    assert.equal(cedarDecide(cedar, fixture, c).allowed, c.expect);
  });
}

test('Cedar: forbid wins over every permit (finance + own expense)', () => {
  const { allowed, reasons } = cedarDecide(cedar, fixture, { user: 'carol.nguyen', action: 'approve', expense: 'e5' });
  assert.equal(allowed, false);
  // Cedar names policies by position: policy3 is the fourth one, @id("no-self-approval").
  assert.deepEqual(reasons, ['policy3']);
});

test('OpenFGA model compiles and fixture tuples only use known relations', () => {
  const model = loadModel();
  const relations = new Map(model.type_definitions.map((t) => [t.type, Object.keys(t.relations ?? {})]));
  for (const t of fgaTuples(fixture)) {
    const type = t.object.split(':')[0];
    assert.ok(relations.get(type)?.includes(t.relation), `${t.object}#${t.relation}`);
  }
  assert.ok(cedarEntities(fixture).length > 0);
});
