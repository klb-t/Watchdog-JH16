"""Look up a Workbench commute row in the retained Census tables and dictionaries."""
import argparse
import csv
import hashlib
import io
import json
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MAPPING = ROOT / "config/workbench/census-commute.json"


class DictionaryLabels(HTMLParser):
    """Read the variable and label cells from the archived HTML table rows."""

    def __init__(self):
        super().__init__()
        self.labels = {}
        self.cells = []
        self.text = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.cells = []
        elif tag == "td":
            self.text = []

    def handle_data(self, data):
        if self.text is not None:
            self.text.append(data)

    def handle_endtag(self, tag):
        if tag == "td" and self.text is not None:
            self.cells.append("".join(self.text))
            self.text = None
        elif tag == "tr" and len(self.cells) >= 2:
            variable, label = self.cells[:2]
            self.labels[variable] = label


def verified_files(directory, hashes):
    files = {}
    for path, digest in hashes.items():
        data = (directory / path).read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError(f"Evidence digest mismatch: {path}")
        files[path] = data
    return files


def source_record(name, files, hashes, freeze, sources):
    path = f"inputs/{name}"
    receipt_path = path + ".receipt.json"
    receipt = json.loads(files[receipt_path])
    if (receipt["sha256"] != hashes[path] or receipt["sha256"] != freeze["sha256"][name]
            or receipt["status"] != 200 or receipt["requested"] != sources[name]
            or receipt["bytes"] != len(files[path])):
        raise ValueError(f"Receipt disagrees with frozen source: {name}")
    return {"path": path, "sha256": hashes[path], "receipt_path": receipt_path,
            "receipt_sha256": hashes[receipt_path], "receipt": receipt}


def annual_evidence(year, mode, raw, files, hashes, freeze, sources):
    table = source_record(f"table-{year}.dat", files, hashes, freeze, sources)
    dictionary = source_record(f"variables-{year}.html", files, hashes, freeze, sources)
    geo_id = freeze["geo_id"]
    reader = csv.DictReader(io.StringIO(files[table["path"]].decode()), delimiter="|")
    matches = [(reader.line_num, row) for row in reader if row["GEO_ID"] == geo_id]
    if len(matches) != 1:
        raise ValueError(f"Expected one table row for {year} {geo_id}")
    table_line, row = matches[0]
    labels = DictionaryLabels()
    labels.feed(files[dictionary["path"]].decode())
    labels.close()

    roles = {freeze["denominator"]: "denominator", freeze["numerators"][mode]: "numerator"}
    cells = {}
    for column, recorded in raw.items():
        table_id, code = column.rsplit("_", 1)
        measure, line = code[0], code[1:]
        variable = f"{table_id}_{line}{measure}"
        if measure not in freeze["columns"] or row[column] != recorded:
            raise ValueError(f"Cell disagrees with recorded result: {year} {column}")
        cells[column] = {"role": roles[line], "line": line, "variable_id": variable,
                         "label": labels.labels[variable], "raw": row[column]}
    return {"row_id": f"annual-{year}-{year}-{mode}", "kind": "annual", "mode": mode,
            "year": year, "geo_id": geo_id, "table_line": table_line, "cells": cells,
            "table": table, "dictionary": dictionary}


def evidence(row_id, archive=None):
    mapping = json.loads(MAPPING.read_bytes())
    hashes = mapping["sha256"]
    files = verified_files(archive if archive is not None else ROOT / mapping["archive"], hashes)
    freeze = json.loads(files["freeze.json"])
    sources = json.loads(files["sources.json"])
    results = json.loads(files["results.json"])
    if results["geo_id"] != freeze["geo_id"]:
        raise ValueError("Result and frozen geography differ")

    def annual(year, mode):
        raw = results["annual"][str(year)][mode]["raw"]
        return annual_evidence(year, mode, raw, files, hashes, freeze, sources)

    start, end = freeze["periods"]
    for year in freeze["periods"]:
        for mode in results["annual"][str(year)]:
            if row_id == f"annual-{year}-{year}-{mode}":
                return annual(year, mode)
    for mode in results["changes"]:
        if row_id == f"change-{start}-{end}-{mode}":
            return {"row_id": row_id, "kind": "change", "mode": mode,
                    "inputs": [annual(start, mode), annual(end, mode)]}
    raise ValueError(f"Unknown Workbench row ID: {row_id}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("row_id", help="Exact row ID from the Census commute Workbench dataset")
    parser.add_argument("--archive", type=Path, help="Local copy of the pinned commute archive")
    args = parser.parse_args()
    try:
        record = evidence(args.row_id, args.archive)
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(record, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
