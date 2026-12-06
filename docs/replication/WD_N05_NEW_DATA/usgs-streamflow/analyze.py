"""Offline replay of the preregistered seasonal center-of-volume dates."""
import argparse
import csv
import json
import platform
import time
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from pathlib import Path

from freeze_inputs import ROOT, digest, inventory


def season(first, last, by_day, no_data):
    daily = []
    issues = Counter()
    estimated = 0
    day_count = (last - first).days + 1
    for offset in range(day_count):
        day = first + timedelta(days=offset)
        entries = by_day.get(day, ())
        if len(entries) != 1:
            issues["duplicate_day" if entries else "missing_day"] += 1
            continue
        entry, = entries
        flags = entry["qualifiers"]
        try:
            value = Decimal(str(entry["value"]))
        except InvalidOperation:
            value = Decimal("NaN")
        if not value.is_finite() or value == no_data:
            issues["no_numeric_value"] += 1
        elif value < 0:
            issues["negative_flow"] += 1
        elif "A" not in flags or "P" in flags:
            issues["not_approved"] += 1
        else:
            daily.append((day, Fraction(value)))
            estimated += "e" in flags
    total = sum(v for _, v in daily)
    row = dict(year=first.year, expected_days=day_count, usable_days=len(daily),
               approved_estimated_days=estimated, center_date=None, day_of_year=None, unavailable=None)
    if not issues and total == 0:
        issues["zero_seasonal_volume"] = 1
    if issues:
        row["unavailable"] = json.dumps(issues, sort_keys=True)
        return row
    cumulative = 0
    for day, value in daily:
        cumulative += value
        if cumulative * 2 >= total:
            row.update(center_date=day.isoformat(), day_of_year=day.timetuple().tm_yday)
            return row
    raise ArithmeticError("Positive seasonal volume never crossed its midpoint")


def compute():
    frozen = json.loads((ROOT / "freeze.json").read_text())
    if inventory() != frozen:
        raise ValueError("Frozen sources or series identifiers changed")
    protocol = json.loads((ROOT / "protocol.json").read_text())
    data = json.loads((ROOT / "inputs/daily.json").read_bytes())
    series, = data["value"]["timeSeries"]
    block, = series["values"]
    dates = defaultdict(list)
    for entry in block["value"]:
        local_day = datetime.fromisoformat(entry["dateTime"]).date()
        dates[local_day].append(entry)
    rows = []
    no_data = Decimal(str(frozen["series"]["no_data"]))
    for year in range(protocol["first_year"], protocol["last_year"] + 1):
        first = date.fromisoformat(f"{year}-{protocol['season_start']}")
        last = date.fromisoformat(f"{year}-{protocol['season_end']}")
        rows.append(season(first, last, dates, no_data))
    valid = [r for r in rows if r["center_date"]]
    summary = dict(series=frozen["series"]["name"], valid_seasons=len(valid), missing_seasons=len(rows)-len(valid),
                   expected_days=sum(r["expected_days"] for r in rows), usable_days=sum(r["usable_days"] for r in rows),
                   approved_estimated_days=sum(r["approved_estimated_days"] for r in rows))
    for label, func in (("earliest", min), ("latest", max)):
        extreme = func((r["day_of_year"] for r in valid), default=None)
        summary[label] = {"day_of_year": extreme, "dates": [r["center_date"] for r in valid if r["day_of_year"] == extreme]}
    return rows, summary


def run(output):
    utc = datetime.now(timezone.utc).isoformat()
    start, cpu = time.perf_counter(), time.process_time()
    rows, summary = compute()
    output.mkdir(parents=True, exist_ok=False)
    with (output / "seasons.csv").open("w", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=rows[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    (output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    receipt = {"start_utc": utc, "python": platform.python_version(), "inputs_manifest_sha256": digest(ROOT / "freeze.json"),
               "result_sha256": {p.name: digest(p) for p in sorted(output.iterdir())},
               "incremental_charge_usd": 0, "wall_seconds": time.perf_counter()-start, "cpu_seconds": time.process_time()-cpu}
    (output / "compute.receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("new_output_directory", type=Path)
    run(cli.parse_args().new_output_directory)
