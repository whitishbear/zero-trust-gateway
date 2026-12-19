// Payments API: the service that moves money.
//   POST /payments  expenses-api only, for a user, scope payments.write
//   GET  /payments  finance-batch only (a machine), scope payments.read
// Every route takes DPoP-bound tokens only, and re-checks who may approve
// instead of trusting the expenses API's word for it.
import { randomUUID } from 'node:crypto';
import express from 'express';
import { paymentsConfig } from '../lib/config.js';
import { connectFga } from '../lib/fga.js';
import { createTokenVerifier, requireToken } from '../lib/resource-server.js';
import { createProofVerifier } from '../lib/dpop.js';
import { decisionLogger, initDecisionLog } from '../lib/decisions.js';

export async function startPayments() {
  const cfg = paymentsConfig();
  await initDecisionLog(cfg.databaseUrl);
  const decide = decisionLogger('payments-api');
  const fga = await connectFga({ apiUrl: cfg.fgaApiUrl, storeName: cfg.fgaStoreName });
  const verify = createTokenVerifier(cfg.issuer);
  const proofVerifier = createProofVerifier();
  const payments = [];

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  app.get('/healthz', (_req, res) => res.json({ ok: true }));

  app.post(
    '/payments',
    requireToken({
      verify,
      audience: cfg.audience,
      dpop: true,
      clients: [cfg.expensesClientId],
      scope: 'payments.write',
      decide,
      proofVerifier,
    }),
    async (req, res) => {
      const { user, claims } = req.auth;
      const { expenseId, amount, payee } = req.body ?? {};
      const base = {
        route: 'POST /payments',
        method: 'POST',
        subject: user,
        client: claims.azp,
        action: 'pay',
        object: `expense:${expenseId}`,
        acr: claims.acr,
      };
      if (!user) {
        decide({ ...base, decision: 'deny', reason: 'token has no user: payments need a person behind them' });
        return res.status(403).json({ error: 'access_denied', error_description: 'a user must approve a payment' });
      }
      if (typeof expenseId !== 'string' || !Number.isFinite(amount) || amount <= 0 || typeof payee !== 'string') {
        return res.status(400).json({ error: 'invalid_request', error_description: 'expenseId, amount and payee are required' });
      }
      // Defence in depth: ask the policy engine again.
      if (!(await fga.check(user, 'can_approve', `expense:${expenseId}`))) {
        decide({ ...base, decision: 'deny', reason: 'OpenFGA: user cannot approve this expense' });
        return res.status(403).json({ error: 'access_denied', error_description: `${user} cannot approve ${expenseId}` });
      }
      // No step-up check here: Keycloak 26.6 does not carry the user's acr
      // through token exchange (an exchanged token says level 1 even after a
      // gold sign-in), so this token can't prove it. expenses-api enforces
      // step-up on the user's own token. See docs/design.md, "Known gaps".
      if (payments.some((p) => p.expenseId === expenseId)) {
        return res.status(409).json({ error: 'conflict', error_description: `${expenseId} is already paid` });
      }
      const payment = {
        id: `pay-${randomUUID().slice(0, 8)}`,
        expenseId,
        amount,
        payee,
        approvedBy: user,
        via: claims.azp,
        at: new Date().toISOString(),
      };
      payments.push(payment);
      decide({ ...base, decision: 'allow', reason: `scheduled ${payment.id}` });
      res.status(201).json(payment);
    },
  );

  app.get(
    '/payments',
    requireToken({
      verify,
      audience: cfg.audience,
      dpop: true,
      clients: [cfg.financeBatchClientId],
      scope: 'payments.read',
      decide,
      proofVerifier,
    }),
    (req, res) => {
      decide({
        route: 'GET /payments',
        method: 'GET',
        subject: req.auth.claims.preferred_username ?? req.auth.client,
        client: req.auth.client,
        action: 'list',
        object: 'payments',
        decision: 'allow',
      });
      res.json({ payments });
    },
  );

  return new Promise((resolve) => {
    const server = app.listen(cfg.port, cfg.host, () => {
      console.log(`payments-api on http://${cfg.host}:${cfg.port}`);
      resolve(server);
    });
  });
}
