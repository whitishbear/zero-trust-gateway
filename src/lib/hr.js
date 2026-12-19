// Reads the Northwind HR feed (iam-lab/hr/employees.csv): who reports to whom,
// and who is a finance approver. Leavers are left out.
import { readFileSync } from 'node:fs';

export function parseCsv(text) {
  const [header, ...rows] = text.trim().split(/\r?\n/).map((line) => line.split(','));
  return rows.map((cells) => Object.fromEntries(header.map((h, i) => [h.trim(), (cells[i] ?? '').trim()])));
}

export function loadHr(path) {
  const people = parseCsv(readFileSync(path, 'utf8')).filter((p) => (p.status ?? 'active') !== 'leaver');
  const usernames = new Set(people.map((p) => p.username));
  const managers = {};
  for (const p of people) if (p.manager && usernames.has(p.manager)) managers[p.username] = p.manager;
  const finance = people
    .filter((p) => (p.roles ?? '').split(';').includes('finance-approver'))
    .map((p) => p.username);
  return { usernames, managers, finance };
}
