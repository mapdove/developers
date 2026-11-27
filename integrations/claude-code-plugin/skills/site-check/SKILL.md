---
name: site-check
description: Check one site for a business concept with MapDove (a café on a corner, a gym in a vacant unit) and report MapDove's verdict, confidence and benchmarked checklist. Use when the user asks whether a specific place or point is a good spot for a concept.
argument-hint: "<concept> at <place name, or lat,lng> in <city>"
allowed-tools: mcp__plugin_mapdove_mapdove__list_cities, mcp__plugin_mapdove_mapdove__list_categories, mcp__plugin_mapdove_mapdove__search_places, mcp__plugin_mapdove_mapdove__search, mcp__plugin_mapdove_mapdove__site_check
---

# MapDove site check

Run MapDove's `site_check` tool for one site and one concept, then explain the result. The request: $ARGUMENTS

The MapDove tools come from this plugin's MCP server (`mapdove`). If they are missing, tell the user to run `/mcp`
and sign in to MapDove, then stop.

## Steps

1. **Market.** Call `list_cities` with the city the user named (`q`) and take the matching `slug`. A MapDove market is
   a market area (the city and nearby suburbs), not the municipality. If several match, ask which one.
2. **Concept.** Call `list_categories` and map the concept to one category slug (a café → `coffee`, a fitness studio →
   `gym`). If nothing fits, say so and stop: don't guess a distant category.
3. **Site.** Either:
   - an existing place: find its `place_id` with `search_places` (`city`, `q` = its name) or `search`; or
   - a point: use only coordinates the user typed or that came from a tool result. MapDove has no geocoder, and you
     must never invent coordinates for an address. If the user gave only a street address, ask for the coordinates or
     an existing place nearby.
4. **Run it.** Call `site_check` with `category` and either `place_id`, or `city` + `lng` + `lat`. Keep the default
   radius (500 m) unless the user asked for another (100–1000 m). It uses **one analysis** of the workspace's monthly
   allowance: run it once, and don't re-run it just to rephrase.

## How to report

- Lead with the **verdict** (proceed / caution / pass) and the **confidence** exactly as returned. They come from a
  fixed rule in MapDove, not from you: never override, soften or re-score them.
- Then a short table of the checks: name, the site's value, its percentile against the market, status
  (good / warn / bad / not_covered) and whether the source is measured or modeled.
- **`nearby_visits`** is the sum of modeled visits to the places within the radius. One person visiting several places
  counts more than once, so call it "modeled visits to nearby places". Never call it foot traffic, people, visitors or
  a head count. Its percentile against the market is the useful signal, not the raw number.
- All visit figures are **modeled estimates**, never measurements. Road traffic (US only) is measured AADT from US DOT
  FHWA HPMS; label it with the year the result gives.
- **Not covered** items stay not covered: zoning, ownership history, parcel price and lease comparables are always
  `not_covered` (MapDove has no such data), and some checks are `not_covered` in some countries. List them as things to
  verify locally. Never estimate them and never advise leasing versus buying.
- Finish with the recommended actions from the result, in your own words, and note that the check used one analysis.
- When the result's source note credits OpenStreetMap, credit "© OpenStreetMap contributors" when you name places.
