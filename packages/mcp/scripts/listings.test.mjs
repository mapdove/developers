// The listings that can't ask the live server (MCPB manifest, README, server.json, the Claude Code plugin) stay in
// step with the hosted catalogue and with each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CATALOG_JSON, REPO_ROOT, catalogJson, hasServerSource, readCatalog, sharedToolNames, summary } from './catalog.mjs';
import { installLinks } from './install-links.mjs';
import { manifestIsCurrent } from './mcpb.mjs';

const PKG = join(REPO_ROOT, 'packages', 'mcp');
const read = (...p) => readFileSync(join(...p), 'utf8');
const json = (...p) => JSON.parse(read(...p));
// The public mirror has no server source and no packages/shared: those checks run in MapDove's main repository.
const MAIN_REPO = hasServerSource();
const mainOnly = { skip: MAIN_REPO ? false : 'needs the server source (MapDove main repository)' };

test('the catalogue parsed from the Rust registry matches packages/shared', mainOnly, () => {
  const names = readCatalog().map((t) => t.name);
  assert.deepEqual(names, sharedToolNames());
  assert.ok(names.includes('site_check') && names.at(-2) === 'search' && names.at(-1) === 'fetch');
  for (const t of readCatalog()) {
    assert.ok(t.title && t.description.length > 40, t.name);
    if (t.description.includes('visit')) assert.match(t.description, /modeled/i, t.name);
  }
});

test('the vendored catalog.json is current', mainOnly, () => {
  assert.equal(readFileSync(CATALOG_JSON, 'utf8'), catalogJson(), 'run `pnpm --filter @mapdove/mcp mcpb:sync`');
});

test('the catalogue has the tools every listing needs', () => {
  const cat = readCatalog();
  assert.ok(cat.length >= 10);
  assert.ok(cat.some((t) => t.name === 'site_check' && t.metered));
  assert.deepEqual(cat.slice(-2).map((t) => t.name), ['search', 'fetch']);
});

test('summary keeps abbreviations inside the first sentence', () => {
  assert.equal(summary('Uses one analysis. Evaluates a site (e.g. coffee). More.'), 'Evaluates a site (e.g. coffee).');
  assert.equal(summary('Rank places vs. the previous period. Use it.'), 'Rank places vs. the previous period.');
});

test('the MCPB manifest is current', () => {
  assert.ok(manifestIsCurrent(), 'run `pnpm --filter @mapdove/mcp mcpb:sync`');
  const m = json(PKG, 'mcpb', 'manifest.json');
  assert.equal(m.manifest_version, '0.3');
  assert.equal(m.server.mcp_config.env.MAPDOVE_API_KEY, '${user_config.api_key}');
  assert.equal(m.user_config.api_key.sensitive, true);
  const sc = m.tools.find((t) => t.name === 'site_check');
  assert.match(sc.description, /summed over the places, not a count of people/);
  assert.match(m.long_description, /modeled estimates/);
});

test('the README lists every tool and the current install links', () => {
  const readme = read(PKG, 'README.md');
  for (const t of readCatalog()) assert.ok(readme.includes(`\`${t.name}\``), `README misses ${t.name}`);
  const links = installLinks();
  for (const k of ['cursor', 'cursorWeb', 'vscode', 'vscodeWeb']) assert.ok(readme.includes(links[k]), `README misses the ${k} link`);
  assert.ok(readme.includes(`${readCatalog().length} tools`));
});

test('versions and the registry name agree', () => {
  const pkg = json(PKG, 'package.json');
  const server = json(PKG, 'server.json');
  assert.equal(pkg.name, '@mapdove/mcp');
  assert.equal(server.name, pkg.mcpName);
  assert.equal(server.version, pkg.version);
  const npm = server.packages.find((p) => p.registryType === 'npm');
  assert.equal(npm.identifier, pkg.name);
  assert.equal(npm.version, pkg.version);
  assert.equal(server.remotes[0].url, 'https://api.mapdove.com/mcp');
  assert.equal(server.repository.url, 'https://github.com/mapdove/developers');
  // The same npm package twice: stdio, and Streamable HTTP (`--http`) on loopback.
  const npms = server.packages.filter((p) => p.registryType === 'npm');
  assert.deepEqual(npms.map((p) => p.transport.type), ['stdio', 'streamable-http']);
  for (const p of npms) assert.equal(p.version, pkg.version);
  const http = npms[1];
  assert.equal(http.transport.url, 'http://127.0.0.1:{--port}/mcp');
  assert.ok(http.packageArguments.some((a) => a.value === '--http'));
  assert.equal(http.packageArguments.find((a) => a.name === '--port').default, '3333');
  for (const p of [pkg.repository, ...['sdk-js'].map((d) => json(REPO_ROOT, 'packages', d, 'package.json').repository)]) {
    assert.equal(p.url, 'git+https://github.com/mapdove/developers.git');
  }
  assert.ok(server.description.length <= 100, `server.json description is ${server.description.length} characters`);
  assert.match(read(PKG, 'src', 'upstream.ts'), new RegExp(`VERSION = '${pkg.version.replace(/\./g, '\\.')}'`));
  assert.equal(json(PKG, 'mcpb', 'manifest.json').version, pkg.version);
});

test('the Claude Code plugin points at the hosted server and its skills use real tools', () => {
  const plugin = join(REPO_ROOT, 'integrations', 'claude-code-plugin');
  assert.deepEqual(json(plugin, '.mcp.json'), { mcpServers: { mapdove: { type: 'http', url: 'https://api.mapdove.com/mcp' } } });
  const names = new Set(readCatalog().map((t) => t.name));
  const marketplace = json(REPO_ROOT, '.claude-plugin', 'marketplace.json');
  assert.equal(marketplace.plugins[0].source, './integrations/claude-code-plugin');
  for (const skill of ['site-check', 'market-brief', 'compare-sites']) {
    const text = read(plugin, 'skills', skill, 'SKILL.md');
    const allowed = text.match(/^allowed-tools: (.+)$/m)[1].split(',').map((s) => s.trim());
    const allowedNames = allowed.map((a) => {
      const m = a.match(/^mcp__plugin_mapdove_mapdove__([a-z_]+)$/);
      assert.ok(m && names.has(m[1]), `${skill}: ${a}`);
      return m[1];
    });
    // Exactly the tools the skill's steps name: none it uses is missing (a prompt mid-skill), none extra.
    const body = text.slice(text.indexOf('\n---', 3));
    const used = [...new Set([...body.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]).filter((n) => names.has(n)))];
    assert.deepEqual([...allowedNames].sort(), used.sort(), `${skill}: allowed-tools vs the tools its steps use`);
    assert.match(text, /modeled estimate/i, skill);
  }
  const siteCheck = read(plugin, 'skills', 'site-check', 'SKILL.md');
  assert.match(siteCheck, /sum of modeled visits/);
  assert.match(siteCheck, /Never call it foot traffic, people, visitors or\s+a head count/);
});

test('the agent kits share one formatter and the same wording', () => {
  const int = (...p) => read(REPO_ROOT, 'integrations', ...p);
  // The two Python packages ship separately, so each has its own copy: they must stay identical.
  assert.equal(int('openai-agents/src/mapdove_openai_agents/_format.py'), int('langchain-python/src/langchain_mapdove/_format.py'));
  const sources = [
    int('langchain-python/src/langchain_mapdove/tools.py'),
    int('openai-agents/src/mapdove_openai_agents/tools.py'),
    int('langchain-js/src/tools.ts'),
  ];
  for (const s of sources) {
    for (const phrase of [
      'nearby_visits is the sum of modeled visits to the places within the radius',
      'never foot traffic or a count of',
      'Report the verdict and confidence exactly as returned',
      'never estimate them and never advise leasing versus buying',
      'Uses one analysis. Evaluates one site for a concept',
    ]) {
      assert.ok(s.replace(/["'`]\s*(\+|\n)\s*["'`]?/g, '').replace(/\s+/g, ' ').includes(phrase), phrase);
    }
  }
  // Coordinates keep their precision in every formatter.
  assert.match(int('langchain-js/src/format.ts'), /COORD_KEYS/);
  assert.match(int('langchain-python/src/langchain_mapdove/_format.py'), /COORD_KEYS/);
});

test('hard-coded hosts match packages/shared/src/brand.ts', mainOnly, () => {
  // The published packages can't import the internal @mapspot/shared package, so they repeat these values.
  const brand = read(REPO_ROOT, 'packages/shared/src/brand.ts');
  const siteUrl = brand.match(/siteUrl: '([^']+)'/)[1];
  const apiUrl = brand.match(/apiUrl: '([^']+)'/)[1];
  assert.ok(read(PKG, 'src', 'config.ts').includes(`DEFAULT_API_URL = '${apiUrl}'`));
  assert.ok(read(PKG, 'src', 'proxy.ts').includes(`websiteUrl: '${siteUrl}'`));
  assert.equal(decodeURIComponent(installLinks().cursor).includes(Buffer.from(JSON.stringify({ url: `${apiUrl}/mcp` })).toString('base64')), true);
  assert.ok(read(REPO_ROOT, 'integrations/openai-agents/src/mapdove_openai_agents/tools.py').includes(`MCP_URL = "${apiUrl}/mcp"`));
});
