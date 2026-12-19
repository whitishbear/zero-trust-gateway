// Step-up authentication (RFC 9470). A resource server that needs a stronger or
// fresher sign-in answers 401 with error="insufficient_user_authentication" and
// says what it needs (acr_values, max_age). The client sends the user back to
// the identity provider with those values, then retries.

/** Why these token claims are not enough, or null if they are. */
export function stepUpReason(claims, { acr, maxAge }) {
  if (claims.acr !== acr) return `sign-in level is ${claims.acr ?? 'unknown'}, ${acr} needed`;
  if (typeof claims.auth_time !== 'number') return 'token has no auth_time';
  const age = Math.floor(Date.now() / 1000) - claims.auth_time;
  if (age > maxAge) return `last ${acr} sign-in was ${age}s ago, limit ${maxAge}s`;
  return null;
}

export function stepUpChallenge({ scheme = 'Bearer', acr, maxAge, description }) {
  const desc = (description ?? 'Stronger sign-in needed').replace(/"/g, "'");
  return `${scheme} error="insufficient_user_authentication", error_description="${desc}", acr_values="${acr}", max_age="${maxAge}"`;
}

/** Reads the parameters of a WWW-Authenticate challenge. */
export function parseChallenge(header) {
  if (!header) return {};
  const out = { scheme: header.split(' ', 1)[0] };
  for (const m of header.matchAll(/(\w+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}
