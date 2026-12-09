"""Measure telemetry delivery on a disposable Compose stack."""
import argparse
import json
import os
import platform
import statistics
import subprocess
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from http.client import HTTPException
from http.cookiejar import MozillaCookieJar
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, ProxyHandler, build_opener
from uuid import UUID

from http_client import ORIGIN, Client, compose_args, wait_for_simulation
from load_stream import DeliveryTimes, clock_bounds, percentile

INTERVAL_MS = 5000
REQUEST_PERIOD = 0.25
SEED = 42
DRAIN_SECONDS = 10


def psql(query):
    result = subprocess.run(
        compose_args(
            'exec', '-T', 'postgres', 'sh', '-c',
            'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -XqAt -v ON_ERROR_STOP=1',
        ),
        input=query, stdout=subprocess.PIPE, text=True, check=True, timeout=90,
    )
    return result.stdout


def stored_snapshot(simulation_id):
    result = psql(
        'SELECT count(*), (extract(epoch FROM statement_timestamp()) * 1000000)::bigint '
        f"FROM sensor_measurements WHERE simulation_id = '{simulation_id}';"
    )
    count, timestamp = result.strip().split('|')
    return int(count), int(timestamp)


def database_clock():
    return int(psql('SELECT (extract(epoch FROM clock_timestamp()) * 1000000)::bigint;'))


def commits(simulation_id, start, end):
    result = psql(f"""
        WITH commits AS MATERIALIZED (
            SELECT event_id, (extract(epoch FROM pg_xact_commit_timestamp(xmin)) * 1000000)::bigint AS ts
            FROM sensor_measurements WHERE simulation_id = '{simulation_id}'
        )
        SELECT event_id, ts FROM commits WHERE ts IS NULL OR (ts >= {start} AND ts < {end});
    """)
    for line in result.splitlines():
        event_id, timestamp = line.split('|')
        yield event_id, int(timestamp) if timestamp else None


def extend_herd(cows):
    if not os.environ.get('COWHEALTH_COMPOSE_PROJECT', '').startswith('cowhealth-check-'):
        raise RuntimeError('Run the load check through scripts/run_stack_check.py')
    if psql('SHOW track_commit_timestamp;').strip() != 'on':
        raise RuntimeError('PostgreSQL commit tracking is disabled')
    if cows == 1000:
        psql("""
            BEGIN;
            INSERT INTO cows (id, farm_id, name)
            SELECT 'COW-' || n, 'demo', 'Test cow ' || n FROM generate_series(201, 1000) AS g(n);
            INSERT INTO sensors (id, cow_id, metric_type)
            SELECT c.id || ':' || m.code, c.id, m.code
            FROM cows c CROSS JOIN metric_definitions m
            WHERE c.farm_id = 'demo' ON CONFLICT (id) DO NOTHING;
            COMMIT;
        """)


def sample_http(client, duration):
    cookies = MozillaCookieJar(client.cookie)
    cookies.load()
    opener = build_opener(ProxyHandler({}), HTTPCookieProcessor(cookies))
    latencies = []
    errors = Counter()
    started = time.monotonic()
    deadline = started + duration
    while (sent := time.monotonic()) < deadline:
        try:
            with opener.open(ORIGIN + '/api/v1/cows', timeout=5) as response:
                response.read()
                status = response.status
        except HTTPError as error:
            status = error.code
            error.close()
        except (URLError, OSError, HTTPException) as error:
            status = type(error).__name__
        if status == 200:
            latencies.append((time.monotonic() - sent) * 1000)
        else:
            errors[str(status)] += 1
        time.sleep(max(0, min(sent + REQUEST_PERIOD, deadline) - time.monotonic()))
    return sorted(latencies), dict(errors), time.monotonic() - started


def measure(cows, duration, warmup):
    extend_herd(cows)
    docker = subprocess.run(
        ['docker', 'info', '--format', '{{.OSType}}/{{.Architecture}} {{.NCPU}} {{.MemTotal}}'],
        capture_output=True, text=True, check=True,
    )
    docker_os, docker_cpus, docker_memory = docker.stdout.strip().split()
    client = Client()
    client.login('admin')
    metrics = [item['code'] for item in client.call('/metrics')]
    config = {
        'cow_count': cows,
        'metrics_enabled': metrics,
        'interval_ms_by_metric': dict.fromkeys(metrics, INTERVAL_MS),
        'duration_seconds': duration + warmup + DRAIN_SECONDS + 180,
        'mode': 'synthetic',
        'scenario': 'normal',
        'seed': SEED,
    }
    cookies = MozillaCookieJar(client.cookie)
    cookies.load()
    simulation_id = str(UUID(client.call('/simulations', 'POST', {'farm_id': 'demo', 'config': config}, 202)['id']))
    path = f'/simulations/{simulation_id}'
    stopped = False
    try:
        with DeliveryTimes(ORIGIN, cookies, simulation_id) as stream:
            wait_for_simulation(client, simulation_id, 'running', timeout=120)
            if warmup:
                sample_http(client, warmup)
            clock_before = clock_bounds(database_clock)
            before = client.call(path)
            count_before, db_started = stored_snapshot(simulation_id)
            latencies, errors, seconds = sample_http(client, duration)
            count_after, db_ended = stored_snapshot(simulation_id)
            after = client.call(path)
            drain_until = time.monotonic() + DRAIN_SECONDS
            clock_after = clock_bounds(database_clock)
            time.sleep(max(0, drain_until - time.monotonic()))
    finally:
        try:
            client.call(path + '/stop', 'POST', {}, 202)
            wait_for_simulation(client, simulation_id, 'stopped', timeout=30)
            stopped = True
        except (RuntimeError, AssertionError, subprocess.SubprocessError) as error:
            print(f'Could not confirm simulation stop: {error}', file=sys.stderr)
    events = count_after - count_before
    db_seconds = (db_ended - db_started) / 1000000
    if db_seconds <= 0:
        raise RuntimeError('Database clock did not advance during the measurement')
    ws_commits, ws = stream.summarize(
        commits(simulation_id, db_started, db_ended), db_started, db_ended, clock_before, clock_after,
    )
    progress_start, progress_end = before['progress'], after['progress']
    simulator_seconds = progress_end['elapsed_seconds'] - progress_start['elapsed_seconds']
    confirmed = progress_end['sent'] - progress_start['sent']
    attempts = len(latencies) + sum(errors.values())
    return {
        'date': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'host': platform.platform(),
        'docker': {'platform': docker_os, 'cpus': int(docker_cpus), 'memory_bytes': int(docker_memory)},
        'simulation_id': simulation_id,
        'cows': cows,
        'metrics': metrics,
        'interval_ms': INTERVAL_MS,
        'seed': SEED,
        'warmup_seconds': warmup,
        'target_duration_seconds': duration,
        'http_measured_seconds': round(seconds, 3),
        'db_measured_seconds': round(db_seconds, 3),
        'stored_events': events,
        'db_writes_per_second': round(events / db_seconds, 2),
        'simulator_state': after['state'],
        'simulation_stop_confirmed': stopped,
        'simulator_reported_seconds': simulator_seconds,
        'broker_confirmed_events': confirmed,
        'broker_confirms_per_second': round(confirmed / simulator_seconds, 2) if simulator_seconds > 0 else None,
        'ingest_retries': progress_end['retries'] - progress_start['retries'],
        'http_request_period_seconds': REQUEST_PERIOD,
        'http_requests': attempts,
        'http_requests_per_second': round(attempts / seconds, 2),
        'http_errors': errors,
        'http_p95_ms': round(percentile(latencies), 2) if latencies else None,
        'http_median_ms': round(statistics.median(latencies), 2) if latencies else None,
        'ws_commits_in_window': ws_commits,
        'ws_drain_seconds': DRAIN_SECONDS,
        **ws,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cows', type=int, choices=[200, 1000], default=200)
    parser.add_argument('--duration', type=int, default=600, help='measured seconds')
    parser.add_argument('--warmup', type=int, default=30, help='warmup seconds')
    parser.add_argument('--output', type=Path, help='optional JSON report path')
    args = parser.parse_args()
    if args.duration < 1 or args.warmup < 0 or args.duration + args.warmup + DRAIN_SECONDS + 180 > 86400:
        parser.error('duration must be positive, warmup nonnegative, and the run at most 86400 seconds')
    report = measure(args.cows, args.duration, args.warmup)
    data = json.dumps(report, indent=2) + '\n'
    print(data, end='')
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(data, encoding='utf-8')
    if report['stored_events'] <= 0 or report['http_p95_ms'] is None or not report['ws_latency_samples']:
        raise SystemExit('Measurement missing stored telemetry, successful HTTP or WebSocket latency samples')
    if report['simulator_state'] != 'running' or not report['simulation_stop_confirmed']:
        raise SystemExit('Simulation did not stay running through sampling or did not confirm stop')


if __name__ == '__main__':
    main()
