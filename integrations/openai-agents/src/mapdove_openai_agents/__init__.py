"""MapDove tools for the OpenAI Agents SDK: places, brands and markets with modeled foot traffic, trade areas and
site selection.

>>> from agents import Agent
>>> from mapdove_openai_agents import mapdove_tools
>>> agent = Agent(name="Analyst", tools=mapdove_tools())   # MAPDOVE_API_KEY from the environment

Visit figures are modeled estimates, not measurements.
"""
from .tools import (MCP_URL, SITE_CHECK_NOTE, TOOL_NAMES, mapdove_hosted_mcp_tool, mapdove_mcp_server,
                    mapdove_tools)

__version__ = "0.1.0"
__all__ = ["mapdove_tools", "mapdove_hosted_mcp_tool", "mapdove_mcp_server", "TOOL_NAMES", "MCP_URL",
           "SITE_CHECK_NOTE"]
