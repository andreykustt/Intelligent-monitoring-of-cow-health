WITH minutes AS (
    SELECT date_trunc('minute', recorded_at) AS minute, avg(value) AS value
    FROM sensor_measurements
    WHERE cow_id = $1 AND metric_type = $2 AND recorded_at >= $3 AND recorded_at < $4
    GROUP BY 1
)
SELECT count(*),
       coalesce(avg(value), 0),
       coalesce(stddev_pop(value), 0),
       coalesce(regr_slope(value, extract(epoch FROM minute) / 60), 0)
FROM minutes
