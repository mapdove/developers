import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MapDove, MapDoveError, PlanLimitError, RateLimitError, AuthenticationError, NotFoundError, csvRows, parseCsvLine, ndjsonFeatures, linkToken } from './index.ts';
import { backoffMs } from './http.ts';
import { parseRetryAfter } from './errors.ts';

type Call = { url: URL; init: RequestInit };
function fake(responses: (() => Response)[]) {
  const calls: Call[] = [];
  const f = (async (url: URL, init: RequestInit) => {
    calls.push({ url: new URL(String(url)), init });
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    return next();
  }) as unknown as typeof fetch;
  return { f, calls };
}
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => () =>
  new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
function client(f: typeof fetch, maxRetries = 3) {
  const md = new MapDove({ apiKey: 'ms_live_test', baseUrl: 'http://api.test/', fetch: f, maxRetries });
  const waits: number[] = [];
  md.http.sleep = async (ms) => { waits.push(ms); };
  return { md, waits };
}

test('sends the key as a Bearer token and builds query strings', async () => {
  const { f, calls } = fake([json({ total: 0, items: [] })]);
  const { md } = client(f);
  await md.places.search({ city: 'austin', bbox: [-98, 30, -97, 31], neighborhoods: [1, 2], q: undefined });
  const c = calls[0]!;
  assert.equal(c.url.pathname, '/api/v1/places');
  assert.equal(c.url.searchParams.get('city'), 'austin');
  assert.equal(c.url.searchParams.get('bbox'), '-98,30,-97,31');
  assert.equal(c.url.searchParams.get('neighborhoods'), '1,2');
  assert.equal(c.url.searchParams.has('q'), false);
  assert.equal(new Headers(c.init.headers).get('authorization'), 'Bearer ms_live_test');
});

test('path segments are encoded', async () => {
  const { f, calls } = fake([json({})]);
  const { md } = client(f);
  await md.market.overview('a/b', { from: '2026-01-01' });
  assert.equal(calls[0]!.url.pathname, '/api/v1/market/a%2Fb/overview');
});

test('retries an idempotent GET on 503 and returns the next success', async () => {
  const { f, calls } = fake([json({ error: { code: 'unavailable', message: 'x' } }, 503), json([{ slug: 'austin' }])]);
  const { md, waits } = client(f);
  const cities = await md.cities.list();
  assert.equal(calls.length, 2);
  assert.equal(waits.length, 1);
  assert.equal(cities[0]!.slug, 'austin');
});

test('never retries a POST (an analysis could be counted twice)', async () => {
  const { f, calls } = fake([json({ error: { code: 'internal', message: 'boom' } }, 500)]);
  const { md } = client(f);
  await assert.rejects(md.analyses.huff({ city: 'austin', category: 'coffee', lng: -97.7, lat: 30.3 }), MapDoveError);
  assert.equal(calls.length, 1);
});

test('402 plan_limit is a PlanLimitError and is not retried', async () => {
  const { f, calls } = fake([json({ error: { code: 'plan_limit', message: 'Upgrade to Pro to export.' } }, 402, { 'x-request-id': 'req-1' })]);
  const { md } = client(f);
  await assert.rejects(md.places.get(1), (e: unknown) =>
    e instanceof PlanLimitError && e.status === 402 && e.code === 'plan_limit' && e.requestId === 'req-1');
  assert.equal(calls.length, 1);
});

test('429 honours Retry-After, then surfaces a RateLimitError', async () => {
  const limited = json({ error: { code: 'rate_limited', message: 'slow down' } }, 429, { 'retry-after': '2' });
  const { f, calls } = fake([limited, limited, limited]);
  const { md, waits } = client(f, 2);
  await assert.rejects(md.cities.get('austin'), (e: unknown) => e instanceof RateLimitError && e.retryAfter === 2);
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [2000, 2000]);
});

test('401 and 404 map to their classes', async () => {
  const { f } = fake([json({ error: { code: 'unauthorized', message: 'bad key' } }, 401), json({ error: { code: 'not_found', message: 'nope' } }, 404)]);
  const { md } = client(f);
  await assert.rejects(md.cities.list(), AuthenticationError);
  await assert.rejects(md.cities.get('x'), NotFoundError);
});

test('network errors are retried, then reported with status 0', async () => {
  const boom = () => { throw new TypeError('fetch failed'); };
  const { f, calls } = fake([boom, boom]);
  const { md } = client(f, 1);
  await assert.rejects(md.categories.list(), (e: unknown) => e instanceof MapDoveError && e.status === 0 && e.code === 'network_error');
  assert.equal(calls.length, 2);
});

test('204 resolves to undefined', async () => {
  const { f, calls } = fake([() => new Response(null, { status: 204 })]);
  const { md } = client(f);
  assert.equal(await md.favorites.add(7), undefined);
  assert.equal(calls[0]!.init.method, 'PUT');
});

test('iterate pages through every place', async () => {
  const p = (id: number) => ({ id, name: `p${id}` });
  const { f, calls } = fake([json({ total: 3, items: [p(1), p(2)] }), json({ total: 3, items: [p(3)] })]);
  const { md } = client(f);
  const ids: number[] = [];
  for await (const x of md.places.iterate({ city: 'austin', limit: 2 })) ids.push(x.id);
  assert.deepEqual(ids, [1, 2, 3]);
  assert.deepEqual(calls.map((c) => c.url.searchParams.get('offset')), ['0', '2']);
});

test('market CSV export streams rows', async () => {
  const csv = 'id,name,category\n1,"Cafe, Two",coffee\n2,"Say ""hi""",qsr\n';
  const { f, calls } = fake([() => new Response(csv, { status: 200, headers: { 'content-type': 'text/csv' } })]);
  const { md } = client(f);
  const res = await md.cities.exportCsv('austin', { dataset: 'places', from: '2026-01-01', to: '2026-01-31' });
  assert.equal(calls[0]!.url.pathname, '/api/v1/cities/austin/export.csv');
  assert.equal(calls[0]!.url.searchParams.get('dataset'), 'places');
  const rows: Record<string, string>[] = [];
  for await (const r of csvRows(res)) rows.push(r);
  assert.deepEqual(rows, [{ id: '1', name: 'Cafe, Two', category: 'coffee' }, { id: '2', name: 'Say "hi"', category: 'qsr' }]);
});

test('helpers: CSV fields, Retry-After, backoff', () => {
  assert.deepEqual(parseCsvLine('a,"b,c",,"d""e"'), ['a', 'b,c', '', 'd"e']);
  assert.equal(parseRetryAfter('3'), 3);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4_000), 6);
  assert.equal(parseRetryAfter(null), undefined);
  assert.equal(backoffMs(0, undefined, () => 1), 500);
  assert.equal(backoffMs(10, undefined, () => 1), 30_000);
  assert.equal(backoffMs(0, 5), 5000);
});

test('an API key is required', () => {
  assert.throws(() => new MapDove({ apiKey: '' }), TypeError);
});

const sync = await import('../scripts/sync-types.mjs');

test('src/types.gen.ts matches packages/shared (run `pnpm --filter @mapdove/sdk generate`)', { skip: sync.hasSharedSource() ? false : 'no packages/shared (public mirror)' }, () => {
  const cur = readFileSync(fileURLToPath(new URL('./types.gen.ts', import.meta.url)), 'utf8');
  assert.equal(cur, sync.generate());
});

test('src/types.gen.ts has no platform-admin types', () => {
  const cur = readFileSync(fileURLToPath(new URL('./types.gen.ts', import.meta.url)), 'utf8');
  assert.doesNotMatch(cur, /\bAdmin[A-Z]\w*|\b(?:PlatformSettings|LimitOverrides|WaitlistEntry)\b|-- platform admin/);
  assert.match(cur, /export interface SiteCheckResult|export interface MarketProfile/);
  assert.equal(sync.withoutAdmin('/** a */\nexport interface AdminX { a: 1 }\n\nexport interface Keep { b: 2 }\n'), 'export interface Keep { b: 2 }\n');
});

test('a request that never answers times out with code "timeout"', async () => {
  const hang = ((_u: URL, init: RequestInit) => new Promise((_, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  })) as unknown as typeof fetch;
  const md = new MapDove({ apiKey: 'k', baseUrl: 'http://api.test', fetch: hang, maxRetries: 0, timeoutMs: 20 });
  await assert.rejects(md.cities.list(), (e: unknown) => e instanceof MapDoveError && e.code === 'timeout' && e.status === 0);
});

test('journeys, affinity and visitor origin call their paths', async () => {
  const { f, calls } = fake([json({}), json({}), json({}), json({}), json({})]);
  const { md } = client(f);
  await md.places.journeys(5, { limit: 3 });
  await md.places.affinity(5);
  await md.places.visitorOrigin(5);
  await md.cities.visitorOrigin('austin');
  await md.brands.affinity('starbucks', { city: 'austin', limit: 4 });
  assert.deepEqual(calls.map((c) => c.url.pathname + c.url.search), [
    '/api/v1/places/5/journeys?limit=3', '/api/v1/places/5/affinity', '/api/v1/places/5/visitor-origin',
    '/api/v1/cities/austin/visitor-origin', '/api/v1/brands/starbucks/affinity?city=austin&limit=4',
  ]);
});

test('GeoJSON and NDJSON exports stream features', async () => {
  const nd = '{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]},"properties":{"id":1}}\n'
    + '{"type":"Feature","geometry":{"type":"Point","coordinates":[3,4]},"properties":{"id":2}}\n';
  const { f, calls } = fake([() => new Response(nd), () => new Response('{"type":"FeatureCollection","features":[]}')]);
  const { md } = client(f);
  const ids: unknown[] = [];
  for await (const ft of ndjsonFeatures(await md.cities.exportNdjson('austin', { dataset: 'hexes' }))) ids.push(ft.properties.id);
  assert.deepEqual(ids, [1, 2]);
  const fc = await (await md.cities.export('austin', { format: 'geojson' })).json();
  assert.equal(fc.type, 'FeatureCollection');
  assert.deepEqual(calls.map((c) => c.url.pathname), ['/api/v1/cities/austin/export.ndjson', '/api/v1/cities/austin/export.geojson']);
  assert.equal(calls[0]!.url.searchParams.get('dataset'), 'hexes');
});

test('a signed export link downloads at once, without the API key, from the client host', async () => {
  const { f, calls } = fake([() => new Response('id,name\n'), json({ error: { code: 'link_expired', message: 'expired' } }, 410)]);
  const { md } = client(f);
  const res = await md.exports.download('https://evil.example/api/v1/exports/download?token=abc.def');
  assert.equal(await res.text(), 'id,name\n');
  const c = calls[0]!;
  assert.equal(c.url.origin, 'http://api.test');
  assert.equal(c.url.pathname, '/api/v1/exports/download');
  assert.equal(c.url.searchParams.get('token'), 'abc.def');
  assert.equal(c.url.searchParams.get('download'), '1');
  assert.equal(new Headers(c.init.headers).get('authorization'), null);
  await assert.rejects(md.exports.download('abc.def'), (e: unknown) => e instanceof MapDoveError && e.status === 410 && e.code === 'link_expired');
});

test('linkToken accepts a link or a bare token and refuses other URLs', () => {
  assert.equal(linkToken('  tok '), 'tok');
  assert.equal(linkToken('https://api.mapdove.com/api/v1/exports/download?token=t1&x=2'), 't1');
  assert.throws(() => linkToken('https://api.mapdove.com/api/v1/places'), TypeError);
  assert.throws(() => linkToken('https://api.mapdove.com/api/v1/exports/download'), TypeError);
});

test('public trends needs no plan allowance and is typed', async () => {
  const { f, calls } = fake([json({ months: [], min_locations: 10, countries: [] })]);
  const { md } = client(f);
  const t = await md.publicTrends();
  assert.equal(t.min_locations, 10);
  assert.equal(calls[0]!.url.pathname, '/api/v1/public/trends');
});

test('siteCheck posts the site and concept once', async () => {
  const { f, calls } = fake([json({ verdict: 'caution', confidence: 0.5, checks: [] })]);
  const { md } = client(f);
  const r = await md.analyses.siteCheck({ city: 'austin', lng: -97.74, lat: 30.27, category: 'coffee', radius_m: 500 });
  assert.equal(r.verdict, 'caution');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url.pathname, '/api/v1/sdss/site-check');
  assert.equal(calls[0]!.init.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { city: 'austin', lng: -97.74, lat: 30.27, category: 'coffee', radius_m: 500 });
});

test('REST hooks: me, subscribe, samples, unsubscribe; sending an export is never retried', async () => {
  const { f, calls } = fake([
    json({ workspace: { id: 'w', name: 'Acme', plan: 'pro' } }),
    json({ id: 'h1', secret: 'whsec_x', events: ['alert.triggered'] }, 201),
    json([{ id: 's', type: 'alert.triggered', sample: true, data: {} }]),
    () => new Response(null, { status: 204 }),
    json({ error: { code: 'internal', message: 'boom' } }, 500),
  ]);
  const { md } = client(f);
  assert.equal((await md.me()).workspace.name, 'Acme');
  const h = await md.hooks.create({ url: 'https://hooks.example.com/1', events: ['alert.triggered'], name: 'Zap' });
  assert.equal(h.secret, 'whsec_x');
  assert.deepEqual(JSON.parse(String(calls[1]!.init.body)), { url: 'https://hooks.example.com/1', events: ['alert.triggered'], name: 'Zap' });
  const s = await md.hooks.samples('alert.triggered');
  assert.equal(s[0]!.sample, true);
  assert.equal(calls[2]!.url.searchParams.get('event'), 'alert.triggered');
  await md.hooks.delete('h1');
  assert.equal(calls[3]!.init.method, 'DELETE');
  assert.equal(calls[3]!.url.pathname, '/api/v1/hooks/h1');
  await assert.rejects(md.exports.send('sched-1'), MapDoveError);
  assert.equal(calls.length, 5, 'the POST is not retried');
  assert.equal(calls[4]!.url.pathname, '/api/v1/exports/schedules/sched-1/send');
});

test('agent.ask posts once (never retried), without stream, with a long timeout', async () => {
  const answer = { conversation_id: 'c1', answer: 'Cafe A leads.', stop_reason: 'end_turn', tools: [{ id: 't1', name: 'rankings', input: {}, ok: true, result_summary: [] }],
    sources: { dataset: 'open', note: 'n', places: [7], brands: [], app_url: 'https://app.mapdove.com' },
    usage: { messages_used: 1, analyses_used: 0, assistant_messages: { used: 1, limit: 300 } }, model_provider: 'deepinfra' };
  const { f, calls } = fake([json(answer)]);
  const { md } = client(f);
  const r = await md.agent.ask({ question: 'Top coffee in Austin?', city: 'austin' });
  assert.equal(r.answer, 'Cafe A leads.');
  assert.equal(calls[0]!.url.pathname, '/api/v1/agent/ask');
  assert.equal(calls[0]!.init.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { question: 'Top coffee in Austin?', city: 'austin', stream: false });

  const failing = fake([json({ error: { code: 'upstream', message: 'down' } }, 502), json(answer)]);
  const c2 = client(failing.f);
  await assert.rejects(c2.md.agent.ask({ question: 'q' }), (e: MapDoveError) => e.status === 502);
  assert.equal(failing.calls.length, 1, 'an ask is never retried');
  const limited = fake([json({ error: { code: 'rate_limited', message: 'slow down' } }, 429, { 'retry-after': '3' })]);
  await assert.rejects(client(limited.f).md.agent.ask({ question: 'q' }), RateLimitError);
  assert.equal(limited.calls.length, 1);
});

test('agent.deleteConversation sends DELETE', async () => {
  const { f, calls } = fake([() => new Response(null, { status: 204 })]);
  const { md } = client(f);
  await md.agent.deleteConversation('c 1');
  assert.equal(calls[0]!.init.method, 'DELETE');
  assert.equal(calls[0]!.url.pathname, '/api/v1/agent/conversations/c%201');
});
