"""Publish historical synthetic test readings for a complete ML window."""
import json
import random
from datetime import datetime, timedelta, timezone

from http_client import Client, publish_history


def main():
    client = Client()
    client.login('admin')
    end = datetime.now(timezone.utc).replace(second=0, microsecond=0)
    end -= timedelta(minutes=end.minute % 5)
    rng = random.Random(42)
    metric_parameters = {
        'body_temperature_c': (41, 0.1),
        'heart_rate_bpm': (110, 0.4),
        'activity_index': (0.1, 0.001),
    }
    records = [
        {
            'cow_id': 'COW-001',
            'metric_type': metric,
            'value': rng.gauss(mean, stddev),
            'recorded_at': (end - timedelta(minutes=minute)).isoformat(),
        }
        for minute in range(60, 0, -1)
        for metric, (mean, stddev) in metric_parameters.items()
    ]
    config = {
        'cow_count': 1,
        'metrics_enabled': list(metric_parameters),
        'interval_ms_by_metric': dict.fromkeys(metric_parameters, 5000),
        'duration_seconds': 1,
        'mode': 'synthetic',
        'scenario': 'normal',
        'seed': 42,
    }
    result = client.call('/simulations', 'POST', {'farm_id': 'demo', 'config': config}, 202)
    publish_history(result['id'], records)
    print(json.dumps({
        'simulation_id': result['id'],
        'expected_window_end': end.isoformat(),
        'synthetic': True,
    }))


if __name__ == '__main__':
    main()
