import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

// stripe-order-webhook: verifies the event with Stripe, records every paid order once (retired offers too, for
// reconciliation), and never sends the duplicate "Payment received" email unless SEND_PROJECT_BRIEF_EMAIL is "true".
function load(path, env) {
  let serve; const orders = []; const emails = [];
  const fetch = async (url, init = {}) => {
    url = String(url);
    if (url.startsWith('https://api.stripe.com/v1/events/')) {
      const offer = url.split('/').pop().replace('evt_', '');
      const amount = { episode_to_shorts: 19900, starter: 30000, sprint: 150000 }[offer];
      return new Response(JSON.stringify({ id: 'evt_' + offer, type: 'checkout.session.completed', created: 1764612000, data: { object: { id: 'cs_live_' + offer, object: 'checkout.session', payment_status: 'paid', livemode: true, metadata: { offer }, amount_total: amount, currency: 'usd', customer_details: { email: 'Agency@Example.com' } } } }));
    }
    if (url.includes('/rest/v1/orders?stripe_session_id=eq.')) { const id = decodeURIComponent(url.split('eq.')[1].split('&')[0]); return new Response(JSON.stringify(orders.filter(o => o.stripe_session_id === id))); }
    if (url.endsWith('/rest/v1/orders') && init.method === 'POST') { const rec = { id: 'o' + orders.length, ...JSON.parse(init.body) }; if (orders.some(o => o.stripe_session_id === rec.stripe_session_id)) return new Response('', { status: 409 }); orders.push(rec); return new Response(JSON.stringify([rec])); }
    if (url.includes('/rest/v1/orders?id=eq.')) { const id = url.split('eq.')[1]; Object.assign(orders.find(o => o.id === id), JSON.parse(init.body)); return new Response(''); }
    if (url === 'https://api.resend.com/emails') { emails.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 'e' })); }
    throw Error('Unexpected fetch ' + url);
  };
  const src = readFileSync(path, 'utf8').replace(/^import .*;\n/gm, '');
  vm.runInNewContext(stripTypeScriptTypes(src, { mode: 'transform' }), { Deno: { env: { get: (k) => env[k] }, serve(fn) { serve = fn; } }, fetch, Request, Response, URL, console, encodeURIComponent, decodeURIComponent, JSON, Date, Math, String, Number, Array, Error });
  const post = (offer) => serve(new Request('https://mock/functions/v1/stripe-order-webhook', { method: 'POST', body: JSON.stringify({ id: 'evt_' + offer }) }));
  return { post, orders, emails };
}
const base = { STRIPE_SECRET_KEY: 'mock', SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'mock', RESEND_API_KEY: 'mock', INTAKE_FROM_EMAIL: 'EG Studio <ops@egstudio.tech>' };
for (const flag of [undefined, 'false']) {
  const w = load('./supabase/functions/stripe-order-webhook/index.ts', { ...base, SEND_PROJECT_BRIEF_EMAIL: flag });
  for (const offer of ['episode_to_shorts', 'starter', 'sprint']) assert.equal((await w.post(offer)).status, 200);
  assert.equal((await w.post('episode_to_shorts')).status, 200, 'retry is accepted');
  assert.equal(w.orders.length, 3, 'one order per session, retired offers still recorded');
  assert.equal(w.emails.length, 0, 'duplicate email is off unless explicitly enabled (flag=' + flag + ')');
}
{
  const w = load('./supabase/functions/stripe-order-webhook/index.ts', { ...base, SEND_PROJECT_BRIEF_EMAIL: 'true' });
  for (const offer of ['episode_to_shorts', 'starter', 'sprint']) await w.post(offer);
  assert.equal(w.emails.length, 1, 'old path still works when enabled, Agency Clip Pack only');
  assert.match(w.emails[0].html, /Agency Clip Pack/); assert.doesNotMatch(w.emails[0].subject, /-|\u2013|\u2014/);
}
const scan = readFileSync('./supabase/functions/stripe-order-scan/index.ts', 'utf8');
assert.ok(scan.includes('label: "Agency Clip Pack"') && scan.includes('private project link arrives in a separate email'));
assert.ok(!scan.includes('Send the project brief and source links here'), 'scan uses Agency Clip Pack wording');
assert.ok(scan.includes('!== "true"') && scan.includes('if (offer.legacy) return false;'));
console.log('PASS: stripe-order-webhook verifies via Stripe and records each paid session once (retired Starter/Sprint still recorded for reconciliation); the duplicate Payment received email stays off unless SEND_PROJECT_BRIEF_EMAIL is "true" and never fires for retired offers; stripe-order-scan uses Agency Clip Pack wording. All services mocked.');
