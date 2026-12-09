BEGIN;

INSERT INTO simulations (id, farm_id, state, config)
VALUES ('00000000-0000-0000-0000-000000000001', 'demo', 'completed', '{}');

INSERT INTO sensor_measurements
    (event_id, simulation_id, cow_id, sensor_id, metric_type, value, recorded_at, received_at, source)
VALUES ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001',
        'COW-001', 'COW-001:body_temperature_c', 'body_temperature_c', 38.5,
        '2025-01-01 00:00:00+00', '2025-01-01 00:00:01+00', 'synthetic');

INSERT INTO cow_latest_state
SELECT * FROM sensor_measurements WHERE event_id = '00000000-0000-0000-0000-000000000002';

INSERT INTO manual_records (id, kind, cow_id, observed_at, created_by, version, payload, idempotency_key)
SELECT '00000000-0000-0000-0000-000000000003', 'inspections', 'COW-001',
       '2025-01-01 00:00:00+00', id, 2, '{"notes":"corrected"}', 'recovery-fixture'
FROM users WHERE username = 'operator';

INSERT INTO manual_revisions (record_id, version, payload, observed_at, created_by, reason)
SELECT r.id, v.version, jsonb_build_object('notes', v.notes), r.observed_at, r.created_by, v.reason
FROM manual_records r
CROSS JOIN (VALUES (1, 'original', 'created'), (2, 'corrected', 'test correction')) AS v(version, notes, reason)
WHERE r.id = '00000000-0000-0000-0000-000000000003';

INSERT INTO ml_predictions (id, cow_id, window_start, window_end, status, anomaly_score,
                            model_version, schema_version, metric_summary, herd_evidence)
VALUES ('00000000-0000-0000-0000-000000000004', 'COW-001', '2025-01-01 00:00:00+00',
        '2025-01-01 01:00:00+00', 'anomaly', 0.5, 'recovery-fixture', 1,
        '[{"metric":"body_temperature_c"}]', '{"herd_size":200}');

INSERT INTO alerts (id, cow_id, state, prediction_id)
VALUES ('00000000-0000-0000-0000-000000000005', 'COW-001', 'acknowledged',
        '00000000-0000-0000-0000-000000000004');

INSERT INTO alert_actions (id, alert_id, user_id, action, note)
SELECT '00000000-0000-0000-0000-000000000006', '00000000-0000-0000-0000-000000000005',
       id, 'acknowledged', 'recovery check'
FROM users WHERE username = 'operator';

COMMIT;
