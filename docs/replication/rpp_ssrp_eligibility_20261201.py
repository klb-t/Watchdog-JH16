"""Replay the source locators in the adjacent evidence table, without network access.

Supply the restored blind-replication checkpoint and the folder containing the two
historical cards. Python 3 and Ghostscript's txtwrite device are required. No
source is written. Numbers in CSV and figure labels are compared, never estimated.
"""

import argparse
import csv
import hashlib
import json
import re
import subprocess
import sys
import unicodedata
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from bisect import bisect_right
from decimal import Decimal
from functools import lru_cache
from pathlib import Path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def compact(text):
    return " ".join(text.replace("\u200b", "").replace("\xad", "-").split())


def author_key(label):
    letters = unicodedata.normalize("NFD", compact(label).casefold())
    return "".join(ch for ch in letters if not unicodedata.combining(ch))


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def retained_files(sources, roots):
    paths = {}
    for key, source in sources.items():
        root = roots[source["root"]].resolve(strict=True)
        path = (root / source["path"]).resolve(strict=True)
        require(path.is_relative_to(root), f"{key}: path outside supplied source root")
        data = path.read_bytes()
        require(len(data) == source["bytes"], f"{key}: byte count changed")
        require(hashlib.sha256(data).hexdigest() == source["sha256"], f"{key}: SHA-256 changed")
        paths[key] = path

    for key, source in sources.items():
        if "receipt" in source:
            receipt = read_json(paths[source["receipt"]])
            require(receipt["bytes"] == source["bytes"], f"{key}: receipt byte count")
            if "sha256" in receipt:
                require(receipt["sha256"] == source["sha256"], f"{key}: receipt hash")
            if "source_url" in receipt or "url" in receipt:
                require(source["url"] == receipt.get("source_url", receipt.get("url")), f"{key}: URL")
    return paths


@lru_cache(maxsize=None)
def pdf_page(path, page):
    require(type(page) is int and page > 0, f"{path.name}: invalid PDF page")
    result = subprocess.run(
        ["gs", "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-sDEVICE=txtwrite",
         f"-dFirstPage={page}", f"-dLastPage={page}", "-sOutputFile=-", str(path)],
        check=True, capture_output=True, encoding="utf-8",
    )
    return result.stdout


def passage(lines, span):
    first, last = span
    require(1 <= first <= last <= len(lines), f"Invalid line range {span}")
    return compact(" ".join(lines[first - 1:last]))


def figure_fields(element):
    author, remainder = element.attrib["aria-label"].split(": study=", 1)
    pairs = (field.split("=", 1) for field in ("study=" + remainder).split("; ") if "=" in field)
    fields = dict(pairs)
    require(author == fields["study"], f"Inconsistent SVG label: {author}")
    return fields


def row_identity(row):
    # Decimal equates scientific notation with the exact native CSV spelling.
    # All fields participate, including the two different Bressan replication arms.
    values = []
    for key, value in sorted(row.items()):
        if key not in ("study", "project"):
            value = None if value in ("", "missing") else Decimal(value)
        values.append((key, value))
    return tuple(values)


def validate_curation(table, paths):
    with paths["csv"].open(encoding="utf-8", newline="") as stream:
        raw = dict(enumerate(csv.DictReader(stream), 1))
    by_identity = {row_identity(row): index for index, row in raw.items()}
    require(len(by_identity) == len(raw), "CSV rows lack a unique full-field identity")
    registry = paths["registry"].read_text().splitlines()
    expected = {}
    for cohort, info in table["cohorts"].items():
        checkpoint = read_json(paths[info["historical_checkpoint"]])
        members = {i for i, row in raw.items() if row["project"] == info["collection"]}
        named = set()
        for decision, figure in info["points"].items():
            options = ET.parse(paths[figure]).findall('.//*[@role="option"]')
            for n, element in enumerate(options, 1):
                fields = figure_fields(element)
                index = by_identity[row_identity(fields)]
                require(index in members and index not in expected, f"{figure}: wrong or repeated row {index}")
                named.add(index)
                expected[index] = (cohort, decision, figure, n)
            count = len(options)
            if decision == "included":
                require(count == checkpoint["eligible_product"] == info["plan_a_included"], figure)
            elif decision == "excluded_original_p":
                require(count == checkpoint["excluded_original_p_product"] == info["plan_a_excluded"], figure)
                if count:
                    require([e.attrib["aria-label"] for e in options] == read_json(paths["excluded_labels"]),
                            "Named exclusions differ from the historical exclusion list")
            else:
                raise ValueError(f"Unknown historical decision: {decision}")
        require(members == named and len(named) == info["source_records"], f"{cohort}: incomplete partition")
        require(info["plan_b_denominator"] is None, f"{cohort}: unsupported Plan B denominator")
        require(info["plan_a_successes"] == checkpoint.get("success_product", checkpoint.get("successful_product")),
                f"{cohort}: historical numerator")

    rows = table["curator_rows"]
    require([r["csv_record"] for r in rows] == sorted(expected), "Missing, duplicate or reordered curator rows")
    for row in rows:
        index = row["csv_record"]
        actual = raw[index]
        require(tuple(row[k] for k in ("cohort", "plan_a", "figure", "option")) == expected[index],
                f"CSV {index}: recorded figure option or eligibility mismatch")
        require(row["study"] == actual["study"] and row["curator_po"] == actual["po"],
                f"CSV {index}: altered source label or literal p")
        entry = passage(registry, [row["registry_line"]] * 2)
        require(entry.startswith(f"| RProjects:{index} | {actual['study']} | {actual['project']} |")
                and "NIEZWERYFIKOWANE" in entry, f"CSV {index}: prior registry mismatch")
        require(row["plan_b_eligibility"] == "unverified", f"CSV {index}: unsupported Plan B claim")
        reason = "curator two-sided po >= 0.05" if row["plan_a"] == "excluded_original_p" else None
        require(row.get("exclusion_reason") == reason, f"CSV {index}: incorrect exclusion rationale")
    return raw


def directory_rows(pdf, pages):
    """Read the printed directory, including wrapped names and repeated report links."""
    for page in pages:
        lines = [compact(line) for line in pdf_page(pdf, page).splitlines() if compact(line)]
        require(lines[0] == "Reproducibility Project", f"Unexpected directory header on page {page}")
        printed = int(lines[1])
        start = next((i + 1 for i, line in enumerate(lines) if line.endswith("key finding DOI")), 2)
        prefix = []
        number = 0
        for line in lines[start:]:
            name, marker, links = line.partition("https://")
            prefix.append(name.strip())
            if not marker:
                continue
            report, script, doi = (marker + links).split()
            number += 1
            yield page, printed, number, compact(" ".join(prefix)), report, script, doi
            prefix = []
        require(not prefix, f"Partial report directory row on PDF page {page}")


def validate_rpp(table, paths, raw):
    rpp = table["rpp"]
    pdf = paths[rpp["directory_source"]]
    scanned = list(directory_rows(pdf, rpp["directory_pages"]))
    saved = rpp["directory"]
    require(len(scanned) == len(saved) == 100, "Incomplete published RPP directory")
    name_counts = Counter(author_key(entry[3]) for entry in scanned)
    candidates = defaultdict(list)
    for n, row in raw.items():
        if row["project"] == table["cohorts"]["RPP"]["collection"]:
            candidates[author_key(row["study"])].append(n)
    linked = set()
    forbidden = {x["url"] for x in read_json(paths["earlier_access"])["items"]
                 if x["observation"] == "403 Forbidden"}
    for entry, row in zip(scanned, saved):
        fields = ("pdf_page", "printed_page", "page_row", "author_label", "final_report", "r_script",
                  "replication_project_doi")
        require(tuple(row[key] for key in fields) == entry, f"RPP directory mismatch: {entry[:4]}")
        key = author_key(entry[3])
        matches = candidates[key]
        linked.update(matches)
        basis = "no_matching_curator_label"
        if matches:
            basis = "unique_author_label" if name_counts[key] == len(matches) == 1 else "ambiguous_author_label"
        require(matches == row["curator_record_candidates"] and row["curator_link_basis"] == basis,
                f"Unsubstantiated curator link: {entry[3]}")
        require(row["master_study_id"] is None, f"Unsubstantiated master ID: {entry[3]}")
        status = "historical_403" if row["final_report"] in forbidden else "linked_only_contents_unverified"
        require(status == row["report_access"], f"Unsupported report access: {entry[3]}")
    require(linked == {i for ids in candidates.values() for i in ids}, "Unrepresented RPP curator row")

    for claim in rpp["project_denominators"]:
        page = compact(pdf_page(paths[claim["source"]], claim["pdf_page"])).casefold()
        require(compact(claim["anchor"]).casefold() in page, f"RPP passage: {claim['scope']}")
    for decision in rpp["documented_id_decisions"]:
        page = compact(pdf_page(pdf, decision["pdf_page"]))
        if "id_text" in decision:
            require(decision["anchor"] in page and decision["id_text"] in decision["anchor"],
                    f"OSC source decision: {decision['scope']}")
            numbers = re.findall(r"\d+", decision["id_text"])
        else:
            numbers = re.findall(r"#{2,3}\s*study\s*(\d+)", page, re.I)
        require([int(n) for n in numbers] == decision["ids"], f"OSC IDs: {decision['passage']}")
    require("14 new participants" in compact(pdf_page(paths["roelofs"], 10)),
            "Roelofs original participant unit passage")
    for key in ("master_access", "rpp01_access", "rpp02_access"):
        require(read_json(paths[key])["code"] == "403", f"{key}: historical access state")


def reference_groups(groups, text):
    """Expand only the reference lists explicitly printed in a named source passage."""
    by_reference = defaultdict(list)
    for kind, group in groups.items():
        refs = group["ref_text"]
        require(group["anchor"] in text and refs in group["anchor"], f"Reference list: {kind}")
        for token in refs.split(","):
            ends = [int(n) for n in token.split("–")]
            for ref in range(ends[0], ends[-1] + 1):
                by_reference[ref].append(kind)
    return by_reference


def validate_ssrp(table, paths, raw):
    ssrp = table["ssrp"]
    lines = paths[ssrp["text_source"]].read_text().splitlines()
    page_starts = ssrp["reading_text_page_starts"]
    def check_page(locator):
        require(all(bisect_right(page_starts, n) == locator["pdf_page"] for n in locator["lines"]),
                f"SSRP PDF page and reading text lines disagree: {locator}")

    for key, claim in ssrp["passages"].items():
        check_page(claim)
        require(claim["anchor"] in passage(lines, claim["lines"]), f"SSRP passage: {key}")
    deviations = reference_groups(ssrp["deviation_groups"], passage(lines, ssrp["passages"]["deviations"]["lines"]))
    stage = reference_groups(ssrp["stage_evidence"], passage(lines, ssrp["passages"]["stage_exceptions"]["lines"]))
    expected = [n for n, row in raw.items() if row["project"] == table["cohorts"]["SSRP"]["collection"]]
    rows = ssrp["rows"]
    require([r["record"] for r in rows] == expected, "Missing, duplicate or reordered SSRP rows")
    counts = ssrp["denominators"]
    require(counts["project_targets"] == counts["final_replication_pairs"] == len(rows), "SSRP final denominator")
    caption = passage(lines, ssrp["passages"]["final_denominator"]["lines"])
    reported = re.findall(r"(\d+) out of (\d+) replications", caption)
    require(reported == [(str(counts[k]), str(len(rows))) for k in ("stage_1_criterion_met_n", "final_criterion_met_n")],
            "SSRP stage and final counts differ from the Figure 1 caption")
    require(all(counts[k] is None for k in ("screened_n", "excluded_screened_n", "watchdog_plan_b_eligible_n")),
            "Unsupported SSRP screening or Plan B count")
    for row in rows:
        ref = row["reference"]
        check_page(row["figure_label_locator"])
        check_page(row["original_citation_locator"])
        label = passage(lines, row["figure_label_locator"]["lines"])
        citation = passage(lines, row["original_citation_locator"]["lines"])
        require(row["figure_label"] == label and f"){ref}," in label, f"SSRP figure row {ref}")
        require(label.replace(f"){ref},", "),") == row["curator_label"] == raw[row["record"]]["study"],
                f"SSRP named article mismatch: {ref}")
        require(citation == row["original_citation"] and citation.startswith(f"{ref}. ")
                and row["original_title"].casefold() in citation.casefold(), f"SSRP bibliography entry {ref}")
        require(row["replication"] == f"SSRP Figure 1b final replication of reference {ref}"
                and row["project_membership"] == "named_in_final_21", f"SSRP replication link {ref}")
        require([row["protocol_deviation"]] == deviations[ref] and row["stage_evidence"] == stage[ref],
                f"SSRP ref {ref}: classification differs from named source group")
        if row["original_target"] is not None:
            section = passage(lines, ssrp["passages"]["shah_target"]["lines"]).casefold()
            require("shah_target" in row["additional_passages"] and f"shah et al.{ref}" in section
                    and row["original_target"].casefold() in section, f"SSRP ref {ref}: unsupported exact target")
        for key in row["additional_passages"] + row["method_passages"]:
            require(key in ssrp["passages"], f"SSRP {ref}: unknown source passage {key}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True, help="restored blind-replication-20261106")
    parser.add_argument("--cards", type=Path, required=True, help="directory with the two WYNIK cards")
    parser.add_argument("--table", type=Path, default=Path(__file__).with_suffix(".json"))
    args = parser.parse_args()
    table = read_json(args.table)
    require(table["edition"] == "2026-12-01", "Unknown evidence edition")
    paths = retained_files(table["sources"], {"checkpoint": args.checkpoint, "cards": args.cards})
    for claim in table["prior_work"]:
        lines = paths[claim["source"]].read_text().splitlines()
        require(claim["anchor"] in passage(lines, claim["lines"]), f"Prior work: {claim['source']}")
    raw = validate_curation(table, paths)
    validate_rpp(table, paths, raw)
    validate_ssrp(table, paths, raw)
    expected_digest = table.pop("edition_sha256")
    edition = json.dumps(table, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    require(hashlib.sha256(edition).hexdigest() == expected_digest, "Reviewed edition content has changed")
    print(f"Verified {len(paths)} retained files, 100 RPP directory entries, 21 named SSRP replications "
          f"and {len(table['curator_rows'])} historical curator decisions. Plan B eligibility unverified.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, ET.ParseError, subprocess.SubprocessError) as error:
        sys.exit(f"Evidence validation failed: {error}")
