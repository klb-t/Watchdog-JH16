"""Calculate the two preregistered national ACS commuting-share comparisons offline."""
import argparse
import csv
import json
import math
import time
from pathlib import Path

from freeze_inputs import ROOT, manifest


def share(row, numerator, denominator):
    if row is None:
        return {"status": "national row absent"}
    keys = [f"B08301_{kind}{line}" for line in (numerator, denominator) for kind in ("E", "M")]
    raw = {key: row.get(key) for key in keys}
    missing = [key for key, token in raw.items() if not token or not token.isascii() or not token.isdecimal()]
    if missing:
        return {"status": "unavailable counts or margins", "fields": missing, "raw": raw}
    n, mn, d, md = (int(raw[key]) for key in keys)
    if d == 0 or n > d:
        return {"status": "invalid subset or denominator", "raw": raw}
    # Determine the sign in exact integer arithmetic before taking the square root.
    num_term, den_term = (mn * d) ** 2, (md * n) ** 2
    fallback = num_term < den_term
    radicand = num_term + den_term if fallback else num_term - den_term
    return {"status": "available", "raw": raw, "share_pct": 100 * n / d,
            "moe90_pp": 100 * math.sqrt(radicand) / d**2,
            "moe_formula": "ratio fallback" if fallback else "subset proportion"}


def compare(first, second):
    if first["status"] != "available" or second["status"] != "available":
        return {"status": "annual share unavailable"}
    delta = second["share_pct"] - first["share_pct"]
    moe = math.hypot(first["moe90_pp"], second["moe90_pp"])
    return {"status": "available", "difference_pp": delta, "moe90_pp": moe,
            "ci90_pp": [delta - moe, delta + moe], "excludes_zero": abs(delta) > moe}


def calculate():
    frozen = json.loads((ROOT / "freeze.json").read_text())
    if manifest() != frozen:
        raise ValueError("Frozen sources differ")
    annual, absent = {}, {}
    for year in frozen["periods"]:
        with (ROOT / "inputs" / f"table-{year}.dat").open() as handle:
            rows = csv.DictReader(handle, delimiter="|")
            selected = []
            original_count = 0
            for row in rows:
                if row["GEO_ID"] == frozen["geo_id"]:
                    selected.append(row)
                if row["GEO_ID"] == frozen["original_absent_geo_id"]:
                    original_count += 1
        if original_count or len(selected) > 1:
            raise ValueError(f"Unexpected geographic identity in {year}")
        absent[year] = original_count
        annual[year] = {mode: share(next(iter(selected), None), line, frozen["denominator"])
                        for mode, line in frozen["numerators"].items()}
    first, second = frozen["periods"]
    comparisons = {mode: compare(annual[first][mode], annual[second][mode]) for mode in frozen["numerators"]}
    return {"geo_id": frozen["geo_id"], "original_key_match_counts": absent,
            "annual": annual, "changes": comparisons}


def render():
    return json.dumps(calculate(), indent=2, sort_keys=True, allow_nan=False) + "\n"


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("output", type=Path)
    start, cpu = time.monotonic(), time.process_time()
    cli.parse_args().output.write_text(render())
    print(json.dumps({"wall_seconds": time.monotonic()-start, "cpu_seconds": time.process_time()-cpu}))
