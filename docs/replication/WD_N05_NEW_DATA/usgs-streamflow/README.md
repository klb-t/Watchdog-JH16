# Winter/spring streamflow timing on the Piscataquis River, 2001–2025

All 25 January–May seasons had a complete daily record at USGS 01031500. The earliest seasonal midpoint by day of year fell on **March 16, 2016** (day 76), and the latest on **April 24, 2007** (day 114). The midpoint is the first day by which half the season's discharge volume had passed the gauge. Each year's date, denominator, count of usable days and count of estimated days are in [seasons.csv](results/seasons.csv).

## Selection and scope

The target publication is Hodgkins, Dudley and Huntington (2003), *Changes in the timing of high river flows in New England over the 20th Century*, DOI 10.1016/S0022-1694(03)00155-0. Its analysis covered winter/spring and fall timing at 27 rural, unregulated New England stations. We selected the individual river illustrated in Figure 2 of the USGS fact sheet summarizing that study. The USGS framework report identifies the illustrated series as 1903–2000 (Figure 2, printed p. 3) and identifies the gauge in Table 2. This is a deliberately selected example, with all subsequent complete calendar years through 2025 eligible before seeing their flows. [Publications Warehouse record](https://pubs.usgs.gov/publication/70025464) · [USGS Fact Sheet 2005–3019, Figure 2](https://pubs.usgs.gov/fs/2005/3019/pdf/FS2005_3019.pdf) · [USGS Open-File Report 2009–1115](https://pubs.usgs.gov/of/2009/1115/pdf/ofr2009-1115-508.pdf)

The application holds the gauge and season fixed and changes the observation interval. It estimates a date for each new season. The series alone does not establish a regional trend, an attribution to snowmelt or climate, or present-day regulation status. We did not reproduce the original trend tests or alter Radar eligibility. The prior WD-N05 rescore supplied the evidence-handling context, not a hydrologic result or approval.

## Evidence frozen before calculation

| Stage | Commit or SHA-256 |
|---|---|
| Population, endpoints, units and exclusions registered before the target download | `8e7217b87ff7a28f73511d79b3b1648bfd981c7a` |
| Official source bytes, request receipts and series identifiers committed before computation | `598ab2c8d1bbb53b39cc4105ad7a0bd95f82c6d3` |
| USGS daily-values response, 659,797 bytes | `c02e63442adba1a3fca7bde56f9233b94571de4fe6c0e43d4c8d2a06b951af89` |
| Annual output CSV | `eb3f562ddb87d118be83bb9dad669f4ffc711c05617bf10a0e5b50c5dd89f9d6` |

The exact GET and retrieval timestamp are in the [daily receipt](inputs/daily.json.receipt.json). The response identifies site 01031500, parameter 00060, statistic 00003 (daily mean discharge in ft³/s), method ID 63744 and variable ID 45807197. The [manifest](freeze.json) binds the raw response, protocol, official method documents, access evidence and retrieval receipts. Two station-page requests and two release-policy-page requests returned HTTP 403. The successful official daily response supplies station identity, units and qualifiers. The USGS access and copyright pages establish free public access and reuse with attribution. Credit: U.S. Geological Survey. [USGS public gauge-data access](https://www.usgs.gov/mission-areas/water-resources/gage-greatness) · [USGS reuse terms](https://www.usgs.gov/faqs/are-usgs-reportspublications-copyrighted)

## Calculation and coverage

The download spans 8,917 daily entries. The calculation uses only January 1 through May 31 of each calendar year, including leap day. All 3,781 expected station-local dates had exactly one approved daily mean. USGS flagged **2,226** as estimated and approved. These contribute to the volume under the registered rule. USGS approval does not provide an uncertainty interval for the reported midpoint.

For equal nominal daily durations, the common conversion from ft³/s to daily ft³ cancels when comparing cumulative volume to half the total. The program parses decimal values into exact rational numbers and takes the first date satisfying the threshold. It applies the missingness and zero-volume rules in [protocol.json](protocol.json). The reported precision is one calendar day, and the extrema use the unadjusted day of year.

## Cost and replay

| Stage | Measured elapsed time | Process CPU | Incremental charge |
|---|---:|---:|---:|
| Anonymous daily-values download, including local persistence | 15.118 s | 0.0315 s | USD 0 |
| All 11 receipted acquisition attempts, including the daily download and 4 HTTP refusals | 39.723 s summed request durations, 61.333 s first start to last finish including gaps | 0.3164 s summed | USD 0 |
| Offline input verification, calculation, output and result hashing | 0.0703 s | 0.0700 s | USD 0 |

Acquisition timing covers the recorded downloader calls. Literature discovery, two preliminary method-page requests and development time are outside that measurement. The compute receipt measures the Python process on the existing machine and excludes interpreter startup, verification tests and Git operations. Free public downloads required no credential or purchase. Electricity and sunk hardware cost were not metered. [Compute receipt](results/compute.receipt.json)

From this directory, choose a new output directory and run:

```sh
python3 analyze.py /tmp/piscataquis-replay
python3 -m unittest -v test_replay
```

Replay is offline. The checks compare both output files byte for byte, independently check the before/after half-volume inequalities for every reported season against the raw daily values, and exercise exact ties, leap day and refusal of incomplete or invalid seasons. Only the missingness edge cases use constructed inputs. A later USGS revision can be acquired into a new directory with `acquire.py`; the retained input and its hash define this result.
