# Hamilton County Commissioner Discretionary Spending

Live at https://commission.chattanoogamapped.com

A public dashboard built from the county's yearly commissioner discretionary spending reports and its 2025 audit. Built by Daniel Lambert, [sociomagicka.com](https://sociomagicka.com/).

## How it stays current

A GitHub Actions job runs every morning (`.github/workflows/refresh.yml`).

- It downloads the current and previous fiscal year reports from hamiltontn.gov.
- If no PDF changed, it stops.
- If one changed, it re-reads it, rebuilds `site/data/`, and checks that every fund reconciles. A failed check stops the job before anything is published, and GitHub emails the repo owner.
- When new spending lines appear, it opens an issue listing each one with its category, so a wrong category can be fixed in `scripts/category_overrides.csv`.
- Every version of the PDFs it downloads is kept in `raw/pdf/`, so the git history shows any change the county makes to the current or previous year's report. The "check only" run re-downloads every year.

Run it by hand from the Actions tab. The "check only" option re-reads every PDF and reports any differences without publishing.

## Layout

- `site/` is the page. Its README is written for county IT, Finance and the Finance Committee.
- `scripts/refresh.sh` downloads and re-reads the reports, then rebuilds the data.
- `scripts/parse_reports.py` turns report text into `data/ledger_raw.csv`. It stops if any fund block fails to reconcile.
- `scripts/build_data.py` assigns categories, builds the gift register and matches each gift to its commission resolution. The build stops if a FY2023 or FY2024 match disagrees with the 2025 audit.
- `scripts/fetch_resolutions.py` pulls resolutions and committee discussion from the county's resolution archive into `data/resolutions.csv`. The daily job refreshes the last 12 months.
- `data/resolution_matches.csv` holds the few matches made by hand, each with its evidence.
- `scripts/new_lines.py` lists spending lines that are new since the last publish.

## County debt page

`site/debt.html` shows every bond the county is still repaying, from the Finance Division's yearly debt service schedule.

- `scripts/refresh_debt.sh` runs at the end of the daily refresh. It downloads this year's and next year's schedule into `raw/debt/` and rebuilds `site/data/debt/`. A failure there never blocks the spending data.
- `scripts/build_debt.py` uses the newest schedule that passes its checks. Each maturity must match the principal printed beside it, each bond its printed subtotal, the bonds the printed totals, and coupon interest the county's interest for every year. A scanned or reformatted schedule fails and leaves the published data as it was. The FY2026 schedule is a scan, kept in `raw/debt/pdf/` for the record.
- `data/debt_sales.csv` says what each bond sale paid for, with its resolution and sources. A new sale shows "Not yet described" until it gets a row.
- `data/debt_history.csv` holds balances and payments from before the first readable schedule, from the annual financial reports.
- `data/debt_projects_2024.csv` holds the 2024 school bond list, proposed and as the school board planned it, from the county auditor's January 2025 report.

## Preview locally

```bash
cd site && python3 -m http.server 8765
```

Then open http://localhost:8765. Opening `index.html` straight from disk won't load the CSV files.
