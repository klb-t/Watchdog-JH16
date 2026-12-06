import csv
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.noaa_reference_evidence import ReferenceEvidence


ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "docs/replication/WD_N05_NEW_DATA/noaa-temperature"
COMMAND = ROOT / "scripts/noaa_reference_evidence.py"


def run_cli(directory, station="USH00374266", year=2011, month=1):
    return subprocess.run([sys.executable, "-B", str(COMMAND), str(directory), station, str(year), str(month)],
                          cwd=directory, capture_output=True, text=True, check=False)


def csv_rows(name):
    with (ARCHIVE / "results" / name).open(newline="") as stream:
        return {(r["station"], int(r["year"]), int(r["month"])): r for r in csv.DictReader(stream)}


def source_cells(freeze):
    cells = {}
    with tarfile.open(next((ARCHIVE / "inputs").glob("*.tar.gz"))) as archive:
        for station, item in freeze["stations"].items():
            for line in archive.extractfile(item["member"]).read().decode("ascii").splitlines():
                for month in range(1, 13):
                    start = 16 + (month - 1) * 9
                    value, dm, qc, source = line[start:start+6], *line[start+6:start+9]
                    cells[station, int(line[12:16]), month] = (str(int(value)), dm.strip(), qc.strip(), source.strip())
    return cells


class ReferenceDrilldown(unittest.TestCase):
    def test_all_target_joins_and_reference_observations(self):
        freeze = json.loads((ARCHIVE / "freeze.json").read_bytes())
        cells = source_cells(freeze)
        targets, references = csv_rows("anomalies.csv"), csv_rows("reference.csv")
        evidence = ReferenceEvidence(ARCHIVE)
        seen = set()
        reported = 0

        def check_row(key, display, recorded):
            self.assertEqual({k: display[k] for k in recorded}, recorded)
            raw = cells.get(key, ("", "", "", ""))
            self.assertEqual(tuple(display[k] for k in ("raw_centi_C", "dm", "qc", "source")), raw)
            value, dm, qc, _ = raw
            usable = value not in ("", "-9999") and dm == "" and qc in ("", "A")
            self.assertEqual(display["value_status"] == "usable", usable)
            return usable

        for (station, year, month), target in targets.items():
            detail = evidence.for_month(station, year, month)
            self.assertEqual(detail["row_id"], f"{station}-{year}-{month}")
            target_usable = check_row((station, year, month), detail["target"], target)
            eligible = []
            baseline = detail["reference"]
            self.assertEqual([int(row["year"]) for row in baseline], list(range(1961, 1991)))
            for row in baseline:
                key = (station, int(row["year"]), month)
                usable = check_row(key, row, references[key])
                self.assertEqual(row["included"], usable)
                seen.add(key)
                if usable:
                    eligible.append(int(row["raw_centi_C"]))
            self.assertEqual((len(eligible), sum(eligible)), (int(target["ref_n"]), int(target["ref_sum_centi_C"])))
            enough = len(eligible) >= 20
            self.assertEqual(target["baseline_status"] == "usable", enough)
            self.assertEqual(detail["target"]["included"], target_usable and enough)
            fraction = (target["anomaly_numerator"], target["anomaly_denominator"])
            if target_usable and enough:
                reported += 1
                self.assertEqual(fraction, (str(int(target["raw_centi_C"]) * len(eligible) - sum(eligible)),
                                            str(100 * len(eligible))))
            else:
                self.assertEqual(fraction, ("", ""))
        self.assertEqual((len(targets), reported, len(targets) - reported), (540, 357, 183))
        self.assertEqual(seen, set(references))
        self.assertEqual(len(seen), 1080)

    def test_cli_selects_one_imported_row_or_refuses_unknown_key(self):
        result = run_cli(ARCHIVE)
        self.assertEqual(result.returncode, 0, result.stderr)
        detail = json.loads(result.stdout)
        self.assertEqual(detail["dataset_key"], "noaa-ri-monthly-anomalies-2011-2025")
        self.assertEqual(detail["row_id"], "USH00374266-2011-1")
        self.assertEqual((detail["target"]["anomaly_numerator"], detail["target"]["anomaly_denominator"]),
                         ("-3528", "2700"))
        self.assertEqual(len(detail["reference"]), 30)
        mapping = json.loads((ROOT / "config/workbench/noaa-monthly-anomalies.json").read_bytes())
        self.assertEqual(detail["verified_sha256"], mapping["trustedFiles"])
        for args in [("unknown", 2011, 1), ("USH00374266", 1961, 1), ("USH00374266", 2011, 13)]:
            result = run_cli(ARCHIVE, *args)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
            self.assertIn("No stored target", result.stderr)

    def test_reconciliation_checks_both_stored_integers(self):
        evidence = ReferenceEvidence(ARCHIVE)
        key = ("USH00374266", 2011, 1)
        for field in ("ref_n", "ref_sum_centi_C"):
            row = evidence.targets[key]
            with self.subTest(field=field), patch.dict(row, {field: str(int(row[field]) + 1)}):
                with self.assertRaisesRegex(ValueError, "Reference count or sum differs"):
                    evidence.for_month(*key)

    def test_each_pinned_file_is_verified_before_output(self):
        mapping = json.loads((ROOT / "config/workbench/noaa-monthly-anomalies.json").read_bytes())
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            for name in mapping["trustedFiles"]:
                path = directory / name
                path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ARCHIVE / name, path)
            for name in mapping["trustedFiles"]:
                with self.subTest(name=name):
                    path = directory / name
                    with path.open("ab") as stream:
                        stream.write(b"\n")
                    result = run_cli(directory)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, "")
                    self.assertIn(f"Evidence digest mismatch for {name}", result.stderr)
                    shutil.copyfile(ARCHIVE / name, path)


if __name__ == "__main__":
    unittest.main()
