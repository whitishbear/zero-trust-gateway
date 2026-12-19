// Runs policy/cases.json through OpenFGA and Cedar side by side.
// Needs OpenFGA (FGA_API_URL); uses a throwaway store, deleted afterwards.
//   npm run compare
import { OpenFgaClient } from '@openfga/sdk';
import * as cedar from '@cedar-policy/cedar-wasm/nodejs';
import { loadModel } from '../src/lib/fga.js';
import { cedarDecide, cedarEntities, fgaRelation, fgaTuples, loadFixture } from '../policy/engines.js';

const apiUrl = (process.env.FGA_API_URL ?? 'http://localhost:8081').replace(/\/$/, '');
const fixture = loadFixture();

const admin = new OpenFgaClient({ apiUrl });
const store = await admin.createStore({ name: `policy-compare-${Date.now()}` });
const fga = new OpenFgaClient({ apiUrl, storeId: store.id });
try {
  const { authorization_model_id } = await fga.writeAuthorizationModel(loadModel());
  const model = new OpenFgaClient({ apiUrl, storeId: store.id, authorizationModelId: authorization_model_id });
  await model.writeTuples(fgaTuples(fixture));
  const entities = cedarEntities(fixture);

  let mismatches = 0;
  const rows = [];
  for (const c of fixture.cases) {
    const t0 = performance.now();
    const { allowed: f } = await model.check({ user: `user:${c.user}`, relation: fgaRelation(c.action), object: `expense:${c.expense}` });
    const t1 = performance.now();
    const { allowed: k } = cedarDecide(cedar, fixture, c, entities);
    const t2 = performance.now();
    const ok = f === c.expect && k === c.expect;
    if (!ok) mismatches++;
    rows.push({
      case: `${c.user} ${c.action} ${c.expense}`,
      why: c.why,
      expected: c.expect ? 'allow' : 'deny',
      openfga: f ? 'allow' : 'deny',
      cedar: k ? 'allow' : 'deny',
      'fga ms': (t1 - t0).toFixed(1),
      'cedar ms': (t2 - t1).toFixed(1),
      match: ok ? 'yes' : 'NO',
    });
  }
  console.table(rows);
  console.log(mismatches ? `${mismatches} case(s) disagree.` : `All ${rows.length} cases agree in both engines.`);
  process.exitCode = mismatches ? 1 : 0;
} finally {
  await fga.deleteStore();
}
