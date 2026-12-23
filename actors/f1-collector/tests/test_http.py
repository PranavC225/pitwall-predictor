import pytest
from httpx2 import AsyncClient, MockTransport, Response

from pitwall_collect.http import MAX_ATTEMPTS, FetchError, Fetcher


class Sleeps:
    def __init__(self) -> None:
        self.calls: list[float] = []

    async def __call__(self, seconds: float) -> None:
        self.calls.append(seconds)


def fetcher(responses: list[Response], **kwargs) -> tuple[Fetcher, Sleeps]:
    queue = list(responses)
    client = AsyncClient(base_url='https://example.test/v1', transport=MockTransport(lambda _r: queue.pop(0)))
    sleeps = Sleeps()
    return Fetcher(client, sleep=sleeps, **kwargs), sleeps


async def test_returns_raw_body_url_and_utc_time():
    f, _ = fetcher([Response(200, content=b'[{"a": 1}]')])
    got = await f.get('/laps', {'meeting_key': 1281})
    assert got.status == 200
    assert got.body == b'[{"a": 1}]'
    assert got.json() == [{'a': 1}]
    assert got.url == 'https://example.test/v1/laps?meeting_key=1281'
    assert got.params == {'meeting_key': 1281}
    assert got.retrieved_at.endswith('Z') and 'T' in got.retrieved_at


async def test_retries_rate_limit_honouring_retry_after():
    f, sleeps = fetcher([Response(429, headers={'Retry-After': '3'}), Response(200, json=[])])
    got = await f.get('/laps', {})
    assert got.status == 200
    assert sleeps.calls == [3.0]


async def test_rate_limit_without_retry_after_waits_the_cool_down():
    f, sleeps = fetcher([Response(429), Response(429, headers={'Retry-After': '3'}), Response(200, json=[])],
                        rate_limited_wait=65.0)
    got = await f.get('/car_data', {})
    assert got.status == 200
    assert sleeps.calls == [65.0, 3.0]


async def test_not_found_is_returned_not_raised():
    f, _ = fetcher([Response(404, json={'detail': 'No results found.'})])
    got = await f.get('/pit', {})
    assert got.status == 404


async def test_server_errors_give_up_after_max_attempts():
    f, sleeps = fetcher([Response(503)] * MAX_ATTEMPTS)
    with pytest.raises(FetchError, match='503'):
        await f.get('/laps', {})
    assert len(sleeps.calls) == MAX_ATTEMPTS - 1


async def test_other_status_fails_at_once():
    f, _ = fetcher([Response(400)])
    with pytest.raises(FetchError, match='400'):
        await f.get('/laps', {})


async def test_waits_min_interval_between_requests():
    now = [100.0]
    f, sleeps = fetcher([Response(200, json=[]), Response(200, json=[])], min_interval=2.0, clock=lambda: now[0])
    await f.get('/a', {})
    now[0] += 0.5
    await f.get('/b', {})
    assert sleeps.calls == [1.5]
