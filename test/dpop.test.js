import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { createProof, createProofVerifier, newDpopKey, accessTokenHash } from '../src/lib/dpop.js';

const htu = 'http://payments:3006/payments';
const token = 'header.payload.signature';

test('a fresh proof is accepted once and returns the key thumbprint', async () => {
  const key = await newDpopKey();
  const verify = createProofVerifier();
  const proof = await createProof(key, { htm: 'POST', htu, accessToken: token });
  assert.equal(await verify(proof, { htm: 'POST', htu, accessToken: token }), key.jkt);
  await assert.rejects(verify(proof, { htm: 'POST', htu, accessToken: token }), /replay/);
});

test('proof for another method, URL or token is refused', async () => {
  const key = await newDpopKey();
  const verify = createProofVerifier();
  const proof = () => createProof(key, { htm: 'POST', htu, accessToken: token });
  await assert.rejects(verify(await proof(), { htm: 'GET', htu, accessToken: token }), /not GET/);
  await assert.rejects(verify(await proof(), { htm: 'POST', htu: 'http://evil/payments', accessToken: token }), /not http:\/\/evil/);
  await assert.rejects(verify(await proof(), { htm: 'POST', htu, accessToken: 'another.token.value' }), /different access token/);
});

test('query string does not change htu', async () => {
  const key = await newDpopKey();
  const proof = await createProof(key, { htm: 'GET', htu: `${htu}?page=2` });
  assert.equal(await createProofVerifier()(proof, { htm: 'GET', htu }), key.jkt);
});

test('old proofs and proofs without a public key are refused', async () => {
  const key = await newDpopKey();
  const old = await new SignJWT({ htm: 'POST', htu, jti: 'x1', ath: accessTokenHash(token) })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256', jwk: key.jwk })
    .setIssuedAt(Math.floor(Date.now() / 1000) - 600)
    .sign(key.privateKey);
  await assert.rejects(createProofVerifier()(old, { htm: 'POST', htu, accessToken: token }), /too old/);

  const noJwk = await new SignJWT({ htm: 'POST', htu, jti: 'x2' })
    .setProtectedHeader({ typ: 'dpop+jwt', alg: 'ES256' })
    .setIssuedAt()
    .sign(key.privateKey);
  await assert.rejects(createProofVerifier()(noJwk, { htm: 'POST', htu }), /invalid/);
  await assert.rejects(createProofVerifier()(undefined, { htm: 'POST', htu }), /missing/);
});
