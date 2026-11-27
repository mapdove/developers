"""Every MapDove tool from the hosted MCP server, called from this process over Streamable HTTP (the API key never
leaves your machine except to MapDove).

    pip install mapdove-openai-agents
    export OPENAI_API_KEY=… MAPDOVE_API_KEY=ms_live_…
    python mcp_server.py
"""
import asyncio

from agents import Agent, Runner

from mapdove_openai_agents import mapdove_mcp_server


async def main() -> None:
    async with mapdove_mcp_server() as mapdove:
        agent = Agent(
            name="Location analyst",
            instructions=(
                "Use MapDove. Visit figures are modeled estimates, never measurements. A site check's nearby_visits is "
                "a sum of modeled visits to nearby places, not a count of people."
            ),
            mcp_servers=[mapdove],
        )
        result = await Runner.run(agent, "Run a site check for a gym at 30.2672, -97.7431 in Austin and explain the verdict.")
        print(result.final_output)


if __name__ == "__main__":
    asyncio.run(main())
