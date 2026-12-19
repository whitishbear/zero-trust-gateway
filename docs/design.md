# Design notes

Why the gateway is built the way it is. Everything here was checked against Keycloak 26.6.3 in the lab; "observed" marks what testing showed rather than what the docs say.

## The rule

No service trusts a call because of where it comes from. Each service checks, on every request:

| Check | gateway | expenses-api | payments-api |
|---|---|---|---|
| Who is the user | session (OIDC sign-in) | token `preferred_username` | token `preferred_username` |
| Which client is calling | (it is the client) | `azp` must be `expenses-gateway` | `azp` must be `expenses-api` (POST) or `finance-batch` (GET) |
| Token made for me | | `aud` contains `expenses-api` | `aud` contains `payments-api` |
| Allowed to do this | | `scope` has `expenses` | `scope` has `payments.write` or `payments.read` |
| Token held by its owner | CSRF header on every call | | DPoP proof signed by the key in `cnf.jkt` |
| May this user do this to this thing | | OpenFGA | OpenFGA, asked again |
| Strong enough sign-in | | `acr=gold` and `auth_time` within 300 s above 1,000 | (see known gaps) |

Every refusal answers with an RFC 6750 / RFC 9449 `WWW-Authenticate` header and writes a decision.

## Two Keycloak limits that shaped the design

The plan was DPoP in the browser and token exchange at every hop. Keycloak 26.6 allows only part of that.

**1. A DPoP-bound token can't be exchanged.** The [token exchange guide](https://www.keycloak.org/26.6/securing-apps/token-exchange) says sender-constrained subject tokens are rejected with `invalid_request`. A browser holding a DPoP-bound token could call the gateway, but nothing behind the gateway could ever swap that token for a downstream one. Delegation would stop at the edge.

So the browser holds no token at all. The gateway is a backend for frontend (BFF): a confidential client that keeps the tokens server side and gives the browser an HttpOnly, SameSite cookie. That is the pattern the IETF's browser-based apps guidance ranks safest anyway, because an XSS bug can't read a token that isn't in the page. DPoP moves to the hop where a stolen token would hurt most: expenses-api to payments-api, the call that moves money. Keycloak can bind the *output* of an exchange to a DPoP key, so expenses-api gets a DPoP-bound payments token.

**2. An exchanged token doesn't keep the user's sign-in level (observed).** In the first version the gateway exchanged the user's token for an expenses token. After a gold sign-in the user's token said `acr=gold`, but the exchanged token said `acr=silver`, and a second exchange said `acr=1`. `auth_time` is kept. So the gateway now forwards the user's own access token (requested with the `expenses` scope, so its audience is `expenses-api`), and expenses-api checks step-up on it. Exchange happens once, where it matters: expenses-api to payments-api.

## Token exchange: what changes between the two tokens

| Claim | User token (gateway → expenses-api) | Exchanged (expenses-api → payments-api) |
|---|---|---|
| `sub`, `preferred_username` | alice.chen | alice.chen (same user) |
| `azp` | expenses-gateway | expenses-api (who is calling now) |
| `aud` | expenses-api, account | payments-api only (`audience=payments-api` filters) |
| `scope` | openid expenses email profile | payments.write email profile |
| `acr` | silver or gold | `1` (see above) |
| `cnf.jkt` | none | thumbprint of expenses-api's key |
| lifetime | 5 min | 5 min |

The exchange request (`src/lib/oauth-grants.js`): `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`, `subject_token=<user token>`, `scope=payments.write`, `audience=payments-api`, a `DPoP` header, client authentication with expenses-api's secret. Keycloak requires the requester (`expenses-api`) to be in the subject token's audience, which is what the `expenses` scope provides.

Keycloak's standard token exchange doesn't add an `act` claim yet (delegation is listed as "not supported yet"). payments-api sees the chain through `azp`: the user is `sub`, the calling service is `azp`.

## DPoP checks (src/lib/dpop.js, src/lib/resource-server.js)

Following RFC 9449 section 4.3, a resource server accepts a request only if:

1. The scheme is `DPoP` (a DPoP-bound token sent as `Bearer` is refused, section 7.1).
2. The proof is a JWT with `typ=dpop+jwt`, an asymmetric `alg`, and a public `jwk` in the header; its signature verifies with that key.
3. `htm` and `htu` match this request's method and URL (query and fragment ignored).
4. `iat` is within 60 seconds.
5. `jti` hasn't been seen before (replay cache, in memory).
6. `ath` is the SHA-256 of the access token.
7. The thumbprint of the proof's key equals the token's `cnf.jkt`.

The keys are ES256, generated at start-up and never written anywhere. Keycloak can ask for a server nonce (`use_dpop_nonce`); the client retries once with it.

## Step-up (RFC 9470)

Keycloak side (`iam-lab/terraform/keycloak/zero-trust.tf`): a `browser-step-up` flow bound to the gateway client only, so other clients keep the realm's normal sign-in. Level 1 is username and password (valid 10 hours). Level 2 adds an OTP form and is valid 5 minutes (`loa-max-age=300`). The client maps `silver` to level 1 and `gold` to level 2 (`acr.loa.map`). A user without an authenticator app is asked to set one up the first time gold is requested.

API side (`src/lib/step-up.js`): above `STEP_UP_THRESHOLD`, the token must say `acr=gold` and `auth_time` must be within `STEP_UP_MAX_AGE`. Otherwise:

```
HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer error="insufficient_user_authentication",
  error_description="sign-in level is silver, gold needed", acr_values="gold", max_age="300"
```

The gateway turns this into `{ "error": "step_up_required", "login": "/login?acr=gold&max_age=300" }`, the page sends the user there, the gateway asks Keycloak with `acr_values=gold&max_age=300`, checks that the ID token came back with `acr=gold`, and the page retries once.

## Authorization: OpenFGA, and the same policy in Cedar

The question is never "is this user a manager?" but "is this user the manager of the person who submitted *this* expense?". That is a relationship, so the main engine is OpenFGA (`policy/openfga/model.fga`):

- `user#manager` and `group:finance#member` come from the HR feed (`iam-lab/hr/employees.csv`), resynced at every start, so movers and leavers are picked up.
- `user#delegate` is written at run time: out-of-office delegation is one tuple, not a role change.
- `expense#can_approve = (approver from submitter or member from finance) but not submitter`.

`policy/cedar/` holds the same rules in Cedar, and `npm run compare` runs every case in `policy/cases.json` through both.

| | OpenFGA | Cedar |
|---|---|---|
| Where the facts live | In the engine (tuples) | In the request (entities and attributes you pass) |
| "Not your own expense" | `but not submitter` | a `forbid` policy, which always beats `permit` |
| Delegation | one tuple, effective at once | the caller must load the manager's delegates into the request |
| "What can Alice approve?" | `ListObjects` built in | not built in: evaluate per resource or use partial evaluation |
| Attribute rules (amount limits) | conditions (CEL), or outside the engine | native (`resource.amount > 1000`) |
| Tests | `fga model test` (YAML) | any test runner, the engine is a library |

The step-up threshold stays in code on purpose: it isn't about who you are to the expense but how you signed in, which comes from the token.

## Decisions

One row per decision, same shape from all three services (`src/lib/decisions.js`): time, service, route, method, subject, client, action, object, decision (`allow`, `deny`, `step_up`), reason, acr. Printed as JSON lines and stored in Postgres, which Grafana reads. Expense ids are folded into `:id` so the dashboard groups by route.

## Secrets

Each container gets only its own client secret (no shared `env_file`). The gateway holds the gateway secret and the session key; expenses-api holds its secret; payments-api holds none (it only validates tokens). The DPoP private keys never leave process memory.

## Known gaps

- **Step-up isn't re-checked by payments-api.** The exchanged token can't prove the sign-in level (limit 2 above), so payments-api relies on expenses-api for it. It still re-checks who may approve with OpenFGA. Ways to close it: a Keycloak protocol mapper that copies `acr` from the subject token, Rich Authorization Requests (RFC 9396) carrying the approved amount, or transaction tokens (IETF draft) minted at the gateway.
- **No `act` claim.** Not in Keycloak's standard token exchange yet.
- **The browser session isn't sender-constrained.** The cookie is HttpOnly, SameSite=Lax, Secure behind HTTPS, and every API call needs a custom header, but a stolen cookie works until the session ends.
- **Single instance.** Sessions, the DPoP replay cache, expenses and OpenFGA are in memory.
- **The plan's Auth0 client-credentials comparison isn't built.** The machine client uses Keycloak, so the project stays on one IdP and $0.
