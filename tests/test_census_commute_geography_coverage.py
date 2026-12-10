"""Check the offline GEO_ID listing and lookups against the physical archived lines."""
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/census_commute_geography_coverage.py"
MAPPING = json.loads((ROOT / "config/workbench/census-commute.json").read_bytes())
ARCHIVE = ROOT / MAPPING["archive"]


class GeographyCoverage(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.expected = {}
        for year in ("2022", "2023"):
            path = f"inputs/table-{year}.dat"
            data = (ARCHIVE / path).read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            lines = data.splitlines()
            column = lines[0].split(b"|").index(b"GEO_ID")
            for number, line in enumerate(lines[1:], 2):
                key = line.split(b"|")[column].decode()
                cls.expected.setdefault(key, {})[year] = {
                    "table_path": path, "table_sha256": digest, "table_line": number}

    def command(self, *args):
        return subprocess.run([sys.executable, str(SCRIPT), *args], cwd=self.directory,
                              capture_output=True, text=True, check=False)

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)

    def output(self, *args):
        result = self.command(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_listing_covers_the_exact_union_with_all_physical_locations(self):
        rows = self.output()
        self.assertEqual([row["geo_id"] for row in rows], sorted(self.expected))
        self.assertEqual(Counter(row["coverage"] for row in rows),
                         {"both": 2591, "2022_only": 1159, "2023_only": 1282})
        coverage = {("2022", "2023"): "both", ("2022",): "2022_only", ("2023",): "2023_only"}
        for row in rows:
            expected = self.expected[row["geo_id"]]
            self.assertEqual(row["coverage"], coverage[tuple(expected)], row["geo_id"])
            self.assertEqual(row["releases"], expected, row["geo_id"])

    def test_lookup_locations_in_each_group_and_exact_unknown(self):
        for key, group in [("0100000US", "both"), ("400C200US47719", "both"),
                           ("314M600US3562035004", "2022_only"),
                           ("314M700US3562035084", "2023_only"),
                           ("0100000us", "unknown"), ("0100000US ", "unknown")]:
            with self.subTest(key=key):
                self.assertEqual(self.output(key), {"geo_id": key, "coverage": group,
                                                    "releases": self.expected.get(key, {})})

    def test_either_altered_table_prevents_lookup_and_listing(self):
        archive = self.directory / "archive"
        shutil.copytree(ARCHIVE, archive)
        for year, other_year_id in [("2022", "314M700US3562035084"), ("2023", "314M600US3562035004")]:
            file = f"inputs/table-{year}.dat"
            with (archive / file).open("ab") as stream:
                stream.write(b"\n")
            for query in [[], [other_year_id], ["unknown"]]:
                with self.subTest(year=year, query=query):
                    result = self.command("--archive", archive, *query)
                    self.assertNotEqual(result.returncode, 0)
                    self.assertEqual(result.stdout, "")
                    self.assertIn(f"digest mismatch: {file}", result.stderr)
            shutil.copyfile(ARCHIVE / file, archive / file)


if __name__ == "__main__":
    unittest.main()
