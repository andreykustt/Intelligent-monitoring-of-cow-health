"""Exercise PostgreSQL backup, restore and down migrations on the disposable stack."""
import json
import os
import re
import subprocess
from tempfile import TemporaryFile

from http_client import compose_args, env
from init_env import ROOT

RESTORED = 'cowhealth_restore'
ROLLBACK = 'cowhealth_rollback'
MIGRATIONS = [
    '001_initial',
    '002_prediction_metric_summary',
    '003_prediction_herd_evidence',
]
SUMMARY = [{'metric': 'body_temperature_c'}]
HERD = {'herd_size': 200}
SAMPLE = """
SELECT jsonb_build_object(
    'telemetry', (
        SELECT jsonb_build_array(c.id, c.farm_id, m.metric_type, m.value, m.source,
                                 extract(epoch FROM m.received_at - m.recorded_at), sim.state)
        FROM sensor_measurements m
        JOIN cows c ON c.id = m.cow_id
        JOIN sensors s ON s.id = m.sensor_id AND s.cow_id = c.id AND s.metric_type = m.metric_type
        JOIN simulations sim ON sim.id = m.simulation_id AND sim.farm_id = c.farm_id
        JOIN cow_latest_state l ON l.event_id = m.event_id AND l.cow_id = c.id
        WHERE m.event_id = '00000000-0000-0000-0000-000000000002'
    ),
    'manual', (
        SELECT jsonb_agg(jsonb_build_array(v.version, v.payload->>'notes', v.reason, u.username,
                                          r.version, r.payload->>'notes') ORDER BY v.version)
        FROM manual_records r
        JOIN manual_revisions v ON v.record_id = r.id AND v.created_by = r.created_by
        JOIN users u ON u.id = v.created_by
        WHERE r.id = '00000000-0000-0000-0000-000000000003' AND r.cow_id = 'COW-001'
    ),
    'alert', (
        SELECT jsonb_build_array(p.status, p.anomaly_score, p.model_version, a.state, aa.action,
                                 aa.note, u.username, u.role, uf.farm_id)
        FROM ml_predictions p
        JOIN alerts a ON a.prediction_id = p.id AND a.cow_id = p.cow_id
        JOIN alert_actions aa ON aa.alert_id = a.id
        JOIN users u ON u.id = aa.user_id
        JOIN cows c ON c.id = p.cow_id
        JOIN user_farms uf ON uf.user_id = u.id AND uf.farm_id = c.farm_id
        WHERE p.id = '00000000-0000-0000-0000-000000000004' AND p.cow_id = 'COW-001'
    )
);
"""
EXPECTED_SAMPLE = {
    'telemetry': ['COW-001', 'demo', 'body_temperature_c', 38.5, 'synthetic', 1, 'completed'],
    'manual': [
        [1, 'original', 'created', 'operator', 2, 'corrected'],
        [2, 'corrected', 'test correction', 'operator', 2, 'corrected'],
    ],
    'alert': ['anomaly', 0.5, 'recovery-fixture', 'acknowledged', 'acknowledged',
              'recovery check', 'operator', 'operator', 'demo'],
}


def postgres(command, *arguments, **options):
    return subprocess.run(
        compose_args('exec', '-T', 'postgres', 'sh', '-c', command, 'recovery', *arguments),
        check=True, timeout=60, **options,
    ).stdout


def sql(database, query):
    return postgres(
        'psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -f -', database,
        input=query, text=True, encoding='utf-8', stdout=subprocess.PIPE,
    ).strip()


def expect(actual, expected, label):
    if actual != expected:
        raise RuntimeError(f'{label}: expected {expected!r}, got {actual!r}')


def tables(database):
    return sql(database, """
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name;
    """).splitlines()


def ledger(database):
    return sql(database, 'SELECT name FROM schema_migrations ORDER BY name;').splitlines()


def evidence(database):
    columns = sql(database, """
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'ml_predictions'
          AND column_name IN ('metric_summary', 'herd_evidence') ORDER BY column_name;
    """).splitlines()
    values = json.loads(sql(database, """
        SELECT jsonb_build_array(to_jsonb(p)->'metric_summary', to_jsonb(p)->'herd_evidence')
        FROM ml_predictions p WHERE p.id = '00000000-0000-0000-0000-000000000004';
    """))
    return columns, values


def restore(database, archive):
    postgres('createdb -U "$POSTGRES_USER" --template=template0 "$1"', database)
    expect(sql(database, 'SELECT current_database();'), database, 'restore database')
    expect(tables(database), [], f'{database} starts empty')
    archive.seek(0)
    postgres(
        'pg_restore -U "$POSTGRES_USER" -d "$1" --no-owner --single-transaction',
        database, stdin=archive,
    )


def roll_back(migration):
    name = f'{migration}.up.sql'
    # Hold the same lock as the migration runner and update its ledger atomically.
    guard = f"""DO $$ BEGIN
        IF (SELECT max(name) FROM schema_migrations) IS DISTINCT FROM '{name}' THEN
            RAISE EXCEPTION 'Expected latest migration: {name}';
        END IF;
    END $$;"""
    path = ROOT / 'infrastructure' / 'migrations' / f'{migration}.down.sql'
    with path.open('rb') as fixture:
        postgres(
            'psql -Xq -v ON_ERROR_STOP=1 --single-transaction -U "$POSTGRES_USER" -d "$1" '
            '-c "SELECT pg_advisory_xact_lock(127001)" -c "$2" -f - -c "$3"',
            ROLLBACK, guard, f"DELETE FROM schema_migrations WHERE name = '{name}';",
            stdin=fixture, stdout=subprocess.DEVNULL,
        )


def main():
    if not re.fullmatch(r'cowhealth-check-[0-9a-f]{12}', os.environ.get('COWHEALTH_COMPOSE_PROJECT', '')):
        raise SystemExit('Run through scripts/run_stack_check.py check_pg_recovery')
    source = env['POSTGRES_DB']
    if source in {RESTORED, ROLLBACK}:
        raise SystemExit('Source and target database names must differ')

    migrations = [f'{name}.up.sql' for name in MIGRATIONS]
    expect(ledger(source), migrations, 'source migration ledger')
    sql(source, (ROOT / 'scripts' / 'fixtures' / 'postgres_recovery.sql').read_text(encoding='utf-8'))
    sample = json.loads(sql(source, SAMPLE))
    expect(sample, EXPECTED_SAMPLE, 'source data and relationships')
    source_tables = tables(source)
    source_evidence = (['herd_evidence', 'metric_summary'], [SUMMARY, HERD])
    expect(evidence(source), source_evidence, 'source prediction evidence')

    with TemporaryFile() as archive:
        postgres('pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc', stdout=archive)
        for database in (RESTORED, ROLLBACK):
            restore(database, archive)
            expect(tables(database), source_tables, f'{database} tables')
            expect(ledger(database), migrations, f'{database} migration ledger')
            expect(json.loads(sql(database, SAMPLE)), sample, f'{database} data and relationships')
            expect(evidence(database), source_evidence, f'{database} prediction evidence')
    print('PASS pg_dump and pg_restore into two empty databases: schema, ledger, telemetry, revisions and alert relationships')

    for migration, remaining, expected in [
        (MIGRATIONS[2], migrations[:2], (['metric_summary'], [SUMMARY, None])),
        (MIGRATIONS[1], migrations[:1], ([], [None, None])),
    ]:
        roll_back(migration)
        expect(ledger(ROLLBACK), remaining, f'{migration} migration ledger')
        expect(tables(ROLLBACK), source_tables, f'{migration} retained tables')
        expect(evidence(ROLLBACK), expected, f'{migration} prediction columns and values')
        expect(json.loads(sql(ROLLBACK, SAMPLE)), sample, f'{migration} retained data and relationships')
        print(f'PASS rollback {migration}: expected column removed, remaining data readable')

    roll_back(MIGRATIONS[0])
    expect(ledger(ROLLBACK), [], 'initial rollback migration ledger')
    expect(tables(ROLLBACK), ['schema_migrations'], 'initial rollback remaining tables')
    for database in (source, RESTORED):
        expect(ledger(database), migrations, f'{database} ledger after rollback')
        expect(json.loads(sql(database, SAMPLE)), sample, f'{database} data after rollback')
        expect(evidence(database), source_evidence, f'{database} evidence after rollback')
    print('PASS rollback 001_initial: application tables removed only from the rollback database; source and restore still readable')


if __name__ == '__main__':
    main()
