"""Compare offline schema-1 features with the analyzer query in Compose PostgreSQL."""

import csv
import io
import subprocess
import sys
from datetime import datetime, timezone
from math import isclose
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "services/ml-service"))
from features import METRICS, MIN_COVERED_MINUTES, WINDOW_MINUTES, minute_means, window_features  # noqa: E402


def iso_time(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat()


def fixture(start, activity_minutes):
    readings = []
    for metric_index, metric in enumerate(METRICS):
        covered = activity_minutes if metric == "activity_index" else MIN_COVERED_MINUTES
        for offset in range(covered):
            # Keep readings on both sides of a gap, with multiple samples per minute.
            minute = start + offset + (10 if offset >= 19 else 0)
            for second in (0, 3, 54) if offset % 3 == 0 else (41,):
                value = (metric_index + 1) * (1 + offset / 100) + second / 1000
                readings.append((minute * 60 + second, metric, value))
        readings += [((start - 1) * 60 + 59, metric, 99.0),
                     ((start + WINDOW_MINUTES) * 60, metric, 99.0)]
    return list(reversed(readings))


def main():
    end = int(datetime(2026, 1, 21, 14, tzinfo=timezone.utc).timestamp()) // 60
    start = end - WINDOW_MINUTES
    cases = {"enough": fixture(start, 48), "short": fixture(start, 47)}
    copy = io.StringIO()
    writer = csv.writer(copy, lineterminator="\n")
    for cow, readings in cases.items():
        writer.writerows((cow, metric, iso_time(at), value) for at, metric, value in readings)
    writer.writerow(("different-cow", METRICS[0], iso_time(start * 60), 1000))

    query = (ROOT / "services/internal/analyzer/features.sql").read_text().strip().rstrip(";")
    statements = [
        "BEGIN;",
        "CREATE TEMP TABLE sensor_measurements (cow_id text, metric_type text, "
        "recorded_at timestamptz, value double precision);",
        "COPY sensor_measurements FROM STDIN WITH CSV;",
        copy.getvalue().rstrip("\n"),
        r"\.",
        f"PREPARE window_features(text, text, timestamptz, timestamptz) AS {query};",
    ]
    statements += [f"EXECUTE window_features('{cow}', '{metric}', '{iso_time(start * 60)}', '{iso_time(end * 60)}');"
                   for cow in cases for metric in METRICS]
    statements.append("ROLLBACK;")
    result = subprocess.run(
        ["docker", "compose", "exec", "-T", "postgres", "sh", "-c",
         'exec psql -X -q -t --csv -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
        cwd=ROOT, input="\n".join(statements) + "\n", text=True, stdout=subprocess.PIPE, check=True,
    )
    rows = list(csv.reader(result.stdout.splitlines()))
    if len(rows) != len(cases) * len(METRICS):
        raise SystemExit(f"Unexpected SQL result: {rows!r}")

    for index, (cow, readings) in enumerate(cases.items()):
        metric_rows = rows[index * len(METRICS):(index + 1) * len(METRICS)]
        counts = [int(row[0]) for row in metric_rows]
        expected_counts = [48, 48, 48 if cow == "enough" else 47]
        if counts != expected_counts:
            raise SystemExit(f"{cow}: SQL coverage {counts} differs from {expected_counts}")
        sql_features = None if min(counts) < MIN_COVERED_MINUTES else [
            float(value) for row in metric_rows for value in row[1:]
        ]
        offline = window_features(minute_means(readings), end)
        if sql_features is None and offline is None:
            continue
        if (sql_features is None or offline is None or len(sql_features) != len(offline)
                or not all(isclose(a, b, rel_tol=1e-9, abs_tol=1e-8) for a, b in zip(sql_features, offline))):
            raise SystemExit(f"{cow}: SQL {sql_features!r} differs from Python {offline!r}")

    print("ML feature parity passed: nine features at 48 minutes, insufficient data at 47.")


if __name__ == "__main__":
    main()
