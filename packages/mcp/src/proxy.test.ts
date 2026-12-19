import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpError, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { readConfig } from './config.ts';
import { createProxy, FALLBACK_INSTRUCTIONS } from './proxy.ts';
import { Upstream, toUpstreamError } from './upstream.ts';

const TOOLS = [
  { name: 'site_check', title: 'Site check', description: 'Uses one analysis. Modeled estimates.', inputSchema: { type: 'object', properties: { category: { type: 'string' } }, required: ['category'] }, annotations: { readOnlyHint: true } },
  { name: 'search', title: 'Search MapDove', description: 'Search', inputSchema: { type: 'object', properties: { query: { type: 'string' } } }, outputSchema: { type: 'object', properties: { results: { type: 'array' } }, required: ['results'] } },
];

interface Seen { method: string; auth: string | null; session: string | null; version: string | null; body: any }

/** A fake of the hosted `/mcp` endpoint (legacy era: initialize + Mcp-Session-Id), recording every request. */
function fakeHosted(opts: { status?: number; body?: unknown; expireFirstCall?: boolean; refuse?: () => boolean } = {}) {
  const seen: Seen[] = [];
  let sessions = 0;
  let expired = !opts.expireFirstCall;
  const f = (async (input: URL | string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    if (method !== 'POST') return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: 405, message: 'Use POST' } }), { status: 405 });
    const body = JSON.parse(String(init?.body));
    seen.push({ method: body.method, auth: headers.get('authorization'), session: headers.get('mcp-session-id'), version: headers.get('mcp-protocol-version'), body });
    assert.equal(String(input), 'https://api.example.test/mcp');
    if (opts.status && (!opts.refuse || opts.refuse())) return new Response(JSON.stringify(opts.body), { status: opts.status, headers: { 'content-type': 'application/json' } });
    const json = (result: unknown, extra: Record<string, string> = {}) =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'content-type': 'application/json', ...extra } });
    if (body.method === 'initialize') {
      sessions++;
      return json({ protocolVersion: '2025-11-25', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'mapdove', version: '1' }, instructions: 'Hosted instructions. Visits are modeled estimates.' }, { 'mcp-session-id': `s${sessions}` });
    }
    if (body.id === undefined) return new Response(null, { status: 202 });
    if (!expired && body.method === 'tools/call') {
      expired = true;
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32600, message: 'Session not found; initialize again' } }), { status: 404 });
    }
    if (body.method === 'tools/list') return json({ tools: TOOLS });
    if (body.method === 'tools/call') {
      if (body.params.name === 'site_check')
        return json({ content: [{ type: 'text', text: '{"verdict":"caution"}' }], structuredContent: { verdict: 'caution', confidence: 0.6 } });
      return json({ content: [{ type: 'text', text: '{"error":"plan_limit"}' }], isError: true });
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetch: f, seen, sessions: () => sessions };
}

const config = readConfig({ MAPDOVE_API_KEY: 'ms_live_test', MAPDOVE_API_URL: 'https://api.example.test/' });

async function connectProxy(upstream: Upstream, opts: Parameters<typeof createProxy>[1] = {}) {
  const server = createProxy(upstream, opts);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, server };
}

test('lists the hosted tools unchanged, with the API key as a bearer token on every request', async () => {
  const hosted = fakeHosted();
  const upstream = new Upstream({ config, fetch: hosted.fetch });
  const { client } = await connectProxy(upstream, { instructions: await upstream.instructions() });
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['site_check', 'search']);
  assert.deepEqual(tools[0]!.annotations, { readOnlyHint: true });
  assert.ok(tools[1]!.outputSchema, 'output schemas pass through');
  assert.equal(client.getInstructions(), 'Hosted instructions. Visits are modeled estimates.');
  assert.ok(hosted.seen.length >= 3);
  for (const s of hosted.seen) assert.equal(s.auth, 'Bearer ms_live_test');
  const list = hosted.seen.find((s) => s.method === 'tools/list')!;
  assert.equal(list.session, 's1', 'the session id is echoed');
  assert.equal(list.version, '2025-11-25');
  await upstream.close();
});

test('forwards tool calls and their results as they are', async () => {
  const hosted = fakeHosted();
  const upstream = new Upstream({ config, fetch: hosted.fetch });
  const { client } = await connectProxy(upstream);
  const r = await client.callTool({ name: 'site_check', arguments: { category: 'coffee', place_id: 7 } });
  assert.deepEqual(r.structuredContent, { verdict: 'caution', confidence: 0.6 });
  const call = hosted.seen.find((s) => s.method === 'tools/call')!;
  assert.deepEqual(call.body.params, { name: 'site_check', arguments: { category: 'coffee', place_id: 7 } });
  // A tool error from the hosted server stays a tool error.
  const e = await client.callTool({ name: 'search', arguments: { query: 'x' } });
  assert.equal(e.isError, true);
  await upstream.close();
});

test('an expired session is opened again and the call retried once', async () => {
  const hosted = fakeHosted({ expireFirstCall: true });
  const upstream = new Upstream({ config, fetch: hosted.fetch });
  const { client } = await connectProxy(upstream);
  const r = await client.callTool({ name: 'site_check', arguments: { category: 'coffee' } });
  assert.deepEqual(r.structuredContent, { verdict: 'caution', confidence: 0.6 });
  assert.equal(hosted.sessions(), 2);
  assert.equal(hosted.seen.filter((s) => s.method === 'tools/call').length, 2);
  await upstream.close();
});

test('a refused key becomes a readable tool error, not a crash', async () => {
  const hosted = fakeHosted({ status: 402, body: { jsonrpc: '2.0', id: null, error: { code: 402, message: 'Your plan does not include API access', data: { code: 'plan_limit' } } } });
  const upstream = new Upstream({ config, fetch: hosted.fetch });
  await assert.rejects(upstream.instructions(), /402 plan_limit: Your plan does not include API access/);
  const { client } = await connectProxy(upstream);
  assert.equal(client.getInstructions(), FALLBACK_INSTRUCTIONS);
  const r = await client.callTool({ name: 'site_check', arguments: { category: 'coffee' } });
  assert.equal(r.isError, true);
  const text = (r.content as { text: string }[])[0]!.text;
  assert.match(text, /MapDove 402 plan_limit: Your plan does not include API access/);
  assert.match(text, /OAuth/);
  await assert.rejects(client.listTools(), /plan_limit/);
});

test('toUpstreamError: network failures with their cause, protocol errors as they are, anything else as internal', () => {
  const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9'), { code: 'ECONNREFUSED' }) });
  assert.equal(toUpstreamError(refused, new URL('http://127.0.0.1:9/mcp')).message, "Can't reach MapDove at http://127.0.0.1:9/mcp: fetch failed (connect ECONNREFUSED 127.0.0.1:9)");
  const dns = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo failed'), { code: 'ENOTFOUND' }) });
  assert.match(toUpstreamError(dns).message, /fetch failed \(ENOTFOUND getaddrinfo failed\)/);
  assert.equal(toUpstreamError(new McpError(-32602, 'Unknown tool: x')).message, 'MCP error -32602: Unknown tool: x');
  assert.equal(toUpstreamError(new TypeError('x.map is not a function')).message, 'mapdove-mcp internal error: x.map is not a function');
  assert.equal(toUpstreamError('boom').message, 'mapdove-mcp internal error: boom');
});

test('a tool call is not sent again after a 404 that is not an expired session', async () => {
  const hosted = fakeHosted();
  let calls = 0;
  const f = (async (input: URL | string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.method === 'tools/call') {
      calls++;
      return new Response('<html>Not Found</html>', { status: 404, headers: { 'content-type': 'text/html' } });
    }
    return hosted.fetch(input, init);
  }) as unknown as typeof fetch;
  const upstream = new Upstream({ config, fetch: f });
  await assert.rejects(upstream.callTool({ name: 'site_check', arguments: { category: 'coffee' } }), /MapDove 404/);
  assert.equal(calls, 1);
  await upstream.close();
});

test('after a failed list the proxy keeps trying and announces the tools', async () => {
  let refusing = true;
  const hosted = fakeHosted({ status: 503, body: { jsonrpc: '2.0', id: null, error: { code: 503, message: 'maintenance' } }, refuse: () => refusing });
  const upstream = new Upstream({ config, fetch: hosted.fetch });
  const { client } = await connectProxy(upstream, { retryMs: 5 });
  assert.deepEqual(client.getServerCapabilities()?.tools, { listChanged: true });
  const changed = new Promise<void>((resolve) => client.setNotificationHandler(ToolListChangedNotificationSchema, async () => resolve()));
  await assert.rejects(client.listTools(), /503/);
  refusing = false;
  // The proxy's retry timer is unref'd (it must never keep a CLI alive), so on Node 22 the test runner sees an empty
  // event loop while we wait for it and cancels the test: hold the loop open until the retry has run.
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    await changed;
  } finally {
    clearInterval(keepAlive);
  }
  assert.equal((await client.listTools()).tools.length, 2);
  await upstream.close();
});

test('concurrent calls on an expired session reconnect without closing each other', async () => {
  const hosted = fakeHosted();
  // Session s1 expires for calls; every later session works.
  const expiring = (async (input: URL | string, init?: RequestInit) => {
    const sid = new Headers(init?.headers).get('mcp-session-id');
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (sid === 's1' && body.method === 'tools/call') {
      await new Promise((r) => setTimeout(r, 5));
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32600, message: 'Session not found' } }), { status: 404 });
    }
    return hosted.fetch(input, init);
  }) as unknown as typeof fetch;
  const upstream = new Upstream({ config, fetch: expiring });
  await upstream.instructions();
  const results = await Promise.all(
    ['coffee', 'gym', 'pharmacy'].map((category) => upstream.callTool({ name: 'site_check', arguments: { category } })),
  );
  for (const r of results) assert.deepEqual(r.structuredContent, { verdict: 'caution', confidence: 0.6 });
  assert.equal(hosted.seen.filter((x) => x.method === 'tools/call').length, 3, 'each call ran once on a live session');
  await upstream.close();
});
