// Expenses API. Only the gateway may call it (azp expenses-gateway), only with
// a user token made for it (aud expenses-api, scope expenses). Every action
// asks OpenFGA; approving more than the threshold also needs a fresh "gold"
// sign-in (RFC 9470 step-up).
import express from 'express';
import { decodeJwt } from 'jose';
import { expensesConfig } from '../lib/config.js';
import { connectFga } from '../lib/fga.js';
import { loadHr } from '../lib/hr.js';
import { delegationTuple, expenseTuples, financeTuples, managerTuples } from '../lib/relationships.js';
import { createTokenVerifier, requireToken } from '../lib/resource-server.js';
import { decisionLogger, initDecisionLog } from '../lib/decisions.js';
import { stepUpChallenge, stepUpReason } from '../lib/step-up.js';
import { GrantError } from '../lib/oauth-grants.js';
import { createStore } from './store.js';
import { createPaymentsClient } from './payments-client.js';

/** Make OpenFGA match the HR feed and the seeded expenses. */
async function syncRelationships(fga, hr, store) {
  const wanted = [...managerTuples(hr.managers), ...financeTuples(hr.finance)];
  for (const e of store.all()) wanted.push(...expenseTuples(e.id, e.submitter));
  await fga.write(wanted);

  // Movers and leavers: drop reporting lines and finance seats HR no longer lists.
  const key = (t) => `${t.user}|${t.relation}|${t.object}`;
  const want = new Set(wanted.map(key));
  const stale = (await fga.read({}))
    .filter((t) => t.relation === 'manager' || t.object === 'group:finance')
    .filter((t) => !want.has(key(t)));
  await fga.remove(stale);
  return { written: wanted.length, removed: stale.length };
}

export async function startExpenses() {
  const cfg = expensesConfig();
  await initDecisionLog(cfg.databaseUrl);
  const decide = decisionLogger('expenses-api');
  const hr = loadHr(cfg.hrCsv);
  const store = createStore();
  const fga = await connectFga({ apiUrl: cfg.fgaApiUrl, storeName: cfg.fgaStoreName, bootstrap: true });
  const synced = await syncRelationships(fga, hr, store);
  console.log(`OpenFGA store ${fga.storeId}, model ${fga.modelId}: ${synced.written} tuples, ${synced.removed} stale removed`);
  const payments = await createPaymentsClient(cfg);
  const verify = createTokenVerifier(cfg.issuer);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  // Everything below needs a token from the gateway.
  app.use(
    requireToken({ verify, audience: cfg.clientId, clients: [cfg.gatewayClientId], scope: 'expenses', decide }),
  );

  const log = (req, action, object, decision, reason) =>
    decide({
      route: `${req.method} ${req.route?.path ?? req.path}`,
      method: req.method,
      subject: req.auth.user,
      client: req.auth.client,
      action,
      object,
      decision,
      reason,
      acr: req.auth.claims.acr,
    });

  const view = async (user, e) => ({
    ...e,
    canApprove: e.status === 'submitted' && (await fga.check(user, 'can_approve', `expense:${e.id}`)),
    needsStepUp: e.amount > cfg.stepUp.threshold,
  });

  app.get('/me', (req, res) => {
    const { claims } = req.auth;
    res.json({
      user: req.auth.user,
      name: claims.name,
      acr: claims.acr,
      authTime: claims.auth_time,
      manager: hr.managers[req.auth.user] ?? null,
      finance: hr.finance.includes(req.auth.user),
      stepUp: cfg.stepUp,
    });
  });

  app.get('/expenses', async (req, res) => {
    const user = req.auth.user;
    const visible = new Set(await fga.listObjects(user, 'can_view', 'expense'));
    const list = store.all().filter((e) => visible.has(e.id));
    log(req, 'list', 'expense:*', 'allow', `${list.length} visible`);
    res.json({ expenses: await Promise.all(list.map((e) => view(user, e))) });
  });

  app.post('/expenses', async (req, res) => {
    const { description, amount } = req.body ?? {};
    const value = Number(amount);
    if (typeof description !== 'string' || !description.trim() || !(value > 0) || value > 100000) {
      return res.status(400).json({ error: 'invalid_request', error_description: 'description and an amount from 0.01 to 100000' });
    }
    const expense = store.add({
      submitter: req.auth.user,
      description: description.trim().slice(0, 120),
      amount: Math.round(value * 100) / 100,
    });
    await fga.write(expenseTuples(expense.id, expense.submitter));
    log(req, 'submit', `expense:${expense.id}`, 'allow');
    res.status(201).json(await view(req.auth.user, expense));
  });

  async function decideOn(req, res, action) {
    const expense = store.get(req.params.id);
    if (!expense) {
      res.status(404).json({ error: 'not_found' });
      return null;
    }
    const object = `expense:${expense.id}`;
    if (!(await fga.check(req.auth.user, 'can_approve', object))) {
      log(req, action, object, 'deny', 'OpenFGA: not the manager, a delegate or finance (or own expense)');
      res.status(403).json({ error: 'access_denied', error_description: `${req.auth.user} cannot ${action} ${expense.id}` });
      return null;
    }
    if (expense.status !== 'submitted') {
      res.status(409).json({ error: 'conflict', error_description: `${expense.id} is already ${expense.status}` });
      return null;
    }
    return expense;
  }

  app.post('/expenses/:id/approve', async (req, res) => {
    const expense = await decideOn(req, res, 'approve');
    if (!expense) return;
    const object = `expense:${expense.id}`;

    if (expense.amount > cfg.stepUp.threshold) {
      const reason = stepUpReason(req.auth.claims, cfg.stepUp);
      if (reason) {
        log(req, 'approve', object, 'step_up', reason);
        res.set('www-authenticate', stepUpChallenge({ ...cfg.stepUp, description: reason }));
        return res.status(401).json({ error: 'insufficient_user_authentication', error_description: reason });
      }
    }

    let paid;
    try {
      paid = await payments.pay({ userToken: req.auth.token, user: req.auth.user, expense });
    } catch (err) {
      const reason = err instanceof GrantError ? `token exchange failed: ${err.message}` : `payments unreachable: ${err.message}`;
      log(req, 'approve', object, 'deny', reason);
      return res.status(502).json({ error: 'payment_failed', error_description: reason });
    }
    if (!paid.ok) {
      log(req, 'approve', object, 'deny', `payments said ${paid.status}: ${paid.body.error_description ?? paid.body.error}`);
      return res.status(502).json({ error: 'payment_failed', error_description: paid.body.error_description ?? paid.body.error });
    }
    const updated = store.update(expense.id, { status: 'approved', approvedBy: req.auth.user, payment: paid.body.id });
    log(req, 'approve', object, 'allow', `payment ${paid.body.id}`);
    res.json({ expense: await view(req.auth.user, updated), payment: paid.body });
  });

  app.post('/expenses/:id/reject', async (req, res) => {
    const expense = await decideOn(req, res, 'reject');
    if (!expense) return;
    const updated = store.update(expense.id, { status: 'rejected', approvedBy: req.auth.user });
    log(req, 'reject', `expense:${expense.id}`, 'allow');
    res.json({ expense: await view(req.auth.user, updated) });
  });

  // Out-of-office: hand your approvals to someone else, and take them back.
  app.get('/delegation', async (req, res) => {
    const tuples = await fga.read({ relation: 'delegate', object: `user:${req.auth.user}` });
    res.json({ delegates: tuples.map((t) => t.user.slice('user:'.length)) });
  });

  app.put('/delegation', async (req, res) => {
    const delegate = String(req.body?.delegate ?? '').trim();
    if (!hr.usernames.has(delegate) || delegate === req.auth.user) {
      return res.status(400).json({ error: 'invalid_request', error_description: 'delegate must be another active Northwind employee' });
    }
    const current = await fga.read({ relation: 'delegate', object: `user:${req.auth.user}` });
    await fga.remove(current);
    await fga.write([delegationTuple(req.auth.user, delegate)]);
    log(req, 'delegate', `user:${req.auth.user}`, 'allow', `to ${delegate}`);
    res.json({ delegates: [delegate] });
  });

  app.delete('/delegation', async (req, res) => {
    await fga.remove(await fga.read({ relation: 'delegate', object: `user:${req.auth.user}` }));
    log(req, 'undelegate', `user:${req.auth.user}`, 'allow');
    res.json({ delegates: [] });
  });

  // Lab only (DEMO_DEBUG=on): show the tokens in the chain, and hand out the
  // last payments token so the replay demo has something to steal.
  app.get('/debug/chain', (req, res) => {
    if (!cfg.demoDebug) return res.status(404).json({ error: 'not_found' });
    const raw = payments.lastToken(req.auth.user);
    res.json({
      userToken: req.auth.claims,
      paymentsToken: raw ? decodeJwt(raw) : null,
      paymentsTokenRaw: raw ?? null,
      expensesDpopKey: payments.jkt,
      paymentsUrl: `${cfg.paymentsUrl}/payments`,
    });
  });

  return new Promise((resolve) => {
    const server = app.listen(cfg.port, cfg.host, () => {
      console.log(`expenses-api on http://${cfg.host}:${cfg.port}`);
      resolve(server);
    });
  });
}
