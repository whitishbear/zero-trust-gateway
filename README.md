# Zero trust API gateway

Project 4 of my IAM portfolio, built on the [Northwind Lab](https://github.com/whitishbear/iam-lab).

**Northwind Expenses** is a gateway and two APIs where no call is trusted because of where it comes from. Every hop carries a token made for that hop only, the API that moves money accepts only sender-constrained (DPoP) tokens, who may approve what is decided by a policy engine, and approving more than 1,000 needs a fresh sign-in with a one-time code.

| Standard | Where it shows up |
|---|---|
| OAuth 2.0 Token Exchange ([RFC 8693](https://www.rfc-editor.org/rfc/rfc8693)) | expenses-api swaps the user's token for a payments token: same user, new audience, smaller scope |
| DPoP ([RFC 9449](https://www.rfc-editor.org/rfc/rfc9449)) | payments-api accepts only DPoP-bound tokens; a stolen token fails without its private key |
| Step-up authentication ([RFC 9470](https://www.rfc-editor.org/rfc/rfc9470)) | expenses-api answers `insufficient_user_authentication` with `acr_values="gold"` and `max_age="300"` |
| Client credentials ([RFC 6749 §4.4](https://www.rfc-editor.org/rfc/rfc6749#section-4.4)) | `finance-batch`, a machine with no user, reads payments with its own DPoP-bound token |
| Fine-grained authorization | [OpenFGA](https://openfga.dev) (relationships: manager, delegate, finance) with the same policy in [Cedar](https://www.cedarpolicy.com) for comparison |
| Backend for frontend | The browser holds only an HttpOnly cookie; tokens stay in the gateway |
| Decision logging | Every allow, deny and step-up from every service, in Postgres and a Grafana dashboard |

## How a request flows

```
 browser ──cookie──▶ gateway ──user token──▶ expenses-api ──exchanged token + DPoP proof──▶ payments-api
 (no tokens)        (OIDC client,           aud=expenses-api      aud=payments-api, azp=expenses-api,
                     BFF, CSRF check)       azp=expenses-gateway  scope=payments.write, cnf.jkt=<expenses key>
                                            acr=silver|gold
                          │                        │                              │
                          └──── Keycloak ◀─────────┴── token exchange ────────────┘
                                                   │
                                     OpenFGA ◀─────┴── "can alice.chen approve expense:e2?" (asked by both APIs)
```

1. Alice signs in. The gateway (a confidential OIDC client, code flow + PKCE) keeps her tokens and gives her browser a session cookie.
2. She clicks **Approve** on Bob's 2,400 expense. The gateway checks the session and a CSRF header, then forwards the call with her access token (audience `expenses-api`).
3. expenses-api checks the token (issuer, signature, audience, `azp`=gateway, scope) and asks OpenFGA whether Alice can approve. She can: she is Bob's manager.
4. 2,400 is over the limit and her token says `acr=silver`, so expenses-api answers `401` with an RFC 9470 challenge. The gateway sends her back to Keycloak with `acr_values=gold&max_age=300`. Keycloak asks for her one-time code (or to set up an authenticator app, the first time). The page retries the approval.
5. Now `acr=gold`. expenses-api exchanges her token at Keycloak for a payments token bound to its own DPoP key, and calls payments-api with a fresh proof.
6. payments-api checks the token, the proof (method, URL, token hash, single use) and the key binding, asks OpenFGA again, and schedules the payment.

Every step writes a decision. The [design notes](docs/design.md) explain each choice, including two Keycloak limits that shaped it.

## What's in the repo

```
src/
  gateway/       sign-in (auth.js) and the API proxy (server.js)
  expenses/      expenses API, in-memory store, payments client (token exchange + DPoP)
  payments/      payments API (DPoP only)
  lib/           one file per concern: dpop, resource-server (token checks), oauth-grants,
                 step-up, fga, decisions, hr, relationships, config
web/             the page (no framework, no tokens)
policy/
  openfga/       model.fga + model.fga.yaml (fga model test)
  cedar/         the same rules in Cedar + schema
  cases.json     one fixture, expected decisions for both engines
scripts/
  replay-stolen-token.js   attack demo: spend a stolen payments token
  finance-batch.js         machine client: client credentials + DPoP
  compare-policies.js      OpenFGA vs Cedar on every case
  write-env.ps1            .env from the lab's Terraform output
grafana/         provisioned datasource and decision dashboard
test/            node:test unit tests (DPoP, token checks, step-up, Cedar policy, HR feed)
compose.yaml     gateway, expenses, payments, OpenFGA, Postgres, Grafana
```

## Run it

Needs: Node 22.12+, Docker Desktop, the Northwind Lab with `terraform/keycloak` applied (it creates the clients, scopes and the `browser-step-up` sign-in flow), and an authenticator app on your phone for the gold sign-in.

```powershell
npm install
npm test                      # 29 unit tests
.\scripts\write-env.ps1       # .env from terraform output zero_trust_env
docker compose up -d --build  # the whole stack
```

Open http://localhost:3004 and sign in as a Northwind user. Grafana is at http://localhost:3010.

For development without Docker for the services, start only OpenFGA and the database (`docker compose up -d openfga decisions-db`) and run `npm run dev`, which starts all three services in one process.

| Command | What it does |
|---|---|
| `npm run replay -- <token>` | Tries to spend a stolen payments token four ways. All four are refused. |
| `npm run batch` | The finance batch job lists payments (`--replay` reuses a proof, `--no-dpop` asks for a plain token) |
| `npm run compare` | Runs `policy/cases.json` through OpenFGA and Cedar and prints both answers |
| `fga model test --tests policy/openfga/model.fga.yaml` | OpenFGA model unit tests ([OpenFGA CLI](https://github.com/openfga/cli)) |

The demo script for recording is in [docs/demo-walkthrough.md](docs/demo-walkthrough.md).

## Lab-only switches

- `DEMO_DEBUG=on` shows the token chain on the page and exposes the last payments token, so the replay demo has something to steal. Set it to `off` before the gateway goes on the internet.
- Expenses and OpenFGA live in memory and reset when the stack restarts. That keeps demos repeatable.
- Ports 3005 (expenses) and 3006 (payments) are published on localhost so the attack scripts can reach them. That is the point: being able to reach an API is not enough to use it.

## Known gaps

- Keycloak 26.6 doesn't keep the user's `acr` in an exchanged token, so payments-api can't check step-up itself and relies on expenses-api for it. See [design notes](docs/design.md#known-gaps).
- The browser's session cookie is not sender-constrained. DPoP sits on the service-to-service hop that moves money.
- Single instance: the DPoP replay cache and sessions are in memory.

## License

MIT
