import assert from 'node:assert/strict';
import { handle, planPage } from '../supabase/functions/job-clock/handler.ts';

const values = { SUPABASE_URL: 'https://mock.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'mock', NOTION_TOKEN: 'mock', NOTION_JOBS_DATABASE_ID: 'db' };
const d = (start) => ({ date: start ? { start } : null });
const page = (id, props) => ({ id, properties: { 'Order reference': { rich_text: [{ plain_text: 'EG-20261201-ABCDEF' }] }, ...props } });

// Materials only: clock starts at materials, due +3 calendar days same Pacific clock time
let p = planPage(page('p1', { 'Materials received': d('2026-12-01T10:15:00.000-08:00') }));
assert.deepEqual(p.change.set, { 'Delivery clock start': '2026-12-01T10:15:00-08:00', 'Due date': '2026-12-04T10:15:00-08:00' });
// NDA required but not completed: no clock; stale values cleared
p = planPage(page('p2', { 'Materials received': d('2026-12-01T10:00:00-08:00'), 'NDA required': { checkbox: true }, 'Delivery clock start': d('2026-12-01T10:00:00-08:00'), 'Due date': d('2026-12-04T10:00:00-08:00') }));
assert.deepEqual(p.change.set, { 'Delivery clock start': null, 'Due date': null });
// NDA later than materials: clock starts at NDA
p = planPage(page('p3', { 'Materials received': d('2026-12-01T10:00:00-08:00'), 'NDA required': { checkbox: true }, 'NDA completed': d('2026-12-02T09:30:00-08:00') }));
assert.equal(p.change.set['Delivery clock start'], '2026-12-02T09:30:00-08:00'); assert.equal(p.change.set['Due date'], '2026-12-05T09:30:00-08:00');
// Across DST end (Nov 1 2026): same wall clock time
p = planPage(page('p4', { 'Materials received': d('2026-10-30T09:00:00-07:00') }));
assert.equal(p.change.set['Due date'], '2026-11-02T09:00:00-08:00');
// Already correct (UTC form of the same instant): nothing to write
p = planPage(page('p5', { 'Materials received': d('2026-12-01T10:00:00-08:00'), 'Delivery clock start': d('2026-12-01T18:00:00.000+00:00'), 'Due date': d('2026-12-04T18:00:00Z') }));
assert.equal(p.change, null);
// Date without time is flagged, not guessed
p = planPage(page('p6', { 'Materials received': d('2026-12-01') }));
assert.equal(p.change, null); assert.equal(p.problems.length, 1); assert.match(p.problems[0].problem, /WITH a time/);
// Revision deadline +1 calendar day
p = planPage(page('p7', { 'Revision requested': d('2026-12-06T16:00:00-08:00') }));
assert.deepEqual(p.change.set, { 'Revision deadline': '2026-12-07T16:00:00-08:00' });
// Payment time never used: no materials => nothing
p = planPage(page('p8', { 'Start date': d('2026-12-01') }));
assert.equal(p.change, null);

// Handler: auth, dry run, live run patches only changed pages
function harness(tokenOk = true) {
  const patches = [], queries = [];
  const f = async (url, init = {}) => {
    url = String(url);
    if (url.endsWith('/rpc/verify_scan_token')) return new Response(JSON.stringify(tokenOk));
    if (url === 'https://api.notion.com/v1/databases/db/query') { queries.push(JSON.parse(init.body)); return new Response(JSON.stringify({ results: [page('a', { 'Materials received': d('2026-12-01T10:00:00-08:00') }), page('b', { 'Materials received': d('2026-12-01T10:00:00-08:00'), 'Delivery clock start': d('2026-12-01T10:00:00-08:00'), 'Due date': d('2026-12-04T10:00:00-08:00') })], has_more: false })); }
    if (url.startsWith('https://api.notion.com/v1/pages/') && init.method === 'PATCH') { patches.push({ url, body: JSON.parse(init.body) }); return new Response('{}'); }
    throw Error('Unexpected call ' + url);
  };
  return { f, patches, queries };
}
const req = (body, token = 'tok') => new Request('https://mock/functions/v1/job-clock', { method: 'POST', body: JSON.stringify(body), headers: token ? { 'x-eg-scan-token': token } : {} });
let h = harness(false);
assert.equal((await handle(req({}), k => values[k], h.f)).status, 401);
h = harness(); assert.equal((await handle(req({}, null), k => values[k], h.f)).status, 401);
h = harness();
let r = await (await handle(req({ dry_run: true }), k => values[k], h.f)).json();
assert.equal(r.dry_run, true); assert.equal(r.changes.length, 1); assert.equal(h.patches.length, 0, 'dry run writes nothing');
assert.equal(h.queries[0].filter.and[0].select.does_not_equal, 'Delivered');
h = harness();
r = await (await handle(req({}), k => values[k], h.f)).json();
assert.equal(r.ok, true); assert.equal(h.patches.length, 1); assert.ok(h.patches[0].url.endsWith('/a'));
assert.deepEqual(h.patches[0].body.properties, { 'Delivery clock start': { date: { start: '2026-12-01T10:00:00-08:00' } }, 'Due date': { date: { start: '2026-12-04T10:00:00-08:00' } } });
console.log('PASS: job-clock writes Delivery clock start (later of Materials received and NDA completed) and Due date (+3 calendar days, Pacific, DST safe), clears a clock when the NDA is still pending, writes Revision deadline (+1 day), flags dates without a time, never uses payment time, requires the scan token, and dry run writes nothing. Notion mocked.');
