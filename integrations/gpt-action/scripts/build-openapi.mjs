#!/usr/bin/env node
// Builds integrations/gpt-action/openapi.yaml: a trimmed OpenAPI 3.1 document of MapDove's main read endpoints, for a
// ChatGPT custom GPT action (or any tool that imports OpenAPI) authenticated with an API key.
//
//   node scripts/build-openapi.mjs          write openapi.yaml
//   node scripts/build-openapi.mjs --check  fail when openapi.yaml is stale or an operation drifted from the API
//
// routes/openapi.rs only lists paths and summaries (request shapes live in docs/API.md), so the parameters are
// written here. They are checked against the API's own sources: every operation must exist in routes/openapi.rs and
// accept API keys, and every parameter must be a property of the matching tool in apps/api/src/assistant/tools.rs
// (the assistant and MCP tools are built from the same handler structs) or a listed REST-only extra.
//
// The public mirror (github.com/mapdove/developers) has no server source: there the checks use `api-ops.json` (the
// operations below as routes/openapi.rs lists them, written next to openapi.yaml in MapDove's main repository) and
// the MCP package's vendored catalog.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readToolDefs } from '../../../packages/mcp/scripts/catalog.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(HERE, '..', '..', '..');
const OUT = join(HERE, '..', 'openapi.yaml');
const OPS_JSON = join(HERE, '..', 'api-ops.json');
const OPENAPI_RS = 'apps/api/src/routes/openapi.rs';
const SERVER = 'https://api.mapdove.com';

// ---------------------------------------------------------------- sources

/** `{ "get /api/v1/places": { tag, summary, security } }` from routes/openapi.rs `OPS`. */
export function readOps(root = ROOT) {
  if (!existsSync(join(root, OPENAPI_RS))) return JSON.parse(readFileSync(OPS_JSON, 'utf8')).ops;
  const src = readFileSync(join(root, OPENAPI_RS), 'utf8');
  const re = /\(\s*"(get|post|put|patch|delete)",\s*"([^"]+)",\s*"([^"]+)",\s*"((?:[^"\\]|\\.)*)",\s*"([a-z]+)",?\s*\)/g;
  const ops = {};
  for (const m of src.matchAll(re)) ops[`${m[1]} ${m[2]}`] = { tag: m[3], summary: m[4], security: m[5] };
  if (Object.keys(ops).length < 50) throw new Error('routes/openapi.rs: OPS not found (has its layout changed?)');
  return ops;
}

/** `{ tool_name: Set(property names) }` from the shared parser of apps/api/src/assistant/tools.rs. */
export function readToolProps(root = ROOT) {
  return Object.fromEntries(readToolDefs(root).map((t) => [t.name, t.props]));
}

// ---------------------------------------------------------------- the document

const str = (description, extra = {}) => ({ type: 'string', description, ...extra });
const int = (description, extra = {}) => ({ type: 'integer', description, ...extra });
const num = (description, extra = {}) => ({ type: 'number', description, ...extra });
const q = (name, schema, required = false) => ({ name, in: 'query', required, description: schema.description, schema: strip(schema) });
const path = (name, schema) => ({ name, in: 'path', required: true, description: schema.description, schema: strip(schema) });
function strip(s) {
  const { description, ...rest } = s;
  return rest;
}

const CITY = 'Market slug from listCities, e.g. "austin". A market is a market area: the city and nearby suburbs.';
const CATEGORY = 'Category slug from listCategories, e.g. "coffee".';
const DATE = 'YYYY-MM-DD; omit from and to for the last 90 days of data.';
const POINT = 'Only coordinates the user typed or that came from a MapDove result: MapDove has no geocoder.';
const range = () => [q('from', str(`Start date, ${DATE}`, { format: 'date' })), q('to', str(`End date, ${DATE}`, { format: 'date' }))];
const MODELED = 'Visit figures are modeled estimates, not measurements.';

/**
 * The operations: [method, path, operationId, description, { tool, params?, body?, extras?, consequential }].
 * `tool` is the assistant tool whose properties the parameters are checked against; `extras` are REST-only names.
 */
export const OPERATIONS = [
  ['get', '/api/v1/cities', 'listCities', 'Find covered markets by name (q). Returns slug, name, region, country, currency, units, center [lng, lat] and population. Call first to turn a place name into a market slug.',
    { tool: 'list_cities', extras: ['limit'], params: [q('q', str('City, county or area name, e.g. "austin" or "portland or".')), q('limit', int('Matches to return, 1-100: send 20. Without q and limit the API returns every market (thousands), too large for an action.', { minimum: 1, maximum: 100, default: 20 }), true)] }],
  ['get', '/api/v1/categories', 'listCategories', 'List place categories (slug, name, number of places), to map words like "gym" or "coffee shop" to a category slug.',
    { tool: 'list_categories', params: [] }],
  ['get', '/api/v1/brands', 'listBrands', 'List brands (slug, name, category, price tier, number of locations), optionally of one category.',
    { tool: 'list_brands', params: [q('category', str(CATEGORY))] }],
  ['get', '/api/v1/places', 'searchPlaces', `Places in a market by category, brand or name, sorted by modeled visits (default), change or name, with visits for the period, the previous period and change_pct. ${MODELED}`,
    { tool: 'search_places', extras: ['offset'], params: [q('city', str(CITY), true), q('category', str(CATEGORY)), q('brand', str('Brand slug from listBrands.')), q('q', str('Text to match in the place name.')),
      q('sort', str('visits (default), change or name.', { enum: ['visits', 'change', 'name'] })), q('limit', int('Places per page (default 100; ask for 10-25).', { minimum: 1, maximum: 500 })), q('offset', int('Skip this many places.', { minimum: 0 })), ...range()] }],
  ['get', '/api/v1/places/{id}', 'getPlace', `One place's profile and KPIs for the period: modeled visits, visitors, dwell time, year-over-year trend, category average, percentile in the market, busiest weekday and hour. ${MODELED}`,
    { tool: 'place_detail', pathAs: { id: 'place_id' }, params: [path('id', int('Place id from searchPlaces or rankings.')), ...range()] }],
  ['get', '/api/v1/market/{city}/overview', 'marketOverview', `A market's overview: total modeled visits and change, share by category, weekly trend, neighborhoods, and the fastest rising and falling places. ${MODELED}`,
    { tool: 'market_overview', params: [path('city', str(CITY)), ...range()] }],
  ['get', '/api/v1/rankings', 'rankings', `Rank one category's places in a market by modeled visits for the period (rank, visits, change_pct, average daily visits, brand, neighborhood). ${MODELED}`,
    { tool: 'rankings', params: [q('city', str(CITY), true), q('category', str(CATEGORY), true), q('limit', int('Places (default 50; ask for 10-25).', { minimum: 1, maximum: 500 })), ...range()] }],
  ['get', '/api/v1/market/{city}/share', 'marketShare', `Each brand's share of one category's modeled visits in a market, the previous period's share and the change, with a share trend by week or month. ${MODELED}`,
    { tool: 'market_share', params: [path('city', str(CITY)), q('category', str(`${CATEGORY} Default: the market's largest branded category.`)), q('granularity', str('Trend buckets: week (default) or month.', { enum: ['week', 'month'] })),
      q('limit', int('Brands listed (default 10, max 50).', { minimum: 1, maximum: 50 })), ...range()] }],
  ['post', '/api/v1/sdss/site-check', 'siteCheck',
    'Uses one analysis. Checks one site for a concept: modeled visits to nearby places (summed over places, not people), road traffic (US), residents, income, workers, competition and more vs. the market, with a rule-based verdict and confidence. Zoning, ownership, parcel price, lease comps: not covered.',
    { tool: 'site_check', consequential: true, body: {
      type: 'object', required: ['category'], additionalProperties: false,
      properties: {
        category: str(`The concept. ${CATEGORY}`),
        place_id: int('An existing place to check (or give city, lng and lat).'),
        city: str(`With lng and lat for a point. ${CITY}`),
        lng: num(`Longitude. ${POINT}`), lat: num(`Latitude. ${POINT}`),
        radius_m: num('Radius in meters, 100-1000 (default 500).', { minimum: 100, maximum: 1000 }),
      } } }],
  ['post', '/api/v1/sdss/huff', 'huffForecast', `Uses one analysis. Huff gravity-model forecast for a new store of a category at a point: expected modeled visits, market share and the competitors it would draw from. ${MODELED}`,
    { tool: 'huff_forecast', consequential: true, body: {
      type: 'object', required: ['city', 'category', 'lng', 'lat'], additionalProperties: false,
      properties: {
        city: str(CITY), category: str(CATEGORY), lng: num(`Longitude. ${POINT}`), lat: num(`Latitude. ${POINT}`),
        sqft: num('Store size in square feet (optional).', { minimum: 100, maximum: 2000000 }),
        brand_strength: num('0.6-1.5, default 1.', { minimum: 0.6, maximum: 1.5 }),
      } } }],
  ['post', '/api/v1/sdss/catchment', 'catchment', 'Uses one analysis. Demographics within 1 to 4 rings around a point (population, households, income, age, education, daytime population): distances in km or mi, or drive minutes (unit "min").',
    { tool: 'catchment', consequential: true, body: {
      type: 'object', required: ['lng', 'lat', 'rings', 'unit'], additionalProperties: false,
      properties: {
        lng: num(`Longitude. ${POINT}`), lat: num(`Latitude. ${POINT}`),
        rings: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'number', exclusiveMinimum: 0 }, description: 'Ring sizes, e.g. [1, 3, 5].' },
        unit: str('km, mi or min (drive minutes).', { enum: ['km', 'mi', 'min'] }),
      } } }],
];

export function buildDocument(root = ROOT) {
  const ops = readOps(root);
  const toolProps = readToolProps(root);
  const paths = {};
  for (const [method, p, operationId, description, o] of OPERATIONS) {
    const op = ops[`${method} ${p}`];
    if (!op) throw new Error(`${method.toUpperCase()} ${p} is not in routes/openapi.rs`);
    if (op.security !== 'any') throw new Error(`${method.toUpperCase()} ${p} does not accept API keys (security "${op.security}")`);
    if (description.length > 300) throw new Error(`${operationId}: description over 300 characters (${description.length})`);
    const allowed = toolProps[o.tool];
    if (!allowed) throw new Error(`${operationId}: no tool ${o.tool} in assistant/tools.rs`);
    const names = [...(o.params ?? []).map((x) => o.pathAs?.[x.name] ?? x.name), ...Object.keys(o.body?.properties ?? {})];
    for (const n of names) {
      if (!allowed.has(n) && !(o.extras ?? []).includes(n)) throw new Error(`${operationId}: parameter ${n} is not a property of tool ${o.tool}`);
    }
    for (const x of [...(o.params ?? []), ...Object.values(o.body?.properties ?? {}).map((s) => ({ description: s.description }))]) {
      if ((x.description ?? '').length > 700) throw new Error(`${operationId}: a parameter description is over 700 characters`);
    }
    const entry = {
      operationId,
      summary: op.summary,
      description,
      tags: [op.tag],
      ...(o.params?.length ? { parameters: o.params } : {}),
      ...(o.body ? { requestBody: { required: true, content: { 'application/json': { schema: o.body } } } } : {}),
      responses: {
        200: { description: 'OK', content: { 'application/json': { schema: { type: method === 'get' && /\/(cities|categories|brands|rankings)$/.test(p) ? 'array' : 'object' } } } },
        default: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
      'x-openai-isConsequential': Boolean(o.consequential),
    };
    paths[p] = { ...(paths[p] ?? {}), [method]: entry };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'MapDove',
      version: '1.0.0',
      description: 'Places, brands and markets with modeled foot traffic (modeled estimates, not measurements), trade areas, demographics and site selection. Generated by integrations/gpt-action/scripts/build-openapi.mjs; full contract: docs/API.md.',
    },
    servers: [{ url: SERVER }],
    security: [{ apiKey: [] }],
    paths,
    components: {
      securitySchemes: {
        apiKey: { type: 'http', scheme: 'bearer', description: 'A MapDove API key (ms_live_…, Settings → API keys). Each request counts one API call; site analyses also count one analysis.' },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } } } },
        },
      },
    },
  };
}

// ---------------------------------------------------------------- YAML (block style; every string JSON-quoted)

const key = (k) => (/^[A-Za-z_$][\w$.-]*$/.test(k) ? k : JSON.stringify(k));
const scalar = (v) => (typeof v === 'string' ? JSON.stringify(v) : v === null ? 'null' : String(v));

export function toYaml(v, indent = 0) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    return v
      .map((x) => {
        if (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length) {
          const inner = toYaml(x, indent + 2).replace(/^ +/, '');
          return `${pad}- ${inner}`;
        }
        return `${pad}- ${x && typeof x === 'object' ? toYaml(x, indent + 2) : scalar(x)}`;
      })
      .join('\n');
  }
  if (v && typeof v === 'object') {
    const entries = Object.entries(v);
    if (!entries.length) return '{}';
    return entries
      .map(([k, x]) => {
        if (x && typeof x === 'object' && (Array.isArray(x) ? x.length : Object.keys(x).length)) {
          return `${pad}${key(k)}:\n${toYaml(x, indent + 2)}`;
        }
        return `${pad}${key(k)}: ${x && typeof x === 'object' ? toYaml(x) : scalar(x)}`;
      })
      .join('\n');
  }
  return scalar(v);
}

export function render(root = ROOT) {
  return `# Generated by scripts/build-openapi.mjs from apps/api/src/routes/openapi.rs and assistant/tools.rs: don't edit.\n${toYaml(buildDocument(root))}\n`;
}

/** `api-ops.json`: the entries of routes/openapi.rs that OPERATIONS uses (main repository only). */
export function renderOpsJson(root = ROOT) {
  const all = readOps(root);
  const ops = Object.fromEntries(OPERATIONS.map(([method, p]) => [`${method} ${p}`, all[`${method} ${p}`]]).filter(([, v]) => v).sort(([a], [b]) => a.localeCompare(b)));
  return JSON.stringify({ comment: "Generated by scripts/build-openapi.mjs from the API's routes/openapi.rs. Do not edit.", ops }, null, 2) + '\n';
}

export const hasServerSource = (root = ROOT) => existsSync(join(root, OPENAPI_RS));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = [[OUT, render()], ...(hasServerSource() ? [[OPS_JSON, renderOpsJson()]] : [])];
  if (process.argv.includes('--check')) {
    for (const [file, text] of files) {
      let current = '';
      try {
        current = readFileSync(file, 'utf8');
      } catch {
        // missing counts as stale
      }
      if (current !== text) {
        console.error(`${file} is stale: run \`node integrations/gpt-action/scripts/build-openapi.mjs\``);
        process.exit(1);
      }
    }
  } else {
    for (const [file, text] of files) {
      writeFileSync(file, text);
      console.log(`Wrote ${file}`);
    }
  }
}
