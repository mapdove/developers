// LangChain.js tools over the MapDove client (@mapdove/sdk). Every call is one MapDove API call; the two analyses
// (mapdove_huff_forecast, mapdove_site_check) also use one analysis of the workspace's monthly allowance.
// Visit figures are modeled estimates, not measurements.
import { tool, type StructuredToolInterface } from '@langchain/core/tools';
import { MapDove, MapDoveError, type SiteCheckBody } from '@mapdove/sdk';
import { z } from 'zod';
import { MODELED_NOTE, errorText, toText } from './format.ts';

const DATE = 'YYYY-MM-DD (optional; omit both dates for the last 90 days of data)';
const CITY = 'Market slug from mapdove_list_cities, e.g. "austin". A market is a market area: the city and nearby suburbs.';
const CATEGORY = 'Category slug from mapdove_list_categories, e.g. "coffee" or "gym".';
const PLACE = 'Place id from mapdove_search_places or another MapDove result.';
const POINT = 'Only coordinates the user typed or that came from a MapDove result: MapDove has no geocoder.';

export const SITE_CHECK_NOTE =
  `${MODELED_NOTE} nearby_visits is the sum of modeled visits to the places within the radius (one person visiting ` +
  'several places counts more than once): call it modeled visits to nearby places, never foot traffic or a count of ' +
  'people. Report the verdict and confidence exactly as returned. Zoning, ownership, parcel price and lease comps ' +
  'are not covered: never estimate them and never advise leasing versus buying.';

const range = {
  from_date: z.string().optional().describe(`Start date, ${DATE}`),
  to_date: z.string().optional().describe(`End date, ${DATE}`),
};
const r = (a: { from_date?: string; to_date?: string }) => ({ from: a.from_date, to: a.to_date });

/** Runs a call and turns its result (or a MapDove error) into the tool's answer. */
async function answer(fn: () => Promise<unknown>, note: string | null = MODELED_NOTE): Promise<string> {
  try {
    return toText(await fn(), note);
  } catch (e) {
    if (e instanceof MapDoveError) return errorText(e);
    throw e;
  }
}

const strip = <T extends Record<string, unknown>>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null)) as T;

export const TOOL_NAMES = [
  'mapdove_list_cities', 'mapdove_list_categories', 'mapdove_search_places', 'mapdove_place_insights',
  'mapdove_market_overview', 'mapdove_rankings', 'mapdove_trade_area', 'mapdove_huff_forecast', 'mapdove_site_check',
] as const;
export type MapDoveToolName = (typeof TOOL_NAMES)[number];

/** MapDove's core tools on one client, in a stable order. */
export function createMapDoveTools(md: MapDove): StructuredToolInterface[] {
  return [
    tool(
      async ({ q }) => {
        const query = q?.trim();
        return answer(() => md.cities.list(query ? { q: query, limit: 20 } : { limit: 25 }), null);
      },
      {
        name: 'mapdove_list_cities',
        description:
          'Find the markets MapDove covers (every US metro and micro area and rural county, Canada, the UK, Australia, the UAE and the other Gulf states) by name. Returns slug, name, region, country, currency, units, center [lng, lat] and population. Call this first to turn a place name into a market slug.',
        schema: z.object({ q: z.string().optional().describe('City, county or area name, optionally with the state, e.g. "austin" or "portland or". Omit for the largest markets.') }),
      },
    ),
    tool(async () => answer(() => md.categories.list(), null), {
      name: 'mapdove_list_categories',
      description: 'List place categories (slug, name, number of places). Use it to map words like "gym" or "coffee shop" to a category slug.',
      schema: z.object({}),
    }),
    tool(
      async (a) =>
        answer(() => md.places.search({ city: a.city, q: a.q, category: a.category, brand: a.brand, sort: a.sort, limit: a.limit ?? 10, ...r(a) })),
      {
        name: 'mapdove_search_places',
        description:
          'Find places in a MapDove market, optionally by category, brand or name, sorted by modeled visits (default), visit change or name. Each place has id, name, address, category, brand, neighborhood, lng/lat, modeled visits for the period, the previous period and change_pct.',
        schema: z.object({
          city: z.string().describe(CITY),
          q: z.string().optional().describe('Text to match in the place name.'),
          category: z.string().optional().describe(CATEGORY),
          brand: z.string().optional().describe('Brand slug.'),
          sort: z.enum(['visits', 'change', 'name']).optional().describe('visits (default), change (fastest growing first) or name.'),
          limit: z.number().int().min(1).max(25).optional().describe('How many places, 1-25 (default 10).'),
          ...range,
        }),
      },
    ),
    tool(async (a) => answer(() => md.places.get(a.place_id, r(a))), {
      name: 'mapdove_place_insights',
      description:
        "One place's profile and KPIs for the period: modeled visits, visitors, frequency, dwell time, average daily visits, year-over-year trend, the category average, its percentile in the market, busiest weekday (0 = Sunday) and hour.",
      schema: z.object({ place_id: z.number().int().describe(PLACE), ...range }),
    }),
    tool(async (a) => answer(() => md.market.overview(a.city, r(a))), {
      name: 'mapdove_market_overview',
      description:
        "A market's overview for the period: total modeled visits and change, visits and share by category, weekly trend, visits by neighborhood, and the fastest rising and falling places.",
      schema: z.object({ city: z.string().describe(CITY), ...range }),
    }),
    tool(async (a) => answer(() => md.market.rankings({ city: a.city, category: a.category, limit: a.limit ?? 25, ...r(a) })), {
      name: 'mapdove_rankings',
      description:
        'Rank the places of one category in a market by modeled visits for the period: rank, visits, change_pct vs. the previous period, average daily visits, brand and neighborhood. Use it for "top" or "busiest" questions.',
      schema: z.object({
        city: z.string().describe(CITY),
        category: z.string().describe(CATEGORY),
        limit: z.number().int().min(1).max(50).optional().describe('How many places, 1-50 (default 25).'),
        ...range,
      }),
    }),
    tool(async ({ place_id }) => answer(async () => (await md.places.tradeArea(place_id)).summary), {
      name: 'mapdove_trade_area',
      description:
        "Where a place's modeled visitors come from: the area covering 85% of them, summarized as population, households, median income and age, education, distance (average and median), customer segments and top neighborhoods.",
      schema: z.object({ place_id: z.number().int().describe(PLACE) }),
    }),
    tool(async (a) => answer(() => md.analyses.huff(strip({ ...a }))), {
      name: 'mapdove_huff_forecast',
      description:
        'Uses one analysis. Huff gravity-model forecast for a new store of a category at a point: expected modeled visits, market share, and which existing competitors it would draw from.',
      schema: z.object({
        city: z.string().describe(CITY),
        category: z.string().describe(CATEGORY),
        lng: z.number().describe(`Longitude of the candidate store. ${POINT}`),
        lat: z.number().describe(`Latitude of the candidate store. ${POINT}`),
        sqft: z.number().min(100).max(2_000_000).optional().describe('Store size in square feet (optional).'),
        brand_strength: z.number().min(0.6).max(1.5).optional().describe('0.6-1.5, default 1 (optional).'),
      }),
    }),
    tool(
      async (a) => {
        if (a.place_id === undefined && (a.city === undefined || a.lng === undefined || a.lat === undefined)) {
          return 'Invalid arguments for mapdove_site_check: give place_id, or city with lng and lat.';
        }
        return answer(() => md.analyses.siteCheck(strip({ ...a }) as SiteCheckBody), SITE_CHECK_NOTE);
      },
      {
        name: 'mapdove_site_check',
        description:
          'Uses one analysis. Evaluates one site for a concept (a category, e.g. coffee for a café): an existing place (place_id) or a point (city, lng, lat). Returns a checklist within radius_m (default 500 m), each check benchmarked as a percentile against the same market with status good/warn/bad/not_covered and source kind measured or modeled: nearby_visits (the SUM of modeled visits to the places in range, not a count of people), road traffic (US only, measured), residents, household income, daytime workers, competition, complementary places, the nearest anchor, growth and modeled rent pressure; plus a deterministic verdict (proceed/caution/pass), a confidence 0-1 and recommended actions. Report the verdict and confidence as returned. Zoning, ownership history, parcel price and lease comps are always not_covered: never estimate them and never advise leasing versus buying.',
        schema: z.object({
          category: z.string().describe(`The concept, as a category slug. ${CATEGORY}`),
          place_id: z.number().int().optional().describe(`An existing place to check. ${PLACE}`),
          city: z.string().optional().describe(`With lng and lat, for a point. ${CITY}`),
          lng: z.number().optional().describe(`Longitude of the point. ${POINT}`),
          lat: z.number().optional().describe(`Latitude of the point. ${POINT}`),
          radius_m: z.number().min(100).max(1000).optional().describe('Radius in meters, 100-1000, default 500.'),
        }),
      },
    ),
  ];
}
