// The local Streamable HTTP mode: start-up, a round trip through a mock hosted server, and the guards (Host, Origin,
// token, loopback-only binding).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { parseArgs } from './cli.ts';
import { readConfig } from './config.ts';
import { hostAllowed, isWildcardHost, normalizeHost, originAllowed, startHttpServer } from './http.ts';
import { Upstream } from './upstream.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const KEY = 'ms_live_http_mode_test';
const TOKEN = 'local-token-for-tests-only';
const TOOLS = [
  { name: 'site_check', description: 'Uses one analysis. Modeled estimates.', inputSchema: { type: 'object', properties: {} } },
  { name: 'list_cities', description: 'Markets', inputSchema: { type: 'object', properties: {} } },
];

/** A mock of the hosted `/mcp` (JSON responses, a session id), on a real loopback port. */
async function mockHosted() {
  const auth: (string | undefined)[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (req.method !== 'POST' || req.url !== '/mcp') return res.writeHead(405).end();
    auth.push(req.headers.authorization);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const reply = (result: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(200, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    };
    if (body.method === 'initialize') {
      return reply(
        { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'mapdove', version: '1' }, instructions: 'Hosted. Visits are modeled estimates.' },
        { 'mcp-session-id': 'hosted-1' },
      );
    }
    if (body.id === undefined) return res.writeHead(202).end();
    if (body.method === 'tools/list') return reply({ tools: TOOLS });
    if (body.method === 'tools/call') return reply({ content: [{ type: 'text', text: `called ${body.params.name}` }] });
    reply({});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, auth };
}

const close = (s: Server) => new Promise<void>((r) => s.close(() => r()));

async function connect(url: string, headers: Record<string, string> = {}) {
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}

/** A raw request, so Host and Origin can be anything. */
function raw(port: number, headers: Record<string, string>, body?: unknown, method = 'POST', path = '/mcp') {
  return new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest(
      { host: '127.0.0.1', port, path, method, setHost: false, headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers } },
      (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}

const INIT = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } };

async function local(opts: { token?: string } = {}) {
  const hosted = await mockHosted();
  const upstream = new Upstream({ config: readConfig({ MAPDOVE_API_KEY: KEY, MAPDOVE_API_URL: hosted.url }) });
  const srv = await startHttpServer({ upstream, port: 0, ...opts });
  return {
    hosted,
    srv,
    async stop() {
      await srv.close();
      await upstream.close();
      await close(hosted.server);
    },
  };
}

test('the CLI starts in --http mode, lists the hosted tools and never prints the key', async () => {
  const hosted = await mockHosted();
  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', join(HERE, 'index.ts'), '--http', '--port', '0'], {
    env: { PATH: process.env.PATH, MAPDOVE_API_KEY: KEY, MAPDOVE_API_URL: hosted.url },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`no start-up line: ${stderr}`)), 15_000);
      child.stderr.on('data', (c) => {
        stderr += c;
        const m = stderr.match(/serving MCP at (http:\/\/127\.0\.0\.1:\d+\/mcp)/);
        if (m) {
          clearTimeout(t);
          resolve(m[1]!);
        }
      });
      child.on('exit', (code) => reject(new Error(`exited ${code}: ${stderr}`)));
    });
    const client = await connect(url);
    assert.equal(client.getInstructions(), 'Hosted. Visits are modeled estimates.');
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['site_check', 'list_cities']);
    const r = await client.callTool({ name: 'list_cities', arguments: {} });
    assert.deepEqual(r.content, [{ type: 'text', text: 'called list_cities' }]);
    await client.close();
    assert.ok(hosted.auth.every((a) => a === `Bearer ${KEY}`), 'the key goes upstream as a bearer token');
    assert.ok(!stderr.includes(KEY), 'the API key is never logged');
  } finally {
    child.kill('SIGTERM');
    await close(hosted.server);
  }
});

test('sessions: one per initialize, and unknown or missing session ids are refused', async () => {
  const l = await local();
  try {
    const a = await connect(l.srv.url);
    const b = await connect(`http://localhost:${l.srv.port}/mcp`);
    assert.equal(l.srv.sessions(), 2);
    assert.equal((await a.listTools()).tools.length, 2);
    assert.equal((await b.listTools()).tools.length, 2);
    await a.close();
    await b.close();
    const host = `127.0.0.1:${l.srv.port}`;
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' };
    assert.equal((await raw(l.srv.port, { host }, list)).status, 400);
    assert.equal((await raw(l.srv.port, { host, 'mcp-session-id': 'nope' }, list)).status, 404);
    assert.equal((await raw(l.srv.port, { host }, undefined, 'GET', '/other')).status, 404);
    assert.equal((await raw(l.srv.port, { host }, '{not json')).status, 400);
  } finally {
    await l.stop();
  }
});

test('Host and Origin are checked (DNS rebinding)', async () => {
  const l = await local();
  const p = l.srv.port;
  try {
    for (const host of [`evil.example:${p}`, `127.0.0.1:${p + 1}`, '127.0.0.1', `localhost.evil.example:${p}`, `10.0.0.5:${p}`]) {
      const r = await raw(p, { host }, INIT);
      assert.equal(r.status, 403, host);
      assert.match(r.body, /Host not allowed/);
    }
    for (const origin of ['https://evil.example', 'null', `http://rebound.evil.example:${p}`, 'file://']) {
      const r = await raw(p, { host: `127.0.0.1:${p}`, origin }, INIT);
      assert.equal(r.status, 403, origin);
      assert.match(r.body, /Origin not allowed/);
    }
    for (const host of [`127.0.0.1:${p}`, `localhost:${p}`, `[::1]:${p}`]) {
      assert.equal((await raw(p, { host }, INIT)).status, 200, host);
    }
    const ok = await raw(p, { host: `localhost:${p}`, origin: 'http://localhost:6274' }, INIT);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['access-control-allow-origin'], 'http://localhost:6274');
    const pre = await raw(p, { host: `localhost:${p}`, origin: 'http://127.0.0.1:5173' }, undefined, 'OPTIONS');
    assert.equal(pre.status, 204);
  } finally {
    await l.stop();
  }
});

test('with a token, requests need Authorization: Bearer <token>', async () => {
  const l = await local({ token: TOKEN });
  const host = `127.0.0.1:${l.srv.port}`;
  try {
    for (const authorization of [undefined, 'Bearer wrong-token-0123456789', `Basic ${TOKEN}`, TOKEN]) {
      const r = await raw(l.srv.port, { host, ...(authorization ? { authorization } : {}) }, INIT);
      assert.equal(r.status, 401, String(authorization));
      assert.match(String(r.headers['www-authenticate']), /^Bearer/);
    }
    await assert.rejects(connect(l.srv.url));
    const client = await connect(l.srv.url, { authorization: `Bearer ${TOKEN}` });
    assert.equal((await client.listTools()).tools.length, 2);
    await client.close();
  } finally {
    await l.stop();
  }
});

test('a non-loopback --host is refused unless --allow-remote, which needs a token', () => {
  const env = {};
  assert.equal(parseArgs(['--http'], env).host, '127.0.0.1');
  assert.equal(parseArgs(['--http'], env).port, 3333);
  assert.equal(parseArgs(['--http', '--port=4444', '--host', 'localhost'], env).port, 4444);
  assert.equal(parseArgs([], env).mode, 'stdio');
  for (const host of ['0.0.0.0', '192.168.1.20', '::', 'example.com']) {
    assert.throws(() => parseArgs(['--http', '--host', host], env), /refusing to listen/, host);
    assert.throws(() => parseArgs(['--http', '--host', host, '--allow-remote'], env), /needs a token/, host);
  }
  assert.throws(() => parseArgs(['--http', '--host', '0.0.0.0', '--allow-remote'], { MAPDOVE_LOCAL_TOKEN: TOKEN }), /--allowed-host/);
  const remote = parseArgs(['--http', '--host', '0.0.0.0', '--allow-remote', '--allowed-host', 'Box.LAN'], { MAPDOVE_LOCAL_TOKEN: TOKEN });
  assert.equal(remote.token, TOKEN);
  assert.deepEqual(remote.allowedHosts, ['box.lan']);
  assert.throws(() => parseArgs(['--http', '--host', '0.0.0.0', '--allow-remote', '--allowed-host', 'box:3333'], { MAPDOVE_LOCAL_TOKEN: TOKEN }), /without a port/);
  assert.throws(() => parseArgs(['--http', '--allow-remote', '--allowed-host', 'box.lan', '--token', TOKEN], env), /non-loopback --host/);
  assert.equal(parseArgs(['--http', '--token', `  ${TOKEN} `], env).token, TOKEN);
  assert.match(remote.warnings.join('\n'), /WARNING: --allow-remote/);
  assert.throws(() => parseArgs(['--port', '1'], env), /only apply with --http/);
  assert.throws(() => parseArgs(['--http', '--port', 'x'], env), /--port must be/);
  assert.throws(() => parseArgs(['--http', '--token', 'short'], env), /at least 16/);
  assert.match(parseArgs(['--http', '--token', TOKEN], env).warnings.join(), /process list/);
  assert.throws(() => parseArgs(['--nope'], env), /unknown option/);
  // The local token only matters with --http: stdio ignores the variable.
  assert.equal(parseArgs([], { MAPDOVE_LOCAL_TOKEN: 'short' }).token, undefined);
});

test('the CLI exits on a non-loopback --host without starting', async () => {
  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', join(HERE, 'index.ts'), '--http', '--host', '0.0.0.0'], {
    env: { PATH: process.env.PATH, MAPDOVE_API_KEY: KEY },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c));
  const code = await new Promise<number | null>((r) => child.on('exit', r));
  assert.equal(code, 2);
  assert.match(stderr, /refusing to listen on 0\.0\.0\.0/);
  assert.ok(!stderr.includes(KEY));
});

test('a loopback bind other than 127.0.0.1 answers its own Host', async () => {
  const hosted = await mockHosted();
  const upstream = new Upstream({ config: readConfig({ MAPDOVE_API_KEY: KEY, MAPDOVE_API_URL: hosted.url }) });
  // 127.0.0.2 isn't configured on every system (macOS has only 127.0.0.1): bind 127.0.0.1 but name it as *.localhost.
  const srv = await startHttpServer({ upstream, host: '127.0.0.1', port: 0, allowedHosts: ['mcp.localhost'] });
  try {
    assert.equal((await raw(srv.port, { host: `mcp.localhost:${srv.port}` }, INIT)).status, 200);
    assert.equal((await raw(srv.port, { host: `other.localhost:${srv.port}` }, INIT)).status, 403);
  } finally {
    await srv.close();
    await upstream.close();
    await close(hosted.server);
  }
});

test('hostAllowed / originAllowed / normalizeHost', () => {
  assert.equal(normalizeHost('FE80::1'), '[fe80::1]');
  assert.equal(normalizeHost('2001:db8:0:0::1'), '[2001:db8::1]');
  assert.equal(normalizeHost('Foo.Localhost'), 'foo.localhost');
  assert.equal(normalizeHost('box:3333'), undefined);
  assert.ok(isWildcardHost('0.0.0.0') && isWildcardHost('::') && !isWildcardHost('127.0.0.1'));
  const hosts = ['localhost', '127.0.0.1', '[::1]'];
  assert.ok(hostAllowed('localhost:3333', 3333, hosts));
  assert.ok(hostAllowed('LOCALHOST:3333', 3333, hosts));
  assert.ok(hostAllowed('[::1]:3333', 3333, hosts));
  assert.ok(!hostAllowed('localhost', 3333, hosts));
  assert.ok(hostAllowed('localhost', 80, hosts));
  assert.ok(!hostAllowed(undefined, 3333, hosts));
  assert.ok(!hostAllowed('user@localhost:3333', 3333, hosts));
  assert.ok(!hostAllowed('127.0.0.2:3333', 3333, hosts));
  assert.ok(originAllowed(undefined));
  assert.ok(originAllowed('http://localhost:5173'));
  assert.ok(originAllowed('https://127.0.0.1'));
  assert.ok(originAllowed('http://[::1]:8080'));
  assert.ok(!originAllowed('null'));
  assert.ok(!originAllowed('https://mapdove.com'));
  assert.ok(!originAllowed('chrome-extension://abc'));
});
