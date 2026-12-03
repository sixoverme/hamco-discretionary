#!/usr/bin/env bash
# Download the county's debt service schedule for this fiscal year and the next, then rebuild
# site/data/debt. The builder keeps the newest schedule that passes its checks, so a scanned
# or reformatted PDF leaves the published debt data as it was.

set -euo pipefail
cd "$(dirname "$0")/.."

this_fy=$(( $(date +%Y) + ($(date +%-m) >= 7 ? 1 : 0) ))
mkdir -p raw/debt/pdf raw/debt/txt

for fy in "$this_fy" $(( this_fy + 1 )); do
  pdf="raw/debt/pdf/FY${fy}.pdf"
  tmp="${pdf}.new"
  url="https://www.hamiltontn.gov/PDF/Finance/Docs/Debt%20Service%20Schedules%20-%20FY%20${fy}.pdf"

  if ! curl -sfL --retry 3 -o "$tmp" "$url"; then
    rm -f "$tmp"
    continue
  fi

  # A file the county hasn't posted comes back as a web page, not a 404.
  if [ "$(head -c 4 "$tmp")" != "%PDF" ]; then
    rm -f "$tmp"
    continue
  fi

  if [ -f "$pdf" ] && cmp -s "$tmp" "$pdf"; then
    rm -f "$tmp"
    continue
  fi

  mv "$tmp" "$pdf"
  pdftotext -layout "$pdf" "raw/debt/txt/FY${fy}.txt"
  echo "Read debt schedule FY${fy}"
done

python3 -I scripts/build_debt.py
