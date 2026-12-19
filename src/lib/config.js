// Settings from the environment (.env locally, compose env in Docker).
// Each service reads only what it needs; missing required values stop it early.

function env(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing setting ${name}. Copy .env.example to .env and fill it in.`);
  }
  return value;
}

const trim = (url) => url.replace(/\/+$/, '');

export const common = () => ({
  issuer: trim(env('KEYCLOAK_ISSUER')),
  host: process.env.HOST ?? '127.0.0.1',
  fgaApiUrl: trim(env('FGA_API_URL', 'http://localhost:8081')),
  fgaStoreName: env('FGA_STORE_NAME', 'northwind-expenses'),
  databaseUrl: process.env.DATABASE_URL || undefined,
  demoDebug: (process.env.DEMO_DEBUG ?? 'off') === 'on',
  stepUp: {
    threshold: Number(env('STEP_UP_THRESHOLD', '1000')),
    acr: env('STEP_UP_ACR', 'gold'),
    maxAge: Number(env('STEP_UP_MAX_AGE', '300')),
  },
});

export const gatewayConfig = () => ({
  ...common(),
  port: Number(env('GATEWAY_PORT', '3004')),
  publicUrl: trim(env('GATEWAY_PUBLIC_URL', 'http://localhost:3004')),
  clientId: env('GATEWAY_CLIENT_ID', 'expenses-gateway'),
  clientSecret: env('GATEWAY_CLIENT_SECRET'),
  sessionSecret: env('SESSION_SECRET'),
  expensesUrl: trim(env('EXPENSES_URL', 'http://localhost:3005')),
  expensesAudience: env('EXPENSES_CLIENT_ID', 'expenses-api'),
});

export const expensesConfig = () => ({
  ...common(),
  port: Number(env('EXPENSES_PORT', '3005')),
  clientId: env('EXPENSES_CLIENT_ID', 'expenses-api'),
  clientSecret: env('EXPENSES_CLIENT_SECRET'),
  gatewayClientId: env('GATEWAY_CLIENT_ID', 'expenses-gateway'),
  paymentsUrl: trim(env('PAYMENTS_URL', 'http://localhost:3006')),
  paymentsAudience: env('PAYMENTS_AUDIENCE', 'payments-api'),
  hrCsv: env('HR_CSV', '../iam-lab/hr/employees.csv'),
});

export const paymentsConfig = () => ({
  ...common(),
  port: Number(env('PAYMENTS_PORT', '3006')),
  audience: env('PAYMENTS_AUDIENCE', 'payments-api'),
  expensesClientId: env('EXPENSES_CLIENT_ID', 'expenses-api'),
  financeBatchClientId: env('FINANCE_BATCH_CLIENT_ID', 'finance-batch'),
});
