"""The sender names itself honestly: a fixed User-Agent with the repo URL, never Python's default or a browser's."""

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from pitwall_model import publish

from .test_publish import TOKEN, full_request


def test_every_post_carries_the_publishers_user_agent(capsys):
    seen: list[str | None] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            self.rfile.read(int(self.headers['Content-Length']))
            seen.append(self.headers.get('User-Agent'))
            body = b'{"stored": {"predictions": 22, "factors": 110}}'
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f'http://127.0.0.1:{server.server_address[1]}/api/admin/predictions'
        assert publish.send_all([full_request()], url, TOKEN, backoff=0.0) == 0
    finally:
        server.shutdown()
    assert seen == ['pitwall-model-publisher/1.0 (+https://github.com/PranavC225/pitwall-predictor)']
    assert publish.USER_AGENT == seen[0]
    assert TOKEN not in capsys.readouterr().out
