import json
import unittest
from decimal import Decimal as D

from analyze import compare, render, share
from freeze_inputs import ROOT


class CommuteComparisons(unittest.TestCase):
    def test_source_rows_and_uncertainty(self):
        results = json.loads((ROOT / "results.json").read_text())
        independent = {}
        for year in ("2022", "2023"):
            header, *rows = (ROOT / "inputs" / f"table-{year}.dat").read_text().splitlines()
            national, = [line for line in rows if line.startswith("0100000US|")]
            self.assertFalse(any(line.startswith("01000US|") for line in rows))
            values = dict(zip(header.split("|"), national.split("|"), strict=True))
            for mode, line in [("drove_alone", "003"), ("public_transportation", "010")]:
                observed = results["annual"][year][mode]
                self.assertEqual(observed["raw"], {k: values[k] for k in observed["raw"]})
                n, d = (D(values["B08301_E" + i]) for i in [line, "001"])
                se_n, se_d = (D(values["B08301_M" + i]) / D("1.645") for i in [line, "001"])
                pct = 100 * n / d
                se = 100 / d * (se_n**2 - (pct / 100 * se_d)**2).sqrt()
                self.assertAlmostEqual(observed["share_pct"], float(pct))
                self.assertAlmostEqual(observed["moe90_pp"], float(D("1.645") * se))
                independent[year, mode] = pct, se
        for mode, change in results["changes"].items():
            old, se1 = independent["2022", mode]
            new, se2 = independent["2023", mode]
            margin = D("1.645") * (se1**2 + se2**2).sqrt()
            lo, hi = new - old - margin, new - old + margin
            self.assertAlmostEqual(change["ci90_pp"][0], float(lo))
            self.assertAlmostEqual(change["ci90_pp"][1], float(hi))
            self.assertEqual(change["excludes_zero"], lo > 0 or hi < 0)

    def test_missing_and_ratio_fallback(self):
        row = dict(B08301_E001="100", B08301_M001="10", B08301_E010="50", B08301_M010="1")
        valid = share(row, "010", "001")
        self.assertEqual(valid["moe_formula"], "ratio fallback")
        self.assertAlmostEqual(valid["moe90_pp"], 26**0.5)
        for unavailable in ("", "-999999999", "**"):
            row["B08301_M010"] = unavailable
            estimate = share(row, "010", "001")
            self.assertEqual(estimate["raw"]["B08301_M010"], unavailable)
            self.assertNotIn("difference_pp", compare(valid, estimate))
        self.assertNotIn("share_pct", share(None, "010", "001"))

    def test_replay(self):
        self.assertEqual(render().encode(), (ROOT / "results.json").read_bytes())
