"""Stage one anonymous USGS source at a time; refuse overwrites and off-site redirects."""
import argparse
import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parent


def official(url):
    address = urlparse(url)
    if address.scheme != "https" or not (address.hostname or "").endswith(".usgs.gov"):
        raise ValueError(f"Expected an official HTTPS USGS source: {url}")
    return url


class USGSRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, official(newurl))


def acquire(name, url, directory):
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / name
    receipt = target.with_suffix(target.suffix + ".receipt.json")
    if target.exists() or receipt.exists():
        raise FileExistsError(target)
    started = time.monotonic()
    cpu = time.process_time()
    metadata = {"requested": official(url), "start_utc": datetime.now(timezone.utc).isoformat()}
    try:
        req = Request(url, headers={"Accept-Encoding": "identity", "User-Agent": "public-hydrology-research/1"})
        with build_opener(USGSRedirect()).open(req, timeout=30) as response:
            payload = response.read()
            metadata.update(status=response.status, final_url=response.url,
                            content_type=response.headers.get("Content-Type"), bytes=len(payload),
                            sha256=hashlib.sha256(payload).hexdigest())
        target.write_bytes(payload)
    except Exception as error:
        metadata.update(error=str(error), status=getattr(error, "code", None))
        raise
    finally:
        metadata.update(wall_seconds=time.monotonic()-started, cpu_seconds=time.process_time()-cpu)
        receipt.write_text(json.dumps(metadata, indent=2) + "\n")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("name")
    cli.add_argument("url")
    cli.add_argument("directory", type=Path)
    args = cli.parse_args()
    acquire(args.name, args.url, args.directory)
