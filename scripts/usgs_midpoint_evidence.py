"""Show the observations behind one archived winter/spring streamflow midpoint."""

import argparse
import csv
import hashlib
import io
import json
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from fractions import Fraction
from functools import cache
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CONFIG = json.loads((ROOT / "config/replication/usgs-midpoint-evidence.json").read_bytes())
DEFAULT_ARCHIVE = ROOT / CONFIG["archive"]


@cache
def load_registered_season():
    # The registered analyzer imports its sibling freeze_inputs. Always load code from
    # the checkout, even when the operator supplies a separate archive of data.
    spec = spec_from_file_location("usgs_registered_analysis", DEFAULT_ARCHIVE / "analyze.py")
    module = module_from_spec(spec)
    sys.path.insert(0, str(DEFAULT_ARCHIVE))
    try:
        spec.loader.exec_module(module)
    finally:
        sys.path.pop(0)
    return module.season


def verified_bytes(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"SHA-256 mismatch for {path.name}")
    return data


def season_evidence(first, last, by_day, no_data):
    summary = load_registered_season()(first, last, by_day, no_data)
    days = []
    for index in range(summary["expected_days"]):
        day = first + timedelta(days=index)
        days.append({
            "date": day.isoformat(),
            "observations": list(by_day.get(day, ())),
            "share_before": None,
            "share_after": None,
            "is_midpoint": day.isoformat() == summary["center_date"],
        })
    # Without a valid seasonal total, even a usable day has no defined share.
    if summary["unavailable"] is not None:
        return summary, days

    discharges = [Fraction(Decimal(str(day["observations"][0]["value"]))) for day in days]
    total = sum(discharges, Fraction(0))
    cumulative = Fraction(0)
    for day, discharge in zip(days, discharges):
        before = cumulative / total
        cumulative += discharge
        after = cumulative / total
        if day["is_midpoint"] != (2 * before < 1 <= 2 * after):
            raise ValueError("Daily shares disagree with the registered midpoint")
        day["share_before"] = f"{before.numerator}/{before.denominator}"
        day["share_after"] = f"{after.numerator}/{after.denominator}"
    return summary, days


def load_verified_archive(archive):
    archive = Path(archive)
    receipt_path = archive / CONFIG["compute_receipt"]
    receipt = json.loads(verified_bytes(receipt_path, CONFIG["compute_receipt_sha256"]))
    freeze_hash = receipt["inputs_manifest_sha256"]
    freeze = json.loads(verified_bytes(archive / "freeze.json", freeze_hash))
    # Verify inputs and acquisition receipts, including archived failed requests,
    # against the frozen inventory. Interpret only the verified bytes.
    inputs = {name: verified_bytes(archive / name, digest) for name, digest in freeze["sha256"].items()}
    results = {name: verified_bytes(receipt_path.parent / name, digest)
               for name, digest in receipt["result_sha256"].items()}
    raw = inputs["inputs/daily.json"]
    acquisition = json.loads(inputs["inputs/daily.json.receipt.json"])
    source_hash = freeze["sha256"]["inputs/daily.json"]
    if acquisition["status"] != 200 or acquisition["sha256"] != source_hash or acquisition["bytes"] != len(raw):
        raise ValueError("The daily series does not match its acquisition receipt")
    return receipt, freeze, inputs, results


def registered_bounds(protocol, year):
    if not protocol["first_year"] <= year <= protocol["last_year"]:
        return None
    first = date.fromisoformat(f"{year}-{protocol['season_start']}")
    last = date.fromisoformat(f"{year}-{protocol['season_end']}")
    return first, last


def build_evidence(archive, year):
    receipt, freeze, inputs, results = load_verified_archive(archive)
    protocol = json.loads(inputs["protocol.json"])
    bounds = registered_bounds(protocol, year)
    if bounds is None:
        raise ValueError(f"Year outside the registered interval {protocol['first_year']}–{protocol['last_year']}")
    first, last = bounds
    series, = json.loads(inputs["inputs/daily.json"])["value"]["timeSeries"]
    block, = series["values"]
    dates = defaultdict(list)
    for observation in block["value"]:
        day = datetime.fromisoformat(observation["dateTime"]).date()
        if first <= day <= last:
            dates[day].append(observation)

    summary, days = season_evidence(first, last, dates, Decimal(str(freeze["series"]["no_data"])))
    stored = csv.DictReader(io.StringIO(results["seasons.csv"].decode("utf-8")))
    matches = [r for r in stored if r["year"] == str(year)]
    serialized = {key: "" if value is None else str(value) for key, value in summary.items()}
    if matches != [serialized]:
        raise ValueError(f"Replay differs from the archived result for {year}")

    return {
        "year": year,
        "series": series["name"],
        "unit": series["variable"]["unit"]["unitCode"],
        "source_sha256": freeze["sha256"]["inputs/daily.json"],
        "compute_receipt_sha256": CONFIG["compute_receipt_sha256"],
        "freeze_sha256": receipt["inputs_manifest_sha256"],
        "seasons_sha256": receipt["result_sha256"]["seasons.csv"],
        "center_date": summary["center_date"],
        "unavailable": json.loads(summary["unavailable"]) if summary["unavailable"] else None,
        "days": days,
    }


def write_csv(evidence, stream):
    metadata = {k: v for k, v in evidence.items() if k != "days"}
    if metadata["unavailable"] is not None:
        metadata["unavailable"] = json.dumps(metadata["unavailable"], sort_keys=True)
    days = evidence["days"]
    writer = csv.DictWriter(stream, fieldnames=[*metadata, *days[0]], lineterminator="\n")
    writer.writeheader()
    for day in days:
        writer.writerow({**metadata, **day,
                         "observations": json.dumps(day["observations"], ensure_ascii=False),
                         "is_midpoint": json.dumps(day["is_midpoint"])})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("year", type=int, help="Calendar year of the archived season")
    parser.add_argument("--format", choices=("json", "csv"), default="json")
    parser.add_argument("--archive", type=Path, default=DEFAULT_ARCHIVE, help="Local frozen USGS archive")
    args = parser.parse_args()
    try:
        evidence = build_evidence(args.archive, args.year)
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"Cannot export season evidence: {error}\n")
    if args.format == "csv":
        write_csv(evidence, sys.stdout)
    else:
        print(json.dumps(evidence, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
