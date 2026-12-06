"""Locate a Workbench row's values.date in the verified, retained USGS response."""

import argparse
import json
import sys
from datetime import date, datetime
from pathlib import Path

# The CLI must also be read-only when Python is invoked without -B.
if __name__ == "__main__":
    sys.dont_write_bytecode = True
from usgs_midpoint_evidence import DEFAULT_ARCHIVE, load_verified_archive, registered_bounds


def locate_day(daily, protocol, day):
    bounds = registered_bounds(protocol, day.year)
    if bounds is None or not bounds[0] <= day <= bounds[1]:
        return "outside_registered_season", []

    records = []
    for series_index, series in enumerate(daily["value"]["timeSeries"]):
        for block_index, block in enumerate(series["values"]):
            for index, observation in enumerate(block["value"]):
                if datetime.fromisoformat(observation["dateTime"]).date() == day:
                    records.append({
                        "pointer": f"/value/timeSeries/{series_index}/values/{block_index}/value/{index}",
                        "observation": observation,
                    })
    return ("observations_found" if records else "missing_day"), records


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("date", metavar="YYYY-MM-DD", help="USGS calendar date from the exported row")
    parser.add_argument("--archive", type=Path, default=DEFAULT_ARCHIVE, help="Local frozen USGS archive")
    args = parser.parse_args()
    try:
        day = date.fromisoformat(args.date)
        if day.isoformat() != args.date:
            raise ValueError("Expected a date in YYYY-MM-DD format")
        _, freeze, inputs, _ = load_verified_archive(args.archive)
        status, records = locate_day(json.loads(inputs["inputs/daily.json"]), json.loads(inputs["protocol.json"]), day)
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"Cannot locate daily observations: {error}\n")
    print(json.dumps({
        "date": day.isoformat(),
        "status": status,
        "source_sha256": freeze["sha256"]["inputs/daily.json"],
        "records": records,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
