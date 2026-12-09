INSERT INTO farms (id, name) VALUES
    ('ranking-other', 'Other test farm'),
    ('ranking-empty', 'Empty test farm');
INSERT INTO user_farms (user_id, farm_id)
SELECT id, farm_id
FROM users CROSS JOIN (VALUES ('ranking-other'), ('ranking-empty')) AS farms(farm_id)
WHERE username = 'admin';
INSERT INTO cows (id, farm_id, name) VALUES ('RANK-OTHER', 'ranking-other', 'Other test cow');

WITH fixtures(cow_id, age, state) AS (VALUES
    ('COW-001', interval '2 hours', 'open'),
    ('COW-001', interval '24 hours' - interval '2 minutes', 'resolved'),
    ('COW-001', interval '24 hours' + interval '2 minutes', 'resolved'),
    ('COW-001', interval '168 hours' - interval '2 minutes', 'resolved'),
    ('COW-001', interval '168 hours' + interval '2 minutes', 'resolved'),
    ('COW-001', interval '720 hours' - interval '2 minutes', 'resolved'),
    ('COW-002', interval '2 hours', 'resolved'),
    ('COW-002', interval '3 hours', 'resolved'),
    ('COW-003', interval '720 hours' + interval '2 minutes', 'resolved'),
    ('COW-003', interval '-1 hour', 'resolved'),
    ('RANK-OTHER', interval '2 hours', 'resolved')
), predictions AS (
    INSERT INTO ml_predictions (id, cow_id, window_start, window_end, status, model_version, schema_version)
    SELECT gen_random_uuid(), cow_id, now() - age - interval '1 hour', now() - age,
           'anomaly', 'ranking-fixture', 1
    FROM fixtures
    RETURNING id, cow_id, window_end
)
INSERT INTO alerts (id, cow_id, state, condition, prediction_id, created_at, last_seen)
SELECT gen_random_uuid(), p.cow_id, f.state, 'ranking-fixture', p.id, now() - f.age, now()
FROM predictions p
JOIN fixtures f ON f.cow_id = p.cow_id AND now() - f.age = p.window_end;
