import json
import unittest
from unittest.mock import Mock

from load_stream import DeliveryTimes


class DeliveryTimesTest(unittest.TestCase):
    def setUp(self):
        cookies = Mock()
        cookies.add_cookie_header.side_effect = lambda request: request.add_header('Cookie', 'session=test')
        self.stream = DeliveryTimes('http://localhost:8080', cookies, 'this-run')

    def test_counts_only_matching_commits_and_uses_first_receipt(self):
        def envelope(event_id, simulation):
            return {'type': 'telemetry.update.v1', 'data': {'measurement': {
                'event_id': event_id, 'simulation_id': simulation,
            }}}

        self.stream.record(json.dumps([envelope('delivered', 'this-run'), envelope('foreign', 'other')]).encode(), 6500)
        self.stream.record(json.dumps([envelope('delivered', 'this-run')]).encode(), 7000)
        stored, report = self.stream.summarize(
            [('delivered', 4000), ('unmatched', 4000), ('missing-ts', None)],
            3000, 9000, (450, 550), (400, 600),
        )
        self.assertEqual(stored, 2)
        self.assertEqual(report['ws_commit_to_receive_p95_ms'], 2)
        self.assertEqual(report['ws_unmatched_commits'], 1)
        self.assertEqual(report['ws_latency_samples'], 1)
        self.assertEqual(report['ws_errors'], {'missing_commit_timestamp': 1})
        self.assertNotIn('foreign', self.stream.received)

    def test_rejects_unreliable_clock_without_hiding_delivery(self):
        self.stream.received['matched'] = 6500
        _, report = self.stream.summarize([('matched', 4000)], 3000, 9000, (0, 100), (200, 300))
        self.assertEqual(report['ws_matched_events'], 1)
        self.assertIsNone(report['ws_commit_to_receive_p95_ms'])
        self.assertEqual(report['ws_errors'], {'inconsistent_clock_calibration': 1})


if __name__ == '__main__':
    unittest.main()
