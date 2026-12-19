// requireToken with a local signing key instead of Keycloak.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SignJWT, generateKeyPair, jwtVerify } from 'jose';
import { requireToken } from '../src/lib/resource-server.js';
import { createProof, newDpopKey } from '../src/lib/dpop.js';

const issuer = 'https://sso.example.test/realms/northwind';
let server, base, signingKey, decisions;

before(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  signingKey = privateKey;
  const verify = async (token, audience) => (await jwtVerify(token, publicKey, { issuer, audience })).payload;
  decisions = [];
  const decide = (d) => decisions.push(d);
  const app = express();
  app.get('/bearer', requireToken({ verify, audience: 'expenses-api', clients: ['expenses-gateway'], scope: 'expenses', decide }), (req, res) => res.json(req.auth.claims));
  app.post('/dpop', requireToken({ verify, audience: 'payments-api', dpop: true, clients: ['expenses-api'], scope: 'payments.write', decide }), (req, res) => res.json({ jkt: req.auth.jkt }));
  await new Promise((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const mint = (claims) =>
  new SignJWT({ preferred_username: 'alice.chen', ...claims })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(issuer)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(signingKey);

test('bearer route: right audience, client and scope pass', async () => {
  const token = await mint({ aud: 'expenses-api', azp: 'expenses-gateway', scope: 'openid expenses' });
  const res = await fetch(`${base}/bearer`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 200);
});

test('bearer route: wrong audience, client or scope, or no token, fail', async () => {
  const cases = [
    [{ aud: 'payments-api', azp: 'expenses-gateway', scope: 'expenses' }, 401],
    [{ aud: 'expenses-api', azp: 'finance-batch', scope: 'expenses' }, 403],
    [{ aud: 'expenses-api', azp: 'expenses-gateway', scope: 'openid' }, 403],
  ];
  for (const [claims, status] of cases) {
    const res = await fetch(`${base}/bearer`, { headers: { authorization: `Bearer ${await mint(claims)}` } });
    assert.equal(res.status, status, JSON.stringify(claims));
  }
  const none = await fetch(`${base}/bearer`);
  assert.equal(none.status, 401);
  assert.match(none.headers.get('www-authenticate'), /^Bearer error="invalid_token"/);
});

test('bearer route: a DPoP-bound token sent as bearer is refused (RFC 9449 7.1)', async () => {
  const token = await mint({ aud: 'expenses-api', azp: 'expenses-gateway', scope: 'expenses', cnf: { jkt: 'abc' } });
  const res = await fetch(`${base}/bearer`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(res.status, 401);
});

test('dpop route: token + proof from the bound key pass; a stolen token does not', async () => {
  const owner = await newDpopKey();
  const thief = await newDpopKey();
  const token = await mint({ aud: 'payments-api', azp: 'expenses-api', scope: 'payments.write', cnf: { jkt: owner.jkt } });
  const url = `${base}/dpop`;
  const call = async (scheme, key) =>
    fetch(url, {
      method: 'POST',
      headers: {
        authorization: `${scheme} ${token}`,
        ...(key ? { dpop: await createProof(key, { htm: 'POST', htu: url, accessToken: token }) } : {}),
      },
    });

  const ok = await call('DPoP', owner);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).jkt, owner.jkt);

  assert.equal((await call('Bearer')).status, 401); // stolen token as bearer
  assert.equal((await call('DPoP')).status, 401); // no proof
  const wrongKey = await call('DPoP', thief); // thief signs with own key
  assert.equal(wrongKey.status, 401);
  assert.match(wrongKey.headers.get('www-authenticate'), /different key/);
  assert.ok(decisions.some((d) => d.decision === 'deny' && /different key/.test(d.reason)));
});
