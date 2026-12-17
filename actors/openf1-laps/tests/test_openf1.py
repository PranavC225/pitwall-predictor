import pytest
from httpx2 import Request, Response

from pitwall_laps import openf1

from .fakes import SESSION, client_factory, default_handler


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    async def instant(_seconds):
        return None

    monkeypatch.setattr(openf1.asyncio, 'sleep', instant)


async def find(handler, **overrides):
    params = {'year': 2026, 'country_name': 'Japan', 'session_name': 'Race', **overrides}
    async with client_factory(handler)() as client:
        return await openf1.find_session(client, **params)


async def test_finds_the_one_session():
    assert (await find(default_handler()))['session_key'] == 9999


async def test_cancelled_sessions_are_skipped():
    cancelled = {**SESSION, 'session_key': 1, 'is_cancelled': True}
    session = await find(default_handler([cancelled, SESSION]))
    assert session['session_key'] == 9999


async def test_nothing_found_explains_itself():
    with pytest.raises(openf1.OpenF1Error, match='No Race in Japan 2026'):
        await find(default_handler([]))


async def test_several_matches_ask_for_the_circuit():
    miami = {**SESSION, 'session_key': 1, 'circuit_short_name': 'Miami'}
    austin = {**SESSION, 'session_key': 2, 'circuit_short_name': 'Austin'}
    with pytest.raises(openf1.OpenF1Error, match='circuit_short_name to one of: Austin, Miami'):
        await find(default_handler([miami, austin]), country_name='United States')


async def test_circuit_is_sent_as_a_filter():
    seen = {}

    def handler(request: Request) -> Response:
        seen.update(dict(request.url.params))
        return Response(200, json=[SESSION])

    await find(handler, circuit_short_name='Suzuka')
    assert seen['circuit_short_name'] == 'Suzuka'
    assert seen['year'] == '2026'


async def test_rate_limit_is_retried():
    calls = {'n': 0}

    def handler(request: Request) -> Response:
        calls['n'] += 1
        if calls['n'] < 3:
            return Response(429, headers={'Retry-After': '1'})
        return Response(200, json=[SESSION])

    assert (await find(handler))['session_key'] == 9999
    assert calls['n'] == 3


async def test_gives_up_after_repeated_server_errors():
    with pytest.raises(openf1.OpenF1Error, match='HTTP 503'):
        await find(lambda request: Response(503))


async def test_other_errors_fail_at_once():
    calls = {'n': 0}

    def handler(request: Request) -> Response:
        calls['n'] += 1
        return Response(400)

    with pytest.raises(openf1.OpenF1Error, match='HTTP 400'):
        await find(handler)
    assert calls['n'] == 1
