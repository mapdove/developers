import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPERATIONS, buildDocument, hasServerSource, readOps, readToolProps, render, renderOpsJson, toYaml } from './build-openapi.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

test('openapi.yaml is up to date', () => {
  assert.equal(readFileSync(join(HERE, '..', 'openapi.yaml'), 'utf8'), render(), 'run `node integrations/gpt-action/scripts/build-openapi.mjs`');
});

test('api-ops.json (the checks in the public mirror) is up to date', { skip: hasServerSource() ? false : 'no server source (public mirror)' }, () => {
  assert.equal(readFileSync(join(HERE, '..', 'api-ops.json'), 'utf8'), renderOpsJson(), 'run `node integrations/gpt-action/scripts/build-openapi.mjs`');
});

test('every operation is a real API-key endpoint with checked parameters', () => {
  const doc = buildDocument();
  assert.equal(doc.openapi, '3.1.0');
  assert.deepEqual(doc.servers, [{ url: 'https://api.mapdove.com' }]);
  const ids = new Set();
  for (const [method, path, operationId] of OPERATIONS) {
    const op = doc.paths[path][method];
    assert.equal(op.operationId, operationId);
    assert.ok(!ids.has(operationId), `duplicate ${operationId}`);
    ids.add(operationId);
    assert.ok(op.description.length <= 300, operationId);
    if (/visit/.test(op.description)) assert.match(op.description, /modeled/, operationId);
    // Analyses cost one analysis each: ChatGPT asks before every call.
    assert.equal(op['x-openai-isConsequential'], method === 'post', operationId);
  }
  assert.ok(ids.size <= 30, 'GPT actions work best with a small set of operations');
  // Without q and limit, GET /cities returns every market: the GPT must always send a limit.
  const lc = doc.paths['/api/v1/cities'].get.parameters.find((p) => p.name === 'limit');
  assert.equal(lc.required, true);
  const ops = readOps();
  assert.equal(ops['post /api/v1/sdss/site-check'].security, 'any');
  assert.ok(readToolProps().site_check.has('radius_m'));
});

test('a parameter the API does not have is refused', () => {
  const op = OPERATIONS.find((o) => o[2] === 'marketOverview');
  const saved = op[4].params;
  op[4].params = [...saved, { name: 'zoning', in: 'query', schema: { type: 'string' } }];
  try {
    assert.throws(() => buildDocument(), /parameter zoning is not a property of tool market_overview/);
  } finally {
    op[4].params = saved;
  }
});

test('YAML output', () => {
  assert.equal(toYaml({ a: 'x"y', b: [1, { c: true }], 'x-y': [], $ref: null }), 'a: "x\\"y"\nb:\n  - 1\n  - c: true\nx-y: []\n$ref: null');
});
