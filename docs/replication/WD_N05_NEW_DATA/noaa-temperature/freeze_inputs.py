"""Verify acquisition receipts and record the selected IDs and member hashes without parsing temperatures."""
import hashlib
import json
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
INVENTORY = "ushcn-v2.5-stations.txt"
ARCHIVE = "ushcn.tavg.latest.FLs.52j.tar.gz"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def manifest():
    inputs = ROOT / "inputs"
    hashes = {}
    for name in (INVENTORY, ARCHIVE, "readme.txt", "method.pdf"):
        receipt = json.loads((inputs / (name + ".receipt.json")).read_text())
        if receipt["status"] != 200:
            raise ValueError(f"Unsuccessful acquisition: {name}")
        hashes[name] = receipt["sha256"]
        if name != "method.pdf" or (inputs / name).exists():
            if digest((inputs / name).read_bytes()) != hashes[name]:
                raise ValueError(f"Source differs from receipt: {name}")
    stations = {}
    for row in (inputs / INVENTORY).read_text().splitlines():
        if row[38:40] == "RI":
            station = row[:11]
            if station in stations:
                raise ValueError(f"Duplicate station: {station}")
            stations[station] = {"name": row[41:71].strip(), "member": None, "sha256": None}
    with tarfile.open(inputs / ARCHIVE, "r|gz") as archive:
        for entry in archive:
            station, _, suffix = Path(entry.name).name.partition(".")
            if station in stations and suffix == "FLs.52j.tavg":
                selected = stations[station]
                if not entry.isfile() or selected["member"] is not None:
                    raise ValueError(f"Invalid or duplicate member: {entry.name}")
                selected.update(member=entry.name, sha256=digest(archive.extractfile(entry).read()))
    return {"files": hashes, "stations": stations, "reference": [1961, 1990], "evaluation": [2011, 2025]}


if __name__ == "__main__":
    print(json.dumps(manifest(), indent=2, sort_keys=True))
