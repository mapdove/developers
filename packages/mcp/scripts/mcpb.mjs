#!/usr/bin/env node
// The Claude Desktop extension (.mcpb) of this package.
//
//   node scripts/mcpb.mjs sync    rewrite catalog.json (main repository only) and mcpb/manifest.json's tools and
//                                 version from the hosted catalogue
//   node scripts/mcpb.mjs check   fail when the manifest is stale (run by `pnpm test`)
//   node scripts/mcpb.mjs pack    bundle the server and write build/mapdove-<version>.mcpb (git-ignored)
//
// The bundle has no node_modules: esbuild inlines the server and its dependencies into server/index.js, so the
// extension needs only the Node runtime Claude Desktop ships with.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasServerSource, readCatalog, summary, writeCatalogJson } from './catalog.mjs';

const PKG_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = join(PKG_DIR, 'mcpb', 'manifest.json');
/** The MCPB CLI version the bundle is packed with (npm @anthropic-ai/mcpb). */
export const MCPB_CLI = '@anthropic-ai/mcpb@2.1.2';

/** Hand-written listings where the first sentence of the server's description says too little. */
const SHORT = {
  site_check:
    'Checks one site (a place or a point) for a concept: modeled visits to nearby places (summed over the places, not a count of people), road traffic (US), residents, income, daytime workers, competition and more, each ranked against the same market, with a rule-based verdict and confidence. Zoning, ownership, parcel price and lease comps are not covered.',
};

/** The manifest with the current tools and package version. */
export function expectedManifest() {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
  manifest.version = pkg.version;
  manifest.tools = readCatalog().map((t) => ({
    name: t.name,
    description: `${SHORT[t.name] ?? summary(t.description)}${t.metered ? ' Uses one analysis.' : ''}`,
  }));
  return manifest;
}

const serialize = (m) => JSON.stringify(m, null, 2) + '\n';

export function manifestIsCurrent() {
  return readFileSync(MANIFEST, 'utf8') === serialize(expectedManifest());
}

function pack() {
  const manifest = expectedManifest();
  if (!manifestIsCurrent()) throw new Error('mcpb/manifest.json is stale: run `node scripts/mcpb.mjs sync`');
  const build = join(PKG_DIR, 'build');
  const stage = join(build, 'mcpb');
  rmSync(stage, { recursive: true, force: true });
  mkdirSync(join(stage, 'server'), { recursive: true });
  execFileSync(
    'pnpm',
    ['exec', 'esbuild', 'src/index.ts', '--bundle', '--platform=node', '--format=esm', '--target=node18',
      `--outfile=${join(stage, 'server', 'index.js')}`, '--legal-comments=inline',
      // ESM bundles of CommonJS dependencies need a require().
      "--banner:js=import { createRequire as __mdCreateRequire } from 'node:module'; const require = __mdCreateRequire(import.meta.url);"],
    { cwd: PKG_DIR, stdio: 'inherit' },
  );
  // The bundle is ESM: without this, a Node older than 20.19 / 22.7 (no module syntax detection) reads index.js as
  // CommonJS and fails on its first import.
  writeFileSync(join(stage, 'server', 'package.json'), JSON.stringify({ type: 'module', private: true }, null, 2) + '\n');
  // Smoke test, in a folder outside this package (whose own package.json would hide a missing one): without a key the
  // server must start and exit with its own message, not a syntax or import error.
  const outside = mkdtempSync(join(tmpdir(), 'mapdove-mcpb-'));
  try {
    cpSync(join(stage, 'server'), outside, { recursive: true });
    const smoke = spawnSync(process.execPath, [join(outside, 'index.js')], { env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 10_000 });
    if (smoke.status !== 1 || !smoke.stderr.includes('MAPDOVE_API_KEY is required')) {
      throw new Error(`bundled server failed its smoke test (exit ${smoke.status}):\n${smoke.stderr}`);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
  writeFileSync(join(stage, 'manifest.json'), serialize(manifest));
  copyFileSync(join(PKG_DIR, 'mcpb', 'icon.png'), join(stage, 'icon.png'));
  copyFileSync(join(PKG_DIR, 'LICENSE'), join(stage, 'LICENSE'));
  const out = join(build, `mapdove-${manifest.version}.mcpb`);
  rmSync(out, { force: true });
  execFileSync('pnpm', ['dlx', MCPB_CLI, 'validate', join(stage, 'manifest.json')], { stdio: 'inherit' });
  execFileSync('pnpm', ['dlx', MCPB_CLI, 'pack', stage, out], { stdio: 'inherit' });
  console.log(`\nWrote ${out}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'sync') {
    if (hasServerSource()) {
      writeCatalogJson();
      console.log('catalog.json updated');
    }
    writeFileSync(MANIFEST, serialize(expectedManifest()));
    console.log('mcpb/manifest.json updated');
  } else if (cmd === 'check') {
    if (!manifestIsCurrent()) {
      console.error('mcpb/manifest.json is stale: run `pnpm --filter @mapdove/mcp mcpb:sync`');
      process.exit(1);
    }
  } else if (cmd === 'pack') {
    pack();
  } else {
    console.error('usage: node scripts/mcpb.mjs sync|check|pack');
    process.exit(2);
  }
}
