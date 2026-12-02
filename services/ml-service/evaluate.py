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

from baseline import BASELINE_VERSION, fit_baseline, isolation_forest
from features import (
    FEATURE_SCHEMA_VERSION, METRICS, MIN_COVERED_MINUTES,
    WINDOW_MINUTES, WINDOW_STEP_MINUTES, minute_means, window_features,
)

SEED = 42
DURATION_MINUTES = 6 * 60
SAMPLE_INTERVALS = (1, 5, 10, 15, 30, 60)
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
    intervals: dict[int, int]

    def describe(self):
        return {
            "start_utc": datetime.fromtimestamp(self.start * 60, timezone.utc).isoformat(),
            "cow_ids": [self.cows.start, self.cows.stop - 1],
            "windows": len(self.windows),
            "insufficient_windows": sum(w.features is None for w in self.windows),
            "cows_by_sample_interval_seconds": {
                interval: sum(value == interval for value in self.intervals.values())
                for interval in SAMPLE_INTERVALS
            },
            "episodes_by_kind": {
                kind: sum(e.kind == kind for e in self.episodes.values())
                for kind in EPISODE_SHIFTS
            },
        }


def synthetic_readings(rng, start, episode, pulse_gap, sample_seconds, simulator_profile):
    minutes = np.arange(DURATION_MINUTES)
    centers = np.tile(SIMULATOR_BASE, (DURATION_MINUTES, 1))
    if not simulator_profile:
        phase = rng.uniform(0, 2 * np.pi)
        cycle = np.sin(2 * np.pi * minutes / 180 + phase)
        centers += rng.normal(0, ANIMAL_VARIATION) + cycle[:, None] * PERIODIC_VARIATION
    if episode is not None:
        offset = episode.start - start
        duration = episode.end - episode.start
        ramp = np.minimum((np.arange(duration) + 1) / 10, 1)
        centers[offset:offset + duration] += ramp[:, None] * EPISODE_SHIFTS[episode.kind]

    samples_per_minute = 60 // sample_seconds
    noise = rng.normal(0, SIMULATOR_BASE * SIMULATOR_NOISE,
                       size=(DURATION_MINUTES, samples_per_minute, len(METRICS)))
    values = np.maximum(centers[:, None, :] + noise, 0)
    values[:, :, 2] = np.minimum(values[:, :, 2], 1)
    for minute, samples in enumerate(values):
        for sample, row in enumerate(samples):
            recorded_at = (start + minute) * 60 + sample * sample_seconds
            for metric, value in zip(METRICS, row):
                if not (pulse_gap and metric == "heart_rate_bpm" and 30 <= minute < 50):
                    yield recorded_at, metric, float(value)


def build_split(start: int, cows: range, with_episodes: bool) -> Dataset:
    dataset = Dataset(start, cows, [], {}, {})
    for index, cow in enumerate(cows):
        rng = np.random.default_rng([SEED, cow])
        interval = SAMPLE_INTERVALS[index % len(SAMPLE_INTERVALS)]
        cohort = index // len(SAMPLE_INTERVALS)
        dataset.intervals[cow] = interval
        episode = None
        if with_episodes and cohort < 4:
            onset = start + int(rng.integers(130, 236))
            kind = tuple(EPISODE_SHIFTS)[cohort]
            episode = Episode(onset, onset + int(rng.integers(25, 66)), kind)
            dataset.episodes[cow] = episode
        minutes = minute_means(synthetic_readings(
            rng, start, episode, pulse_gap=(cohort + index) % 4 == 0,
            sample_seconds=interval, simulator_profile=cohort % 2 == 0,
        ))
        for end in range(start + WINDOW_MINUTES, start + DURATION_MINUTES + 1, WINDOW_STEP_MINUTES):
            dataset.windows.append(Window(cow, end, window_features(minutes, end)))
    return dataset


def is_normal(window: Window, episodes: dict[int, Episode]) -> bool:
    episode = episodes.get(window.cow)
    return (episode is None or window.end <= episode.start
            or window.end - WINDOW_MINUTES >= episode.end)


def development_splits():
    training = build_split(START_MINUTE, range(1, 49), with_episodes=False)
    validation = build_split(START_MINUTE + 1440, range(49, 85), with_episodes=True)
    return training, validation


def feature_matrix(dataset):
    windows = [window for window in dataset.windows if window.features is not None]
    return windows, np.array([window.features for window in windows])


def fit_lof(training_features):
    return make_pipeline(
        StandardScaler(), LocalOutlierFactor(n_neighbors=35, novelty=True, n_jobs=1),
    ).fit(training_features)


def calibrate(windows, episodes, scores):
    normal_scores = scores[[is_normal(w, episodes) for w in windows]]
    return float(np.quantile(normal_scores, 1 - FALSE_ALERT_BUDGET, method="higher"))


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
    windows, features = feature_matrix(dataset)
    scores = -model.decision_function(features)
    samples = []
    for _ in range(5):
        start = perf_counter()
        model.decision_function(features)
        samples.append((perf_counter() - start) * 1_000_000 / len(windows))
    return windows, scores, round(median(samples), 3)


def run_evaluation():
    training, validation = development_splits()
    test = build_split(START_MINUTE + 2880, range(85, 121), with_episodes=True)
    _, train_features = feature_matrix(training)
    models = {
        BASELINE_VERSION: fit_baseline(),
        "time-series-iforest": isolation_forest().fit(train_features),
        "time-series-lof": fit_lof(train_features),
    }

    results = {}
    for name, model in models.items():
        windows, scores, _ = score(validation, model)
        threshold = (0.0 if name == BASELINE_VERSION else
                     calibrate(windows, validation.episodes, scores))
        results[name] = {
            "threshold": threshold,
            "threshold_source": "original baseline threshold" if name == BASELINE_VERSION else "validation normal windows",
            "validation": summarize(windows, validation.episodes, scores, threshold),
        }

    eligible = [name for name in results
                if results[name]["validation"]["false_alert_rate"] <= FALSE_ALERT_BUDGET]
    ranked = sorted(eligible, key=lambda name: (
        -results[name]["validation"]["episode_detection_rate"],
        results[name]["validation"]["false_alert_rate"],
        results[name]["validation"]["median_detection_delay_minutes"]
        if results[name]["validation"]["median_detection_delay_minutes"] is not None else float("inf"),
        name != BASELINE_VERSION,
        name,
    ))

    for name, model in models.items():
        windows, scores, score_time = score(test, model)
        threshold = results[name]["threshold"]
        results[name]["test"] = summarize(windows, test.episodes, scores, threshold)
        results[name]["test"]["score_microseconds_per_window"] = score_time
        interval_results = {}
        for interval in SAMPLE_INTERVALS:
            indexes = [i for i, window in enumerate(windows) if test.intervals[window.cow] == interval]
            episodes = {cow: e for cow, e in test.episodes.items() if test.intervals[cow] == interval}
            interval_results[interval] = summarize([windows[i] for i in indexes], episodes, scores[indexes], threshold)
        results[name]["test_by_sample_interval_seconds"] = interval_results

    return {
        "dataset": "fixed-seed synthetic telemetry, no farm records or clinical labels",
        "seed": SEED,
        "sample_intervals_seconds": SAMPLE_INTERVALS,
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
