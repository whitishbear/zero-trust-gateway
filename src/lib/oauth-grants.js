// The two machine-to-machine grants the services use against Keycloak:
//   - token exchange (RFC 8693): "give me a token for the next service,
//     for the same user, with less in it"
//   - client credentials: "give me a token for myself" (no user)
// Either one can ask for a DPoP-bound token by passing a key.
import { createProof } from './dpop.js';

export const tokenEndpoint = (issuer) => `${issuer}/protocol/openid-connect/token`;

export class GrantError extends Error {
  constructor(status, body) {
    super(`${body.error ?? status}: ${body.error_description ?? 'token request failed'}`);
    this.status = status;
    this.body = body;
  }
}

async function tokenRequest({ issuer, clientId, clientSecret, params, dpopKey }) {
  const url = tokenEndpoint(issuer);
  let nonce;
  for (let attempt = 0; attempt < 2; attempt++) {
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`,
    };
    if (dpopKey) headers.dpop = await createProof(dpopKey, { htm: 'POST', htu: url, nonce });
    const res = await fetch(url, { method: 'POST', headers, body: new URLSearchParams(params) });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return body;
    // RFC 9449 section 8: the server may demand a nonce; retry once with it.
    if (dpopKey && body.error === 'use_dpop_nonce' && res.headers.get('dpop-nonce') && !nonce) {
      nonce = res.headers.get('dpop-nonce');
      continue;
    }
    throw new GrantError(res.status, body);
  }
  throw new GrantError(400, { error: 'use_dpop_nonce' });
}

const ACCESS_TOKEN = 'urn:ietf:params:oauth:token-type:access_token';

export function exchangeToken({ issuer, clientId, clientSecret, subjectToken, scope, audience, dpopKey }) {
  const params = {
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token: subjectToken,
    subject_token_type: ACCESS_TOKEN,
    requested_token_type: ACCESS_TOKEN,
  };
  if (scope) params.scope = scope;
  if (audience) params.audience = audience;
  return tokenRequest({ issuer, clientId, clientSecret, params, dpopKey });
}

export function clientCredentials({ issuer, clientId, clientSecret, scope, dpopKey }) {
  const params = { grant_type: 'client_credentials' };
  if (scope) params.scope = scope;
  return tokenRequest({ issuer, clientId, clientSecret, params, dpopKey });
}
