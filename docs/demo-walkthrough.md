# Demo walkthrough

Eight short demos, one idea each, for recording. Expected output below comes from test runs on Keycloak 26.6.3; ids, times and keys will differ.

Before each demo, start a transcript for the blog notes:

```powershell
Start-Transcript -Path C:\Users\Admin\blog-notes\p4-demoN-<name>.txt -Append
# ... demo ...
Stop-Transcript
```

## Setup (once)

```powershell
cd C:\Users\Admin\zero-trust-gateway
docker compose up -d --build
docker compose logs expenses | Select-String OpenFGA   # "OpenFGA store ..., model ...: 56 tuples"
```

Open http://localhost:3004 in two browser profiles (or one normal and one private window), so two people can be signed in at once.

People used below (from the HR feed): **alice.chen** (manages bob.martin and kevin.brooks), **bob.martin**, **kevin.brooks**, **carol.nguyen** and **thomas.wood** (finance approvers). Use people whose passwords you know; anyone else can get a set-password email with `npm run welcome -- <username>` in jml-scim.

Seeded expenses (they reset when the stack restarts):

| id | submitter | amount | who can approve |
|---|---|---|---|
| e1 | bob.martin | 450 | alice (manager), carol, thomas |
| e2 | bob.martin | 2,400 | same, with a one-time code |
| e3 | liam.foster | 180 | kevin (manager), carol, thomas. Not alice: skip-level |
| e4 | alice.chen | 900 | carol, thomas. Alice has no manager |
| e5 | carol.nguyen | 3,200 | thomas only. Carol is finance but it is her own |

## 1. Being on the network is not enough

```powershell
curl.exe -s -i http://localhost:3005/expenses
curl.exe -s -i -X POST http://localhost:3006/payments
```

Expected:

```
HTTP/1.1 401 Unauthorized
www-authenticate: Bearer error="invalid_token", error_description="no access token"

HTTP/1.1 401 Unauthorized
www-authenticate: DPoP algs="ES256 RS256 PS256 EdDSA", error="invalid_token", error_description="no access token"
```

Point to make: both APIs are reachable from this machine, and both refuse. payments-api even says which kind of token it wants.

## 2. Who may approve: relationships, not roles

1. Sign in as **bob.martin**. He sees only e1 and e2, with no Approve buttons.
2. In the browser console (F12), try anyway:
   ```js
   await (await fetch('/api/expenses/e1/approve', {method: 'POST', headers: {'x-requested-with': 'fetch'}})).json()
   ```
   Expected: `{error: 'access_denied', error_description: 'bob.martin cannot approve e1'}`
3. Sign in as **alice.chen** in the other window. She sees e1, e2 (Bob's) and e4 (her own, no buttons). Approve **e1**. Expected banner: `Approved e1. Payment pay-xxxxxxxx scheduled by expenses-api for alice.chen.`
4. Sign in as **carol.nguyen**: she can approve e4 (finance) but e5 has no buttons (her own). In the console, forcing e5 gives `carol.nguyen cannot approve e5`.

## 3. Out of office: delegation is one relationship

1. As **alice.chen**, in **Out of office**, delegate to `kevin.brooks`. Expected: `Your approvals go to: kevin.brooks`.
2. As **kevin.brooks**: Bob's expenses now show up with Approve buttons, next to e3 (his own report's).
3. As alice, **Take back**. Reload kevin's page: Bob's expenses are gone.

Point to make: nobody's role changed. One tuple was written to OpenFGA and deleted again.

## 4. Step-up: a one-time code above 1,000

1. As **alice.chen** (badge says SILVER), approve **e2** (2,400, marked 🔒).
2. Expected: the banner says the approval needs a one-time code, and Keycloak opens.
   - First time: **Mobile Authenticator Setup**. Scan the QR code with your authenticator app, type the code, Submit.
   - Later times: just the one-time code.
3. Back on the page: badge **GOLD**, banner `Approved e2. Payment ... scheduled`.
4. Wait 5 minutes, submit a new expense as bob over 1,000, approve it as alice: the code is asked again (gold lasts 5 minutes).

Show the challenge itself in the expenses log:

```powershell
docker compose logs expenses | Select-String step_up
```

Expected: `"decision":"step_up","reason":"sign-in level is silver, gold needed"`.

## 5. Token exchange: one user, two tokens

As alice after approving something, open **Token chain** > **Show tokens**. Compare:

| | 1. user token | 2. exchanged |
|---|---|---|
| preferred_username | alice.chen | alice.chen |
| azp | expenses-gateway | expenses-api |
| aud | expenses-api, account | payments-api |
| scope | openid expenses email profile | payments.write email profile |
| acr | gold | 1 |
| cnf | none | `{ "jkt": "..." }` |

Points to make: same person, but the caller (`azp`), the audience and the scope changed, and the second token is bound to a key. And the honest one: `acr` did not survive the exchange in Keycloak 26.6, which is why step-up is checked on the user's own token (see docs/design.md).

## 6. A stolen token is useless

Copy the long token under the Token chain panel (the payments token), then within 5 minutes:

```powershell
npm run replay -- <paste token>
```

Expected:

```
Stolen token: user alice.chen, aud payments-api, azp expenses-api, bound to key KfE-FhpFzpnW...
It is still valid for 287s.

BLOCKED  1. Use it as a plain bearer token
         401 invalid_token: Bearer tokens are not accepted here, use DPoP

BLOCKED  2. Say "DPoP" but send no proof
         401 invalid_dpop_proof: DPoP proof missing

BLOCKED  3. Sign a proof with the attacker's own key (Ws3Ead7qWlqa…)
         401 invalid_token: DPoP proof was signed by a different key than the token is bound to

BLOCKED  4. Take it to another API (expenses-api)
         401 invalid_token: token rejected: unexpected "aud" claim value
```

Point to make: a bearer token is cash; a DPoP-bound token is a cheque made out to one key.

## 7. A machine with no user

```powershell
npm run batch
npm run batch -- --replay
npm run batch -- --no-dpop
```

Expected:

```
Token: type DPoP, azp finance-batch, aud payments-api, scope "payments.read", cnf.jkt xHQ4APgR...
GET /payments -> 200
[ { id: 'pay-...', expenseId: 'e1', amount: 450, payee: 'bob.martin', approvedBy: 'alice.chen', via: 'expenses-api', ... } ]

Same proof again -> 401 invalid_dpop_proof: DPoP proof was already used (replay)

Keycloak refused the token request: invalid_request: DPoP proof is missing
```

Points to make: client credentials, its own audience and scope, and Keycloak itself refuses to issue this client a token without a proof (`require_dpop_bound_tokens`).

## 8. Same policy, two engines

```powershell
npm run compare
fga model test --tests policy/openfga/model.fga.yaml
```

Expected: a table of 14 cases with `openfga` and `cedar` columns, ending `All 14 cases agree in both engines.`, and `Tests 5/5 passing, Checks 15/15 passing, ListObjects 1/1 passing`. (`npm run compare` needs `FGA_API_URL=http://localhost:8081` in .env, which write-env.ps1 sets. The `fga` CLI is a separate download from github.com/openfga/cli.)

Open `policy/openfga/model.fga` and `policy/cedar/policies.cedar` side by side for the video.

## 9. Every decision, on one dashboard

Open http://localhost:3010 (the decisions dashboard is the home page). After the demos above you should see allows, denies and step-ups per minute, a per-route table, and the latest denies with their reasons (for example `OpenFGA: not the manager, a delegate or finance (or own expense)` and `missing X-Requested-With header`).

## Reset

```powershell
docker compose restart openfga                      # fresh OpenFGA (in memory)...
docker compose restart expenses payments            # ...then the APIs, in this order: expenses rebuilds the store
docker compose down -v                              # everything, including the decision log
```
