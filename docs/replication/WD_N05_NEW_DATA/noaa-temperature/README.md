# Station temperature departures from the 1961–1990 reference

All three Rhode Island stations in the frozen USHCN inventory met the reference requirement for all twelve calendar months. In the new 2011–2025 interval, 357 of 540 station-months yielded an anomaly. Each anomaly is the observed adjusted monthly TAVG minus the station's reference mean for that calendar month. The CSV retains all 540 rows.

| Station | Reference years used per calendar month | Target months with anomaly | Excluded target months |
| --- | ---: | ---: | --- |
| Block Island State AP, USH00370896 | 27–30 | 0/180 | All 180 carry NOAA's estimate flag E, including 15 also flagged X in the QC field. |
| Kingston, USH00374266 | 25–29 | 177/180 | Three monthly values have measurement flag a (one missing day). |
| Providence WSO AP, USH00376698 | 28–30 | 180/180 | None. |

For December 2025, Kingston was 0.2896 °C below its December reference and Providence was 0.4210 °C below its own. Block Island has no eligible December 2025 value. All 1,080 reference rows, including 43 excluded monthly observations, retain source values and flags. No local interpolation, inferential test or spatial average was used. These are station-level results on a new interval. The study's global trend and the project's eligibility decision require separate evidence.

The [preregistration](PREREGISTRATION.md) was published at cd598308036aaf226161ef7be8bacc5c2a82abc3. The [input IDs and hashes](freeze.json) were published at b0ad5d117812249318c6d965d633e902cfa16525 before calculation. The archive is NOAA USHCN v2.5.5.20261130. The fixed release is included because the upstream latest URL changes. Cite Menne, Williams & Vose (2009), *The U.S. Historical Climatology Network Monthly Temperature Data, Version 2*, and Lawrimore et al. (2011) for the station anomaly method. [NOAA method PDF](https://www.ncei.noaa.gov/pub/data/ushcn/papers/lawrimore-etal2011.pdf) · [NOAA data documentation](https://www.ncei.noaa.gov/pub/data/ushcn/v2.5/readme.txt)

**Reproduction.** From this directory on the owned CPU, run the calculation into a fresh output directory and compare its CSVs to [anomalies](results/anomalies.csv) and [reference observations](results/reference.csv). Python standard library only. Scientific output is deterministic. The runtime receipt is specific to the measured run.

```sh
python3 -B analyze.py /path/to/fresh/output
flock /var/tmp/loom-test-gate.lock nice -n 19 ionice -c3 python3 -B -m unittest -v test_analysis
```

All three tests passed in 0.423 s under the shared gate. They check every selected station and month, verify raw cells and exact rational anomalies against an independent archive parser, and reproduce both CSVs byte for byte. The paper's historical reference may share observations with this analysis. Monthly homogenization is supplied by NOAA. This transfer does not independently verify those adjustments.

**Cost.** Anonymous archived input downloads incurred USD 0. The archive took 1.294 s wall, inventory 0.686 s and format document 0.442 s (parallel transfers); the paper took 1.546 s separately. Individual receipts include process CPU, bytes and SHA-256. These timings cover the archived fetches, excluding exploratory document lookups. Offline calculation including input verification used 0.264 s wall and 0.264 s process CPU on owned hardware, USD 0 incremental compute. [Measurement](compute.json)
