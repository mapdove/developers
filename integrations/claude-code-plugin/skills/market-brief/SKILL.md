---
name: market-brief
description: Write a one-page MapDove market brief for a city (optionally one category) - modeled visit totals and trend, leading categories and places, brand share and long-term history. Use when the user asks for an overview of a market, a category in a city, or "what's happening in <city>".
argument-hint: "<city> [category]"
allowed-tools: mcp__plugin_mapdove_mapdove__list_cities, mcp__plugin_mapdove_mapdove__list_categories, mcp__plugin_mapdove_mapdove__market_overview, mcp__plugin_mapdove_mapdove__rankings, mcp__plugin_mapdove_mapdove__market_share, mcp__plugin_mapdove_mapdove__market_history, mcp__plugin_mapdove_mapdove__market_seasonality, mcp__plugin_mapdove_mapdove__market_migration
---

# MapDove market brief

Write a concise market brief from MapDove's data. The request: $ARGUMENTS

The MapDove tools come from this plugin's MCP server (`mapdove`). If they are missing, tell the user to run `/mcp`
and sign in to MapDove, then stop. None of the tools below uses an analysis.

## Steps

1. `list_cities` with the city name (`q`) → the market `slug`. A market is a market area (the city and nearby suburbs);
   say so once in the brief. If several match, ask which one.
2. If the user named a category, map it with `list_categories`.
3. `market_overview` for the city (default period: the last 90 days of data): total modeled visits and change, the
   categories' shares, neighborhoods, and the fastest rising and falling places.
4. `market_history` for the long-term monthly trend and year-over-year change (as far back as the plan allows).
5. With a category: `rankings` (top 10) and `market_share` (brands gaining or losing share). Without one: `rankings`
   for the one or two largest categories from the overview.
6. Optional, when it helps the question: `market_seasonality` (busy months and weekdays), and for US markets
   `market_migration` (where movers come from; measured US Census ACS survey estimates with margins of error: quote
   the period and treat flows whose margin is larger than the estimate as uncertain).

## How to write it

- Sections: **Headline** (two or three sentences), **Demand and trend**, **Leaders** (a short table), **Brands** (with
  a category), **Watch list** (risers and fallers), **Notes and sources**.
- Every visit figure is a **modeled estimate**, not a measurement: say "modeled visits", never "foot traffic counts"
  or "visitors measured". Visits are not people: one person can make many visits.
- Quote periods exactly as the results give them and round large numbers sensibly.
- Don't add facts MapDove didn't return (no rents, zoning, sales or ownership data unless a tool returned them).
- Credit "© OpenStreetMap contributors" when you name places and the result's source note credits OpenStreetMap.
