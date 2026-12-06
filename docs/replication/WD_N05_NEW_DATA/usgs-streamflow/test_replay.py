"""Offline checks of retained real observations and preregistered failure cases."""
import csv
import json
import tempfile
import unittest
from calendar import isleap
from datetime import date
from decimal import Decimal
from pathlib import Path

from analyze import run, season
from freeze_inputs import ROOT, digest


class ReplayTests(unittest.TestCase):
    def test_exact_crossings_on_every_real_season(self):
        source = json.loads((ROOT / "inputs/daily.json").read_bytes())["value"]["timeSeries"][0]["values"][0]["value"]
        with (ROOT / "results/seasons.csv").open() as stream:
            rows = list(csv.DictReader(stream))
        self.assertEqual([int(r["year"]) for r in rows], list(range(2001, 2026)))
        for row in rows:
            year = int(row["year"])
            end = f"{year}-05-31"
            start = f"{year}-01-01"
            values = [(v["dateTime"][:10], Decimal(v["value"]), v["qualifiers"])
                      for v in source if start <= v["dateTime"][:10] <= end]
            self.assertEqual(len(values), 151 + isleap(year))
            self.assertEqual(len({d for d, _, _ in values}), len(values))
            self.assertTrue(all(q >= 0 and "A" in flags and "P" not in flags for _, q, flags in values))
            self.assertEqual(sum("e" in f for _, _, f in values), int(row["approved_estimated_days"]))
            cutoff = row["center_date"]
            half = sum(q for _, q, _ in values) / 2
            self.assertLess(sum(q for d, q, _ in values if d < cutoff), half)
            self.assertGreaterEqual(sum(q for d, q, _ in values if d <= cutoff), half)
            self.assertEqual(date.fromisoformat(cutoff).timetuple().tm_yday, int(row["day_of_year"]))

    def test_byte_identical_offline_replay(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "replay"
            run(out)
            receipt = json.loads((ROOT / "results/compute.receipt.json").read_text())
            for name, sha in receipt["result_sha256"].items():
                self.assertEqual(digest(out / name), sha)
                self.assertEqual((out / name).read_bytes(), (ROOT / "results" / name).read_bytes())

    def test_first_crossing_and_missingness(self):
        a, b = date(2024, 2, 28), date(2024, 2, 29)
        def entry(value, flags=("A",)):
            return {"value": value, "qualifiers": flags}
        record = {a: [entry("0.1", ("A", "e"))], b: [entry("0.1")]}
        get = lambda rows: season(a, b, rows, Decimal("-999999"))
        self.assertEqual(get(record)["center_date"], a.isoformat())
        self.assertEqual(get(record)["approved_estimated_days"], 1)
        for entries, reason in (([], "missing_day"), ([entry(1), entry(1)], "duplicate_day"),
                                ([entry(1, ["P"])], "not_approved"), ([entry("NaN")], "no_numeric_value"),
                                ([entry(-999999)], "no_numeric_value"), ([entry(-1)], "negative_flow")):
            row = get({**record, b: entries})
            self.assertIsNone(row["center_date"])
            self.assertIn(reason, json.loads(row["unavailable"]))
        self.assertIsNone(get({a: [entry(0)], b: [entry(0)]})["center_date"])


if __name__ == "__main__":
    unittest.main()
