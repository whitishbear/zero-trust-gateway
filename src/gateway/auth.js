// Sign-in for the browser (backend-for-frontend pattern): the gateway is a
// confidential OIDC client, keeps every token server side and gives the
// browser only an HttpOnly session cookie. JavaScript in the page never
// sees a token, so an XSS bug can't steal one.
//
// Step-up: /login?acr=gold&max_age=300 asks Keycloak for the stronger level
// (RFC 9470 says the client repeats the resource server's acr_values and max_age).
import * as oidc from 'openid-client';

const safeReturn = (value) => (typeof value === 'string' && /^\/(?!\/)/.test(value) ? value : '/');

export async function createAuth(cfg) {
  const options = cfg.issuer.startsWith('http://') ? { execute: [oidc.allowInsecureRequests] } : undefined;
  const config = await oidc.discovery(new URL(cfg.issuer), cfg.clientId, cfg.clientSecret, undefined, options);
  const redirectUri = `${cfg.publicUrl}/callback`;

  async function login(req, res) {
    const verifier = oidc.randomPKCECodeVerifier();
    const pending = {
      verifier,
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      returnTo: safeReturn(req.query.return),
      acr: typeof req.query.acr === 'string' ? req.query.acr : undefined,
      maxAge: req.query.max_age ? Number(req.query.max_age) : undefined,
    };
    req.session.pending = pending;
    const params = {
      redirect_uri: redirectUri,
      // "expenses" puts expenses-api in the access token's audience.
      scope: 'openid profile email expenses',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state: pending.state,
      nonce: pending.nonce,
    };
    if (pending.acr) params.acr_values = pending.acr;
    if (Number.isFinite(pending.maxAge)) params.max_age = String(pending.maxAge);
    res.redirect(oidc.buildAuthorizationUrl(config, params).href);
  }

  async function callback(req, res) {
    const pending = req.session.pending;
    if (!pending) return res.status(400).send('No sign-in in progress. Start again from the home page.');
    delete req.session.pending;
    const current = new URL(req.originalUrl, cfg.publicUrl);
    const tokens = await oidc.authorizationCodeGrant(config, current, {
      pkceCodeVerifier: pending.verifier,
      expectedState: pending.state,
      expectedNonce: pending.nonce,
      maxAge: Number.isFinite(pending.maxAge) ? pending.maxAge : undefined,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (pending.acr && claims.acr !== pending.acr) {
      return res.status(403).send(`Asked Keycloak for sign-in level "${pending.acr}" but got "${claims.acr}".`);
    }
    await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.tokens = store(tokens);
    req.session.user = { username: claims.preferred_username, name: claims.name, acr: claims.acr, authTime: claims.auth_time };
    res.redirect(pending.returnTo);
  }

  const store = (tokens) => ({
    access: tokens.access_token,
    refresh: tokens.refresh_token,
    id: tokens.id_token,
    expiresAt: Date.now() + (tokens.expiresIn() ?? 60) * 1000,
  });

  /** The user's access token, refreshed when it is about to expire. Null = sign in again. */
  async function accessToken(req) {
    const t = req.session.tokens;
    if (!t) return null;
    if (t.expiresAt - Date.now() > 30_000) return t.access;
    if (!t.refresh) return null;
    try {
      const fresh = await oidc.refreshTokenGrant(config, t.refresh);
      req.session.tokens = { ...store(fresh), id: fresh.id_token ?? t.id, refresh: fresh.refresh_token ?? t.refresh };
      return req.session.tokens.access;
    } catch {
      return null;
    }
  }

  function logout(req, res) {
    const idToken = req.session.tokens?.id;
    req.session.destroy(() => {
      if (!idToken) return res.redirect('/');
      res.redirect(
        oidc.buildEndSessionUrl(config, { id_token_hint: idToken, post_logout_redirect_uri: `${cfg.publicUrl}/` }).href,
      );
    });
  }

  return { login, callback, accessToken, logout };
}
