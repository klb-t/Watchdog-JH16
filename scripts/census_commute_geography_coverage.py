"""List exact GEO_ID coverage or read one recorded cell from the retained ACS commute tables."""
import argparse
import csv
import io
import json
from pathlib import Path

from census_commute_cell_evidence import DictionaryLabels, MAPPING, ROOT, source_record, verified_files


def geography_rows(data, path, geo_id):
    """Yield the physical line and unconverted cells of each matching geography."""
    reader = csv.DictReader(io.StringIO(data.decode()), delimiter="|")
    seen = set()
    for row in reader:
        key = row["GEO_ID"]
        if geo_id is not None and key != geo_id:
            continue
        if key in seen:
            raise ValueError(f"Duplicate GEO_ID in {path}: {key}")
        seen.add(key)
        yield reader.line_num, row


def recorded_cell(geo_id, release, column, table, dictionary, files, measures):
    table_id, _, code = column.rpartition("_")
    variable = f"{table_id}_{code[1:]}{code[:1]}"
    labels = DictionaryLabels()
    labels.feed(files[dictionary["path"]].decode())
    labels.close()
    if code[:1] not in measures or variable not in labels.labels:
        raise ValueError(f"Unknown commute column in release {release}: {column}")

    matches = list(geography_rows(files[table["path"]], table["path"], geo_id))
    if not matches:
        raise ValueError(f"GEO_ID not recorded in release {release}: {geo_id}")
    table_line, row = matches[0]
    if column not in row:
        raise ValueError(f"Unknown commute column in release {release}: {column}")
    if row[column] is None:
        raise ValueError(f"Truncated row in {table['path']} at line {table_line}")
    return {"geo_id": geo_id, "release": release, "table_line": table_line, "column": column,
            "variable_id": variable, "label": labels.labels[variable], "raw": row[column],
            "table": table, "dictionary": dictionary}


def geography_coverage(geo_id=None, archive=None, *, release=None, column=None):
    mapping = json.loads(MAPPING.read_bytes())
    hashes = mapping["sha256"]
    files = verified_files(archive if archive is not None else ROOT / mapping["archive"], hashes)
    freeze = json.loads(files["freeze.json"])
    sources = json.loads(files["sources.json"])

    years = freeze["periods"]
    if release is not None or column is not None:
        if release is None or column is None or geo_id is None:
            raise ValueError("Cell lookup requires a GEO_ID, --release and --column")
        if release not in years:
            raise ValueError(f"Unknown archived release: {release}")
        table = source_record(f"table-{release}.dat", files, hashes, freeze, sources)
        dictionary = source_record(f"variables-{release}.html", files, hashes, freeze, sources)
        return recorded_cell(geo_id, release, column, table, dictionary, files, freeze["columns"])

    locations = {}
    for year in years:
        table = source_record(f"table-{year}.dat", files, hashes, freeze, sources)
        for table_line, row in geography_rows(files[table["path"]], table["path"], geo_id):
            releases = locations.setdefault(row["GEO_ID"], {})
            releases[year] = {"table_path": table["path"], "table_sha256": table["sha256"],
                              "table_line": table_line}

    def record(key):
        releases = locations.get(key, {})
        if not releases:
            coverage = "unknown"
        elif len(releases) == len(years):
            coverage = "both"
        else:
            coverage = f"{next(iter(releases))}_only"
        return {"geo_id": key, "coverage": coverage, "releases": releases}

    if geo_id is not None:
        return record(geo_id)
    return [record(key) for key in sorted(locations)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("geo_id", nargs="?", help="Exact recorded GEO_ID (omit to list all IDs)")
    parser.add_argument("--archive", type=Path, help="Local copy of the pinned commute archive")
    parser.add_argument("--release", type=int, help="Archived survey year for cell lookup (requires --column and GEO_ID)")
    parser.add_argument("--column", help="Exact estimate or margin-of-error table header, e.g. B08301_M003")
    args = parser.parse_args()
    try:
        result = geography_coverage(args.geo_id, args.archive, release=args.release, column=args.column)
    except (OSError, ValueError, KeyError, csv.Error) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
