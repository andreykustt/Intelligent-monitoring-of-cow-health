"""Verify HTTP and WebSocket security through the disposable Compose proxy."""
import base64
import http.client
import json
import os
import secrets
import socket
import subprocess
import sys
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from http_client import Client, ORIGIN, compose_args, env
from init_env import ROOT


def assert_safe(data):
    body = json.dumps(data).lower()
    for key in ('POSTGRES_PASSWORD', 'RABBITMQ_PASSWORD', 'INTERNAL_TOKEN',
                'ADMIN_PASSWORD', 'OPERATOR_PASSWORD'):
        assert env[key].lower() not in body, f'{key} appeared in a response'
    for marker in ('postgres://', 'amqp://', 'sqlstate', 'panic:', 'password_hash', 'token_hash'):
        assert marker not in body, f'Unexpected response marker: {marker}'


def websocket(client, expected, origin=ORIGIN, farm='demo'):
    host = urlsplit(ORIGIN)
    connection = socket.create_connection((host.hostname, host.port), timeout=20)
    cookie = next(row.split('\t')[-1] for row in
                  Path(client.cookie).read_text().splitlines() if '\tsession\t' in row)
    key = base64.b64encode(secrets.token_bytes(16)).decode()
    try:
        connection.sendall((
            f'GET /api/v1/stream{f"?farm_id={farm}" if farm else ""} HTTP/1.1\r\nHost: {host.netloc}\r\n'
            f'Origin: {origin}\r\nCookie: session={cookie}\r\nConnection: Upgrade\r\n'
            f'Upgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n'
        ).encode())
        with http.client.HTTPResponse(connection) as response:
            response.begin()
            assert response.status == expected, (response.status, expected)
        return connection
    except BaseException:
        connection.close()
        raise


def sql(query):
    subprocess.run(compose_args('exec', '-T', 'postgres', 'sh', '-c',
                                'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1'),
                   input=query, text=True, capture_output=True, check=True)


def publish_scope_events():
    foreign, allowed = str(uuid.uuid4()), str(uuid.uuid4())
    sql(f"""INSERT INTO outbox_events(id, event_type, payload, owner, created_at) VALUES
        ('{foreign}', 'manual_measurement.created.v1', '{{"farm_id":"scope-test"}}',
         'api-service', now() - interval '1 second'),
        ('{allowed}', 'manual_measurement.created.v1', '{{"farm_id":"demo"}}',
         'api-service', now());""")
    return foreign, allowed


def events_through(stream, event_id):
    seen = set()
    with stream.makefile('rb') as frames:
        while event_id not in seen:
            header = frames.read(2)
            assert len(header) == 2 and header[0] == 0x81, 'Expected a WebSocket text frame'
            size = header[1]
            if size == 126:
                size = int.from_bytes(frames.read(2), 'big')
            elif size == 127:
                size = int.from_bytes(frames.read(8), 'big')
            payload = frames.read(size)
            assert len(payload) == size, 'WebSocket closed during an event'
            seen.update(event['event_id'] for event in json.loads(payload))
    return seen


def main():
    if not os.environ.get('COWHEALTH_COMPOSE_PROJECT', '').startswith('cowhealth-check-'):
        raise SystemExit('Run via scripts/run_stack_check.py security_api')

    anon, operator, admin = Client(), Client(), Client()
    assert_safe(anon.call('/auth/login', 'POST',
                          {'username': 'operator', 'password': 'incorrect-test-password'}, 401))
    anon.call('/auth/me', expected=401)
    contract = json.loads((ROOT / 'docs/openapi.json').read_text(encoding='utf-8'))
    for path, operations in contract['paths'].items():
        if path == '/auth/login':
            continue
        route = path
        for segment in path.split('/'):
            if segment.startswith('{'):
                route = route.replace(segment, 'security-test')
        for method in operations.keys() & {'get', 'post', 'patch', 'put', 'delete'}:
            assert_safe(anon.call(route, method.upper(), expected=401))
    print('PASS anonymous rejection across documented REST endpoints', flush=True)

    operator.login('operator')
    admin.login('admin')
    assert_safe(operator.call('/cows', 'DELETE', expected=405))
    for path, status in (
        ('/unknown-security-test-endpoint', 404),
        ('/cows/nonexistent-test-cow', 404),
        ('/cows/%E2%98%83', 404),
        ('/cows?page=abc', 422),
        ('/cows?page_size=-1', 422),
        ('/cows?sort=unknown', 422),
        ('/cows?q=' + 'x' * 2048, 200),
        ('/telemetry/history?metric_type=activity_index&from=invalid', 422),
    ):
        assert_safe(operator.call(path, expected=status))
    assert_safe(operator.call('/users', expected=403))
    assert_safe(admin.call('/users'))

    cow = {'id': 'SECURITY-WRITE-TEST', 'name': 'Security test', 'farm_id': 'demo'}
    operator.call('/cows', 'POST', cow, 403)
    for headers in ({'X-CSRF-Token': ''}, {'X-CSRF-Token': 'incorrect-token'},
                    {'Origin': 'http://example.invalid'}):
        admin.call('/cows', 'POST', cow, 403, headers)
    admin.call('/cows/' + cow['id'], expected=404)
    admin.call('/cows', 'POST', cow)
    operator.call('/cows/' + cow['id'])
    print('PASS input validation, response disclosure checks, roles and CSRF', flush=True)

    subprocess.run([sys.executable, str(ROOT / 'scripts/check_users.py')], check=True)
    assert operator.call('/cows?farm_id=scope-test')['items'] == []
    operator.call('/cows/SCOPE-TEST', expected=404)
    with websocket(operator, 403, farm='scope-test'):
        pass
    with websocket(operator, 403, origin='http://example.invalid'):
        pass
    sql("INSERT INTO user_farms SELECT id, 'scope-test' FROM users WHERE username = 'admin';")
    with websocket(operator, 101, farm='') as limited, websocket(admin, 101, farm='') as observer:
        foreign, allowed = publish_scope_events()
        assert foreign in events_through(observer, allowed), 'Expected control event from the second farm'
        assert foreign not in events_through(limited, allowed), 'Received an event from another farm'
    with websocket(operator, 101) as stream:
        cookie_before = Path(operator.cookie).read_bytes()
        operator.call('/auth/logout', 'POST', {})
        Path(operator.cookie).write_bytes(cookie_before)
        operator.call('/auth/me', expected=401)
        with websocket(operator, 401):
            pass
        publish_scope_events()
        assert stream.recv(1) == b'', 'WebSocket delivered data after session revocation'
    print('PASS REST and WebSocket farm scope, origin and session revocation', flush=True)


if __name__ == '__main__':
    main()
