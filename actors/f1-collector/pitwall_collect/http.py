"""Polite HTTP GETs that keep the raw response, so it can be frozen in a snapshot."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from httpx2 import AsyncClient, HTTPError

# Rate limiting and temporary server trouble are retried; 404 means "nothing matches" on both APIs.
RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_ATTEMPTS = 4
MAX_RETRY_AFTER = 60.0


class FetchError(Exception):
    """A request that failed for good."""


def utc_now() -> str:
    return datetime.now(UTC).strftime('%Y-%m-%dT%H:%M:%S.%fZ')


@dataclass(frozen=True)
class Fetched:
    url: str
    params: dict[str, Any]
    status: int
    body: bytes
    retrieved_at: str

    def json(self) -> Any:
        return json.loads(self.body)


def _retry_delay(attempt: int, retry_after: str | None) -> float:
    if retry_after:
        try:
            return min(float(retry_after), MAX_RETRY_AFTER)
        except ValueError:
            pass
    return float(2 ** (attempt - 1))  # 1, 2, 4 seconds


class Fetcher:
    """GETs from one API, at most one request per min_interval seconds.

    rate_limited_wait: how long a 429 without a Retry-After header waits before the next attempt. Unset, it
    waits 1, 2, then 4 seconds, which is too short for a per-minute limit.
    """

    def __init__(
        self,
        client: AsyncClient,
        *,
        min_interval: float = 0.0,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
        rate_limited_wait: float | None = None,
    ) -> None:
        self.client = client
        self.min_interval = min_interval
        self.sleep = sleep
        self.clock = clock
        self.rate_limited_wait = rate_limited_wait
        self._last: float | None = None

    async def _pace(self) -> None:
        if self._last is not None and self.min_interval > 0:
            wait = self.min_interval - (self.clock() - self._last)
            if wait > 0:
                await self.sleep(wait)
        self._last = self.clock()

    async def get(self, path: str, params: dict[str, Any]) -> Fetched:
        for attempt in range(1, MAX_ATTEMPTS + 1):
            await self._pace()
            try:
                response = await self.client.get(path, params=params)
            except HTTPError as error:
                if attempt == MAX_ATTEMPTS:
                    raise FetchError(f'{path} could not be reached: {error}') from error
                await self.sleep(_retry_delay(attempt, None))
                continue
            if response.status_code in RETRY_STATUSES and attempt < MAX_ATTEMPTS:
                retry_after = response.headers.get('Retry-After')
                if response.status_code == 429 and not retry_after and self.rate_limited_wait is not None:
                    await self.sleep(self.rate_limited_wait)
                else:
                    await self.sleep(_retry_delay(attempt, retry_after))
                continue
            if response.status_code not in (200, 404):
                raise FetchError(f'HTTP {response.status_code} for {response.request.url}')
            return Fetched(
                url=str(response.request.url),
                params=dict(params),
                status=response.status_code,
                body=response.content,
                retrieved_at=utc_now(),
            )
        raise FetchError(f'{path} kept failing')  # pragma: no cover
