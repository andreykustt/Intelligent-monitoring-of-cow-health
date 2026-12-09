"""Verify alert ranking through the API and browser on an isolated Compose stack."""
import os
import re
import subprocess

from http_client import Client, compose_args
from init_env import ROOT

RANKING = '/analytics/alert-ranking'


def scores(client, query=''):
    return [(row['cow_id'], row['count']) for row in client.call(RANKING + query)]


def main():
    if not re.fullmatch(r'cowhealth-check-[0-9a-f]{12}', os.environ.get('COWHEALTH_COMPOSE_PROJECT', '')):
        raise SystemExit('Run through scripts/run_stack_check.py check_alert_ranking')
    with (ROOT / 'scripts' / 'fixtures' / 'alert_ranking.sql').open('rb') as fixture:
        subprocess.run(
            compose_args(
                'exec', '-T', 'postgres', 'sh', '-c',
                'psql -Xq -v ON_ERROR_STOP=1 --single-transaction -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -',
            ),
            stdin=fixture, check=True,
        )
    Client().call(RANKING, expected=401)
    operator = Client()
    operator.login('operator')
    for period, count in [('24h', 2), ('7d', 4), ('30d', 6)]:
        actual = scores(operator, f'?farm_id=demo&period={period}')
        assert actual == [('COW-001', count), ('COW-002', 2)], (period, actual)
    operator.call(RANKING + '?period=2d', expected=422)
    assert scores(operator) == [('COW-001', 2), ('COW-002', 2)]
    assert scores(operator, '?farm_id=ranking-other') == []

    admin = Client()
    admin.login('admin')
    assert scores(admin, '?farm_id=ranking-other') == [('RANK-OTHER', 1)]
    assert scores(admin, '?farm_id=ranking-empty') == []
    print('PASS rolling period boundaries, stable ties, resolved alerts, empty results and farm scope', flush=True)

    alerts = operator.call('/alerts?state=open&farm_id=demo')['items']
    alert_id, = [alert['id'] for alert in alerts if alert['condition'] == 'ranking-fixture']
    for action, body in [('acknowledge', {}), ('resolve', {'note': 'Ranking integration test'})]:
        operator.call(f'/alerts/{alert_id}/{action}', 'POST', body)
        assert scores(operator) == [('COW-001', 2), ('COW-002', 2)], action
    print('PASS acknowledging and closing the same alert leave its count unchanged', flush=True)

    subprocess.run(
        ['node', 'node_modules/@playwright/test/cli.js', 'test', 'alert-ranking.spec.ts'],
        cwd=ROOT / 'frontend', check=True,
    )


if __name__ == '__main__':
    main()
