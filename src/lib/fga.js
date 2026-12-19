// OpenFGA: every "can this user do this to that expense?" goes here.
// The expenses API bootstraps the store (model + HR tuples); everyone else
// only finds it by name.
import { readFileSync } from 'node:fs';
import { OpenFgaClient, ClientWriteRequestOnDuplicateWrites } from '@openfga/sdk';
import { transformer } from '@openfga/syntax-transformer';

const MODEL_FILE = new URL('../../policy/openfga/model.fga', import.meta.url);

export function loadModel() {
  return transformer.transformDSLToJSONObject(readFileSync(MODEL_FILE, 'utf8'));
}

async function findStore(client, name) {
  let token;
  do {
    const page = await client.listStores({ continuationToken: token });
    const store = page.stores.find((s) => s.name === name);
    if (store) return store;
    token = page.continuation_token;
  } while (token);
  return undefined;
}

// OpenFGA fills in defaults and reorders relations when it stores a model,
// so compare the two as DSL, with the lines of each type sorted.
const asDsl = (model) =>
  transformer
    .transformJSONToDSL({
      schema_version: model.schema_version,
      type_definitions: model.type_definitions,
      conditions: model.conditions ?? {},
    })
    .split(/\n\s*\n/)
    .map((block) => block.split('\n').map((l) => l.trimEnd()).sort().join('\n'))
    .join('\n\n');
const sameModel = (a, b) => asDsl(a) === asDsl(b);

/**
 * Connect to the OpenFGA store by name.
 * bootstrap: create the store and write the model if missing or changed.
 * Without bootstrap, waits for another service to create the store.
 */
export async function connectFga({ apiUrl, storeName, bootstrap = false, log = console }) {
  const admin = new OpenFgaClient({ apiUrl });
  let store = await findStore(admin, storeName);
  for (let i = 0; !store && !bootstrap && i < 30; i++) {
    log.info?.(`OpenFGA store "${storeName}" not found yet, waiting for expenses-api to create it`);
    await new Promise((r) => setTimeout(r, 2000));
    store = await findStore(admin, storeName);
  }
  if (!store && bootstrap) store = await admin.createStore({ name: storeName });
  if (!store) throw new Error(`OpenFGA store ${storeName} not found`);

  const client = new OpenFgaClient({ apiUrl, storeId: store.id });
  const model = loadModel();
  let modelId;
  try {
    const latest = (await client.readLatestAuthorizationModel()).authorization_model;
    if (latest && sameModel(latest, model)) modelId = latest.id;
  } catch {
    // no model yet
  }
  if (!modelId) {
    if (!bootstrap) {
      // Payments only uses the latest model; it never writes one.
      modelId = (await client.readLatestAuthorizationModel()).authorization_model.id;
    } else {
      modelId = (await client.writeAuthorizationModel(model)).authorization_model_id;
    }
  }
  const fga = new OpenFgaClient({ apiUrl, storeId: store.id, authorizationModelId: modelId });

  return {
    storeId: store.id,
    modelId,
    async check(user, relation, object) {
      const { allowed } = await fga.check({ user: `user:${user}`, relation, object });
      return allowed === true;
    },
    async listObjects(user, relation, type) {
      const { objects } = await fga.listObjects({ user: `user:${user}`, relation, type });
      return objects.map((o) => o.slice(type.length + 1));
    },
    async write(tuples) {
      if (tuples.length === 0) return;
      await fga.writeTuples(tuples, {
        conflict: { onDuplicateWrites: ClientWriteRequestOnDuplicateWrites.Ignore },
        transaction: { disable: true, maxPerChunk: 100 },
      });
    },
    async remove(tuples) {
      if (tuples.length > 0) await fga.deleteTuples(tuples);
    },
    async read(filter) {
      const out = [];
      let token;
      do {
        const page = await fga.read(filter, { continuationToken: token });
        out.push(...page.tuples.map((t) => t.key));
        token = page.continuation_token;
      } while (token);
      return out;
    },
  };
}
