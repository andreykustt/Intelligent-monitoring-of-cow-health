WITH minutes AS (
    SELECT metric_type, date_trunc('minute', recorded_at) AS minute, avg(value) AS value
    FROM sensor_measurements
    WHERE cow_id = $1 AND metric_type = ANY($2::text[])
      AND recorded_at >= $4::timestamptz - interval '1 hour' AND recorded_at < $4
    GROUP BY 1, 2
),
dense AS (
    SELECT metric_type, count(*) AS samples, avg(value) AS feature_value,
           stddev_pop(value) AS spread,
           coalesce(regr_slope(value, extract(epoch FROM minute) / 60), 0) AS slope
    FROM minutes
    GROUP BY metric_type
),
latest AS (
    SELECT DISTINCT ON (metric_type) metric_type, 1::bigint AS samples,
           value AS feature_value, 0::double precision AS spread, 0::double precision AS slope
    FROM sensor_measurements
    WHERE cow_id = $1 AND metric_type = ANY($3::text[])
      AND recorded_at >= $4::timestamptz - interval '15 minutes' AND recorded_at < $4
    ORDER BY metric_type, recorded_at DESC, received_at DESC, event_id DESC
)
SELECT * FROM dense
UNION ALL
SELECT * FROM latest
