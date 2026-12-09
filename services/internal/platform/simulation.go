package platform

import "fmt"

var Metrics = []string{"body_temperature_c", "respiratory_rate_bpm", "heart_rate_bpm", "activity_index", "steps_per_min", "rumen_ph", "rumination_min_1h", "feed_intake_kg_1h", "water_intake_l_1h"}

type SimConfig struct {
	CowCount  int            `json:"cow_count"`
	Metrics   []string       `json:"metrics_enabled"`
	Intervals map[string]int `json:"interval_ms_by_metric"`
	Duration  int            `json:"duration_seconds"`
	Mode      string         `json:"mode"`
	Scenario  string         `json:"scenario"`
	Seed      int64          `json:"seed"`
}

func (c SimConfig) Validate() error {
	if c.CowCount < 1 || c.CowCount > 1000 || c.Duration < 1 || c.Duration > 86400 {
		return fmt.Errorf("от 1 до 1000 животных, длительность 1–86400 секунд")
	}
	if c.Mode != "synthetic" {
		return fmt.Errorf("неизвестный режим")
	}
	if c.Scenario != "normal" && c.Scenario != "anomaly" {
		return fmt.Errorf("неизвестный сценарий")
	}
	if len(c.Metrics) == 0 {
		return fmt.Errorf("выберите метрики")
	}
	seen := map[string]bool{}
	for _, m := range c.Metrics {
		valid := false
		for _, v := range Metrics {
			if m == v {
				valid = true
			}
		}
		if !valid || seen[m] || c.Intervals[m] < 1000 || c.Intervals[m] > 3600000 {
			return fmt.Errorf("метрики уникальны, интервал 1000–3600000 мс")
		}
		seen[m] = true
	}
	return nil
}
