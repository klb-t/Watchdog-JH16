import csv
import json
import re
import tarfile
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path

from analyze import run
from freeze_inputs import ARCHIVE, ROOT


def table(name):
    with (ROOT / "results" / name).open() as handle:
        return list(csv.DictReader(handle))


class StationAnomalies(unittest.TestCase):
    def test_population_and_month_coverage(self):
        inventory = (ROOT / "inputs/ushcn-v2.5-stations.txt").read_text().splitlines()
        expected_ids = {line.split()[0] for line in inventory if line.split()[4] == "RI"}
        for file, years in [("reference.csv", range(1961, 1991)), ("anomalies.csv", range(2011, 2026))]:
            rows = table(file)
            expected = {(s, y, m) for s in expected_ids for y in years for m in range(1, 13)}
            self.assertEqual(len(rows), len(expected))
            self.assertEqual({(r["station"], int(r["year"]), int(r["month"])) for r in rows}, expected)

    def test_source_cells_and_exact_anomalies(self):
        reference, target = table("reference.csv"), table("anomalies.csv")
        with tarfile.open(ROOT / "inputs" / ARCHIVE) as archive:
            for station, item in json.loads((ROOT / "freeze.json").read_text())["stations"].items():
                cells = {}
                for line in archive.extractfile(item["member"]).read().decode().splitlines():
                    for month, (number, dm, qc, src) in enumerate(re.findall(r"(.{6})(.)(.)(.)", line[16:]), 1):
                        cells[int(line[12:16]), month] = (int(number), dm.strip(), qc.strip(), src.strip())
                base = {}
                for row in reference + target:
                    if row["station"] != station:
                        continue
                    year, month = int(row["year"]), int(row["month"])
                    sample = cells.get((year, month))
                    if sample is None:
                        self.assertEqual(row["value_status"], "absent_record")
                        usable = False
                    else:
                        value, dm, qc, source = sample
                        self.assertEqual([row[k] for k in ("raw_centi_C", "dm", "qc", "source")],
                                         [str(value), dm, qc, source])
                        usable = value != -9999 and dm == "" and qc in ("", "A")
                    self.assertEqual(usable, row["value_status"] == "usable")
                    if year <= 1990:
                        if usable:
                            base.setdefault(month, []).append(Fraction(value, 100))
                        continue
                    prior = base.get(month, [])
                    self.assertEqual(int(row["ref_n"]), len(prior))
                    self.assertEqual(row["baseline_status"] == "usable", len(prior) >= 20)
                    if usable and len(prior) >= 20:
                        observed = Fraction(int(row["anomaly_numerator"]), int(row["anomaly_denominator"]))
                        self.assertEqual(observed, Fraction(value, 100) - sum(prior) / len(prior))
                    else:
                        self.assertEqual([row[k] for k in ("anomaly_numerator", "anomaly_denominator", "anomaly_deg_C")], [""] * 3)

    def test_repeat_is_byte_identical(self):
        with tempfile.TemporaryDirectory() as tmp:
            run(Path(tmp))
            for name in ("reference.csv", "anomalies.csv"):
                self.assertEqual((Path(tmp) / name).read_bytes(), (ROOT / "results" / name).read_bytes())
