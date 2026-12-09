"""Collect delivery timestamps for one simulated herd."""
import json
import math
import time
from collections import Counter
from threading import Event, Thread
from urllib.request import Request

from websockets.exceptions import ConnectionClosed, InvalidHandshake
from websockets.sync.client import connect


def percentile(values, fraction=0.95):
    return sorted(values)[math.ceil(len(values) * fraction) - 1] if values else None


def clock_bounds(read_database_clock):
    """Bound client clock minus DB clock using several round trips."""
    lower, upper = [], []
    for _ in range(5):
        sent = time.time_ns() // 1000
        database = read_database_clock()
        received = time.time_ns() // 1000
        lower.append(sent - database)
        upper.append(received - database)
    return max(lower), min(upper)


class DeliveryTimes:
    def __init__(self, origin, cookies, simulation_id):
        stream = origin + '/api/v1/stream?farm_id=demo'
        request = Request(stream)
        cookies.add_cookie_header(request)
        if not (cookie := request.get_header('Cookie')):
            raise RuntimeError('No session cookie for WebSocket')
        self.uri = 'ws' + stream[4:]
        self.origin = origin
        self.cookie = cookie
        self.simulation_id = simulation_id
        self.received = {}
        self.payloads = []
        self.errors = Counter()
        self.stop = Event()
        self.thread = Thread(target=self.read, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stop.set()
        self.thread.join()

    def read(self):
        while not self.stop.is_set():
            try:
                with connect(
                    self.uri, origin=self.origin, additional_headers={'Cookie': self.cookie},
                    proxy=None, compression=None, open_timeout=5, close_timeout=1,
                ) as stream:
                    while not self.stop.is_set():
                        try:
                            frame = stream.recv(timeout=0.25, decode=False)
                        except TimeoutError:
                            continue
                        self.record(frame, time.time_ns() // 1000)
            except (ConnectionClosed, InvalidHandshake, OSError) as error:
                if not self.stop.is_set():
                    self.errors[type(error).__name__] += 1
                    self.stop.wait(0.25)

    def record(self, frame, timestamp):
        try:
            batch = json.loads(frame)
            if not isinstance(batch, list):
                raise ValueError('expected WebSocket event array')
            ids = []
            for envelope in batch:
                if envelope['type'] != 'telemetry.update.v1':
                    continue
                measurement = envelope['data']['measurement']
                if measurement['simulation_id'] == self.simulation_id:
                    ids.append(measurement['event_id'])
        except (ValueError, KeyError, TypeError):
            self.errors['invalid_payload'] += 1
            return
        if ids:
            self.payloads.append((timestamp, len(frame)))
            for event_id in ids:
                self.received.setdefault(event_id, timestamp)

    def summarize(self, rows, start, end, before, after):
        # A common offset must be consistent with both calibrations.
        lower, upper = max(before[0], after[0]), min(before[1], after[1])
        valid_clock = lower <= upper
        offset = (lower + upper) / 2
        uncertainty = (upper - lower) / 2 if valid_clock else None
        stored, matched, missing_commit = 0, 0, 0
        samples = []
        for event_id, committed in rows:
            if committed is None:
                missing_commit += 1
                continue
            stored += 1
            received = self.received.get(event_id)
            if received is None:
                continue
            matched += 1
            if valid_clock:
                if received - committed < lower:
                    self.errors['receipt_precedes_commit'] += 1
                    continue
                samples.append(max(0, received - committed - offset) / 1000)
        if not valid_clock:
            self.errors['inconsistent_clock_calibration'] += 1
        if missing_commit:
            self.errors['missing_commit_timestamp'] += missing_commit
        payload_bytes = [size for received, size in self.payloads if start <= received - offset < end]
        p95 = percentile(samples)
        return stored, {
            'ws_matched_events': matched,
            'ws_latency_samples': len(samples),
            'ws_unmatched_commits': stored - matched,
            'ws_commit_to_receive_p95_ms': round(p95, 2) if p95 is not None else None,
            'ws_clock_uncertainty_ms': round(uncertainty / 1000, 3) if valid_clock else None,
            'ws_batch_payload_p95_bytes': percentile(payload_bytes) if valid_clock else None,
            'ws_errors': dict(self.errors),
        }
