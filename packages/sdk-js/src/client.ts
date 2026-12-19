import { Http, type ClientOptions, type Query } from './http.ts';
import type {
  AgentAskBody, AgentAskResponse, Alert, ApiKeyIdentity, AreaAnalysis, ExportSchedule, Hook, HookBody, NotificationEvent, WebhookEvent, AreaBody, Brand, BrandHistory, BrandPerformance, Catchment, Category, CategoryShare, City,
  BrandAffinityResult, CityDetail, CompareSitesResult, CrossShop, DatasetInfo, Granularity, HexProps, HuffResult,
  Journeys, MarketExportDataset, MarketExportFormat, MarketHistory, MarketOverview, MarketProfile, Migration,
  MigrationDirection, ParcelAt, ParcelSources, PlaceAffinity, PlaceDetail, PlaceHistory, PlacesGeojson, PlaceSummary, Plan, Project,
  ProjectKind, PublicTrends, Seasonality, Segment, SiteCheckBody, SiteCheckResult, SuitabilityResult, TenantGapsBody, TenantGapsResult, VisitorOrigin,
  VisitPoint, Weights, Workforce,
} from './types.gen.ts';

/** A date range, `YYYY-MM-DD`. Omitted: the latest 30 days the plan can see (docs/API.md "Date ranges"). */
export interface Range { from?: string; to?: string }
export interface Page { limit?: number; offset?: number }

export interface PlaceSearch extends Range, Page {
  /** Market slug (`austin`, `toronto-on`, `riyadh-sa`). Required. */
  city: string;
  category?: string;
  brand?: string;
  q?: string;
  /** minLng,minLat,maxLng,maxLat */
  bbox?: readonly [number, number, number, number];
  neighborhoods?: readonly number[];
  sort?: 'visits' | 'change' | 'name';
}

export interface VisitSeries { granularity: Granularity; series: VisitPoint[]; benchmark: VisitPoint[] }
export interface Hourly { matrix: number[][]; peak: { dow: number; hour: number } }
export interface TradeAreaResponse { summary: import('./types.gen.ts').TradeAreaSummary; geojson: GeoJSON.FeatureCollection }
export interface Comparison { places: PlaceSummary[]; series: Record<string, VisitPoint[]>; hourly: Record<string, number[]> }
export interface RankedPlace extends PlaceSummary { rank_in_category: number }
export interface NearbyPlace extends PlaceSummary { distance_km: number }

export interface SuitabilityBody { city: string; category: string; weights: Weights; top_n?: number; min_spacing_km?: number }
export interface HuffBody { city: string; category: string; lng: number; lat: number; sqft?: number; brand_strength?: number }
export interface CatchmentBody { lng: number; lat: number; rings: number[]; unit: 'km' | 'mi' | 'min' }
export interface CompareSitesBody { city: string; category: string; sites: { label: string; lng: number; lat: number }[]; weights: Weights }
export interface WorkforceBody { city: string; lng: number; lat: number; radius_km?: number }
export interface ProjectBody { name: string; kind: ProjectKind; city_slug: string; params: Record<string, unknown>; result?: unknown; notes?: string }
export interface AlertBody { place_id: number; metric: Alert['metric']; direction: Alert['direction']; threshold_pct: number }

export interface MarketExport extends Range {
  /** `places` (default: every place with its modeled visits over the range), `hexes` or `neighborhoods`. */
  dataset?: MarketExportDataset;
}

/**
 * The token of a scheduled export's signed link: the whole link as it arrived by email, Slack or webhook
 * (`https://api.mapdove.com/api/v1/exports/download?token=…`), or the token alone.
 */
export function linkToken(linkOrToken: string): string {
  const v = linkOrToken.trim();
  if (!/^https?:\/\//i.test(v)) return v;
  const u = new URL(v);
  if (!u.pathname.endsWith('/exports/download')) throw new TypeError('not a MapDove export link (…/api/v1/exports/download?token=…)');
  const t = u.searchParams.get('token');
  if (!t) throw new TypeError('the export link has no token');
  return t;
}

const enc = encodeURIComponent;

/**
 * The MapDove API client. Every method returns the endpoint's JSON as documented in docs/API.md; visit figures are
 * modeled estimates, not measurements.
 *
 * ```ts
 * const md = new MapDove({ apiKey: process.env.MAPDOVE_API_KEY! });
 * const { items } = await md.places.search({ city: 'austin', category: 'coffee', limit: 10 });
 * ```
 */
export class MapDove {
  /** Low-level access: `md.http.request('GET', '/path', { query })` for endpoints without a helper. */
  readonly http: Http;

  constructor(options: ClientOptions) {
    this.http = new Http(options);
  }

  private get<T>(path: string, query?: Query, signal?: AbortSignal) {
    return this.http.request<T>('GET', path, { query, signal });
  }
  private post<T>(path: string, body: unknown, signal?: AbortSignal) {
    return this.http.request<T>('POST', path, { body, signal });
  }

  /** Who the API key acts as (workspace, member, key). Not metered: a connection test. */
  me() { return this.get<ApiKeyIdentity>('/me'); }
  /** Data provenance: synthetic demo data or open data, with sources and licences. */
  dataset() { return this.get<DatasetInfo>('/dataset'); }
  /** The plan catalogue and limits. */
  plans() { return this.get<Plan[]>('/plans'); }

  readonly cities = {
    /** Every market, or a search (`q`: every word must match; largest first). */
    list: (o: { q?: string; limit?: number } = {}) => this.get<City[]>('/cities', o),
    get: (slug: string) => this.get<CityDetail>(`/cities/${enc(slug)}`),
    /** The demographic hexagon grid (GeoJSON, properties: HexProps). */
    hexes: (slug: string) => this.get<GeoJSON.FeatureCollection<GeoJSON.Polygon, HexProps>>(`/cities/${enc(slug)}/hexes`),
    neighborhoods: (slug: string) => this.get<GeoJSON.FeatureCollection>(`/cities/${enc(slug)}/neighborhoods`),
    /**
     * A whole market as CSV (paid plans; one call counts one export). Returns the streamed Response: read it with
     * `await res.text()`, or pipe `res.body` to a file (see the README). National markets have ~170k places.
     */
    exportCsv: (slug: string, o: MarketExport = {}, signal?: AbortSignal) =>
      this.http.request<Response>('GET', `/cities/${enc(slug)}/export.csv`, { query: { ...o }, raw: true, signal }),
    /** The same export as one GeoJSON FeatureCollection (streamed Response; parse with `await res.json()`). */
    exportGeojson: (slug: string, o: MarketExport = {}, signal?: AbortSignal) =>
      this.http.request<Response>('GET', `/cities/${enc(slug)}/export.geojson`, { query: { ...o }, raw: true, signal }),
    /** The same export as newline-delimited GeoJSON features, for markets too big for one document: read it with `ndjsonFeatures(res)`. */
    exportNdjson: (slug: string, o: MarketExport = {}, signal?: AbortSignal) =>
      this.http.request<Response>('GET', `/cities/${enc(slug)}/export.ndjson`, { query: { ...o }, raw: true, signal }),
    /** The same export as a formatted Excel workbook (Summary sheet + the rows; built, then sent: an `.xlsx` Response, read it with `await res.arrayBuffer()`). */
    exportXlsx: (slug: string, o: MarketExport = {}, signal?: AbortSignal) =>
      this.http.request<Response>('GET', `/cities/${enc(slug)}/export.xlsx`, { query: { ...o }, raw: true, signal }),
    /** Any export format: `csv` (default), `geojson`, `ndjson` or `xlsx`. */
    export: (slug: string, o: MarketExport & { format?: MarketExportFormat } = {}, signal?: AbortSignal) => {
      const { format = 'csv', ...rest } = o;
      return this.http.request<Response>('GET', `/cities/${enc(slug)}/export.${format}`, { query: { ...rest }, raw: true, signal });
    },
    /** Where the market's visitors come from: local residents, other markets, travellers (modeled shares). */
    visitorOrigin: (slug: string) => this.get<VisitorOrigin>(`/cities/${enc(slug)}/visitor-origin`),
  };

  /**
   * Scheduled exports arrive as signed links. `exports.download(link)` fetches the file (streamed Response) the way a
   * script should: straight away (`download=1`), from this client's API host, without sending the API key (the
   * link's token authorizes it). Each download counts one export of the workspace; an expired link answers
   * `410 link_expired`, a forged one `403 link_invalid`.
   */
  readonly exports = {
    download: (linkOrToken: string, signal?: AbortSignal) =>
      this.http.request<Response>('GET', '/exports/download', { query: { token: linkToken(linkOrToken), download: 1 }, raw: true, noAuth: true, signal }),
    /** The workspace's scheduled exports (created in the app). */
    schedules: () => this.get<ExportSchedule[]>('/exports/schedules'),
    /**
     * Sends a fresh signed link of a scheduled export now, as an `export.ready` event to the workspace's channels
     * and hooks (the schedule doesn't move). The key's member must be an owner or admin. Never retried.
     */
    send: (scheduleId: string) => this.post<{ channels: number }>(`/exports/schedules/${enc(scheduleId)}/send`, undefined),
  };

  /**
   * REST hooks: webhook subscriptions made with an API key (each is a webhook notification channel and counts
   * towards the plan's `notification_channels`). Not metered. The create response's `secret` signs
   * `X-MapDove-Signature` and is shown only there.
   */
  readonly hooks = {
    list: () => this.get<Hook[]>('/hooks'),
    create: (b: HookBody) => this.post<Hook>('/hooks', b),
    delete: (id: string) => this.http.request<void>('DELETE', `/hooks/${enc(id)}`),
    /** Example events in the webhook body shape (`sample: true`), for setting a trigger up. */
    samples: (event: NotificationEvent) => this.get<WebhookEvent[]>('/hooks/samples', { event }),
  };

  /**
   * The Ask API: a plain-language question to MapDove's AI assistant, answered from MapDove's analyses (read tools
   * only; it never changes anything). Pro, Business and Enterprise plans. Each ask uses one assistant message of the
   * monthly allowance (given back when no answer comes out) plus the analyses its tools use, and no API call, so it
   * is never retried. A turn can take up to 150 s: the request waits up to `timeoutMs` (default 180 000).
   *
   * ```ts
   * const r = await md.agent.ask({ question: 'Which coffee chains grew fastest in Austin last quarter?' });
   * console.log(r.answer, r.tools.map((t) => t.name));
   * await md.agent.ask({ question: 'And in Dallas?', conversation_id: r.conversation_id });
   * ```
   */
  readonly agent = {
    ask: (b: Omit<AgentAskBody, 'stream'>, o: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
      this.http.request<AgentAskResponse>('POST', '/agent/ask', { body: { ...b, stream: false }, signal: o.signal, timeoutMs: o.timeoutMs ?? 180_000 }),
    /** Deletes a conversation this key started (and everything in it). */
    deleteConversation: (id: string) => this.http.request<void>('DELETE', `/agent/conversations/${enc(id)}`),
  };

  /** Public market facts (census and places, no visits of single places). No plan allowance is used. */
  publicMarkets() { return this.get<MarketProfile[]>('/public/markets'); }
  /** Public chain and category trends per country (indexes of modeled visits, never totals or single places). */
  publicTrends() { return this.get<PublicTrends>('/public/trends'); }

  readonly categories = { list: () => this.get<Category[]>('/categories') };
  readonly segments = { list: () => this.get<Segment[]>('/segments') };

  readonly places = {
    search: (o: PlaceSearch, signal?: AbortSignal) =>
      this.get<{ total: number; items: PlaceSummary[] }>('/places', { ...o }, signal),
    /**
     * Every matching place, page by page (`limit` per request, default 500, the maximum). Each page is one API
     * call.
     *
     * ```ts
     * for await (const p of md.places.iterate({ city: 'austin', category: 'coffee' })) console.log(p.name);
     * ```
     */
    iterate: (o: PlaceSearch) => this.paginate(o),
    geojson: (o: { city: string; category?: string | readonly string[]; brand?: string; neighborhoods?: readonly number[]; bbox?: readonly [number, number, number, number]; limit?: number }) =>
      this.get<PlacesGeojson>('/places/geojson', { ...o }),
    get: (id: number, r: Range = {}) => this.get<PlaceDetail>(`/places/${id}`, { ...r }),
    visits: (id: number, o: Range & { granularity?: Granularity } = {}) => this.get<VisitSeries>(`/places/${id}/visits`, { ...o }),
    history: (id: number, o: { months?: number } = {}) => this.get<PlaceHistory>(`/places/${id}/history`, { ...o }),
    hourly: (id: number, r: Range = {}) => this.get<Hourly>(`/places/${id}/hourly`, { ...r }),
    tradeArea: (id: number) => this.get<TradeAreaResponse>(`/places/${id}/trade-area`),
    crossShopping: (id: number, o: { limit?: number } = {}) => this.get<CrossShop[]>(`/places/${id}/cross-shopping`, { ...o }),
    nearby: (id: number, o: { radius_km?: number; category?: string } = {}) => this.get<NearbyPlace[]>(`/places/${id}/nearby`, { ...o }),
    workforce: (id: number, o: { radius_km?: number } = {}) => this.get<Workforce>(`/places/${id}/workforce`, { ...o }),
    seasonality: (id: number, o: Range & { threshold?: number } = {}) => this.get<Seasonality>(`/places/${id}/seasonality`, { ...o }),
    /** Daily visits of one place as CSV (paid plans; one export). Returns the streamed Response. */
    exportCsv: (id: number, r: Range = {}, signal?: AbortSignal) =>
      this.http.request<Response>('GET', `/places/${id}/export.csv`, { query: { ...r }, raw: true, signal }),
    /** Daily visits of one place as a formatted Excel workbook (paid plans; one export). Returns the Response (`await res.arrayBuffer()`). */
    exportXlsx: (id: number, r: Range = {}, signal?: AbortSignal) =>
      this.http.request<Response>('GET', `/places/${id}/export.xlsx`, { query: { ...r }, raw: true, signal }),
    compare: (ids: readonly number[], o: Range & { granularity?: Granularity } = {}) =>
      this.get<Comparison>('/compare', { ids, ...o }),
    /** Where the place's visitors go before and after their visit the same day (modeled). */
    journeys: (id: number, o: { limit?: number } = {}) => this.get<Journeys>(`/places/${id}/journeys`, { ...o }),
    /** Brands the place's visitors over-index on, with `lift` against the market (modeled). */
    affinity: (id: number, o: { limit?: number } = {}) => this.get<PlaceAffinity>(`/places/${id}/affinity`, { ...o }),
    /** Shares of local residents, residents of other markets and travellers among the place's visitors (modeled). */
    visitorOrigin: (id: number) => this.get<VisitorOrigin>(`/places/${id}/visitor-origin`),
  };

  readonly market = {
    overview: (city: string, r: Range = {}) => this.get<MarketOverview>(`/market/${enc(city)}/overview`, { ...r }),
    history: (city: string, o: { months?: number } = {}) => this.get<MarketHistory>(`/market/${enc(city)}/history`, { ...o }),
    share: (city: string, o: Range & { category?: string; neighborhoods?: readonly number[]; granularity?: 'week' | 'month'; limit?: number } = {}) =>
      this.get<CategoryShare>(`/market/${enc(city)}/share`, { ...o }),
    seasonality: (city: string, o: Range & { category?: string; brand?: string; threshold?: number } = {}) =>
      this.get<Seasonality>(`/market/${enc(city)}/seasonality`, { ...o }),
    /** US markets only (US Census ACS county-to-county flows); elsewhere `available: false`. */
    migration: (city: string, o: { direction?: MigrationDirection; limit?: number } = {}) =>
      this.get<Migration>(`/market/${enc(city)}/migration`, { ...o }),
    rankings: (o: Range & { city: string; category: string; neighborhoods?: readonly number[]; limit?: number }) =>
      this.get<RankedPlace[]>('/rankings', { ...o }),
  };

  readonly brands = {
    list: (o: { category?: string } = {}) => this.get<Brand[]>('/brands', o),
    performance: (slug: string, r: Range = {}) => this.get<BrandPerformance>(`/brands/${enc(slug)}/performance`, { ...r }),
    history: (slug: string, o: { months?: number; city?: string } = {}) => this.get<BrandHistory>(`/brands/${enc(slug)}/history`, { ...o }),
    /** Brands this brand's visitors over-index on in one market (`city` is required). */
    affinity: (slug: string, o: { city: string; limit?: number }) => this.get<BrandAffinityResult>(`/brands/${enc(slug)}/affinity`, { ...o }),
  };

  /** Site-selection analyses. Each counts one analysis against the plan's monthly allowance. */
  readonly analyses = {
    suitability: (b: SuitabilityBody, signal?: AbortSignal) => this.post<SuitabilityResult>('/sdss/suitability', b, signal),
    huff: (b: HuffBody, signal?: AbortSignal) => this.post<HuffResult>('/sdss/huff', b, signal),
    catchment: (b: CatchmentBody, signal?: AbortSignal) => this.post<{ rings: Catchment[] }>('/sdss/catchment', b, signal),
    compareSites: (b: CompareSitesBody, signal?: AbortSignal) => this.post<CompareSitesResult>('/sdss/compare-sites', b, signal),
    workforce: (b: WorkforceBody, signal?: AbortSignal) => this.post<Workforce>('/sdss/workforce', b, signal),
    area: (b: AreaBody, signal?: AbortSignal) => this.post<AreaAnalysis>('/sdss/area', b, signal),
    tenantGaps: (b: TenantGapsBody, signal?: AbortSignal) => this.post<TenantGapsResult>('/sdss/tenant-gaps', b, signal),
    /** A checklist for one site and concept, benchmarked against its market, with a deterministic verdict and confidence. */
    siteCheck: (b: SiteCheckBody, signal?: AbortSignal) => this.post<SiteCheckResult>('/sdss/site-check', b, signal),
  };

  /** Land parcels from the open cadastres (docs/API.md "Land parcels"); not analyses. */
  readonly parcels = {
    /** Loaded cadastres with their vector tile URL templates. Tiles are binary MVT for map renderers (point MapLibre or a
     * GIS client at the template with your key), so the SDK has no per-tile helper. */
    sources: () => this.get<ParcelSources>('/parcels/sources'),
    /** The parcel at a point; `available: false` outside every loaded cadastre. */
    at: (lng: number, lat: number) => this.get<ParcelAt>('/parcels/at', { lng, lat }),
  };

  readonly projects = {
    list: () => this.get<Project[]>('/projects'),
    get: (id: string) => this.get<Project>(`/projects/${enc(id)}`),
    create: (b: ProjectBody) => this.post<Project>('/projects', b),
    update: (id: string, b: Partial<Omit<ProjectBody, 'kind' | 'city_slug'>>) =>
      this.http.request<Project>('PATCH', `/projects/${enc(id)}`, { body: b }),
    delete: (id: string) => this.http.request<void>('DELETE', `/projects/${enc(id)}`),
  };

  readonly favorites = {
    list: () => this.get<PlaceSummary[]>('/favorites'),
    add: (placeId: number) => this.http.request<void>('PUT', `/favorites/${placeId}`),
    remove: (placeId: number) => this.http.request<void>('DELETE', `/favorites/${placeId}`),
  };

  readonly alerts = {
    list: () => this.get<Alert[]>('/alerts'),
    create: (b: AlertBody) => this.post<Alert>('/alerts', b),
    delete: (id: string) => this.http.request<void>('DELETE', `/alerts/${enc(id)}`),
  };

  private async *paginate(o: PlaceSearch): AsyncGenerator<PlaceSummary> {
    const limit = o.limit ?? 500;
    let offset = o.offset ?? 0;
    for (;;) {
      const page = await this.get<{ total: number; items: PlaceSummary[] }>('/places', { ...o, limit, offset });
      yield* page.items;
      offset += page.items.length;
      if (page.items.length < limit || offset >= page.total) return;
    }
  }
}
