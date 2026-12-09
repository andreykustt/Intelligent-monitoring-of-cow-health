"""Run one M7 scenario against the actual services on a disposable stack."""
import argparse
import json
import os
import re
import subprocess
import time
from datetime import datetime, timedelta, timezone
from uuid import UUID

from run_stack_check import ROOT, run


def until(description, read, predicate, timeout=30, interval=0.5):
    deadline = time.monotonic() + timeout
    while True:
        data = read()
        if predicate(data):
            return data
        if time.monotonic() >= deadline:
            raise AssertionError(f'{description}: last observation {data!r}')
        time.sleep(interval)


def sql(query):
    from http_client import compose_args

    result = subprocess.run(
        compose_args('exec', '-T', 'postgres', 'sh', '-c',
                     'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'),
        input=query, text=True, stdout=subprocess.PIPE, check=True, timeout=35,
    )
    return result.stdout.strip()


def simulation(admin, **config):
    return str(UUID(admin.call('/simulations', 'POST', {'farm_id': 'demo', 'config': config}, 202)['id']))


def replay(admin, records, cow_count, duration, speed):
    metrics = list(dict.fromkeys(row['metric_type'] for row in records))
    return simulation(
        admin, cow_count=cow_count, metrics_enabled=metrics,
        interval_ms_by_metric=dict.fromkeys(metrics, 5000), duration_seconds=duration,
        mode='replay', scenario='normal', seed=42, playback_speed=speed, replay=records,
    )


def state(client, sim_id):
    return client.call(f'/simulations/{sim_id}')


def command(client, sim_id, action):
    client.call(f'/simulations/{sim_id}/{action}', 'POST', {}, 202)


def replay_pause(admin):
    from http_client import wait_for_simulation

    initial = datetime.now(timezone.utc).replace(microsecond=0) - timedelta(hours=2)
    records = [
        {'cow_id': 'COW-001', 'metric_type': 'activity_index', 'value': value,
         'recorded_at': (initial + timedelta(seconds=offset)).isoformat()}
        for offset, value in [(0, 0.21), (12, 0.52), (80, 0.89)]
    ]
    sim_id = replay(admin, records, 1, duration=22, speed=1)

    def saved():
        return json.loads(sql(
            "SELECT coalesce(json_agg(value ORDER BY recorded_at), '[]') "
            f"FROM sensor_measurements WHERE simulation_id = '{sim_id}'"
        ))

    wait_for_simulation(admin, sim_id, 'running')
    until('first replay record', saved, lambda values: values == [0.21])
    command(admin, sim_id, 'pause')
    paused = wait_for_simulation(admin, sim_id, 'paused')['progress']
    assert paused['sent'] == 1 and paused['elapsed_seconds'] < 8, paused
    time.sleep(24)  # Longer than the run's entire configured active duration.
    later = state(admin, sim_id)
    assert later['state'] == 'paused' and later['progress'] == paused, later
    assert saved() == [0.21]
    command(admin, sim_id, 'resume')
    resumed = wait_for_simulation(admin, sim_id, 'running')['progress']
    assert resumed['sent'] == 1 and resumed['elapsed_seconds'] < 12, resumed
    assert saved() == [0.21], 'Deferred replay record was sent immediately after resume'
    until('second replay record', saved, lambda values: values == [0.21, 0.52])
    finished = wait_for_simulation(admin, sim_id, 'completed')['progress']
    assert finished['sent'] == 2 and 22 <= finished['elapsed_seconds'] <= 26, finished
    assert saved() == [0.21, 0.52], 'Replayed a record twice or reached beyond the active duration'
    print(f'PASS replay paused at {paused["elapsed_seconds"]}s, completed at {finished["elapsed_seconds"]}s active time; 2/3 records, in order', flush=True)


def ml_recovery(admin):
    from http_client import Client, compose_args, wait_for_simulation

    cows = ['COW-001', 'COW-002']
    end = (datetime.now(timezone.utc) - timedelta(hours=2)).replace(second=0, microsecond=0)
    end -= timedelta(minutes=end.minute % 5)
    dense = {'body_temperature_c': 38.6, 'heart_rate_bpm': 65,
             'respiratory_rate_bpm': 25, 'activity_index': 0.5, 'steps_per_min': 12}
    hourly = {'rumen_ph': 6.4, 'rumination_min_1h': 25, 'feed_intake_kg_1h': 2, 'water_intake_l_1h': 4}
    records = [
        {'cow_id': cow, 'metric_type': metric, 'value': value,
         'recorded_at': (end - timedelta(minutes=minute)).isoformat()}
        for minute in range(50, 0, -1)
        for cow in cows
        for metric, value in (dense | (hourly if minute == 1 else {})).items()
    ]
    target = f"window_end = '{end.isoformat()}' AND cow_id IN ('COW-001', 'COW-002')"

    def jobs():
        return json.loads(sql(
            "SELECT coalesce(json_agg(json_build_array(cow_id, attempts, last_error IS NOT NULL, "
            "completed_at IS NOT NULL) ORDER BY cow_id), '[]') "
            f"FROM analysis_jobs WHERE {target}"
        ))

    subprocess.run(compose_args('stop', 'ml-service'), check=True)
    try:
        sim_id = replay(admin, records, 2, duration=120, speed=100)
        wait_for_simulation(admin, sim_id, 'completed', timeout=100)
        until('replay persisted during ML outage',
              lambda: int(sql(f"SELECT count(*) FROM sensor_measurements WHERE simulation_id = '{sim_id}'")),
              lambda count: count == len(records))
        pending = until('two failed, pending ML jobs', jobs,
                        lambda rows: len(rows) == 2 and all(n > 0 and error and not done for _, n, error, done in rows),
                        timeout=90, interval=2)
        assert sql(f'SELECT count(*) FROM ml_predictions WHERE {target}') == '0'
        print(f'PASS ML offline: {len(records)} readings persisted, pending jobs {pending}', flush=True)
    finally:
        subprocess.run(compose_args('start', 'ml-service'), check=True)

    completed = until('two original jobs completed after ML returned', jobs,
                      lambda rows: len(rows) == 2 and all(n > 0 and not error and done for _, n, error, done in rows),
                      timeout=120, interval=2)
    operator = Client()
    operator.login('operator')
    for cow in cows:
        items = operator.call(f'/cows/{cow}/predictions')['items']
        matching = [row for row in items if datetime.fromisoformat(row['window_end']) == end]
        assert len(matching) == 1, matching
        assert matching[0]['anomaly_score'] is not None and matching[0]['status'] in {'anomaly', 'no_anomaly'}, matching
    print(f'PASS ML recovered: original jobs {completed}; scored predictions visible through REST', flush=True)


def normal_demo(admin):
    from http_client import wait_for_simulation

    metrics = [row['code'] for row in admin.call('/metrics')]
    sim_id = simulation(
        admin, cow_count=200, metrics_enabled=metrics, interval_ms_by_metric=dict.fromkeys(metrics, 5000),
        duration_seconds=3600, mode='synthetic', scenario='normal', seed=42,
    )
    print(f'Normal demo {sim_id}: 200 cows, metrics={metrics}, 5000 ms, seed 42', flush=True)
    wait_for_simulation(admin, sim_id, 'running', timeout=120)
    try:
        result = until(
            'complete ML window for all 200 cows',
            lambda: json.loads(sql("""
                SELECT coalesce((
                    SELECT json_build_object('window_end', window_end, 'schema', schema_version,
                        'model', model_version, 'scored', count(*),
                        'anomaly', count(*) FILTER (WHERE status = 'anomaly'),
                        'no_anomaly', count(*) FILTER (WHERE status = 'no_anomaly'))
                    FROM ml_predictions
                    WHERE anomaly_score IS NOT NULL
                    GROUP BY window_end, schema_version, model_version
                    HAVING count(DISTINCT cow_id) = 200
                    ORDER BY window_end, model_version, schema_version LIMIT 1
                ), '{}');
            """)),
            bool, timeout=3900, interval=15,
        )
        overview = admin.call('/analytics/overview?farm_id=demo')
        print(json.dumps({'normal_window': result, 'overview': overview}, sort_keys=True), flush=True)
        assert result['scored'] == 200
        # A majority is a mass regression signal, not an ML quality target.
        assert result['anomaly'] < 100 and overview['alerts'] < 100, 'Mass alerts in the normal teaching scenario'
        print('PASS normal demo: no mass alerts among the 200 scored cows', flush=True)
    finally:
        if state(admin, sim_id)['state'] == 'running':
            command(admin, sim_id, 'stop')
            wait_for_simulation(admin, sim_id, 'stopped', timeout=60)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('case', choices=['replay', 'ml-recovery', 'ws', 'normal'])
    case = parser.parse_args().case
    if not re.fullmatch(r'cowhealth-check-[0-9a-f]{12}', os.environ.get('COWHEALTH_COMPOSE_PROJECT', '')):
        run('check_m7', [case])
        return
    if case == 'ws':
        subprocess.run(
            ['node', 'node_modules/@playwright/test/cli.js', 'test', 'ws-reconnect.spec.ts'],
            cwd=ROOT / 'frontend', check=True,
        )
        return
    from http_client import Client

    admin = Client()
    admin.login('admin')
    {'replay': replay_pause, 'ml-recovery': ml_recovery, 'normal': normal_demo}[case](admin)


if __name__ == '__main__':
    main()
