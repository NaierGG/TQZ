import hashlib
import tempfile
import unittest
import zipfile
from pathlib import Path

import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from generate_challenges import (  # noqa: E402
    build_challenge,
    checksum_for,
    continuous_segments,
    timestamp_ms,
    wilder_atr14,
)


def candle(index: int, *, high: float = 101, low: float = 99):
    return {
        "open_time": index * 3_600_000,
        "open": 100.0,
        "high": high,
        "low": low,
        "close": 100.0,
        "quote_volume": 1_000.0,
        "source_file": "BTCUSDT-1h-2024-01.zip",
        "source_sha256": "a" * 64,
    }


class BinancePipelineTests(unittest.TestCase):
    def test_timestamp_microseconds_are_normalized(self):
        self.assertEqual(timestamp_ms(1_735_689_600_000_000), 1_735_689_600_000)
        self.assertEqual(timestamp_ms(1_735_689_600_000), 1_735_689_600_000)

    def test_checksum_mismatch_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "BTCUSDT-1h-2024-01.zip"
            with zipfile.ZipFile(path, "w") as archive:
                archive.writestr("data.csv", "1,1,1,1,1,1,1,1,1,1,1,0\n")
            path.with_suffix(".zip.CHECKSUM").write_text("0" * 64 + "  " + path.name)
            with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
                checksum_for(path)

    def test_gap_splits_continuous_segments(self):
        rows = [candle(0), candle(1), candle(3)]
        segments = list(continuous_segments(rows, "1h"))
        self.assertEqual([len(segment) for segment in segments], [2, 1])

    def test_wilder_atr_recurrence(self):
        rows = [candle(index) for index in range(20)]
        self.assertEqual(wilder_atr14(rows), 2.0)

    def test_real_window_is_normalized_and_first_hit_is_declared(self):
        rows = [candle(index) for index in range(95)]
        rows[84] = candle(84, high=102.1, low=99.0)
        challenge = build_challenge("BTCUSDT", "1h", rows)
        self.assertIsNotNone(challenge)
        assert challenge is not None
        self.assertEqual(challenge["correctSide"], "BUY")
        self.assertEqual(challenge["hitIndex"], 4)
        self.assertEqual(challenge["visible"][-1]["c"], 100)
        self.assertTrue(challenge["id"].startswith("bc-"))
        expected = hashlib.sha256(b"BTCUSDT:1h:0").hexdigest()[:24]
        self.assertEqual(challenge["id"], "bc-" + expected)


if __name__ == "__main__":
    unittest.main()
