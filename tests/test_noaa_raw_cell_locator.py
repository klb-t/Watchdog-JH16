import hashlib
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

from scripts.noaa_raw_cell_locator import locate_cell
from scripts.noaa_reference_evidence import ReferenceEvidence


ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / "docs/replication/WD_N05_NEW_DATA/noaa-temperature"
SCRIPT = ROOT / "scripts/noaa_raw_cell_locator.py"
ARCHIVE = Path("inputs/ushcn.tavg.latest.FLs.52j.tar.gz")
STATION = "USH00370896"


def cli(station, year, month, directory=DIRECTORY):
    return subprocess.run(
        [sys.executable, "-B", str(SCRIPT), str(directory), station, str(year), str(month)],
        cwd=directory, text=True, capture_output=True,
    )


class RawCellLocatorTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.evidence = ReferenceEvidence(DIRECTORY)
        cls.stations = json.loads((DIRECTORY / "freeze.json").read_bytes())["stations"]
        with tarfile.open(DIRECTORY / ARCHIVE) as archive:
            cls.payloads = {station: archive.extractfile(spec["member"]).read()
                            for station, spec in cls.stations.items()}

    def assert_location(self, result, station, year, month):
        payload = self.payloads[station]
        header = f"{station} {year}".encode("ascii")
        line_offset = payload.index(header)
        span = result["member_byte_span"]
        self.assertEqual(result["source_line"], payload[:line_offset].count(b"\n") + 1)
        self.assertEqual(span["start"], line_offset + len(header) + 9 * (month - 1))
        self.assertEqual(span["end_exclusive"], span["start"] + 9)
        self.assertEqual(result["ascii"].encode("ascii"), payload[span["start"]:span["end_exclusive"]])

    def test_command_reports_verified_archive_member_and_evidence_for_both_periods(self):
        for station, year, month, period in [
            (STATION, 2011, 1, "target"), (STATION, 1976, 6, "baseline"),
            ("USH00374266", 1990, 12, "baseline"), ("USH00376698", 2025, 12, "target"),
        ]:
            with self.subTest(station=station, year=year, month=month):
                proc = cli(station, year, month)
                self.assertEqual(proc.returncode, 0, proc.stderr)
                result = json.loads(proc.stdout)
                self.assertEqual([result[k] for k in ("station", "year", "month", "period")],
                                 [station, year, month, period])
                csv_file = "anomalies.csv" if period == "target" else "reference.csv"
                for key, path in [("archive", ARCHIVE), ("evidence", Path("results") / csv_file)]:
                    self.assertEqual(result[key], {"path": str(path),
                                     "sha256": hashlib.sha256((DIRECTORY / path).read_bytes()).hexdigest()})
                self.assertEqual(result["member"], {"name": self.stations[station]["member"],
                                 "sha256": hashlib.sha256(self.payloads[station]).hexdigest()})
                self.assert_location(result, station, year, month)
                if (station, year, month) == (STATION, 2011, 1):
                    self.assertEqual((result["ascii"], result["raw_centi_C"], result["dm"], result["value_status"]),
                                     ("  -191E  ", -191, "E", "estimated"))
                if (station, year, month) == (STATION, 1976, 6):
                    self.assertEqual((result["qc"], result["value_status"]), ("Q", "quality_flag"))

    def test_every_registered_cell_reconciles_with_pinned_evidence(self):
        for index in (self.evidence.references, self.evidence.targets):
            for (station, year, month), row in index.items():
                with self.subTest(station=station, year=year, month=month):
                    result = locate_cell(self.payloads[station], station, year, month)
                    self.assert_location(result, station, year, month)
                    for key in ("raw_centi_C", "dm", "qc", "source", "value_status"):
                        self.assertEqual(str(result[key]), row[key])

    def test_historical_member_distinguishes_zero_sentinel_and_absent_year(self):
        for year, value, cell, status in [(1892, 0, "     0  5", "usable"),
                                          (1880, -9999, " -9999   ", "missing_sentinel")]:
            result = locate_cell(self.payloads[STATION], STATION, year, 1)
            self.assert_location(result, STATION, year, 1)
            self.assertEqual((result["raw_centi_C"], result["ascii"], result["value_status"]),
                             (value, cell, status))
        self.assertNotIn(f"{STATION} 1879".encode(), self.payloads[STATION])
        missing = locate_cell(self.payloads[STATION], STATION, 1879, 1)
        self.assertEqual(missing["value_status"], "absent_record")
        for field in ("ascii", "member_byte_span", "source_line", "raw_centi_C", "dm", "qc", "source"):
            self.assertIsNone(missing[field])

    def test_unknown_keys_refused_without_output(self):
        for station, year, month in [("unknown", 2011, 1), (STATION, 1892, 1), (STATION, 2011, 13)]:
            proc = cli(station, year, month)
            self.assertNotEqual(proc.returncode, 0)
            self.assertEqual(proc.stdout, "")
            self.assertIn("No stored observation", proc.stderr)

    def test_changed_archive_and_reference_evidence_refused_without_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            for name in self.evidence.pins:
                destination = directory / name
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(DIRECTORY / name, destination)
            for path in (ARCHIVE, Path("results/reference.csv")):
                with (directory / path).open("ab") as file:
                    file.write(b" ")
                proc = cli(STATION, 2011, 1, directory)
                self.assertNotEqual(proc.returncode, 0)
                self.assertEqual(proc.stdout, "")
                self.assertIn(f"digest mismatch for {path}", proc.stderr)
                shutil.copyfile(DIRECTORY / path, directory / path)


if __name__ == "__main__":
    unittest.main()
