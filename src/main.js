// Starts one service, or all three in one process for local development.
//   node src/main.js gateway|expenses|payments|all   (or SERVICE=...)
import { startGateway } from './gateway/server.js';
import { startExpenses } from './expenses/server.js';
import { startPayments } from './payments/server.js';

const which = process.argv[2] ?? process.env.SERVICE ?? 'all';
const services = { expenses: startExpenses, payments: startPayments, gateway: startGateway };

if (which === 'all') {
  // expenses first: it creates the OpenFGA store the others look up.
  for (const start of [startExpenses, startPayments, startGateway]) await start();
} else if (services[which]) {
  await services[which]();
} else {
  console.error(`Unknown service "${which}". Use gateway, expenses, payments or all.`);
  process.exit(2);
}
