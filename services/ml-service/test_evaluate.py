from evaluate import Episode, Window, summarize


def test_detection_counts_each_episode_once_and_excludes_recovery_windows():
    episodes = {1: Episode(100, 120, "temperature"), 2: Episode(100, 105, "subtle_activity")}
    windows = [Window(cow, end, []) for cow, end in (
        (1, 100), (1, 105), (1, 110), (1, 125), (1, 180), (2, 105), (2, 110),
    )]

    report = summarize(windows, episodes, [0.7, 0.8, 0.9, 0.9, 0.4, 0.5, 0.9], threshold=0.5)

    assert report["normal_windows"] == 2
    assert report["false_alert_windows"] == 1
    assert report["detected_episodes"] == 1
    assert report["episode_detection_rate"] == 0.5
    assert report["median_detection_delay_minutes"] == 5
