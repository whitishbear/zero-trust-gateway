// DPoP (RFC 9449): proof-of-possession for access tokens.
// A DPoP-bound token carries cnf.jkt, the thumbprint of the caller's public key.
// Every request must come with a fresh proof signed by the matching private key,
// so a stolen token is useless on its own.
import { createHash, randomUUID } from 'node:crypto';
import {
  SignJWT,
  jwtVerify,
  EmbeddedJWK,
  calculateJwkThumbprint,
  exportJWK,
  generateKeyPair,
} from 'jose';

const ALGS = ['ES256', 'ES384', 'RS256', 'PS256', 'EdDSA'];

export class DpopError extends Error {}

/** A new key pair for one client. Keep it in memory: it never leaves the process. */
export async function newDpopKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, jkt: await calculateJwkThumbprint(jwk) };
}

/** ath: base64url(SHA-256(access token)), ties the proof to one token. */
export const accessTokenHash = (token) => createHash('sha256').update(token).digest('base64url');

/** htu is the URL without query or fragment. */
export function normalizeHtu(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.host}${u.pathname}`;
}

export async function createProof(key, { htm, htu, accessToken, nonce }) {
  const payload = { htm, htu: normalizeHtu(htu), jti: randomUUID() };
  if (accessToken) payload.ath = accessTokenHash(accessToken);
  if (nonce) payload.nonce = nonce;
  return new SignJWT(payload)
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: key.jwk })
    .setIssuedAt()
    .sign(key.privateKey);
}

/**
 * Checks proofs on a resource server. Each proof is single use: its jti is
 * remembered for the accepted time window, so a captured proof can't be replayed.
 */
export function createProofVerifier({ maxAgeSeconds = 60 } = {}) {
  const seen = new Map(); // jti -> expiry (ms)

  function remember(jti) {
    const now = Date.now();
    for (const [k, exp] of seen) if (exp < now) seen.delete(k);
    if (seen.has(jti)) throw new DpopError('DPoP proof was already used (replay)');
    seen.set(jti, now + 2 * maxAgeSeconds * 1000);
  }

  return async function verifyProof(proof, { htm, htu, accessToken }) {
    if (!proof) throw new DpopError('DPoP proof missing');
    let payload, protectedHeader;
    try {
      ({ payload, protectedHeader } = await jwtVerify(proof, EmbeddedJWK, {
        typ: 'dpop+jwt',
        algorithms: ALGS,
      }));
    } catch (err) {
      throw new DpopError(`DPoP proof invalid: ${err.message}`);
    }
    if (payload.htm !== htm) throw new DpopError(`DPoP proof is for ${payload.htm}, not ${htm}`);
    if (normalizeHtu(payload.htu ?? 'x:') !== normalizeHtu(htu)) {
      throw new DpopError(`DPoP proof is for ${payload.htu}, not ${normalizeHtu(htu)}`);
    }
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.iat !== 'number' || Math.abs(now - payload.iat) > maxAgeSeconds) {
      throw new DpopError('DPoP proof is too old or from the future');
    }
    if (!payload.jti) throw new DpopError('DPoP proof has no jti');
    if (accessToken && payload.ath !== accessTokenHash(accessToken)) {
      throw new DpopError('DPoP proof was made for a different access token');
    }
    remember(payload.jti);
    return calculateJwkThumbprint(protectedHeader.jwk);
  };
}
