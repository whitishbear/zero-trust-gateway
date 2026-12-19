// Expenses live in memory and reset on restart, which keeps demos repeatable.
// The seed covers each case of the policy: manager, finance, self-approval,
// skip-level and an amount that needs step-up.
export const SEED = [
  { id: 'e1', submitter: 'bob.martin', description: 'Conference ticket', amount: 450 },
  { id: 'e2', submitter: 'bob.martin', description: 'Team offsite venue', amount: 2400 },
  { id: 'e3', submitter: 'liam.foster', description: 'Laptop dock', amount: 180 },
  { id: 'e4', submitter: 'alice.chen', description: 'Client dinner', amount: 900 },
  { id: 'e5', submitter: 'carol.nguyen', description: 'Audit software', amount: 3200 },
];

export function createStore(seed = SEED) {
  const expenses = new Map();
  let next = 100;
  const now = () => new Date().toISOString();
  for (const e of seed) expenses.set(e.id, { ...e, status: 'submitted', createdAt: now() });

  return {
    all: () => [...expenses.values()],
    get: (id) => expenses.get(id),
    add({ submitter, description, amount }) {
      const expense = { id: `e${next++}`, submitter, description, amount, status: 'submitted', createdAt: now() };
      expenses.set(expense.id, expense);
      return expense;
    },
    update(id, changes) {
      const expense = { ...expenses.get(id), ...changes, updatedAt: now() };
      expenses.set(id, expense);
      return expense;
    },
  };
}
