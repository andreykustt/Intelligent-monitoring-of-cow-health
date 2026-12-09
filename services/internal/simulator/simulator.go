package simulator

import (
	"bytes"
	"context"
	"cowhealth/internal/platform"
	"cowhealth/internal/telemetry"
	"encoding/json"
	"github.com/jackc/pgx/v5/pgxpool"
	"math"
	"math/rand"
	"net/http"
	"time"
)

type run struct {
	ID, Farm, State string
	Version         int
	Config          platform.SimConfig
	Cows            []string
	Started         time.Time
	PausedAt        time.Time
	PausedFor       time.Duration
	Last            map[string]time.Time
	Values          map[string]float64
	RNG             *rand.Rand
	Sent, Retries   int
	AnomalyRNG      *rand.Rand
	AnomalyCows     map[string]bool
	AnomalyHour     int
}

func (a *run) elapsed(now time.Time) time.Duration {
	if !a.PausedAt.IsZero() {
		now = a.PausedAt
	}
	return now.Sub(a.Started) - a.PausedFor
}

func Run(ctx context.Context, db *pgxpool.Pool) {
	p := &platform.Publisher{}
	defer p.Close()
	client := &http.Client{Timeout: 7 * time.Second}
	runs := map[string]*run{}
	for ctx.Err() == nil {
		rows, e := db.Query(ctx, `SELECT id::text,farm_id,config,version,created_at,state FROM simulations WHERE state IN ('starting','running','paused') ORDER BY created_at`)
		if e != nil {
			platform.Pause(ctx, time.Second)
			continue
		}
		for rows.Next() {
			var id, farm, state string
			var raw []byte
			var v int
			var created time.Time
			if rows.Scan(&id, &farm, &raw, &v, &created, &state) != nil {
				continue
			}
			a := runs[id]
			if a == nil {
				a = &run{ID: id, Farm: farm, Version: 0, Started: time.Now(), State: "starting", Last: map[string]time.Time{}}
				runs[id] = a
				if state != "starting" {
					a.State = "failed"
				}
			}
			if a.Version != v {
				if err := json.Unmarshal(raw, &a.Config); err != nil || a.Config.Validate() != nil {
					a.State = "failed"
					a.Version = v
					continue
				}
				if a.RNG == nil {
					a.RNG = rand.New(rand.NewSource(a.Config.Seed))
					a.AnomalyRNG = rand.New(rand.NewSource(a.Config.Seed))
				}
				a.Version = v
				var action string
				if db.QueryRow(ctx, "SELECT action FROM simulation_commands WHERE simulation_id=$1 AND version=$2", id, v).Scan(&action) != nil {
					continue
				}
				if a.State != "failed" {
					switch action {
					case "start":
						a.State = "running"
					case "resume":
						if !a.PausedAt.IsZero() {
							a.PausedFor += time.Since(a.PausedAt)
							a.PausedAt = time.Time{}
						}
						a.State = "running"
					case "pause":
						a.PausedAt = time.Now()
						a.State = "paused"
					case "stop":
						a.State = "stopped"
					}
				}
				if a.Cows == nil {
					cr, e := db.Query(ctx, "SELECT id FROM cows WHERE farm_id=$1 AND removed_at IS NULL ORDER BY id LIMIT $2", farm, a.Config.CowCount)
					if e == nil {
						for cr.Next() {
							var cow string
							if cr.Scan(&cow) == nil {
								a.Cows = append(a.Cows, cow)
							}
						}
						cr.Close()
					}
				}
			}
		}
		rows.Close()
		for _, a := range runs {
			if a.State == "running" {
				if a.elapsed(time.Now()) >= time.Duration(a.Config.Duration)*time.Second {
					a.State = "completed"
				} else {
					generate(ctx, a, client)
				}
			}
			if status(ctx, a, p) && (a.State == "completed" || a.State == "stopped" || a.State == "failed") {
				delete(runs, a.ID)
			}
		}
		platform.Pause(ctx, time.Second)
	}
}
func status(ctx context.Context, a *run, p *platform.Publisher) bool {
	b, _ := json.Marshal(map[string]any{"event_id": platform.ID(), "type": "simulation.status_changed.v1", "occurred_at": time.Now().UTC(), "data": map[string]any{"id": a.ID, "farm_id": a.Farm, "version": a.Version, "state": a.State, "progress": map[string]any{"sent": a.Sent, "retries": a.Retries, "elapsed_seconds": int(a.elapsed(time.Now()).Seconds())}}})
	c, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return p.Publish(c, "simulation.status_changed.v1", b) == nil
}

// nextSyntheticValue limits each sample's movement and pulls it toward the
// current scenario target. The band is a demo parameter, not a clinical range.
func nextSyntheticValue(previous, target, band, noise float64) float64 {
	step := (target-previous)*0.15 + noise*band*0.12
	step = math.Max(-band*0.25, math.Min(band*0.25, step))
	return math.Max(0, previous+step)
}

// anomalyGroup excludes the preceding group whenever there are other cows.
func (a *run) anomalyGroup(elapsed time.Duration) map[string]bool {
	if a.Config.Scenario != "anomaly" || len(a.Cows) == 0 {
		return nil
	}
	hour := int(elapsed / time.Hour)
	if a.AnomalyCows == nil || a.AnomalyHour != hour {
		candidates := make([]string, 0, len(a.Cows))
		for _, cow := range a.Cows {
			if !a.AnomalyCows[cow] || len(a.Cows) == 1 {
				candidates = append(candidates, cow)
			}
		}
		count := (len(a.Cows) + 9) / 10
		a.AnomalyCows = make(map[string]bool, count)
		for _, i := range a.AnomalyRNG.Perm(len(candidates))[:count] {
			a.AnomalyCows[candidates[i]] = true
		}
		a.AnomalyHour = hour
	}
	return a.AnomalyCows
}

func generate(ctx context.Context, a *run, client *http.Client) {
	base := map[string]float64{"body_temperature_c": 38.6, "heart_rate_bpm": 65, "respiratory_rate_bpm": 25, "activity_index": 0.5, "steps_per_min": 12, "rumen_ph": 6.4, "rumination_min_1h": 25, "feed_intake_kg_1h": 2, "water_intake_l_1h": 4}
	if a.Values == nil {
		a.Values = make(map[string]float64)
	}
	anomalies := a.anomalyGroup(a.elapsed(time.Now()))
	for _, m := range a.Config.Metrics {
		if time.Since(a.Last[m]) < time.Duration(a.Config.Intervals[m])*time.Millisecond {
			continue
		}
		a.Last[m] = time.Now()
		for _, cow := range a.Cows {
			if ctx.Err() != nil {
				return
			}
			target := base[m]
			if anomalies[cow] {
				switch m {
				case "body_temperature_c":
					target += 2
				case "heart_rate_bpm":
					target += 40
				case "activity_index":
					target = .1
				}
			}
			sensor := cow + ":" + m
			previous, seen := a.Values[sensor]
			if !seen {
				previous = target
			}
			band := base[m] * 0.05
			if m == "body_temperature_c" {
				band = 0.2
			}
			v := nextSyntheticValue(previous, target, band, a.RNG.NormFloat64())
			a.Values[sensor] = v
			e := telemetry.Event{Version: 1, ID: platform.ID(), Simulation: a.ID, Cow: cow, Sensor: sensor, Recorded: time.Now().UTC(), Metric: m, Value: v, Source: "synthetic"}
			if !send(ctx, a, e, client) {
				a.State = "failed"
				return
			}
		}
	}
}
func send(ctx context.Context, a *run, e telemetry.Event, client *http.Client) bool {
	b, _ := json.Marshal(e)
	for attempt := 0; attempt < 5; attempt++ {
		r, err := http.NewRequestWithContext(ctx, "POST", platform.Env("INGEST_URL", "http://ingest-service:8080")+"/internal/v1/telemetry", bytes.NewReader(b))
		if err != nil {
			return false
		}
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+platform.Required("INTERNAL_TOKEN"))
		resp, err := client.Do(r)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == 202 {
				a.Sent++
				return true
			}
			if resp.StatusCode < 500 {
				return false
			}
		}
		a.Retries++
		platform.Pause(ctx, time.Duration(1<<attempt)*time.Second)
	}
	return false
}
