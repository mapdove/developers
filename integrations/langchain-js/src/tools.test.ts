import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MapDove, MapDoveError } from '@mapdove/sdk';
import { errorText } from './format.ts';
import { MAX_CHARS, MapDoveToolkit, SITE_CHECK_NOTE, TOOL_NAMES, compact } from './index.ts';

type Call = { method: string; url: URL; body: unknown; auth: string | null };

function fake(routes: Record<string, unknown | ((u: URL) => Response)>) {
  const calls: Call[] = [];
  const f = (async (url: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? 'GET';
    calls.push({ method, url: u, body: init.body ? JSON.parse(String(init.body)) : undefined, auth: new Headers(init.headers).get('authorization') });
    const route = routes[`${method} ${u.pathname}`];
    if (route === undefined) return new Response(JSON.stringify({ error: { code: 'not_found', message: `unknown city 'atlantis'` } }), { status: 404 });
    if (typeof route === 'function') return (route as (u: URL) => Response)(u);
    return new Response(JSON.stringify(route), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const client = new MapDove({ apiKey: 'ms_live_test', baseUrl: 'http://api.test', fetch: f, maxRetries: 0 });
  const tools = Object.fromEntries(new MapDoveToolkit({ client }).getTools().map((t) => [t.name, t]));
  return { calls, tools };
}

const SITE_CHECK = { verdict: 'proceed', confidence: 0.8, checks: [{ key: 'nearby_visits', value: 120000, percentile: 91 }], site: { geometry: { type: 'Point' } } };

test('site check posts the body and labels the visits', async () => {
  const { calls, tools } = fake({ 'POST /api/v1/sdss/site-check': SITE_CHECK });
  const out = (await tools.mapdove_site_check!.invoke({ category: 'coffee', city: 'austin', lng: -97.74, lat: 30.27 })) as string;
  assert.deepEqual(calls[0]!.body, { category: 'coffee', city: 'austin', lng: -97.74, lat: 30.27 });
  assert.equal(calls[0]!.auth, 'Bearer ms_live_test');
  const [body, note] = out.split('\n\n');
  assert.equal(JSON.parse(body!).verdict, 'proceed');
  assert.ok(!body!.includes('geometry'));
  assert.equal(note, SITE_CHECK_NOTE);
  assert.match(note!, /sum of modeled visits/);
  assert.match(note!, /never foot traffic or a count of people/);
});

test('site check needs a place or a point', async () => {
  const { calls, tools } = fake({});
  const out = await tools.mapdove_site_check!.invoke({ category: 'coffee', city: 'austin' });
  assert.match(String(out), /give place_id, or city with lng and lat/);
  assert.equal(calls.length, 0);
});

test('search and rankings send query parameters with defaults', async () => {
  const { calls, tools } = fake({ 'GET /api/v1/places': { total: 0, items: [] }, 'GET /api/v1/rankings': [] });
  await tools.mapdove_search_places!.invoke({ city: 'austin', category: 'coffee', from_date: '2026-01-01' });
  assert.deepEqual(Object.fromEntries(calls[0]!.url.searchParams), { city: 'austin', category: 'coffee', limit: '10', from: '2026-01-01' });
  await tools.mapdove_rankings!.invoke({ city: 'austin', category: 'gym' });
  assert.deepEqual(Object.fromEntries(calls[1]!.url.searchParams), { city: 'austin', category: 'gym', limit: '25' });
});

test('schema limits are enforced before any request', async () => {
  const { calls, tools } = fake({});
  await assert.rejects(tools.mapdove_rankings!.invoke({ city: 'austin', category: 'gym', limit: 500 }));
  assert.equal(calls.length, 0);
});

test('trade area keeps the summary; list_cities drops bbox and has no visit note', async () => {
  const { tools } = fake({
    'GET /api/v1/places/7/trade-area': { summary: { population: 5 }, geojson: { type: 'FeatureCollection', features: [] } },
    'GET /api/v1/cities': [{ slug: 'austin', bbox: [1, 2, 3, 4] }],
  });
  const ta = (await tools.mapdove_trade_area!.invoke({ place_id: 7 })) as string;
  assert.deepEqual(JSON.parse(ta.split('\n\n')[0]!), { population: 5 });
  assert.deepEqual(JSON.parse((await tools.mapdove_list_cities!.invoke({ q: 'austin' })) as string), [{ slug: 'austin' }]);
});

test('API errors are the answer the model reads', async () => {
  const { tools } = fake({
    'POST /api/v1/sdss/huff': () => new Response(JSON.stringify({ error: { code: 'plan_limit', message: 'Monthly analyses used up' } }), { status: 402 }),
  });
  const out = await tools.mapdove_huff_forecast!.invoke({ city: 'austin', category: 'coffee', lng: -97.7, lat: 30.3 });
  assert.match(String(out), /^MapDove error 402 plan_limit: Monthly analyses used up\. .*monthly allowance/);
  const missing = await tools.mapdove_market_overview!.invoke({ city: 'atlantis' });
  assert.match(String(missing), /^MapDove error 404 not_found/);
});

test('toolkit: names, include, key', () => {
  const md = new MapDove({ apiKey: 'k', fetch: (async () => new Response('{}')) as unknown as typeof fetch });
  const tools = new MapDoveToolkit({ client: md }).getTools();
  assert.deepEqual(tools.map((t) => t.name), [...TOOL_NAMES]);
  for (const t of tools) {
    if (t.description.includes('visit')) assert.match(t.description, /modeled/, t.name);
  }
  assert.match(tools.find((t) => t.name === 'mapdove_site_check')!.description, /^Uses one analysis\./);
  assert.deepEqual(new MapDoveToolkit({ client: md, include: ['mapdove_rankings'] }).getTools().map((t) => t.name), ['mapdove_rankings']);
  assert.throws(() => new MapDoveToolkit({ client: md, include: ['nope' as never] }), /unknown tools nope/);
  const saved = process.env.MAPDOVE_API_KEY;
  delete process.env.MAPDOVE_API_KEY;
  try {
    assert.throws(() => new MapDoveToolkit(), /MAPDOVE_API_KEY/);
    assert.equal(new MapDoveToolkit({ apiKey: 'ms_live_x' }).getTools().length, TOOL_NAMES.length);
  } finally {
    if (saved !== undefined) process.env.MAPDOVE_API_KEY = saved;
  }
});

test('compact caps large results', () => {
  const big = { items: Array.from({ length: 2000 }, (_, i) => ({ name: `place ${i}`, visits: i * 1.123456 })), weeks: Array.from({ length: 100 }, (_, i) => i) };
  const out = compact(big) as { items: Record<string, unknown>[]; weeks: unknown[] };
  assert.ok(JSON.stringify(out).length <= MAX_CHARS);
  assert.ok((out.items.at(-1) as { omitted_items: number }).omitted_items > 0);
  assert.equal(out.weeks.at(-1), 99);
});

test('coordinates keep their precision', () => {
  const out = compact({ items: [{ lng: -122.419416, lat: 37.774929, avg: 1234.5678 }], center: [151.209296, -33.86882] }) as {
    items: Record<string, number>[];
    center: number[];
  };
  assert.deepEqual(out.items[0], { lng: -122.419416, lat: 37.774929, avg: 1234.6 });
  assert.deepEqual(out.center, [151.209296, -33.86882]);
});

test('errorText keeps the message and ends with one period', () => {
  assert.equal(errorText(new MapDoveError(400, 'bad_request', 'radius_m must be 100..1000')), 'MapDove error 400 bad_request: radius_m must be 100..1000.');
  assert.equal(errorText(new MapDoveError(400, 'bad_request', 'Unknown city.')), 'MapDove error 400 bad_request: Unknown city.');
  assert.match(errorText(new MapDoveError(402, 'plan_limit', 'Used up.')), /^MapDove error 402 plan_limit: Used up\. The workspace/);
});
