// How the expenses API calls the payments API on the user's behalf:
//   1. exchange the user's token it received (audience expenses-api) for a new one:
//      audience payments-api, scope payments.write, same user, azp expenses-api
//   2. ask Keycloak to bind that token to this service's DPoP key
//   3. call payments with the token and a fresh proof
import { createProof, newDpopKey } from '../lib/dpop.js';
import { exchangeToken } from '../lib/oauth-grants.js';

export async function createPaymentsClient(cfg) {
  const dpopKey = await newDpopKey(); // lives only in this process
  const lastToken = new Map(); // user -> last payments token, for the demo panel

  return {
    jkt: dpopKey.jkt,
    lastToken: (user) => lastToken.get(user),

    async pay({ userToken, user, expense }) {
      const exchanged = await exchangeToken({
        issuer: cfg.issuer,
        clientId: cfg.clientId,
        clientSecret: cfg.clientSecret,
        subjectToken: userToken,
        scope: 'payments.write',
        audience: cfg.paymentsAudience,
        dpopKey,
      });
      lastToken.set(user, exchanged.access_token);

      const url = `${cfg.paymentsUrl}/payments`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `DPoP ${exchanged.access_token}`,
          dpop: await createProof(dpopKey, { htm: 'POST', htu: url, accessToken: exchanged.access_token }),
        },
        body: JSON.stringify({ expenseId: expense.id, amount: expense.amount, payee: expense.submitter }),
      });
      const body = await res.json().catch(() => ({}));
      return {
        ok: res.ok,
        status: res.status,
        body,
        tokenType: exchanged.token_type,
      };
    },
  };
}
