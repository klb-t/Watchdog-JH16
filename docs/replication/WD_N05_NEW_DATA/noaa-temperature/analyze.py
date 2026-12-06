"""Reproduce the preregistered station-month analysis offline from its frozen snapshot."""
import argparse
import csv
import json
import tarfile
import time
from pathlib import Path

from freeze_inputs import ARCHIVE, ROOT, manifest


def decode(cell):
    value, dm, qc, source = int(cell[:6]), cell[6].strip(), cell[7].strip(), cell[8].strip()
    if value == -9999:
        status = "missing_sentinel"
    elif qc not in ("", "A"):
        status = "quality_flag"
    elif dm:
        status = "estimated" if dm == "E" else "measurement_flag"
    else:
        status = "usable"
    return value, dm, qc, source, status


def records(lines, station):
    years = {}
    for line in lines.splitlines():
        if line[:11] != station or len(line) != 124:
            raise ValueError(f"Unexpected record in {station}")
        year = int(line[12:16])
        if year in years:
            raise ValueError(f"Repeated {station} {year}")
        years[year] = [decode(line[start:start + 9]) for start in range(16, 124, 9)]
    return years


def run(output):
    frozen = json.loads((ROOT / "freeze.json").read_text())
    if manifest() != frozen:
        raise ValueError("Inputs differ from frozen manifest")
    output.mkdir(parents=True, exist_ok=True)
    ref_start, ref_end = frozen["reference"]
    target_start, target_end = frozen["evaluation"]
    no_record = (None, "", "", "", "absent_record")
    with tarfile.open(ROOT / "inputs" / ARCHIVE) as archive, (output / "reference.csv").open("w", newline="") as ref_file, (output / "anomalies.csv").open("w", newline="") as target_file:
        ref, target = (csv.writer(f, lineterminator="\n") for f in (ref_file, target_file))
        fields = ["station", "year", "month", "raw_centi_C", "dm", "qc", "source", "value_status"]
        ref.writerow(fields)
        target.writerow(fields + ["ref_n", "ref_sum_centi_C", "baseline_status", "anomaly_numerator", "anomaly_denominator", "anomaly_deg_C"])
        for station, item in sorted(frozen["stations"].items()):
            payload = archive.extractfile(item["member"]).read().decode("ascii") if item["member"] else ""
            years = records(payload, station)
            reference = [[] for _ in range(12)]
            for year in (*range(ref_start, ref_end + 1), *range(target_start, target_end + 1)):
                for month, sample in enumerate(years.get(year, [no_record] * 12), 1):
                    raw, dm, qc, source, status = sample
                    row = [station, year, month, raw, dm, qc, source, status]
                    values = reference[month - 1]
                    if year <= ref_end:
                        ref.writerow(row)
                        if status == "usable":
                            values.append(raw)
                        continue
                    count, total = len(values), sum(values)
                    baseline = "usable" if count >= 20 else "insufficient"
                    result = ["", "", ""]
                    if status == baseline == "usable":
                        numerator = raw * count - total
                        denominator = 100 * count
                        result = [numerator, denominator, f"{numerator / denominator:.6f}"]
                    target.writerow(row + [count, total, baseline] + result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    start, cpu = time.monotonic(), time.process_time()
    run(args.output)
    print(json.dumps({"wall_seconds": time.monotonic() - start, "cpu_seconds": time.process_time() - cpu}))
