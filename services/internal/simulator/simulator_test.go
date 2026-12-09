package simulator

import (
	"maps"
	"math"
	"math/rand"
	"testing"
	"time"

	"cowhealth/internal/platform"
)

func TestSyntheticTemperatureMovesGraduallyTowardAnomaly(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	value := 38.6
	for i := 0; i < 120; i++ {
		next := nextSyntheticValue(value, 40.6, 0.2, rng.NormFloat64())
		if math.Abs(next-value) > 0.05000001 {
			t.Fatalf("temperature jumped from %v to %v", value, next)
		}
		value = next
	}
	if math.Abs(value-40.6) > 0.2 {
		t.Fatalf("temperature did not approach scenario target: %v", value)
	}
}

func TestAnomalyGroupRotatesOnActiveHours(t *testing.T) {
	start := time.Now()
	a := &run{
		Config:     platform.SimConfig{Scenario: "anomaly"},
		Cows:       []string{"A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"},
		Started:    start,
		AnomalyRNG: rand.New(rand.NewSource(42)),
	}
	first := a.anomalyGroup(0)
	if len(first) != 2 {
		t.Fatalf("expected two cows, got %v", first)
	}
	a.PausedAt = start.Add(time.Hour - time.Second)
	afterPause := a.PausedAt.Add(3 * time.Hour)
	if got := a.anomalyGroup(a.elapsed(afterPause)); !maps.Equal(got, first) {
		t.Fatalf("group changed while paused: %v -> %v", first, got)
	}
	a.PausedFor = afterPause.Sub(a.PausedAt)
	a.PausedAt = time.Time{}
	second := a.anomalyGroup(a.elapsed(afterPause.Add(time.Second)))
	if len(second) != len(first) {
		t.Fatalf("unexpected group size after rotation: %v", second)
	}
	for cow := range first {
		if second[cow] {
			t.Fatalf("cow %s remained in the group after rotation", cow)
		}
	}
	copyRun := &run{Config: a.Config, Cows: a.Cows, AnomalyRNG: rand.New(rand.NewSource(42))}
	if !maps.Equal(first, copyRun.anomalyGroup(0)) || !maps.Equal(second, copyRun.anomalyGroup(time.Hour)) {
		t.Fatal("same seed did not reproduce the selected groups")
	}
	differentSeed := &run{Config: a.Config, Cows: a.Cows, AnomalyRNG: rand.New(rand.NewSource(43))}
	if maps.Equal(first, differentSeed.anomalyGroup(0)) {
		t.Fatal("changing the seed did not change the selected group")
	}
	a.Config.Scenario = "normal"
	if got := a.anomalyGroup(time.Hour); len(got) != 0 {
		t.Fatalf("ordinary fluctuations selected cows: %v", got)
	}
}

func TestAnomalyGroupWithOneCow(t *testing.T) {
	a := &run{
		Config:     platform.SimConfig{Scenario: "anomaly"},
		Cows:       []string{"A"},
		AnomalyRNG: rand.New(rand.NewSource(42)),
	}
	for _, elapsed := range []time.Duration{0, time.Hour} {
		if !a.anomalyGroup(elapsed)["A"] {
			t.Fatalf("only cow was excluded after %v", elapsed)
		}
	}
}
