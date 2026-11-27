"""Every MapDove tool through the Responses API's hosted MCP tool: OpenAI's servers call
https://api.mapdove.com/mcp with your MapDove API key (sent as a header on each request).

    pip install mapdove-openai-agents
    export OPENAI_API_KEY=… MAPDOVE_API_KEY=ms_live_…
    python hosted_mcp.py
"""
import asyncio

from agents import Agent, Runner

from mapdove_openai_agents import mapdove_hosted_mcp_tool


async def main() -> None:
    agent = Agent(
        name="Location analyst",
        instructions="Use MapDove. Visit figures are modeled estimates, never measurements.",
        # Optional: allowed_tools=["list_cities", "list_categories", "rankings", "market_share"]
        tools=[mapdove_hosted_mcp_tool()],
    )
    result = await Runner.run(agent, "Which coffee brands gained the most market share in Austin over the last 90 days?")
    print(result.final_output)


if __name__ == "__main__":
    asyncio.run(main())
