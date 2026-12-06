"""Show the archived target and reference observations for one NOAA Workbench row."""
import argparse
import csv
import hashlib
import io
import json
from pathlib import Path


MAPPING = Path(__file__).resolve().parents[1] / "config/workbench/noaa-monthly-anomalies.json"
REFERENCE_CSV = "results/reference.csv"


def verified_files(directory, pins, keep):
    """Parse only the bytes checked against the Workbench import's trusted mapping."""
    retained = {}
    for name, expected in pins.items():
        data = (directory / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"Evidence digest mismatch for {name}")
        if name in keep:
            retained[name] = data
    if retained.keys() != keep:
        raise ValueError("Missing digest for required NOAA evidence")
    return retained


def index_months(data):
    rows = {}
    for row in csv.DictReader(io.StringIO(data.decode("utf-8"), newline="")):
        key = (row["station"], int(row["year"]), int(row["month"]))
        if key in rows:
            raise ValueError(f"Duplicate station/year/month in stored evidence: {key}")
        rows[key] = row
    return rows


class ReferenceEvidence:
    def __init__(self, directory):
        mapping = json.loads(MAPPING.read_bytes())
        target_csv = mapping["csvPath"]
        files = verified_files(directory, mapping["trustedFiles"], {target_csv, REFERENCE_CSV, "freeze.json"})
        self.dataset_key = mapping["dataset"]["key"]
        self.row_key = mapping["rowKey"]
        self.pins = mapping["trustedFiles"]
        start, end = json.loads(files["freeze.json"])["reference"]
        self.reference_years = range(start, end + 1)
        self.targets = index_months(files[target_csv])
        self.references = index_months(files[REFERENCE_CSV])

    def for_month(self, station, year, month):
        target = self.targets.get((station, year, month))
        if target is None:
            raise ValueError(f"No stored target for {station}/{year}/{month}")
        baseline = []
        included_values = []
        for ref_year in self.reference_years:
            row = self.references.get((station, ref_year, month))
            if row is None:
                raise ValueError(f"Missing reference row for {station}/{ref_year}/{month}")
            # value_status is the registered analysis's decision, including flag precedence.
            included = row["value_status"] == "usable"
            baseline.append({**row, "included": included})
            if included:
                included_values.append(int(row["raw_centi_C"]))

        count, total = len(included_values), sum(included_values)
        if (count, total) != (int(target["ref_n"]), int(target["ref_sum_centi_C"])):
            raise ValueError(f"Reference count or sum differs from the stored target for {station}/{year}/{month}")

        return {
            "dataset_key": self.dataset_key,
            "row_id": "-".join(target[field] for field in self.row_key),
            "verified_sha256": self.pins,
            "target": {**target, "included": target["value_status"] == target["baseline_status"] == "usable"},
            "reference": baseline,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="retained NOAA analysis directory")
    parser.add_argument("station", help="USHCN station identifier")
    parser.add_argument("year", type=int, help="target year")
    parser.add_argument("month", type=int, help="calendar month (1–12)")
    args = parser.parse_args()
    try:
        detail = ReferenceEvidence(args.directory).for_month(args.station, args.year, args.month)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(detail, indent=2))


if __name__ == "__main__":
    main()
