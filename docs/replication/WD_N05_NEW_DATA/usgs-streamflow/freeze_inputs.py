"""Verify acquisition receipts and bind source bytes and series identifiers before analysis."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory():
    protocol = json.loads((ROOT / "protocol.json").read_text())
    files = {"protocol.json": digest(ROOT / "protocol.json")}
    received = set()
    for receipt in sorted((ROOT / "inputs").glob("*.receipt.json")):
        record = json.loads(receipt.read_text())
        files[str(receipt.relative_to(ROOT))] = digest(receipt)
        if "error" in record:
            continue
        path = receipt.with_name(receipt.name.removesuffix(".receipt.json"))
        if record["status"] != 200 or digest(path) != record["sha256"] or path.stat().st_size != record["bytes"]:
            raise ValueError(f"Unverified response: {path.name}")
        files[str(path.relative_to(ROOT))] = record["sha256"]
        received.add(path.name)
    required = {"daily.json", "warehouse.html", "method.pdf", "historical.pdf", "terms.html", "data-access.html"}
    if not required <= received:
        raise ValueError(f"Missing sources: {sorted(required - received)}")
    series, = json.loads((ROOT / "inputs/daily.json").read_bytes())["value"]["timeSeries"]
    site, = series["sourceInfo"]["siteCode"]
    variable = series["variable"]
    parameter, = variable["variableCode"]
    statistic, = variable["options"]["option"]
    block, = series["values"]
    method, = block["method"]
    expected = ":".join(protocol[k] for k in ("agency", "site", "parameter", "statistic"))
    if (series["name"] != expected or site["value"] != protocol["site"] or site["agencyCode"] != protocol["agency"]
            or parameter["value"] != protocol["parameter"] or variable["unit"]["unitCode"] != protocol["unit"]
            or statistic["optionCode"] != protocol["statistic"] or statistic["value"] != "Mean"):
        raise ValueError("Unexpected site, parameter, statistic or units")
    metadata = dict(name=series["name"], site_name=series["sourceInfo"]["siteName"],
                    variable_id=parameter["variableID"], method_id=method["methodID"],
                    unit=variable["unit"]["unitCode"], no_data=variable["noDataValue"],
                    qualifiers=block["qualifier"], source_rows=len(block["value"]))
    return {"series": metadata, "sha256": files}


if __name__ == "__main__":
    with (ROOT / "freeze.json").open("x") as out:
        json.dump(inventory(), out, indent=2, sort_keys=True)
        out.write("\n")
