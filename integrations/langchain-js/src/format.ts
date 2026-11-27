// Tool output for a model: MapDove's JSON without map geometry, long lists capped, within a size budget.
import { MapDoveError } from '@mapdove/sdk';

/** Keys holding map geometry or per-cell layers: large and useless to a model. */
const DROP_KEYS = new Set(['geometry', 'geojson', 'footprint', 'features', 'bbox_geojson', 'bbox']);
/** Time series (oldest first): when one is cut, its most recent items are kept. */
const TAIL_KEYS = new Set(['weeks', 'series', 'trend', 'benchmark', 'daily']);
/**
 * Coordinates keep 6 decimals (about 0.1 m): the model passes them on to analyses, and rounding a longitude like
 * -122.4194 to -122.4 would move the site by kilometers.
 */
const COORD_KEYS = new Set(['lng', 'lat', 'lon', 'longitude', 'latitude', 'center', 'coordinates']);
/** Budget for one tool result, in characters of JSON. */
export const MAX_CHARS = 12_000;

export const MODELED_NOTE = 'Visit figures are modeled estimates, not measurements.';

function shrink(v: unknown, maxItems: number, tail = false, depth = 0, coord = false): unknown {
  if (Array.isArray(v)) {
    const items = tail ? v.slice(-maxItems) : v.slice(0, maxItems);
    const out = items.map((x) => shrink(x, maxItems, false, depth + 1, coord));
    const omitted = v.length - items.length;
    if (omitted > 0) {
      const note = { omitted_items: omitted, kept: tail ? 'most recent' : 'first' };
      if (tail) out.unshift(note);
      else out.push(note);
    }
    return out;
  }
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (DROP_KEYS.has(k)) continue;
      out[k] = depth > 8 ? null : shrink(x, maxItems, TAIL_KEYS.has(k), depth + 1, coord || COORD_KEYS.has(k));
    }
    return out;
  }
  if (typeof v === 'number' && !Number.isInteger(v)) {
    if (coord) return Math.round(v * 1e6) / 1e6;
    return Math.abs(v) >= 100 ? Math.round(v * 10) / 10 : Math.round(v * 10_000) / 10_000;
  }
  return v;
}

/** Drops geometry, caps long lists (noting how many items were left out) and rounds until the JSON fits. */
export function compact(value: unknown): unknown {
  for (const n of [25, 12, 6, 3]) {
    const out = shrink(value, n);
    if (JSON.stringify(out).length <= MAX_CHARS) return out;
  }
  return { note: 'The result was too large to show; narrow the question (fewer items, one city or category).' };
}

/** The tool's answer: compact JSON, followed by a note for the model. */
export function toText(value: unknown, note: string | null = MODELED_NOTE): string {
  const text = JSON.stringify(compact(value) ?? null);
  return note ? `${text}\n\n${note}` : text;
}

/** A failed call as the model should see it (plan limits and bad input are things it can explain or fix). */
export function errorText(e: MapDoveError): string {
  const hint =
    e.status === 402
      ? " The workspace's plan doesn't include this, or a monthly allowance is used up."
      : e.status === 401 || e.status === 403
        ? ' Check the MapDove API key (Settings → API keys).'
        : e.status === 429
          ? ' Rate limited: wait a minute, then try again.'
          : '';
  const text = `MapDove error ${e.status} ${e.code}: ${e.message}`.trimEnd();
  // One period at the end; never touch the message's own text ("radius_m must be 100..1000").
  return (/[.!?]$/.test(text) ? text : `${text}.`) + hint;
}
