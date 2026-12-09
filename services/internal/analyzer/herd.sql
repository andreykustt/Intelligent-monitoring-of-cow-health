WITH minutes AS (
    SELECT m.cow_id, m.metric_type, date_trunc('minute', m.recorded_at) AS minute,
           avg(m.value) AS value
    FROM sensor_measurements m
    JOIN cows c ON c.id = m.cow_id
    WHERE c.farm_id = $1 AND c.removed_at IS NULL AND m.metric_type = ANY($2::text[])
      AND m.recorded_at >= $3::timestamptz - interval '1 hour' AND m.recorded_at < $3
    GROUP BY 1, 2, 3
)
SELECT cow_id, metric_type, avg(value)
FROM minutes
GROUP BY cow_id, metric_type
HAVING count(*) >= $4
