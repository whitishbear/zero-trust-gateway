// Decision log: every allow, deny and step-up, from every service, in one shape.
// Always printed as a JSON line; also stored in Postgres when DATABASE_URL is
// set (that is what the Grafana dashboard reads).
import pg from 'pg';

let pool;
let warned = false;

export async function initDecisionLog(databaseUrl) {
  if (!databaseUrl) return;
  pool = new pg.Pool({ connectionString: databaseUrl, max: 3 });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS decisions (
      id       bigserial PRIMARY KEY,
      at       timestamptz NOT NULL DEFAULT now(),
      service  text NOT NULL,
      route    text NOT NULL,
      method   text,
      subject  text,
      client   text,
      action   text,
      object   text,
      decision text NOT NULL CHECK (decision IN ('allow', 'deny', 'step_up')),
      reason   text,
      acr      text
    )`);
}

export function decisionLogger(service) {
  return function decide(entry) {
    const row = { at: new Date().toISOString(), service, ...entry };
    console.log(JSON.stringify({ decision: row }));
    if (!pool) return;
    pool
      .query(
        `INSERT INTO decisions (service, route, method, subject, client, action, object, decision, reason, acr)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [service, row.route, row.method, row.subject, row.client, row.action, row.object, row.decision, row.reason, row.acr],
      )
      .catch((err) => {
        if (!warned) console.error(`decision log: ${err.message}`);
        warned = true;
      });
  };
}
