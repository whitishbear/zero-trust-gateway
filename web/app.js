// The page never holds a token: it calls /api/* on the gateway with its
// session cookie, plus a custom header the gateway needs as CSRF protection.
const $ = (sel) => document.querySelector(sel);
const money = (n) => n.toLocaleString('en-CA', { style: 'currency', currency: 'CAD' });

async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'x-requested-with': 'fetch', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.error === 'step_up_required') return stepUp(data);
  if (res.status === 401 && data.error === 'login_required') {
    location.href = `/login?return=${encodeURIComponent(location.pathname)}`;
    return new Promise(() => {});
  }
  if (!res.ok) throw new Error(data.error_description ?? data.error ?? `HTTP ${res.status}`);
  return data;
}

// RFC 9470: the API said "not strong enough". Remember what we were doing,
// sign in again at the level it asked for, then retry.
function stepUp(challenge) {
  const pending = JSON.parse(sessionStorage.getItem('pending') ?? 'null');
  if (pending?.retried) {
    sessionStorage.removeItem('pending');
    throw new Error(`Still not strong enough: ${challenge.error_description}`);
  }
  notice(`Approving this needs a one-time code (${challenge.acr_values}, within ${challenge.max_age / 60} min). Sending you to sign in again…`, 'warn');
  setTimeout(() => (location.href = `${challenge.login}&return=/`), 1500);
  return new Promise(() => {});
}

function notice(text, kind = 'ok') {
  const el = $('#notice');
  el.textContent = text;
  el.className = `notice ${kind}`;
  el.hidden = false;
}

function cell(text, cls) {
  const td = document.createElement('td');
  td.textContent = text;
  if (cls) td.className = cls;
  return td;
}

async function loadExpenses() {
  const { expenses } = await api('/expenses');
  const tbody = $('#expenses');
  tbody.replaceChildren();
  for (const e of expenses) {
    const tr = document.createElement('tr');
    tr.append(cell(e.id), cell(e.submitter), cell(e.description), cell(money(e.amount), 'num'));
    const status = cell(e.status, `status ${e.status}`);
    if (e.approvedBy) status.title = `by ${e.approvedBy}${e.payment ? `, ${e.payment}` : ''}`;
    tr.append(status);
    const actions = document.createElement('td');
    if (e.canApprove) {
      const approve = document.createElement('button');
      approve.textContent = e.needsStepUp ? 'Approve 🔒' : 'Approve';
      approve.title = e.needsStepUp ? 'Needs a one-time code' : '';
      approve.onclick = () => decide(e.id, 'approve');
      const reject = document.createElement('button');
      reject.textContent = 'Reject';
      reject.className = 'secondary';
      reject.onclick = () => decide(e.id, 'reject');
      actions.append(approve, reject);
    }
    tr.append(actions);
    tbody.append(tr);
  }
  if (expenses.length === 0) {
    const tr = document.createElement('tr');
    const td = cell('Nothing yet. Submit one below.', 'muted');
    td.colSpan = 6;
    tr.append(td);
    tbody.append(tr);
  }
}

async function decide(id, action, retried = false) {
  sessionStorage.setItem('pending', JSON.stringify({ id, action, retried }));
  try {
    const result = await api(`/expenses/${id}/${action}`, { method: 'POST' });
    notice(action === 'approve' ? `Approved ${id}. Payment ${result.payment.id} scheduled by ${result.payment.via} for ${result.payment.approvedBy}.` : `Rejected ${id}.`);
  } catch (err) {
    notice(err.message, 'error');
  }
  sessionStorage.removeItem('pending');
  await loadExpenses();
}

async function loadDelegation() {
  const { delegates } = await api('/delegation');
  $('#delegates').textContent = delegates.length ? `Your approvals go to: ${delegates.join(', ')}` : 'You have not delegated your approvals.';
}

function showClaims(title, claims) {
  const box = document.createElement('div');
  box.className = 'token';
  const h = document.createElement('h3');
  h.textContent = title;
  const pre = document.createElement('pre');
  if (!claims) {
    pre.textContent = 'none yet (approve something first)';
  } else {
    const pick = ['iss', 'sub', 'preferred_username', 'azp', 'aud', 'scope', 'acr', 'auth_time', 'cnf', 'exp'];
    pre.textContent = JSON.stringify(Object.fromEntries(pick.filter((k) => k in claims).map((k) => [k, claims[k]])), null, 2);
  }
  box.append(h, pre);
  return box;
}

async function loadChain() {
  const chain = await api('/debug/chain');
  $('#chain').replaceChildren(
    showClaims('1. Your token: gateway → expenses-api (never sent to the browser)', chain.userToken),
    showClaims('2. Exchanged: expenses-api → payments-api (DPoP-bound)', chain.paymentsToken),
  );
  $('#stolen-wrap').hidden = !chain.paymentsTokenRaw;
  $('#stolen').value = chain.paymentsTokenRaw ?? '';
}

async function main() {
  const { user, demoDebug } = await api('/session');
  if (!user) {
    $('#signed-out').hidden = false;
    $('#who').replaceChildren();
    return;
  }
  $('#signed-in').hidden = false;
  const me = await api('/me');
  const who = $('#who');
  const name = document.createElement('span');
  name.textContent = `${me.name ?? me.user} (${me.user})`;
  const badge = document.createElement('span');
  badge.className = `badge ${me.acr}`;
  badge.textContent = me.acr ?? '?';
  badge.title = me.acr === me.stepUp.acr ? 'Signed in with a one-time code' : 'Signed in with a password';
  const out = document.createElement('a');
  out.href = '/logout';
  out.textContent = 'Sign out';
  who.replaceChildren(name, badge, out);
  $('#chain-card').hidden = !demoDebug;

  await Promise.all([loadExpenses(), loadDelegation()]);

  // Back from a step-up sign-in: retry the action once.
  const pending = JSON.parse(sessionStorage.getItem('pending') ?? 'null');
  if (pending && !pending.retried) {
    await decide(pending.id, pending.action, true);
  }
}

$('#new-expense').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const form = new FormData(ev.target);
  try {
    const e = await api('/expenses', { method: 'POST', body: { description: form.get('description'), amount: Number(form.get('amount')) } });
    notice(`Submitted ${e.id}.`);
    ev.target.reset();
    await loadExpenses();
  } catch (err) {
    notice(err.message, 'error');
  }
});

$('#delegation').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    await api('/delegation', { method: 'PUT', body: { delegate: new FormData(ev.target).get('delegate') } });
    await loadDelegation();
  } catch (err) {
    notice(err.message, 'error');
  }
});

$('#undelegate').addEventListener('click', async () => {
  await api('/delegation', { method: 'DELETE' });
  await loadDelegation();
});

$('#load-chain').addEventListener('click', () => loadChain().catch((err) => notice(err.message, 'error')));

main().catch((err) => notice(err.message, 'error'));
