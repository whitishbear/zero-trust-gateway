// Attack demo: someone copied a payments token (from a log, a proxy, a debug
// page). Can they spend it?  Usage:
//   npm run replay -- <token>
// Get a token from the "Token chain" panel (DEMO_DEBUG=on) after an approval.
import { decodeJwt } from 'jose';
import { createProof, newDpopKey } from '../src/lib/dpop.js';

const token = process.argv[2];
if (!token) {
  console.error('Usage: npm run replay -- <payments token>');
  process.exit(2);
}
const paymentsUrl = `${(process.env.PAYMENTS_URL ?? 'http://localhost:3006').replace(/\/$/, '')}/payments`;
const expensesUrl = `${(process.env.EXPENSES_URL ?? 'http://localhost:3005').replace(/\/$/, '')}/expenses`;

const claims = decodeJwt(token);
const left = claims.exp - Math.floor(Date.now() / 1000);
console.log(`Stolen token: user ${claims.preferred_username}, aud ${claims.aud}, azp ${claims.azp}, bound to key ${claims.cnf?.jkt ?? '(none)'}`);
console.log(left > 0 ? `It is still valid for ${left}s.\n` : `It expired ${-left}s ago (expect "exp" errors).\n`);

const body = JSON.stringify({ expenseId: 'e4', amount: 900, payee: 'mallory' });
async function attempt(title, url, init) {
  const res = await fetch(url, init);
  const out = await res.json().catch(() => ({}));
  const verdict = res.ok ? 'WORKED' : 'BLOCKED';
  console.log(`${verdict.padEnd(8)} ${title}\n         ${res.status} ${out.error ?? ''}: ${out.error_description ?? JSON.stringify(out)}\n`);
}

await attempt('1. Use it as a plain bearer token', paymentsUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
  body,
});

await attempt('2. Say "DPoP" but send no proof', paymentsUrl, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `DPoP ${token}` },
  body,
});

const thief = await newDpopKey();
await attempt(`3. Sign a proof with the attacker's own key (${thief.jkt.slice(0, 12)}…)`, paymentsUrl, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    authorization: `DPoP ${token}`,
    dpop: await createProof(thief, { htm: 'POST', htu: paymentsUrl, accessToken: token }),
  },
  body,
});

await attempt('4. Take it to another API (expenses-api)', expensesUrl, {
  headers: { authorization: `Bearer ${token}` },
});
