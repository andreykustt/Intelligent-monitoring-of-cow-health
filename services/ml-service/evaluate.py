"""Compare anomaly detectors on reproducible educational telemetry."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone
from statistics import median
from time import perf_counter

import numpy as np
from sklearn.neighbors import LocalOutlierFactor
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from features import (
    FEATURE_SCHEMA_VERSION, METRICS, MIN_COVERED_MINUTES,
    WINDOW_MINUTES, WINDOW_STEP_MINUTES, minute_means, window_features,
)
from train import VERSION, fit_baseline, isolation_forest

SEED = 42
DURATION_MINUTES = 6 * 60
SAMPLE_SECONDS = 5
FALSE_ALERT_BUDGET = 0.03
SIMULATOR_BASE = np.array([38.6, 65.0, 0.5])
SIMULATOR_NOISE = 0.025
ANIMAL_VARIATION = (0.18, 2.0, 0.028)
PERIODIC_VARIATION = (0.18, 1.8, 0.035)
EPISODE_SHIFTS = {
    "temperature": (0.40, 0.0, 0.0),
    "pulse_and_activity": (0.0, 6.0, -0.07),
    "subtle_activity": (0.0, 0.0, -0.035),
    "combined": (0.90, 14.0, -0.18),
}
START_MINUTE = int(datetime(2026, 1, 1, tzinfo=timezone.utc).timestamp()) // 60


@dataclass(frozen=True)
class Episode:
    start: int
    end: int
    kind: str


@dataclass(frozen=True)
class Window:
    cow: int
    end: int
    features: list[float] | None


@dataclass
class Dataset:
    start: int
    cows: range
    windows: list[Window]
    episodes: dict[int, Episode]

    def describe(self):
        return {
            "start_utc": datetime.fromtimestamp(self.start * 60, timezone.utc).isoformat(),
            "cow_ids": [self.cows.start, self.cows.stop - 1],
            "windows": len(self.windows),
            "insufficient_windows": sum(w.features is None for w in self.windows),
            "episodes_by_kind": {
                kind: sum(e.kind == kind for e in self.episodes.values())
                for kind in EPISODE_SHIFTS
            },
        }


def synthetic_readings(rng, start, episode, pulse_gap):
    minutes = np.arange(DURATION_MINUTES)
    animal_base = SIMULATOR_BASE + rng.normal(0, ANIMAL_VARIATION)
    phase = rng.uniform(0, 2 * np.pi)
    cycle = np.sin(2 * np.pi * minutes / 180 + phase)
    centers = animal_base + cycle[:, None] * PERIODIC_VARIATION
    if episode is not None:
        offset = episode.start - start
        duration = episode.end - episode.start
        ramp = np.minimum((np.arange(duration) + 1) / 10, 1)
        centers[offset:offset + duration] += ramp[:, None] * EPISODE_SHIFTS[episode.kind]

    samples_per_minute = 60 // SAMPLE_SECONDS
    noise = rng.normal(0, SIMULATOR_BASE * SIMULATOR_NOISE,
                       size=(DURATION_MINUTES, samples_per_minute, len(METRICS)))
    values = np.maximum(centers[:, None, :] + noise, 0)
    values[:, :, 2] = np.minimum(values[:, :, 2], 1)
    for minute, samples in enumerate(values):
        for sample, row in enumerate(samples):
            recorded_at = (start + minute) * 60 + sample * SAMPLE_SECONDS
            for metric, value in zip(METRICS, row):
                if not (pulse_gap and metric == "heart_rate_bpm" and 30 <= minute < 50):
                    yield recorded_at, metric, float(value)


def build_split(start: int, cows: range, with_episodes: bool) -> Dataset:
    dataset = Dataset(start, cows, [], {})
    for index, cow in enumerate(cows):
        rng = np.random.default_rng([SEED, cow])
        episode = None
        if with_episodes and index < 12:
            onset = start + int(rng.integers(130, 236))
            kind = tuple(EPISODE_SHIFTS)[index % len(EPISODE_SHIFTS)]
            episode = Episode(onset, onset + int(rng.integers(25, 66)), kind)
            dataset.episodes[cow] = episode
        minutes = minute_means(synthetic_readings(rng, start, episode, pulse_gap=cow % 4 == 0))
        for end in range(start + WINDOW_MINUTES, start + DURATION_MINUTES + 1, WINDOW_STEP_MINUTES):
            dataset.windows.append(Window(cow, end, window_features(minutes, end)))
    return dataset


def is_normal(window: Window, episodes: dict[int, Episode]) -> bool:
    episode = episodes.get(window.cow)
    return (episode is None or window.end <= episode.start
            or window.end - WINDOW_MINUTES >= episode.end)


def summarize(windows, episodes, scores, threshold):
    normal = 0
    false_alerts = 0
    detections = {}
    for window, score in zip(windows, scores, strict=True):
        alert = score > threshold
        if is_normal(window, episodes):
            normal += 1
            false_alerts += int(alert)
        elif alert:
            episode = episodes[window.cow]
            if episode.start < window.end <= episode.end:
                delay = window.end - episode.start
                detections[window.cow] = min(detections.get(window.cow, delay), delay)
    return {
        "normal_windows": normal,
        "false_alert_windows": false_alerts,
        "false_alert_rate": false_alerts / normal,
        "episodes": len(episodes),
        "detected_episodes": len(detections),
        "episode_detection_rate": len(detections) / len(episodes),
        "median_detection_delay_minutes": median(detections.values()) if detections else None,
    }


def score(dataset, model):
    windows = [window for window in dataset.windows if window.features is not None]
    features = np.array([window.features for window in windows])
    scores = -model.decision_function(features)
    samples = []
    for _ in range(5):
        start = perf_counter()
        model.decision_function(features)
        samples.append((perf_counter() - start) * 1_000_000 / len(windows))
    return windows, scores, round(median(samples), 3)


def run_evaluation():
    training = build_split(START_MINUTE, range(1, 33), with_episodes=False)
    validation = build_split(START_MINUTE + 1440, range(33, 53), with_episodes=True)
    test = build_split(START_MINUTE + 2880, range(53, 73), with_episodes=True)
    train_features = np.array([w.features for w in training.windows if w.features is not None])
    baseline, _ = fit_baseline()
    models = {
        VERSION: baseline,
        "time-series-iforest": isolation_forest().fit(train_features),
        "time-series-lof": make_pipeline(
            StandardScaler(), LocalOutlierFactor(n_neighbors=35, novelty=True, n_jobs=1),
        ).fit(train_features),
    }

    results = {}
    for name, model in models.items():
        windows, scores, _ = score(validation, model)
        normal_scores = scores[[is_normal(w, validation.episodes) for w in windows]]
        threshold = (0.0 if name == VERSION else
                     float(np.quantile(normal_scores, 1 - FALSE_ALERT_BUDGET, method="higher")))
        results[name] = {
            "threshold": threshold,
            "threshold_source": "current production threshold" if name == VERSION else "validation normal windows",
            "validation": summarize(windows, validation.episodes, scores, threshold),
        }

    eligible = [name for name in results
                if results[name]["validation"]["false_alert_rate"] <= FALSE_ALERT_BUDGET]
    ranked = sorted(eligible, key=lambda name: (
        -results[name]["validation"]["episode_detection_rate"],
        results[name]["validation"]["false_alert_rate"],
        results[name]["validation"]["median_detection_delay_minutes"]
        if results[name]["validation"]["median_detection_delay_minutes"] is not None else float("inf"),
        name != VERSION,
        name,
    ))

    for name, model in models.items():
        windows, scores, score_time = score(test, model)
        results[name]["test"] = summarize(windows, test.episodes, scores, results[name]["threshold"])
        results[name]["test"]["score_microseconds_per_window"] = score_time

    return {
        "dataset": "fixed-seed synthetic telemetry, no farm records or clinical labels",
        "seed": SEED,
        "sample_seconds": SAMPLE_SECONDS,
        "duration_minutes_per_cow": DURATION_MINUTES,
        "feature_schema_version": FEATURE_SCHEMA_VERSION,
        "metrics_in_order": METRICS,
        "window_minutes": WINDOW_MINUTES,
        "step_minutes": WINDOW_STEP_MINUTES,
        "minimum_covered_minutes_per_metric": MIN_COVERED_MINUTES,
        "splits": {"training": training.describe(), "validation": validation.describe(), "test": test.describe()},
        "validation_normal_window_false_alert_budget": FALSE_ALERT_BUDGET,
        "recommendation": ranked[0],
        "selection_rule": "validation only: most episodes detected within the false-alert budget, then fewer false alerts, then shorter delay",
        "models": results,
    }


if __name__ == "__main__":
    print(json.dumps(run_evaluation(), indent=2, allow_nan=False))
