"""Offline counterpart to the analyzer's schema-1 PostgreSQL aggregation."""

from __future__ import annotations

from collections.abc import Iterable
from math import sqrt
from statistics import fmean

METRICS = ("body_temperature_c", "heart_rate_bpm", "activity_index")
WINDOW_MINUTES = 60
WINDOW_STEP_MINUTES = 5
MIN_COVERED_MINUTES = 48
FEATURE_SCHEMA_VERSION = 1

Reading = tuple[int, str, float]  # UTC epoch seconds, metric, value for one cow.


def minute_means(readings: Iterable[Reading]) -> dict[str, dict[int, float]]:
    buckets: dict[str, dict[int, list[float]]] = {metric: {} for metric in METRICS}
    for recorded_at, metric, value in readings:
        if metric in buckets:
            buckets[metric].setdefault(recorded_at // 60, []).append(value)
    return {
        metric: {minute: fmean(values) for minute, values in by_minute.items()}
        for metric, by_minute in buckets.items()
    }


def window_features(minutes: dict[str, dict[int, float]], end_minute: int) -> list[float] | None:
    """Return features for the half-open hour, with an end in UTC epoch minutes."""
    start_minute = end_minute - WINDOW_MINUTES
    features = []
    for metric in METRICS:
        values = minutes[metric]
        points = [(minute - start_minute, values[minute])
                  for minute in range(start_minute, end_minute) if minute in values]
        if len(points) < MIN_COVERED_MINUTES:
            return None

        times, readings = zip(*points)
        time_mean = fmean(times)
        mean = fmean(readings)
        std = sqrt(fmean((value - mean) ** 2 for value in readings))
        slope = (sum((time - time_mean) * (value - mean) for time, value in points)
                 / sum((time - time_mean) ** 2 for time in times))
        features.extend((mean, std, slope))
    return features
