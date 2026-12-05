package analyzer

import (
	"context"
	_ "embed"
	"math"
	"slices"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed herd.sql
var herdWindowSQL string

const minimumPeers = 10
const herdSpreadMultiplier = 6 * 1.4826 // Scale MAD to a normal standard deviation before applying the multiplier.

// Floors are the rounded-up 99.9th percentiles of absolute deviations from
// peer medians in ordinary synthetic windows, including 5-second sampling.
var herdRules = []struct {
	metric string
	floor  float64
}{
	{"body_temperature_c", 0.058},
	{"heart_rate_bpm", 0.774},
	{"activity_index", 0.0066},
}

type herdComparison struct {
	Metric     string  `json:"metric_type"`
	CowMean    float64 `json:"cow_mean"`
	HerdMedian float64 `json:"herd_median"`
	Threshold  float64 `json:"threshold"`
	PeerCount  int     `json:"peer_count"`
}

type herdWindow map[string]map[string]float64 // metric -> cow ID -> hourly mean

func loadHerdWindow(ctx context.Context, db *pgxpool.Pool, farm string, end time.Time) (herdWindow, error) {
	window := make(herdWindow, len(herdRules))
	metrics := make([]string, 0, len(herdRules))
	for _, rule := range herdRules {
		metrics = append(metrics, rule.metric)
		window[rule.metric] = make(map[string]float64)
	}
	rows, err := db.Query(ctx, herdWindowSQL, farm, metrics, end, minAnalyzedMinutes)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var cow, metric string
		var mean float64
		if err := rows.Scan(&cow, &metric, &mean); err != nil {
			return nil, err
		}
		window[metric][cow] = mean
	}
	return window, rows.Err()
}

func (w herdWindow) deviations(cow string) []herdComparison {
	var flagged []herdComparison
	for _, rule := range herdRules {
		means := w[rule.metric]
		mean, available := means[cow]
		if !available || len(means) <= minimumPeers {
			continue
		}
		peers := make([]float64, 0, len(means)-1)
		for id, value := range means {
			if id != cow {
				peers = append(peers, value)
			}
		}
		center := median(peers)
		for i, value := range peers {
			peers[i] = math.Abs(value - center)
		}
		threshold := math.Max(rule.floor, herdSpreadMultiplier*median(peers))
		if math.Abs(mean-center) > threshold {
			flagged = append(flagged, herdComparison{rule.metric, mean, center, threshold, len(peers)})
		}
	}
	return flagged
}

func median(values []float64) float64 {
	slices.Sort(values)
	middle := len(values) / 2
	if len(values)%2 == 0 {
		return (values[middle-1] + values[middle]) / 2
	}
	return values[middle]
}
