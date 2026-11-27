"""All MapDove tools sharing one client."""
from __future__ import annotations

import os
from typing import Any, List, Optional, Sequence

from langchain_core.tools import BaseTool, BaseToolkit
from mapdove import DEFAULT_BASE_URL, AsyncMapDove, MapDove
from pydantic import ConfigDict, Field, SecretStr

from .tools import ALL_TOOLS


class MapDoveToolkit(BaseToolkit):
    """MapDove's core tools for a LangChain agent.

    >>> toolkit = MapDoveToolkit()                       # MAPDOVE_API_KEY from the environment
    >>> agent = create_agent(model, tools=toolkit.get_tools())

    Pass ``client`` (sync), ``async_client`` (async agents), both, or neither (both are made from ``api_key`` /
    ``MAPDOVE_API_KEY``). ``include`` picks tools by name (e.g. leave out the analyses, which use the workspace's monthly analyses). Visit
    figures are modeled estimates, not measurements.
    """

    model_config = ConfigDict(arbitrary_types_allowed=True)

    api_key: Optional[SecretStr] = Field(default=None, exclude=True)
    base_url: str = DEFAULT_BASE_URL
    client: Optional[Any] = Field(default=None, exclude=True)
    async_client: Optional[Any] = Field(default=None, exclude=True)
    include: Optional[Sequence[str]] = None

    def get_tools(self) -> List[BaseTool]:
        client = self.client
        async_client = self.async_client
        if client is None and async_client is None:
            # Neither given: make both from the key.
            key = self.api_key.get_secret_value() if self.api_key else os.environ.get("MAPDOVE_API_KEY", "")
            if not key:
                raise ValueError("Pass api_key, client or async_client, or set MAPDOVE_API_KEY.")
            client = MapDove(key, base_url=self.base_url)
            async_client = AsyncMapDove(key, base_url=self.base_url)
        # Only `client`: ainvoke runs it in a thread. Only `async_client`: use ainvoke (invoke says so).
        tools: List[BaseTool] = [t(client=client, async_client=async_client) for t in ALL_TOOLS]
        if self.include is not None:
            unknown = set(self.include) - {t.name for t in tools}
            if unknown:
                raise ValueError(f"unknown MapDove tools: {', '.join(sorted(unknown))}")
            tools = [t for t in tools if t.name in self.include]
        return tools
