// Access token checks for an API. Nothing is trusted for where the call comes
// from: every request must carry a valid token, for this API, from an allowed
// client, with the right scope, and (where required) a DPoP proof.
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { createProofVerifier, DpopError } from './dpop.js';

export function createTokenVerifier(issuer) {
  const jwks = createRemoteJWKSet(new URL(`${issuer}/protocol/openid-connect/certs`));
  return async (token, audience) =>
    (
      await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ['RS256', 'PS256', 'ES256'],
        clockTolerance: 5,
      })
    ).payload;
}

const scopesOf = (claims) => (claims.scope ?? '').split(' ').filter(Boolean);

/** What the decision log calls the caller: the user, or the client for a machine. */
export const subjectOf = (claims) => claims.preferred_username ?? (claims.sub ? `sub:${claims.sub}` : undefined);

function challengeHeader(scheme, error, description) {
  const base = `${scheme}${scheme === 'DPoP' ? ' algs="ES256 RS256 PS256 EdDSA",' : ''}`;
  return `${base} error="${error}", error_description="${description.replace(/"/g, "'")}"`;
}

/**
 * Express middleware.
 *   audience       this API's name, must be in aud
 *   dpop           true: only DPoP-bound tokens with a valid proof
 *   clients        allowed azp values for this route
 *   scope          required scope
 * On success req.auth = { token, claims, user, client, jkt }.
 */
export function requireToken({ verify, audience, dpop = false, clients, scope, decide, proofVerifier }) {
  const verifyProof = dpop ? (proofVerifier ?? createProofVerifier()) : null;
  const scheme = dpop ? 'DPoP' : 'Bearer';

  return async function checkToken(req, res, next) {
    const route = `${req.method} ${req.route?.path ?? req.path}`;
    const deny = (status, error, reason, claims) => {
      decide({
        route,
        method: req.method,
        subject: claims ? subjectOf(claims) : undefined,
        client: claims?.azp,
        action: 'call',
        object: audience,
        decision: 'deny',
        reason,
        acr: claims?.acr,
      });
      res.set('www-authenticate', challengeHeader(scheme, error, reason));
      res.status(status).json({ error, error_description: reason });
    };

    const [given, token] = (req.get('authorization') ?? '').split(' ');
    if (!token) return deny(401, 'invalid_token', 'no access token');
    if (given.toLowerCase() !== scheme.toLowerCase()) {
      return deny(401, 'invalid_token', `${given} tokens are not accepted here, use ${scheme}`);
    }

    let claims;
    try {
      claims = await verify(token, audience);
    } catch (err) {
      return deny(401, 'invalid_token', `token rejected: ${err.message}`);
    }

    let jkt;
    if (dpop) {
      if (!claims.cnf?.jkt) return deny(401, 'invalid_token', 'token is not DPoP-bound', claims);
      try {
        jkt = await verifyProof(req.get('dpop'), {
          htm: req.method,
          htu: `${req.protocol}://${req.get('host')}${req.originalUrl}`,
          accessToken: token,
        });
      } catch (err) {
        if (err instanceof DpopError) return deny(401, 'invalid_dpop_proof', err.message, claims);
        throw err;
      }
      if (jkt !== claims.cnf.jkt) {
        return deny(401, 'invalid_token', 'DPoP proof was signed by a different key than the token is bound to', claims);
      }
    } else if (claims.cnf?.jkt) {
      // RFC 9449 section 7.1: a DPoP-bound token must not be accepted as a bearer token.
      return deny(401, 'invalid_token', 'DPoP-bound token sent without its proof', claims);
    }

    if (clients && !clients.includes(claims.azp)) {
      return deny(403, 'insufficient_scope', `client ${claims.azp} may not call ${route}`, claims);
    }
    if (scope && !scopesOf(claims).includes(scope)) {
      return deny(403, 'insufficient_scope', `scope ${scope} missing`, claims);
    }

    req.auth = { token, claims, user: claims.preferred_username, client: claims.azp, jkt };
    next();
  };
}
