import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, readConfig } from './config.ts';

test('defaults to the hosted server', () => {
  const c = readConfig({ MAPDOVE_API_KEY: ' ms_live_abc ' });
  assert.equal(c.apiKey, 'ms_live_abc');
  assert.equal(c.apiUrl, 'https://api.mapdove.com');
  assert.equal(String(c.mcpUrl), 'https://api.mapdove.com/mcp');
});

test('accepts a self-hosted origin and the pre-rebrand names', () => {
  const c = readConfig({ MAPSPOT_API_KEY: 'k', MAPSPOT_API_URL: 'https://maps.example.org/' });
  assert.equal(String(c.mcpUrl), 'https://maps.example.org/mcp');
  assert.equal(readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: 'http://localhost:8088' }).mcpUrl.href, 'http://localhost:8088/mcp');
});

test('takes the origin or the full /mcp URL', () => {
  for (const url of ['https://api.mapdove.com', 'https://api.mapdove.com/', 'https://api.mapdove.com/mcp', 'https://api.mapdove.com/mcp/']) {
    const c = readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: url });
    assert.equal(c.apiUrl, 'https://api.mapdove.com', url);
    assert.equal(c.mcpUrl.href, 'https://api.mapdove.com/mcp', url);
  }
  // A self-hosted install under a path prefix keeps the prefix.
  assert.equal(readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: 'https://example.org/mapdove/mcp' }).mcpUrl.href, 'https://example.org/mapdove/mcp');
});

test('plain http: loopback always, other hosts only with MAPDOVE_ALLOW_HTTP=1 (and a warning)', () => {
  for (const url of ['http://localhost:8088', 'http://127.0.0.2:8088', 'http://[::1]:8088', 'http://api.localhost']) {
    assert.equal(readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: url }).warning, undefined, url);
  }
  for (const url of ['http://api:8088', 'http://192.168.1.20:8088', 'http://api.example.org']) {
    assert.throws(() => readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: url }), /MAPDOVE_ALLOW_HTTP=1/, url);
    const c = readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: url, MAPDOVE_ALLOW_HTTP: '1' });
    assert.equal(c.mcpUrl.protocol, 'http:');
    assert.match(c.warning ?? '', /plain http/);
  }
});

test('refuses a missing key and bad URLs', () => {
  assert.throws(() => readConfig({}), ConfigError);
  assert.throws(() => readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: 'not a url' }), /not a URL/);
  assert.throws(() => readConfig({ MAPDOVE_API_KEY: 'k', MAPDOVE_API_URL: 'ftp://api.example.org' }), /http\(s\)/);
});
