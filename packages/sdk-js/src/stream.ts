/// <reference types="geojson" />
/**
 * The lines of a streamed text response (a CSV export), decoded as UTF-8, without holding the whole file in memory.
 *
 * ```ts
 * const res = await md.cities.exportCsv('austin', { dataset: 'places' });
 * for await (const line of lines(res)) console.log(line);
 * ```
 */
export async function* lines(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        yield buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
      }
    }
    buf += dec.decode();
    if (buf) yield buf.replace(/\r$/, '');
  } finally {
    reader.releaseLock();
  }
}

/** Splits one CSV line into fields (RFC 4180 quoting; MapDove's exports quote any field with a comma or quote). */
export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * The rows of a streamed CSV export as objects keyed by the header line. Fields are strings, as in the file.
 * A field the API defused as a would-be spreadsheet formula keeps its leading apostrophe.
 */
export async function* csvRows(res: Response): AsyncGenerator<Record<string, string>> {
  let header: string[] | undefined;
  for await (const line of lines(res)) {
    if (!line) continue;
    const f = parseCsvLine(line);
    if (!header) { header = f; continue; }
    const row: Record<string, string> = {};
    header.forEach((h, i) => { row[h] = f[i] ?? ''; });
    yield row;
  }
}

/**
 * The features of a streamed NDJSON export (`cities.exportNdjson`), one parsed GeoJSON Feature at a time.
 *
 * ```ts
 * for await (const f of ndjsonFeatures(await md.cities.exportNdjson('new-york-ny'))) console.log(f.properties.name);
 * ```
 */
export async function* ndjsonFeatures<P = Record<string, unknown>>(res: Response): AsyncGenerator<GeoJSON.Feature<GeoJSON.Geometry, P>> {
  for await (const line of lines(res)) {
    if (line.trim()) yield JSON.parse(line) as GeoJSON.Feature<GeoJSON.Geometry, P>;
  }
}
