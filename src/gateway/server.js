// The gateway: the only service on the internet (expenses.gilbertobi.com).
//   - serves the web page and signs users in (auth.js)
//   - for each /api call: checks the session and a CSRF header, then forwards
//     the call with the user's access token (audience expenses-api). The token
//     never reaches the browser.
//   - turns a step-up challenge from the API into a "sign in again" answer
//     for the page
import express from 'express';
import session from 'express-session';
import { gatewayConfig } from '../lib/config.js';
import { decisionLogger, initDecisionLog } from '../lib/decisions.js';
import { parseChallenge } from '../lib/step-up.js';
import { createAuth } from './auth.js';

const WEB_DIR = new URL('../../web/', import.meta.url).pathname;

export async function startGateway() {
  const cfg = gatewayConfig();
  await initDecisionLog(cfg.databaseUrl);
  const decide = decisionLogger('gateway');
  const auth = await createAuth(cfg);
  const https = cfg.publicUrl.startsWith('https://');

  const app = express();
  app.disable('x-powered-by');
  if (https) app.set('trust proxy', 1); // behind cloudflared
  app.use((_req, res, next) => {
    res.set({
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    next();
  });
  app.use(
    session({
      name: 'nw_session',
      secret: cfg.sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax', secure: https, maxAge: 8 * 3600 * 1000 },
    }),
  );

  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/login', auth.login);
  app.get('/callback', auth.callback);
  app.get('/logout', auth.logout);
  app.use(express.static(WEB_DIR, { index: 'index.html' }));

  // --- API --------------------------------------------------------------------
  app.use('/api', express.json({ limit: '10kb' }));

  app.get('/api/session', (req, res) => {
    res.json({ user: req.session.user ?? null, demoDebug: cfg.demoDebug });
  });

  app.all('/api/{*path}', async (req, res) => {
    // Expense ids become :id so the dashboard groups by route, not by expense.
    const route = `${req.method} /api/${[].concat(req.params.path).map((p) => (/^e\d+$/.test(p) ? ':id' : p)).join('/')}`;
    const subject = req.session.user?.username;
    const deny = (status, error, reason) => {
      decide({ route, method: req.method, subject, client: cfg.clientId, action: 'forward', object: 'expenses-api', decision: 'deny', reason });
      res.status(status).json({ error, error_description: reason });
    };

    // A custom header can't be sent cross-site without a CORS preflight,
    // and this gateway allows none: that is the CSRF defence.
    if (req.get('x-requested-with') !== 'fetch') return deny(403, 'csrf', 'missing X-Requested-With header');
    if (!req.session.tokens) return deny(401, 'login_required', 'not signed in');

    const token = await auth.accessToken(req);
    if (!token) return deny(401, 'login_required', 'session expired');

    const target = `${cfg.expensesUrl}${req.originalUrl.slice('/api'.length)}`;
    let upstream;
    try {
      upstream = await fetch(target, {
        method: req.method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(req.body && Object.keys(req.body).length ? { 'content-type': 'application/json' } : {}),
        },
        body: ['GET', 'HEAD'].includes(req.method) || !req.body ? undefined : JSON.stringify(req.body),
      });
    } catch (err) {
      return deny(502, 'upstream_unreachable', err.message);
    }
    const body = await upstream.json().catch(() => ({}));

    const challenge = parseChallenge(upstream.headers.get('www-authenticate'));
    if (upstream.status === 401 && challenge.error === 'insufficient_user_authentication') {
      const login = `/login?acr=${encodeURIComponent(challenge.acr_values)}&max_age=${encodeURIComponent(challenge.max_age)}`;
      return res.status(401).json({
        error: 'step_up_required',
        error_description: challenge.error_description,
        acr_values: challenge.acr_values,
        max_age: Number(challenge.max_age),
        login,
      });
    }

    decide({ route, method: req.method, subject, client: cfg.clientId, action: 'forward', object: 'expenses-api', decision: upstream.ok ? 'allow' : 'deny', reason: upstream.ok ? undefined : `upstream ${upstream.status}`, acr: req.session.user?.acr });

    res.status(upstream.status).json(body);
  });

  app.use((err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: 'server_error', error_description: err.message });
  });

  return new Promise((resolve) => {
    const server = app.listen(cfg.port, cfg.host, () => {
      console.log(`gateway on ${cfg.publicUrl} (listening on ${cfg.host}:${cfg.port})`);
      resolve(server);
    });
  });
}
