"""Errors raised by the MapDove clients (docs/API.md "Errors": `{"error": {"code", "message"}}`)."""
from __future__ import annotations

import email.utils
import time
from typing import Any, Optional


class MapDoveError(Exception):
    """Any failed request. ``status`` is 0 when no HTTP response arrived (network error, timeout)."""

    def __init__(self, status: int, code: str, message: str, request_id: Optional[str] = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        #: The ``x-request-id`` response header: quote it when contacting support.
        self.request_id = request_id

    def __repr__(self) -> str:
        return f"{type(self).__name__}(status={self.status}, code={self.code!r}, message={self.message!r})"


class AuthenticationError(MapDoveError):
    """401 / 403: a missing, revoked or under-privileged API key."""


class NotFoundError(MapDoveError):
    """404."""


class PlanLimitError(MapDoveError):
    """402 ``plan_limit``: not in the plan (exports on Free, for example) or a monthly allowance is used up. Never retried."""


class RateLimitError(MapDoveError):
    """429 ``rate_limited``. ``retry_after`` is in seconds when the response said so."""

    def __init__(self, status: int, code: str, message: str, request_id: Optional[str] = None,
                 retry_after: Optional[float] = None) -> None:
        super().__init__(status, code, message, request_id)
        self.retry_after = retry_after


def parse_retry_after(value: Optional[str], now: Optional[float] = None) -> Optional[float]:
    """Seconds from a Retry-After header (delta-seconds or an HTTP date)."""
    if not value:
        return None
    try:
        n = float(value)
        return n if n >= 0 else None
    except ValueError:
        pass
    try:
        t = email.utils.parsedate_to_datetime(value).timestamp()
    except (TypeError, ValueError):
        return None
    return max(0.0, t - (time.time() if now is None else now))


def error_for(status: int, body: Any, request_id: Optional[str] = None,
              retry_after: Optional[float] = None) -> MapDoveError:
    err = body.get("error") if isinstance(body, dict) else None
    err = err if isinstance(err, dict) else {}
    code = str(err.get("code") or "http_error")
    message = str(err.get("message") or f"HTTP {status}")
    if status in (401, 403):
        return AuthenticationError(status, code, message, request_id)
    if status == 404:
        return NotFoundError(status, code, message, request_id)
    if status == 402 or code == "plan_limit":
        return PlanLimitError(status, code, message, request_id)
    if status == 429:
        return RateLimitError(status, code, message, request_id, retry_after)
    return MapDoveError(status, code, message, request_id)
