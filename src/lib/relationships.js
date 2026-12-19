// The OpenFGA tuples that describe Northwind. Same shape for the HR feed,
// the policy test fixture and expenses created at run time.

export const managerTuples = (managers) =>
  Object.entries(managers).map(([person, manager]) => ({
    user: `user:${manager}`,
    relation: 'manager',
    object: `user:${person}`,
  }));

export const financeTuples = (finance) =>
  finance.map((person) => ({ user: `user:${person}`, relation: 'member', object: 'group:finance' }));

export const delegationTuple = (from, to) => ({ user: `user:${to}`, relation: 'delegate', object: `user:${from}` });

export const expenseTuples = (id, submitter) => [
  { user: `user:${submitter}`, relation: 'submitter', object: `expense:${id}` },
  { user: 'group:finance', relation: 'finance', object: `expense:${id}` },
];
