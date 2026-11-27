---
name: compare-sites
description: Compare 2 to 5 candidate sites for one business concept with MapDove - suitability score, Huff forecast of modeled visits and market share, catchment population, and optionally a full site check per site. Use when the user has several candidate locations and wants them ranked side by side.
argument-hint: "<concept> in <city>: <site 1>; <site 2>; ..."
allowed-tools: mcp__plugin_mapdove_mapdove__list_cities, mcp__plugin_mapdove_mapdove__list_categories, mcp__plugin_mapdove_mapdove__search_places, mcp__plugin_mapdove_mapdove__search, mcp__plugin_mapdove_mapdove__score_sites, mcp__plugin_mapdove_mapdove__site_check
---

# MapDove site comparison

Compare candidate sites for one concept in one market. The request: $ARGUMENTS

The MapDove tools come from this plugin's MCP server (`mapdove`). If they are missing, tell the user to run `/mcp`
and sign in to MapDove, then stop.

## Steps

1. `list_cities` → the market `slug`; `list_categories` → the concept's category slug.
2. Turn each site into a label and coordinates. Use only coordinates the user typed or that came from a tool result
   (an existing place from `search_places` or `search` has `lng`/`lat`). MapDove has no geocoder: never invent
   coordinates for an address; ask for them instead. At most 5 sites; all in the same market.
3. Call `score_sites` once with all the sites (`city`, `category`, `sites: [{ label, lng, lat }]`; omit `weights` for
   balanced defaults unless the user stated priorities). It uses **one analysis** for the whole comparison.
4. Only if the user asks for more depth, offer a `site_check` per site and say first that each one uses one more
   analysis. Run them only after the user agrees.

## How to report

- A table, one row per site: rank, label, suitability score (0-100), forecast modeled visits and market share from the
  Huff model, population within about 1.6 km, and the strongest and weakest criteria.
- Then two or three sentences on the trade-offs, citing the numbers. Don't declare a winner the numbers don't support.
- If you ran site checks: give each site's verdict and confidence exactly as returned (never override them), and
  describe `nearby_visits` as the sum of modeled visits to nearby places (one person visiting several places counts
  more than once), never as foot traffic or a count of people.
- All visit and forecast figures are **modeled estimates**, not measurements. Zoning, ownership, parcel prices and
  lease comparables are not in MapDove: list them as things to verify locally, never estimate them, and never advise
  leasing versus buying.
- Credit "© OpenStreetMap contributors" when you name places and the result's source note credits OpenStreetMap.
