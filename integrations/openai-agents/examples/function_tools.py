"""MapDove's core tools as function tools: your process calls the MapDove API.

    pip install mapdove-openai-agents
    export OPENAI_API_KEY=… MAPDOVE_API_KEY=ms_live_…
    python function_tools.py
"""
import asyncio

from agents import Agent, Runner

from mapdove_openai_agents import mapdove_tools

INSTRUCTIONS = (
    "You answer location questions with MapDove. Turn place names into slugs with mapdove_list_cities and "
    "mapdove_list_categories first. Visit figures are modeled estimates, never measurements. Report a site check's "
    "verdict and confidence exactly as returned, and never estimate zoning, ownership, parcel prices or leases."
)


async def main() -> None:
    agent = Agent(name="Location analyst", instructions=INSTRUCTIONS, tools=mapdove_tools())
    result = await Runner.run(agent, "Which five coffee places in Austin had the most modeled visits in the last 90 days?")
    print(result.final_output)


if __name__ == "__main__":
    asyncio.run(main())
