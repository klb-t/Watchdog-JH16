"""Bind the preregistered source URLs, payloads, and table keys before analysis."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
GEO = "0100000US"
MODES = {"public_transportation": "010", "drove_alone": "003"}
YEARS = (2022, 2023)


def manifest():
    sources = json.loads((ROOT / "sources.json").read_text())
    hashes = {}
    for filename, url in sources.items():
        path = ROOT / "inputs" / filename
        receipt = json.loads(path.with_suffix(path.suffix + ".receipt.json").read_text())
        hashes[filename] = hashlib.sha256(path.read_bytes()).hexdigest()
        if (receipt["requested"], receipt["status"], receipt["sha256"]) != (url, 200, hashes[filename]):
            raise ValueError(f"Unverified acquisition: {filename}")
    return {"sha256": hashes, "original_absent_geo_id": "01000US", "geo_id": GEO, "periods": list(YEARS), "product": "ACS standard 1-year B08301",
            "denominator": "001", "numerators": MODES, "columns": ["E", "M"]}


if __name__ == "__main__":
    print(json.dumps(manifest(), indent=2, sort_keys=True))
