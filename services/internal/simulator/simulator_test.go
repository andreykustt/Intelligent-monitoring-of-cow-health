package simulator

import (
	"math"
	"math/rand"
	"testing"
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
