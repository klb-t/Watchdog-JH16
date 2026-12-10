"""Check the offline lookup against the retained source cells, labels and receipts."""
import hashlib
import html
import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/census_commute_cell_evidence.py"
MAPPING = json.loads((ROOT / "config/workbench/census-commute.json").read_bytes())
ARCHIVE = ROOT / MAPPING["archive"]
MODES = {"drove_alone": "003", "public_transportation": "010"}
YEARS = (2022, 2023)


class CommuteCellEvidence(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)

    def lookup(self, row_id, *args):
        return subprocess.run([sys.executable, str(SCRIPT), row_id, *args], cwd=self.directory,
                              capture_output=True, text=True, check=False)

    def record(self, row_id):
        result = self.lookup(row_id)
        self.assertEqual(result.returncode, 0, result.stderr)
        record = json.loads(result.stdout)
        self.assertEqual(record["row_id"], row_id)
        return record

    def check_source(self, record, name):
        path = f"inputs/{name}"
        self.assertEqual(record["path"], path)
        self.assertEqual(record["receipt_path"], path + ".receipt.json")
        for file, field in [(path, "sha256"), (path + ".receipt.json", "receipt_sha256")]:
            digest = hashlib.sha256((ARCHIVE / file).read_bytes()).hexdigest()
            self.assertEqual(record[field], digest)
            self.assertEqual(record[field], MAPPING["sha256"][file])
        self.assertEqual(record["receipt"], json.loads((ARCHIVE / (path + ".receipt.json")).read_bytes()))
        self.assertEqual(record["receipt"]["sha256"], record["sha256"])

    def test_six_workbench_rows_trace_to_their_own_table_and_dictionary(self):
        annual = {}
        for year in YEARS:
            table_name = f"table-{year}.dat"
            dictionary_name = f"variables-{year}.html"
            dictionary = (ARCHIVE / "inputs" / dictionary_name).read_text()
            lines = (ARCHIVE / "inputs" / table_name).read_text().splitlines()
            headers = lines[0].split("|")
            geo_column = headers.index("GEO_ID")
            national_lines = [(i, line) for i, line in enumerate(lines[1:], start=2)
                              if line.split("|")[geo_column] == "0100000US"]
            self.assertEqual(len(national_lines), 1)
            line_number, national_line = national_lines[0]
            national = national_line.split("|")
            self.assertEqual(national[headers.index("B08301_E003")],
                             {2022: "110245368", 2023: "112376082"}[year])
            for mode, numerator in MODES.items():
                with self.subTest(year=year, mode=mode):
                    record = self.record(f"annual-{year}-{year}-{mode}")
                    annual[year, mode] = record
                    self.assertEqual((record["kind"], record["year"], record["mode"],
                                      record["geo_id"], record["table_line"]),
                                     ("annual", year, mode, "0100000US", line_number))
                    self.check_source(record["table"], table_name)
                    self.check_source(record["dictionary"], dictionary_name)
                    expected = {}
                    for line, role in [("001", "denominator"), (numerator, "numerator")]:
                        for measure in ["E", "M"]:
                            column = f"B08301_{measure}{line}"
                            variable = f"B08301_{line}{measure}"
                            [label] = re.findall(rf'<a name="{variable}"[^>]*>{variable}</a></td><td>([^<]+)</td>',
                                                 dictionary)
                            expected[column] = {"role": role, "line": line, "variable_id": variable,
                                                "label": html.unescape(label), "raw": national[headers.index(column)]}
                    self.assertEqual(record["cells"], expected)

        for mode in MODES:
            with self.subTest(change=mode):
                record = self.record(f"change-2022-2023-{mode}")
                self.assertEqual(record["kind"], "change")
                self.assertEqual(record["mode"], mode)
                self.assertEqual(record["inputs"], [annual[year, mode] for year in YEARS])

    def test_unknown_row_emits_no_evidence(self):
        result = self.lookup("annual-2022-2023-drove_alone")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Unknown Workbench row ID", result.stderr)
        self.assertEqual(result.stdout, "")

    def test_altered_archive_emits_no_partial_evidence(self):
        copy = self.directory / "archive"
        shutil.copytree(ARCHIVE, copy)
        for file in ["inputs/variables-2023.html", "inputs/table-2022.dat",
                     "inputs/variables-2022.html.receipt.json", "results.json"]:
            with self.subTest(file=file):
                path = copy / file
                with path.open("ab") as output:
                    output.write(b"\n")
                result = self.lookup("annual-2022-2022-drove_alone", "--archive", str(copy))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"digest mismatch: {file}", result.stderr)
                self.assertEqual(result.stdout, "")
                shutil.copyfile(ARCHIVE / file, path)


if __name__ == "__main__":
    unittest.main()
