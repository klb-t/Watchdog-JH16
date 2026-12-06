"""Verify the offline evidence export against the retained station observations and results."""
import csv
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from calendar import isleap
from datetime import date
from decimal import Decimal
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "docs/replication/WD_N05_NEW_DATA/usgs-streamflow"
SCRIPT = ROOT / "scripts/usgs_midpoint_evidence.py"
sys.path.insert(0, str(ROOT))
from scripts.usgs_midpoint_evidence import build_evidence, season_evidence


def cli(year, format_name, archive=None):
    command = [sys.executable, str(SCRIPT), str(year), "--format", format_name]
    if archive is not None:
        command.extend(["--archive", str(archive)])
    return subprocess.run(command, cwd=ARCHIVE.parent, capture_output=True, text=True)


class MidpointEvidenceTests(unittest.TestCase):
    def test_exact_shares_values_and_flags_on_all_retained_seasons(self):
        source = json.loads((ARCHIVE / "inputs/daily.json").read_bytes())
        series, = source["value"]["timeSeries"]
        observations = series["values"][0]["value"]
        with (ARCHIVE / "results/seasons.csv").open(newline="") as stream:
            retained = list(csv.DictReader(stream))
        self.assertEqual([int(row["year"]) for row in retained], list(range(2001, 2026)))
        hashes = {
            key: hashlib.sha256((ARCHIVE / path).read_bytes()).hexdigest()
            for key, path in {
                "source_sha256": "inputs/daily.json",
                "freeze_sha256": "freeze.json",
                "compute_receipt_sha256": "results/compute.receipt.json",
                "seasons_sha256": "results/seasons.csv",
            }.items()
        }
        for row in retained:
            year = int(row["year"])
            with self.subTest(year=year):
                evidence = build_evidence(ARCHIVE, year)
                self.assertEqual(evidence["year"], year)
                self.assertEqual(evidence["series"], series["name"])
                self.assertEqual(evidence["unit"], series["variable"]["unit"]["unitCode"])
                for key, digest in hashes.items():
                    self.assertEqual(evidence[key], digest)
                self.assertEqual(evidence["center_date"], row["center_date"])
                self.assertIsNone(evidence["unavailable"])

                raw = sorted(
                    (entry for entry in observations
                     if f"{year}-01-01" <= entry["dateTime"][:10] <= f"{year}-05-31"),
                    key=lambda entry: entry["dateTime"],
                )
                days = evidence["days"]
                dates = [day["date"] for day in days]
                self.assertEqual(dates, [entry["dateTime"][:10] for entry in raw])
                self.assertEqual(len(days), int(row["expected_days"]))
                self.assertEqual(f"{year}-02-29" in dates, isleap(year))
                self.assertEqual([d["date"] for d in days if d["is_midpoint"]], [row["center_date"]])
                total = sum(Fraction(entry["value"]) for entry in raw)
                running = Fraction(0)
                estimated = 0
                for day, entry in zip(days, raw):
                    self.assertEqual(day["observations"], [
                        {key: entry[key] for key in ("dateTime", "value", "qualifiers")}
                    ])
                    flags = day["observations"][0]["qualifiers"]
                    estimated += "A" in flags and "e" in flags
                    before = running / total
                    running += Fraction(entry["value"])
                    after = running / total
                    self.assertEqual(day["share_before"], f"{before.numerator}/{before.denominator}")
                    self.assertEqual(day["share_after"], f"{after.numerator}/{after.denominator}")
                    self.assertIs(day["is_midpoint"], before < Fraction(1, 2) <= after)
                self.assertEqual(estimated, int(row["approved_estimated_days"]))
                self.assertGreater(estimated, 0)

    def test_cli_json_and_csv_preserve_the_same_evidence_on_every_day(self):
        result = cli(2024, "json")
        self.assertEqual(result.returncode, 0, result.stderr)
        document = json.loads(result.stdout)
        result = cli(2024, "csv", ARCHIVE)
        self.assertEqual(result.returncode, 0, result.stderr)
        rows = list(csv.DictReader(io.StringIO(result.stdout)))
        self.assertEqual(len(rows), len(document["days"]))
        for row, day in zip(rows, document["days"]):
            for key in ("year", "series", "unit", "source_sha256", "freeze_sha256",
                        "compute_receipt_sha256", "seasons_sha256", "center_date"):
                self.assertEqual(row[key], str(document[key]))
            self.assertEqual(row["unavailable"], "")
            self.assertEqual(json.loads(row["observations"]), day["observations"])
            self.assertEqual(row["is_midpoint"], "true" if day["is_midpoint"] else "false")
            for key in ("date", "share_before", "share_after"):
                self.assertEqual(row[key], day[key])

    def test_constructed_unavailable_seasons_keep_observations_and_registered_reasons(self):
        # All 25 retained seasons are complete. Construct these inputs only for the missingness rules.
        first, middle, last = (date(2024, 2, day) for day in (27, 28, 29))

        def entry(day, value, flags):
            return {"dateTime": day.isoformat() + "T00:00:00.000", "value": value, "qualifiers": flags}

        zero = {day: [entry(day, "0", ["A"])] for day in (first, middle, last)}
        invalid = {
            middle: [entry(middle, "1.2", ["A", "e"]), entry(middle, "2", ["A"])],
            last: [entry(last, "3", ["P"])],
        }
        cases = [
            (invalid, {"missing_day": 1, "duplicate_day": 1, "not_approved": 1}),
            (zero, {"zero_seasonal_volume": 1}),
        ]
        for observations, reasons in cases:
            with self.subTest(reasons=reasons):
                summary, days = season_evidence(first, last, observations, Decimal("-999999"))
                self.assertEqual(json.loads(summary["unavailable"]), reasons)
                self.assertIsNone(summary["center_date"])
                self.assertEqual([day["date"] for day in days], [d.isoformat() for d in (first, middle, last)])
                for day in days:
                    self.assertEqual(day["observations"], observations.get(date.fromisoformat(day["date"]), []))
                    self.assertIsNone(day["share_before"])
                    self.assertIsNone(day["share_after"])
                    self.assertIs(day["is_midpoint"], False)

    def test_hash_mismatch_refuses_before_emitting_any_evidence(self):
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / "archive"
            shutil.copytree(ARCHIVE, archive)
            for relative in ("inputs/daily.json", "inputs/daily.json.receipt.json", "freeze.json",
                             "results/seasons.csv", "results/compute.receipt.json"):
                with self.subTest(changed=relative):
                    path = archive / relative
                    original = path.read_bytes()
                    path.write_bytes(original + b"\n")
                    try:
                        result = cli(2004, "csv", archive)
                        self.assertNotEqual(result.returncode, 0)
                        self.assertTrue(result.stderr.strip())
                        self.assertEqual(result.stdout, "")
                    finally:
                        path.write_bytes(original)


if __name__ == "__main__":
    unittest.main()
