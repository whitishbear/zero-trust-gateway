// A machine client: the nightly finance job lists scheduled payments.
// No user: OAuth 2.0 client credentials, with a DPoP-bound token because
// payments-api accepts nothing else. Usage:
//   npm run batch                 list payments
//   npm run batch -- --replay     also try to reuse the same proof twice
//   npm run batch -- --no-dpop    ask Keycloak for a token without a proof
import { decodeJwt } from 'jose';
import { createProof, newDpopKey } from '../src/lib/dpop.js';
import { clientCredentials, GrantError } from '../src/lib/oauth-grants.js';

const issuer = process.env.KEYCLOAK_ISSUER.replace(/\/$/, '');
const clientId = process.env.FINANCE_BATCH_CLIENT_ID ?? 'finance-batch';
const clientSecret = process.env.FINANCE_BATCH_CLIENT_SECRET;
const url = `${(process.env.PAYMENTS_URL ?? 'http://localhost:3006').replace(/\/$/, '')}/payments`;
const args = new Set(process.argv.slice(2));

const key = await newDpopKey();
let token;
try {
  token = await clientCredentials({ issuer, clientId, clientSecret, dpopKey: args.has('--no-dpop') ? undefined : key });
} catch (err) {
  if (err instanceof GrantError) {
    console.log(`Keycloak refused the token request: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
const claims = decodeJwt(token.access_token);
console.log(`Token: type ${token.token_type}, azp ${claims.azp}, aud ${claims.aud}, scope "${claims.scope}", cnf.jkt ${claims.cnf?.jkt}`);

const proof = await createProof(key, { htm: 'GET', htu: url, accessToken: token.access_token });
const call = async () => {
  const res = await fetch(url, { headers: { authorization: `DPoP ${token.access_token}`, dpop: proof } });
  return [res.status, await res.json()];
};

const [status, body] = await call();
console.log(`GET /payments -> ${status}`);
console.log(status === 200 ? body.payments : body);

if (args.has('--replay')) {
  const [again, err] = await call();
  console.log(`Same proof again -> ${again} ${err.error}: ${err.error_description}`);
}
