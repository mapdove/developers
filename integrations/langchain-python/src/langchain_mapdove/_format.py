"""Tool output for a model: MapDove's JSON without map geometry, long lists capped, within a size budget."""
from __future__ import annotations

import json
from typing import Any, Optional

from mapdove import MapDoveError

#: Keys holding map geometry or per-cell layers: large and useless to a model.
DROP_KEYS = frozenset({"geometry", "geojson", "footprint", "features", "bbox_geojson", "bbox"})
#: Time series (oldest first): when one is cut, its most recent items are kept.
TAIL_KEYS = frozenset({"weeks", "series", "trend", "benchmark", "daily"})
#: Coordinates keep 6 decimals (about 0.1 m): the model passes them on to analyses, and rounding a longitude like
#: -122.4194 to -122.4 would move the site by kilometers.
COORD_KEYS = frozenset({"lng", "lat", "lon", "longitude", "latitude", "center", "coordinates"})
#: Budget for one tool result, in characters of JSON.
MAX_CHARS = 12_000

MODELED_NOTE = "Visit figures are modeled estimates, not measurements."


def _shrink(v: Any, max_items: int, tail: bool = False, depth: int = 0, coord: bool = False) -> Any:
    if isinstance(v, dict):
        return {k: (None if depth > 8 else _shrink(x, max_items, k in TAIL_KEYS, depth + 1, coord or k in COORD_KEYS))
                for k, x in v.items() if k not in DROP_KEYS}
    if isinstance(v, list):
        items = v[-max_items:] if tail else v[:max_items]
        out = [_shrink(x, max_items, False, depth + 1, coord) for x in items]
        omitted = len(v) - len(items)
        if omitted > 0:
            note = {"omitted_items": omitted, "kept": "most recent" if tail else "first"}
            out = [note, *out] if tail else [*out, note]
        return out
    if isinstance(v, float):
        if coord:
            return round(v, 6)
        return round(v, 1) if abs(v) >= 100 else round(v, 4)
    return v


def compact(value: Any) -> Any:
    """Drops geometry, caps long lists (noting how many items were left out) and rounds floats until the JSON fits
    :data:`MAX_CHARS`."""
    for n in (25, 12, 6, 3):
        out = _shrink(value, n)
        if len(json.dumps(out, ensure_ascii=False)) <= MAX_CHARS:
            return out
    return {"note": "The result was too large to show; narrow the question (fewer items, one city or category)."}


def to_text(value: Any, note: Optional[str] = MODELED_NOTE) -> str:
    """The tool's answer: compact JSON, followed by a note for the model."""
    text = json.dumps(compact(value), ensure_ascii=False, separators=(",", ":"))
    return f"{text}\n\n{note}" if note else text


def error_text(e: MapDoveError) -> str:
    """A failed call as the model should see it (plan limits and bad input are things it can explain or fix)."""
    hint = ""
    if e.status == 402:
        hint = " The workspace's plan doesn't include this, or a monthly allowance is used up."
    elif e.status in (401, 403):
        hint = " Check the MapDove API key (Settings → API keys)."
    elif e.status == 429:
        hint = " Rate limited: wait a minute, then try again."
    text = f"MapDove error {e.status} {e.code}: {e.message}".rstrip()
    # One period at the end; never touch the message's own text ("radius_m must be 100..1000").
    return (text if text.endswith((".", "!", "?")) else text + ".") + hint
