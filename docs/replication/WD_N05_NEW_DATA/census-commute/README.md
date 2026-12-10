# US commuting-mode shares, 2022 and 2023

Among US workers aged 16 or older, the share commuting by public transportation rose by 0.409 percentage points and the share driving alone rose by 0.527 points. The denominator includes workers who worked from home. These are national estimates from two separate annual ACS surveys.

| Usually traveled to work by | 2022 share ± 90% MOE | 2023 share ± 90% MOE | Change, percentage points | Approximate 90% interval for change |
| --- | ---: | ---: | ---: | ---: |
| Public transportation excluding taxicabs | 3.122% ± 0.027 pp | 3.531% ± 0.029 pp | +0.409 | +0.369 to +0.449 |
| Drove alone | 68.655% ± 0.086 pp | 69.182% ± 0.062 pp | +0.527 | +0.421 to +0.633 |

Both intervals exclude zero in individual two-sided 90% comparisons. The two modes are a subset of responses. One annual difference does not establish a long-term trend or its cause. The margins approximate sampling error using the Census handbook formulas for derived percentages and nonoverlapping samples. The calculations do not use microdata or replicate weights. [Source report, Table 1 and Figure 7](https://www.census.gov/content/dam/Census/library/publications/2021/acs/acs-48.pdf) · [Frozen source locators](sources.json)

**Registration and correction.** The population, survey years, modes and formulas were registered at 856074f4b. The byte freeze at c9cc1ba96 retained both official tables and the source documents. The literal geographic ID in the initial registration omitted two zeros and matched no rows. The [amendment](PREREGISTRATION.md) at 33a47e3b0 fixed the key for the US national total before computing. Part of the 2022 source row was seen during that diagnosis. The [result](results.json) retains original match counts alongside the corrected analysis. All required counts and margins were present.

**Replay.** From this directory use Python's standard library. The included observations allow offline calculation.

```sh
python3 -B analyze.py /path/to/fresh-result.json
flock /var/tmp/loom-test-gate.lock nice -n 19 ionice -c3 python3 -B -m unittest -v test_analysis
```

All three tests passed in 0.055 s. They reconstruct both differences and confidence intervals from the archived national rows using decimal standard errors, exercise missing input and the prescribed ratio fallback, and check byte-identical replay. Result SHA-256: beeded257d4729b2a403140e3fd4a9e3fed1e87acde4e750e2ae1ef50c5fb0ce.

**Cost.** Anonymous Census downloads cost USD 0. The official tables took 0.717 s (2022) and 0.674 s (2023) wall time in parallel. Successful documentation fetches took 0.547–0.682 s apiece; one failed 2022 dictionary fetch took 4.425 s before the successful retry. Receipts cover archived downloads, excluding exploratory document lookups. The offline calculation including input verification used 0.049 s wall, 0.049 s process CPU on owned hardware, USD 0 incremental cost. [Compute receipt](compute.json)
