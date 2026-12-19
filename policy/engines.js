// The same expense-approval policy in two engines, fed from one fixture
// (policy/cases.json): OpenFGA (relationships, stored in the engine) and
// Cedar (attributes, passed in with each request).
import { readFileSync } from 'node:fs';
import { delegationTuple, expenseTuples, financeTuples, managerTuples } from '../src/lib/relationships.js';

export const loadFixture = () => JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));

// --- OpenFGA ---------------------------------------------------------------------

export function fgaTuples(fixture) {
  const tuples = [...managerTuples(fixture.managers), ...financeTuples(fixture.finance)];
  for (const [from, tos] of Object.entries(fixture.delegations)) for (const to of tos) tuples.push(delegationTuple(from, to));
  for (const [id, e] of Object.entries(fixture.expenses)) tuples.push(...expenseTuples(id, e.submitter));
  return tuples;
}

export const fgaRelation = (action) => ({ approve: 'can_approve', view: 'can_view' })[action];

// --- Cedar -----------------------------------------------------------------------

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
export const cedarPolicies = () => read('./cedar/policies.cedar');
export const cedarSchema = () => read('./cedar/schema.cedarschema');

const uid = (type, id) => ({ type, id });

/** Every person and expense in the fixture as Cedar entities. */
export function cedarEntities(fixture) {
  const people = new Set([
    ...Object.keys(fixture.managers),
    ...Object.values(fixture.managers),
    ...fixture.finance,
    ...Object.keys(fixture.delegations),
    ...Object.values(fixture.delegations).flat(),
    ...Object.values(fixture.expenses).map((e) => e.submitter),
    ...fixture.cases.map((c) => c.user),
  ]);
  const users = [...people].map((name) => ({
    uid: uid('User', name),
    attrs: {
      ...(fixture.managers[name] ? { manager: { __entity: uid('User', fixture.managers[name]) } } : {}),
      delegates: (fixture.delegations[name] ?? []).map((d) => ({ __entity: uid('User', d) })),
    },
    parents: fixture.finance.includes(name) ? [uid('Group', 'finance')] : [],
  }));
  const expenses = Object.entries(fixture.expenses).map(([id, e]) => ({
    uid: uid('Expense', id),
    attrs: { submitter: { __entity: uid('User', e.submitter) }, amount: e.amount },
    parents: [],
  }));
  return [...users, ...expenses, { uid: uid('Group', 'finance'), attrs: {}, parents: [] }];
}

export function cedarDecide(cedar, fixture, { user, action, expense }, entities = cedarEntities(fixture)) {
  const answer = cedar.isAuthorized({
    principal: uid('User', user),
    action: uid('Action', action),
    resource: uid('Expense', expense),
    context: {},
    schema: cedarSchema(),
    validateRequest: true,
    policies: { staticPolicies: cedarPolicies() },
    entities,
  });
  if (answer.type !== 'success') throw new Error(JSON.stringify(answer.errors));
  return {
    allowed: answer.response.decision === 'allow',
    reasons: answer.response.diagnostics.reason,
  };
}
