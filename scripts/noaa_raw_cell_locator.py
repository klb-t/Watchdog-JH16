"""Locate a retained NOAA target or baseline cell. Lines are one-based; byte spans are
zero-based, end-exclusive offsets in the uncompressed station member.
"""
import argparse
import hashlib
import io
import json
import sys
import tarfile
from pathlib import Path

if __package__:
    from .noaa_reference_evidence import MAPPING, REFERENCE_CSV, index_months, verified_files
else:
    from noaa_reference_evidence import MAPPING, REFERENCE_CSV, index_months, verified_files

# Import the registered decoder from the checkout, including for a caller-supplied archive.
REGISTERED = Path(__file__).resolve().parents[1] / "docs/replication/WD_N05_NEW_DATA/noaa-temperature"
sys.path.insert(0, str(REGISTERED))
try:
    from analyze import ARCHIVE, decode
finally:
    sys.path.pop(0)


def locate_cell(payload, station, year, month):
    if not 1 <= month <= 12:
        raise ValueError(f"Unknown calendar month: {month}")
    stream = io.BytesIO(payload)
    for line_number, line in enumerate(stream, start=1):
        header = line[:16].decode("ascii")
        if header[:11] != station or len(line.rstrip(b"\r\n")) != 124:
            raise ValueError(f"Unexpected record in {station} at line {line_number}")
        if int(header[12:16]) != year:
            continue
        column = 16 + 9 * (month - 1)
        start = stream.tell() - len(line) + column
        cell = line[column:column + 9].decode("ascii")
        value, dm, qc, source, status = decode(cell)
        return {"source_line": line_number, "member_byte_span": {"start": start, "end_exclusive": start + 9},
                "ascii": cell, "raw_centi_C": value, "dm": dm, "qc": qc, "source": source, "value_status": status}
    return {"source_line": None, "member_byte_span": None, "ascii": None, "raw_centi_C": None,
            "dm": None, "qc": None, "source": None, "value_status": "absent_record"}


def lookup(directory, station, year, month):
    mapping = json.loads(MAPPING.read_bytes())
    pins = mapping["trustedFiles"]
    target_csv = mapping["csvPath"]
    archive_path = f"inputs/{ARCHIVE}"
    files = verified_files(directory, pins, {"freeze.json", target_csv, REFERENCE_CSV, archive_path})
    for period, csv_path in [("target", target_csv), ("baseline", REFERENCE_CSV)]:
        row = index_months(files[csv_path]).get((station, year, month))
        if row is not None:
            break
    else:
        raise ValueError(f"No stored observation for {station}/{year}/{month}")

    freeze = json.loads(files["freeze.json"])
    member = freeze["stations"][station]
    if freeze["files"][ARCHIVE] != pins[archive_path]:
        raise ValueError("Frozen archive digest differs from the Workbench mapping")
    with tarfile.open(fileobj=io.BytesIO(files[archive_path]), mode="r:gz") as archive:
        with archive.extractfile(member["member"]) as stream:
            payload = stream.read()
    if hashlib.sha256(payload).hexdigest() != member["sha256"]:
        raise ValueError(f"Member digest mismatch for {station}")

    cell = locate_cell(payload, station, year, month)
    for field in ("raw_centi_C", "dm", "qc", "source", "value_status"):
        recorded = "" if cell[field] is None else str(cell[field])
        if recorded != row[field]:
            raise ValueError(f"Source {field} differs from stored evidence for {station}/{year}/{month}")

    return {"station": station, "year": year, "month": month, "period": period,
            "evidence": {"path": csv_path, "sha256": pins[csv_path]},
            "archive": {"path": archive_path, "sha256": pins[archive_path]},
            "member": {"name": member["member"], "sha256": member["sha256"]}, **cell}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Retained NOAA analysis directory")
    parser.add_argument("station", help="Exact USHCN station identifier")
    parser.add_argument("year", type=int, help="Registered target or baseline year")
    parser.add_argument("month", type=int, help="Calendar month (1–12)")
    args = parser.parse_args()
    try:
        result = lookup(args.directory, args.station, args.year, args.month)
    except (OSError, ValueError, KeyError, tarfile.TarError) as error:
        parser.exit(1, f"{error}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
