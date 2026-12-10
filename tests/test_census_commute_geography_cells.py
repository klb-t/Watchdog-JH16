"""Read cells with the offline CLI and compare them to independent archive reads."""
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
SCRIPT = ROOT / "scripts/census_commute_geography_coverage.py"
MAPPING = json.loads((ROOT / "config/workbench/census-commute.json").read_bytes())
ARCHIVE = ROOT / MAPPING["archive"]


class GeographyCells(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)

    def cli(self, *args):
        return subprocess.run([sys.executable, SCRIPT, *args], cwd=self.directory,
                              capture_output=True, text=True, check=False)

    def check_cell(self, release, geo_id, column, variable):
        result = self.cli(geo_id, "--release", str(release), "--column", column, "--archive", ARCHIVE)
        self.assertEqual(result.returncode, 0, result.stderr)
        cell = json.loads(result.stdout)
        self.assertEqual((cell["release"], cell["geo_id"], cell["column"], cell["variable_id"]),
                         (release, geo_id, column, variable))
        for key, name in [("table", f"table-{release}.dat"), ("dictionary", f"variables-{release}.html")]:
            source = cell[key]
            path = "inputs/" + name
            receipt_path = path + ".receipt.json"
            self.assertEqual((source["path"], source["receipt_path"]), (path, receipt_path))
            for field, filename in [("sha256", path), ("receipt_sha256", receipt_path)]:
                digest = hashlib.sha256((ARCHIVE / filename).read_bytes()).hexdigest()
                self.assertEqual(source[field], digest)
                self.assertEqual(source[field], MAPPING["sha256"][filename])
            self.assertEqual(source["receipt"], json.loads((ARCHIVE / receipt_path).read_bytes()))
            self.assertEqual(source["receipt"]["sha256"], source["sha256"])

        lines = (ARCHIVE / cell["table"]["path"]).read_bytes().splitlines()
        header = lines[0].split(b"|")
        geography = header.index(b"GEO_ID")
        matches = [(n, row) for n, line in enumerate(lines[1:], 2)
                   if (row := line.split(b"|"))[geography] == geo_id.encode()]
        self.assertEqual(len(matches), 1)
        number, row = matches[0]
        self.assertEqual(cell["table_line"], number)
        self.assertEqual(cell["raw"], row[header.index(column.encode())].decode())

        dictionary = (ARCHIVE / cell["dictionary"]["path"]).read_text()
        [label] = re.findall(rf'<a name="{variable}"[^>]*>{variable}</a></td><td>([^<]+)</td>', dictionary)
        self.assertEqual(cell["label"], html.unescape(label))

    def test_non_national_estimate_and_margin_in_both_releases(self):
        for release in (2022, 2023):
            for column, variable in [("B08301_E021", "B08301_021E"), ("B08301_M021", "B08301_021M")]:
                with self.subTest(release=release, column=column):
                    self.check_cell(release, "400C200US47719", column, variable)

    def assert_refused(self, message, *args):
        result = self.cli(*args)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn(message, result.stderr)

    def test_one_release_geographies_never_fall_back_to_another_release(self):
        for geo_id, present, absent in [("314M600US3562035004", 2022, 2023), ("314M700US3562035084", 2023, 2022)]:
            with self.subTest(geo_id=geo_id):
                self.check_cell(present, geo_id, "B08301_E003", "B08301_003E")
                table = (ARCHIVE / f"inputs/table-{absent}.dat").read_bytes().splitlines()
                self.assertFalse(any(line.startswith(geo_id.encode() + b"|") for line in table))
                self.assert_refused(f"GEO_ID not recorded in release {absent}", geo_id,
                                    "--release", str(absent), "--column", "B08301_E003")

    def test_unknown_release_column_and_incomplete_selection(self):
        geo_id = "400C200US47719"
        self.assert_refused("Unknown archived release: 2021", geo_id, "--release", "2021", "--column", "B08301_E003")
        table = ARCHIVE / "inputs/table-2023.dat"
        with table.open() as stream:
            header = stream.readline().rstrip("\n").split("|")
        dictionary = (ARCHIVE / "inputs/variables-2023.html").read_text()
        self.assertNotIn("B08301_M999", header)
        self.assertNotIn('name="B08301_999M"', dictionary)
        self.assert_refused("GEO_ID not recorded", geo_id + " ", "--release", "2023", "--column", "B08301_E003")
        for column in ("B08301_M999", "GEO_ID"):
            with self.subTest(column=column):
                self.assert_refused("Unknown commute column", geo_id, "--release", "2023", "--column", column)
        for args in [(geo_id, "--column", "B08301_E003"), (geo_id, "--release", "2022"),
                     ("--release", "2022", "--column", "B08301_E003")]:
            self.assert_refused("Cell lookup requires", *args)

    def test_altered_dictionary_receipt_refuses_cell(self):
        archive = self.directory / "archive"
        shutil.copytree(ARCHIVE, archive)
        path = "inputs/variables-2023.html.receipt.json"
        with (archive / path).open("ab") as receipt:
            receipt.write(b"\n")
        self.assert_refused(f"digest mismatch: {path}", "400C200US47719", "--release", "2023",
                            "--column", "B08301_M021", "--archive", archive)

    def test_blank_special_and_formatted_tokens_remain_literal(self):
        # The two pinned tables contain only digits. Use parser fixtures for the other tokens.
        sys.path.insert(0, str(SCRIPT.parent))
        self.addCleanup(sys.path.remove, str(SCRIPT.parent))
        from census_commute_geography_coverage import recorded_cell

        table = {"path": "fixture.dat"}
        dictionary = {"path": "fixture.html"}
        files = {"fixture.html": b"<tr><td>B08301_021M</td><td>Fixture label</td></tr>"}
        for token in ("", "-666666666", "*****", "N", "0007", " 7 "):
            with self.subTest(token=token):
                files["fixture.dat"] = f"GEO_ID|B08301_M021\nfixture|{token}\n".encode()
                cell = recorded_cell("fixture", 2023, "B08301_M021", table, dictionary, files, ["E", "M"])
                self.assertEqual(cell["raw"], token)


if __name__ == "__main__":
    unittest.main()
