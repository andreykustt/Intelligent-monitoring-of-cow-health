package analyzer

import (
	"bytes"
	"context"
	"cowhealth/internal/platform"
	_ "embed"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"net/http"
	"time"
)

//go:embed features_v2.sql
var windowFeaturesSQL string

const featureSchema = 2
const minAnalyzedMinutes = 48

// Order is part of schema 2. Latest hourly totals already cover the preceding hour.
var denseMetrics = []string{"body_temperature_c", "heart_rate_bpm", "respiratory_rate_bpm", "activity_index", "steps_per_min"}
var latestMetrics = []string{"rumen_ph", "rumination_min_1h", "feed_intake_kg_1h", "water_intake_l_1h"}

type result struct {
	Status string   `json:"status"`
	Score  *float64 `json:"anomaly_score"`
	Model  string   `json:"model_version"`
}

func Run(ctx context.Context, db *pgxpool.Pool) {
	go platform.Outbox(ctx, db, "ml-analyzer")
	client := &http.Client{Timeout: 5 * time.Second}
	for ctx.Err() == nil {
		_, _ = db.Exec(ctx, `INSERT INTO analysis_jobs(cow_id,window_end) SELECT cow_id,date_bin(interval '5 minutes',recorded_at,'2000-01-01')+interval '5 minutes' FROM sensor_measurements JOIN cows ON cows.id=cow_id WHERE removed_at IS NULL AND recorded_at>now()-interval '90 days' AND recorded_at<date_bin(interval '5 minutes',now(),'2000-01-01') GROUP BY 1,2 HAVING max(received_at)<now()-interval '10 seconds' ON CONFLICT DO NOTHING`)
		rows, e := db.Query(ctx, `SELECT j.cow_id,c.farm_id,j.window_end
		    FROM analysis_jobs j JOIN cows c ON c.id=j.cow_id
		    WHERE c.removed_at IS NULL AND j.completed_at IS NULL AND j.next_attempt_at<=now()
		    ORDER BY j.window_end,j.cow_id LIMIT 200`)
		if e != nil {
			platform.Pause(ctx, time.Second)
			continue
		}
		type job struct {
			Cow  string
			Farm string
			End  time.Time
		}
		jobs := []job{}
		for rows.Next() {
			var j job
			if rows.Scan(&j.Cow, &j.Farm, &j.End) == nil {
				jobs = append(jobs, j)
			}
		}
		rows.Close()
		type windowKey struct {
			farm string
			end  time.Time
		}
		type snapshot struct {
			window herdWindow
			err    error
		}
		herds := make(map[windowKey]snapshot)
		for _, j := range jobs {
			key := windowKey{j.Farm, j.End.UTC()}
			herd, loaded := herds[key]
			if !loaded {
				herd.window, herd.err = loadHerdWindow(ctx, db, j.Farm, j.End)
				herds[key] = herd
			}
			e = herd.err
			if e == nil {
				e = analyze(ctx, db, client, j.Cow, j.End, herd.window.deviations(j.Cow))
			}
			if e != nil {
				_, _ = db.Exec(ctx, "UPDATE analysis_jobs SET attempts=attempts+1,last_error=$3,next_attempt_at=now()+interval '30 seconds' WHERE cow_id=$1 AND window_end=$2", j.Cow, j.End, e.Error())
			}
		}
		platform.Pause(ctx, 5*time.Second)
	}
}

type metricSummary struct {
	Metric string  `json:"metric_type"`
	Mean   float64 `json:"mean"`
	StdDev float64 `json:"stddev"`
	Slope  float64 `json:"slope_per_minute"`
}

func windowFeatures(ctx context.Context, db *pgxpool.Pool, cow string, end time.Time) ([]float64, []metricSummary, error) {
	rows, err := db.Query(ctx, windowFeaturesSQL, cow, denseMetrics, latestMetrics, end)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	type measurement struct {
		count int
		stats metricSummary
	}
	byMetric := make(map[string]measurement)
	for rows.Next() {
		var m measurement
		if err := rows.Scan(&m.stats.Metric, &m.count, &m.stats.Mean, &m.stats.StdDev, &m.stats.Slope); err != nil {
			return nil, nil, err
		}
		byMetric[m.stats.Metric] = m
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	features := make([]float64, 0, len(denseMetrics)*3+len(latestMetrics))
	summary := make([]metricSummary, 0, len(denseMetrics))
	for _, metric := range denseMetrics {
		m := byMetric[metric]
		if m.count < minAnalyzedMinutes {
			return nil, nil, nil
		}
		features = append(features, m.stats.Mean, m.stats.StdDev, m.stats.Slope)
		summary = append(summary, m.stats)
	}
	for _, metric := range latestMetrics {
		m := byMetric[metric]
		if m.count == 0 {
			return nil, nil, nil
		}
		features = append(features, m.stats.Mean)
	}
	return features, summary, nil
}

func analyze(ctx context.Context, db *pgxpool.Pool, client *http.Client, cow string, end time.Time, herd []herdComparison) error {
	features, summary, e := windowFeatures(ctx, db, cow, end)
	if e != nil {
		return e
	}
	b, _ := json.Marshal(map[string]any{"cow_id": cow, "window_end": end, "window_start": end.Add(-time.Hour), "features": features, "feature_schema_version": featureSchema})
	req, e := http.NewRequestWithContext(ctx, "POST", platform.Env("ML_URL", "http://ml-service:8000")+"/predict", bytes.NewReader(b))
	if e != nil {
		return e
	}
	req.Header.Set("Content-Type", "application/json")
	resp, e := client.Do(req)
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("inference HTTP %d", resp.StatusCode)
	}
	var p result
	if e = json.NewDecoder(resp.Body).Decode(&p); e != nil {
		return e
	}
	if p.Model == "" || (p.Status != "anomaly" && p.Status != "no_anomaly" && p.Status != "insufficient_data") {
		return fmt.Errorf("invalid model response")
	}
	var herdEvidence any
	if len(herd) > 0 {
		p.Status = "anomaly"
		herdEvidence = herd
	}
	tx, e := db.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(ctx)
	var removed bool
	if e = tx.QueryRow(ctx, "SELECT removed_at IS NOT NULL FROM cows WHERE id=$1 FOR SHARE", cow).Scan(&removed); e != nil {
		return e
	}
	if removed {
		return nil
	}
	pid := platform.ID()
	var evidence any
	if p.Status == "anomaly" && features != nil {
		evidence = summary
	}
	var inserted string
	e = tx.QueryRow(ctx, `INSERT INTO ml_predictions(id,cow_id,window_start,window_end,status,anomaly_score,model_version,schema_version,metric_summary,herd_evidence)
	    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
	    ON CONFLICT(cow_id,window_end,model_version,schema_version) DO UPDATE SET status=ml_predictions.status
	    RETURNING id::text`, pid, cow, end.Add(-time.Hour), end, p.Status, p.Score, p.Model, featureSchema, evidence, herdEvidence).Scan(&inserted)
	if e != nil {
		return e
	}
	if inserted == pid {
		_, e = tx.Exec(ctx, `INSERT INTO outbox_events(id,event_type,payload,owner) SELECT $1,'prediction.created.v1',jsonb_build_object('cow_id',id,'farm_id',farm_id,'status',$3::text),'ml-analyzer' FROM cows WHERE id=$2`, platform.ID(), cow, p.Status)
		if e != nil {
			return e
		}
		if p.Status == "anomaly" {
			aid := platform.ID()
			var alertID string
			e = tx.QueryRow(ctx, `INSERT INTO alerts(id,cow_id,prediction_id,last_seen) VALUES($1,$2,$3,$4) ON CONFLICT(cow_id,condition) WHERE state!='resolved' DO UPDATE SET last_seen=GREATEST(alerts.last_seen,EXCLUDED.last_seen),prediction_id=CASE WHEN EXCLUDED.last_seen>=alerts.last_seen THEN EXCLUDED.prediction_id ELSE alerts.prediction_id END RETURNING id::text`, aid, cow, pid, end).Scan(&alertID)
			if e != nil {
				return e
			}
			key := "alert.updated.v1"
			if alertID == aid {
				key = "alert.created.v1"
			}
			_, e = tx.Exec(ctx, `INSERT INTO outbox_events(id,event_type,payload,owner) SELECT $1,$2,jsonb_build_object('id',$3::text,'cow_id',id,'farm_id',farm_id),'ml-analyzer' FROM cows WHERE id=$4`, platform.ID(), key, alertID, cow)
			if e != nil {
				return e
			}
		}
	}
	_, e = tx.Exec(ctx, "UPDATE analysis_jobs SET completed_at=now(),last_error=NULL WHERE cow_id=$1 AND window_end=$2", cow, end)
	if e != nil {
		return e
	}
	return tx.Commit(ctx)
}
