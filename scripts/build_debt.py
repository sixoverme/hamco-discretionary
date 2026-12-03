"""
Build the county debt page data from the county's yearly debt service schedules.

Reads   raw/debt/txt/FY*.txt           the county's "Debt Service Schedules" PDFs, as text
        data/debt_sales.csv            what each bond sale paid for, with sources (kept by hand)
        data/debt_history.csv          older balances and payments from the annual reports (kept by hand)
        data/debt_projects_2024.csv    the 2024 school bond list, proposed and as the school board planned it
Writes  site/data/debt/                summary.json, sales.csv, slices.csv, maturities.csv, years.csv,
                                       sale_years.csv, projects_2024.csv

Uses the newest schedule that passes every check. Each maturity line must match the principal the
county printed beside it, each bond must add up to its printed subtotal, the bonds must add up to the
printed totals, and the interest computed from every maturity's coupons must match the county's
interest for every future year.

Usage: python3 -I scripts/build_debt.py
"""

import csv
import json
import re
import shutil
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TXT = ROOT / "raw" / "debt" / "txt"
OUT = ROOT / "site" / "data" / "debt"
SOURCE_URL = "https://www.hamiltontn.gov/PDF/Finance/Docs/Debt%20Service%20Schedules%20-%20FY%20{fy}.pdf"

SLICE_LABELS = {"general": "County projects", "school": "Schools", "wwta": "Sewer authority (WWTA)"}
MONTHS = {m: i + 1 for i, m in enumerate(
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}


class ScheduleError(Exception):
    pass


def num(s):
    s = s.replace("$", "").replace(",", "").strip()
    if s in ("", "-"):
        return 0
    if s.startswith("(") and s.endswith(")"):
        return -int(s[1:-1])
    return int(s)


def mdy(s):
    m, d, y = (int(x) for x in s.split("/"))
    return date(y, m, d)


def fiscal_year(d):
    return d.year + 1 if d.month >= 7 else d.year


def slice_kind(name):
    name = name.lower()
    if name.startswith("general"):
        return "general"
    if name.startswith("school"):
        return "school"
    if name.startswith(("water", "wwta")):
        return "wwta"
    raise ScheduleError(f"unknown bond type {name!r}")


def coupon_months(field):
    found = re.findall(r"[A-Za-z]{3,}", field)
    months = sorted({MONTHS[w[:3].lower()] for w in found if w[:3].lower() in MONTHS})
    if len(months) != 2 or (months[1] - months[0]) != 6:
        raise ScheduleError(f"can't read interest dates {field!r}")
    return months


def check(ok, message):
    if not ok:
        raise ScheduleError(message)


# ---------- Reading one schedule ----------

HEAD = re.compile(
    r"^(General Improvement|Schools?|Water & Wastewater)\s+(\d+/\d+/\d{4})\s*([AB])?\s+\$\s*([\d,]+)\s+(\S+)")
MATURITY = re.compile(
    r"(\d\.\d{3})\s+\$([\d,.]+);?\s*due\s+(\d+)/(\d+)/(\d{4})(?:-(\d{4}))?\s+([\d,]+)\s*$")
LONE_NUMBER = re.compile(r"^\s+([\d]{1,3}(?:,\d{3})+)\s*$")
CHANGE = re.compile(
    r"^\s*(General Improvement|School|WWTA),\s*Series\s*(\d{4})\s*([AB])?\s+\$?\s*([\d,]+)\s+"
    r"([\d.]+(?:\s+to\s+[\d.]+)?)\s+(\d+/\d+/\d{4})\s+(\d+/\d+/\d{4})\s+"
    r"\$?\s*([\d,]+|-)\s+\$?\s*([\d,]+|-)\s+\$?\s*([\d,]+|-)\s+\$?\s*([\d,]+|-)\s+\$?\s*([\d,]+|-)\s*$")
FUTURE = re.compile(r"^\s*06/30/(\d{4})\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s+([\d,]+)\s*$")


def parse_schedule(text, fy):
    lines = text.splitlines()
    check(len(text) > 2000, "no text layer (scanned copy?)")
    m = re.search(r"AS OF JUNE 30, (\d{4})", text)
    check(m, "no 'as of' date")
    as_of = date(int(m.group(1)), 6, 30)
    check(fiscal_year(as_of) + 1 == fy, f"as-of {as_of} doesn't fit FY{fy}")

    # Summary page: totals owed, reimbursements, and this year's payments.
    def row(label_re):
        hit = re.search(label_re + r"\s+\$?\s*(\(?[\d,]+\)?)\s+\$?\s*(\(?[\d,]+\)?)\s+\$?\s*(\(?[\d,]+\)?)(?:\s+(\d{4}))?", text)
        check(hit, f"summary line missing: {label_re}")
        vals = [abs(num(hit.group(i))) for i in (1, 2, 3)]
        return {"principal": vals[0], "interest": vals[1], "total": vals[2],
                "final_fy": int(hit.group(4)) if hit.group(4) else None}

    owed = row(r"General Obligation bonds outstanding")
    reimb_lines = re.findall(r"Reimbursements by (WWTA|Hamilton County Schools)\s+\(([\d,]+)\)\s+\(([\d,]+)\)\s+\(([\d,]+)\)(?:\s+(\d{4}))?", text)
    check(len(reimb_lines) == 4, f"expected 4 reimbursement lines, found {len(reimb_lines)}")
    reimb_owed = {("wwta" if r[0] == "WWTA" else "hcs"): {"principal": num(r[1]), "interest": num(r[2]), "total": num(r[3]), "final_fy": int(r[4])}
                  for r in reimb_lines[:2]}
    reimb_due = {("wwta" if r[0] == "WWTA" else "hcs"): {"principal": num(r[1]), "interest": num(r[2]), "total": num(r[3])}
                 for r in reimb_lines[2:]}
    due = row(rf"General Obligation bonds due in FY {fy}")
    check(owed["principal"] + owed["interest"] == owed["total"], "summary owed doesn't add up")

    # Bonds outstanding: one block per slice of each sale.
    slices, cur, totals = [], None, {}
    in_bonds = False
    for ln in lines:
        if "SCHEDULE OF BONDS OUTSTANDING" in ln:
            in_bonds = True
        if not in_bonds:
            continue
        total = re.search(r"TOTAL BONDED DEBT\s+\$?\s*([\d,]+)\s*$", ln)
        if total:
            totals["all"] = num(total.group(1))
            in_bonds = False
            continue
        h = HEAD.search(ln)
        if h:
            cur = {
                "kind": slice_kind(h.group(1)),
                "sale_date": mdy(h.group(2)),
                "series": h.group(2)[-4:] + (h.group(3) or ""),
                "original": num(h.group(4)),
                "months": coupon_months(h.group(5)),
                "maturities": [],
                "printed": None,
            }
            slices.append(cur)
        mm = MATURITY.search(ln)
        if mm:
            check(cur is not None, f"maturity before any bond: {ln.strip()}")
            rate, amount, mo, dy, y1, y2, line_total = mm.groups()
            amount = int(amount.replace(",", "").replace(".", ""))
            years = range(int(y1), int(y2 or y1) + 1)
            check(amount * len(years) == num(line_total),
                  f"{cur['series']} {cur['kind']}: line says {line_total} but {amount} x {len(years)}")
            for y in years:
                due_date = date(y, int(mo), int(dy))
                check(due_date.month in cur["months"], f"{cur['series']}: maturity month off the coupon dates")
                cur["maturities"].append({"rate": float(rate) / 100, "principal": amount, "due": due_date})
            continue
        lone = LONE_NUMBER.match(ln)
        if lone and cur and cur["printed"] is None and cur["maturities"]:
            cur["printed"] = num(lone.group(1))

    by_type = text.split("TOTAL BONDED DEBT BY TYPE", 1)
    check(len(by_type) == 2, "no totals by type")
    for label, key in [(r"General Improvement \(excl\. WWTA\)", "general"), (r"\n\s+School\s", "school"),
                       (r"Water and Wastewater Treatment Authority \(WWTA\)", "wwta")]:
        hit = re.search(label + r"\s+\$?\s*([\d,]+)", by_type[1])
        check(hit, f"type total missing: {key}")
        totals[key] = num(hit.group(1))

    check(slices, "no bonds found")
    for s in slices:
        got = sum(x["principal"] for x in s["maturities"])
        check(s["printed"] == got, f"{s['series']} {s['kind']}: maturities add to {got:,}, county printed {s['printed']}")
        s["outstanding"] = got
    for key in ("general", "school", "wwta"):
        got = sum(s["outstanding"] for s in slices if s["kind"] == key)
        check(got == totals[key], f"{key} bonds add to {got:,}, county printed {totals[key]:,}")
    check(sum(s["outstanding"] for s in slices) == totals["all"] == owed["principal"], "grand total mismatch")

    # Changes during the year just ended, per slice.
    changes = {}
    for ln in lines:
        c = CHANGE.match(ln)
        if c:
            key = (mdy(c.group(6)), slice_kind(c.group(1)), c.group(2) + (c.group(3) or ""))
            changes[key] = {"original": num(c.group(4)), "final": mdy(c.group(7)), "start": num(c.group(8)),
                            "issued": num(c.group(9)), "paid": num(c.group(10)), "refunded": num(c.group(11)),
                            "end": num(c.group(12))}
    check(len(changes) == len(slices), f"changes table has {len(changes)} bonds, schedule has {len(slices)}")
    for s in slices:
        ch = changes.get((s["sale_date"], s["kind"], s["series"]))
        check(ch, f"{s['series']} {s['kind']} missing from the changes table")
        check(ch["original"] == s["original"], f"{s['series']} {s['kind']}: original amounts differ")
        check(ch["end"] == s["outstanding"], f"{s['series']} {s['kind']}: outstanding differs from changes table")
        check(ch["start"] - ch["paid"] - ch["refunded"] + ch["issued"] == ch["end"], f"{s['series']} {s['kind']}: changes don't add up")
        s["paid_last_fy"] = ch["paid"]
        s["owed_year_start"] = ch["start"]

    # Coupons: every maturity pays half its rate on each coupon date until it's due.
    for s in slices:
        for x in s["maturities"]:
            coupons, d = [], x["due"]
            while d > as_of:
                coupons.append(d)
                d = date(d.year - (1 if d.month <= 6 else 0), (d.month - 7) % 12 + 1, d.day)
            x["coupons"] = coupons
            x["interest"] = x["principal"] * x["rate"] / 2 * len(coupons)
        s["interest"] = sum(x["interest"] for x in s["maturities"])

    future = {}
    for ln in lines:
        f = FUTURE.match(ln)
        if f:
            future[int(f.group(1))] = {"owed_start": num(f.group(2)), "principal": num(f.group(3)),
                                       "interest": num(f.group(4)), "total": num(f.group(5))}
    check(future and min(future) == fy, f"future-years table should start at FY{fy}")
    check(sum(v["principal"] for v in future.values()) == owed["principal"], "future principal doesn't add to the total owed")
    check(sum(v["interest"] for v in future.values()) == owed["interest"], "future interest doesn't add to the interest owed")
    check(future[fy]["principal"] == due["principal"] and future[fy]["interest"] == due["interest"], "this year's payment mismatch")

    computed_p, computed_i = {}, {}
    for s in slices:
        for x in s["maturities"]:
            computed_p[fiscal_year(x["due"])] = computed_p.get(fiscal_year(x["due"]), 0) + x["principal"]
            for c in x["coupons"]:
                computed_i[fiscal_year(c)] = computed_i.get(fiscal_year(c), 0) + x["principal"] * x["rate"] / 2
    for y, v in future.items():
        check(computed_p.get(y, 0) == v["principal"], f"FY{y}: maturities add to {computed_p.get(y, 0):,}, county shows {v['principal']:,}")
        check(abs(computed_i.get(y, 0) - v["interest"]) <= 2, f"FY{y}: coupons add to {computed_i.get(y, 0):,.0f}, county shows {v['interest']:,}")
        check(v["owed_start"] - v["principal"] == future.get(y + 1, {"owed_start": 0})["owed_start"], f"FY{y}: balances don't roll forward")

    # Reimbursements by year, from the WWTA and school pages.
    reimb_years = {"wwta": {}, "hcs": {}}
    section = None
    for ln in lines:
        if "REIMBURSEMENT OF DEBT SERVICE BY WWTA" in ln:
            section = "wwta"
        elif "REIMBURSEMENT OF DEBT SERVICE BY HAMILTON COUNTY SCHOOLS" in ln:
            section = "hcs"
        if not section:
            continue
        r = re.match(r"^\s*(20\d\d)\s+(?:\$?\s*(?:[\d,]+|-)\s+){0,2}\$?\s*([\d,]+)\s*$", ln)
        if r:
            reimb_years[section][int(r.group(1))] = num(r.group(2))
    for k in ("wwta", "hcs"):
        check(reimb_years[k], f"no {k} reimbursement table")
        check(sum(reimb_years[k].values()) == reimb_owed[k]["total"], f"{k} reimbursements don't add to the summary")
        check(reimb_years[k].get(fy, 0) == reimb_due[k]["total"], f"{k} reimbursement for FY{fy} mismatch")

    return {"fy": fy, "as_of": as_of, "owed": owed, "due": due, "reimb_owed": reimb_owed, "reimb_due": reimb_due,
            "slices": slices, "future": future, "reimb_years": reimb_years}


# ---------- Writing ----------

def read_csv(path):
    with path.open(newline="") as f:
        return list(csv.DictReader(f))


def write_csv(path, rows, columns):
    with path.open("w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=columns, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def main():
    schedules, errors = [], []
    for path in sorted(TXT.glob("FY*.txt"), reverse=True):
        fy = int(path.stem[2:])
        try:
            schedules.append(parse_schedule(path.read_text(), fy))
            print(f"FY{fy} schedule: all checks pass")
        except ScheduleError as e:
            errors.append(f"FY{fy}: {e}")
            print(f"FY{fy} schedule skipped: {e}", file=sys.stderr)
    if not schedules:
        sys.exit("No debt schedule passed its checks. " + "; ".join(errors))
    latest = schedules[0]
    fy, as_of = latest["fy"], latest["as_of"]

    # Sales: slices grouped by sale date and series, joined to what each paid for.
    notes = {(r["sale_date"], r["series"]): r for r in read_csv(ROOT / "data" / "debt_sales.csv")}
    sales = {}
    for s in latest["slices"]:
        key = (s["sale_date"].isoformat(), s["series"])
        sale = sales.setdefault(key, {"sale": s["series"], "sale_date": key[0], "original": 0, "owed": 0,
                                      "interest_to_come": 0, "paid_last_fy": 0, "final_due": s["sale_date"]})
        sale["original"] += s["original"]
        sale["owed"] += s["outstanding"]
        sale["interest_to_come"] += s["interest"]
        sale["paid_last_fy"] += s["paid_last_fy"]
        sale["final_due"] = max(sale["final_due"], max(x["due"] for x in s["maturities"]))
    for key, sale in sales.items():
        note = notes.get(key)
        if not note:
            print(f"warning: no description for the {key[1]} sale of {key[0]}; add it to data/debt_sales.csv", file=sys.stderr)
            note = {}
        sale.update({k: note.get(k, "") for k in ("purpose", "premium", "resolution_no", "resolution_url", "sources")})
        sale["interest_to_come"] = round(sale["interest_to_come"])
        sale["final_due"] = sale["final_due"].isoformat()

    # Each sale's remaining payments by fiscal year: principal when due, interest on each coupon date.
    sale_years = {}
    for s in latest["slices"]:
        for x in s["maturities"]:
            row = sale_years.setdefault((s["series"], fiscal_year(x["due"])), [0, 0.0])
            row[0] += x["principal"]
            for c in x["coupons"]:
                sale_years.setdefault((s["series"], fiscal_year(c)), [0, 0.0])[1] += x["principal"] * x["rate"] / 2
    sale_years_out = [{"sale": k[0], "fiscal_year": k[1], "principal": v[0], "interest": round(v[1], 2)}
                      for k, v in sorted(sale_years.items())]

    slices_out, maturities_out = [], []
    for s in latest["slices"]:
        rates = sorted({x["rate"] for x in s["maturities"]})
        slices_out.append({
            "sale": s["series"], "sale_date": s["sale_date"].isoformat(), "slice": s["kind"], "label": SLICE_LABELS[s["kind"]],
            "original": s["original"], "owed": s["outstanding"], "interest_to_come": round(s["interest"]),
            "rate_low": f"{rates[0] * 100:.2f}", "rate_high": f"{rates[-1] * 100:.2f}",
            "final_due": max(x["due"] for x in s["maturities"]).isoformat(),
        })
        for x in s["maturities"]:
            maturities_out.append({
                "sale": s["series"], "slice": s["kind"], "due_date": x["due"].isoformat(), "fiscal_year": fiscal_year(x["due"]),
                "rate": f"{x['rate'] * 100:.2f}", "principal": x["principal"], "interest_to_come": round(x["interest"], 2),
            })

    # Years: hand-kept history, then each older schedule's own year, then the latest schedule.
    years = {}
    for r in read_csv(ROOT / "data" / "debt_history.csv"):
        y = int(r["fiscal_year"])
        years[y] = {"fiscal_year": y, "owed_june30": r["owed_june30"], "principal": r["paid_principal"],
                    "interest": r["paid_interest"], "status": "past", "source_label": r["source_label"], "source_url": r["source_url"]}
    for sch in reversed(schedules):
        row = years.setdefault(sch["fy"] - 1, {"fiscal_year": sch["fy"] - 1, "principal": "", "interest": "", "status": "past"})
        row["owed_june30"] = sch["owed"]["principal"]
        if sch is not latest:
            first = sch["future"][sch["fy"]]
            years[sch["fy"]] = {"fiscal_year": sch["fy"], "principal": first["principal"], "interest": first["interest"], "status": "past",
                                "owed_june30": first["owed_start"] - first["principal"],
                                "source_label": f"County debt service schedules, FY{sch['fy']}", "source_url": SOURCE_URL.format(fy=sch["fy"])}
    for y, v in latest["future"].items():
        years[y] = {"fiscal_year": y, "owed_june30": v["owed_start"] - v["principal"], "principal": v["principal"], "interest": v["interest"],
                    "wwta": latest["reimb_years"]["wwta"].get(y, 0), "hcs": latest["reimb_years"]["hcs"].get(y, 0),
                    "status": "scheduled", "source_label": f"County debt service schedules, FY{fy}", "source_url": SOURCE_URL.format(fy=fy)}
    years_out = [years[y] for y in sorted(years)]
    for r in years_out:
        r["total"] = (int(r["principal"]) + int(r["interest"])) if r.get("principal") not in ("", None) else ""
        r["year_end"] = f"{r['fiscal_year']}-06-30"

    reimb_due = latest["reimb_due"]
    summary = {
        "schedule_fy": fy,
        "as_of": as_of.isoformat(),
        "source_url": SOURCE_URL.format(fy=fy),
        "owed": latest["owed"],
        "due": {**{k: latest["due"][k] for k in ("principal", "interest", "total")},
                "repaid_by_wwta": reimb_due["wwta"]["total"], "repaid_by_schools": reimb_due["hcs"]["total"],
                "net": latest["due"]["total"] - reimb_due["wwta"]["total"] - reimb_due["hcs"]["total"]},
        "reimbursed": latest["reimb_owed"],
        "paid_last_fy": sum(s["paid_last_fy"] for s in latest["slices"]),
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(dir=OUT.parent, prefix=".debt-"))
    try:
        write_all(tmp, summary, sales, slices_out, maturities_out, sale_years_out, years_out)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    if OUT.exists():
        shutil.rmtree(OUT)
    tmp.rename(OUT)
    print(f"Wrote {OUT.relative_to(ROOT)} from the FY{fy} schedule (as of {as_of}): "
          f"{len(sales)} sales, {len(slices_out)} slices, {len(maturities_out)} maturities, {len(years_out)} years")


def write_all(tmp, summary, sales, slices_out, maturities_out, sale_years_out, years_out):
    (tmp / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    newest_first = sorted(sorted(sales.values(), key=lambda r: r["sale"]), key=lambda r: r["sale_date"], reverse=True)
    write_csv(tmp / "sales.csv", newest_first,
              ["sale", "sale_date", "original", "owed", "interest_to_come", "paid_last_fy", "final_due",
               "purpose", "premium", "resolution_no", "resolution_url", "sources"])
    write_csv(tmp / "slices.csv", slices_out, ["sale", "sale_date", "slice", "label", "original", "owed", "interest_to_come",
                                                "rate_low", "rate_high", "final_due"])
    write_csv(tmp / "maturities.csv", maturities_out, ["sale", "slice", "due_date", "fiscal_year", "rate", "principal", "interest_to_come"])
    write_csv(tmp / "years.csv", years_out, ["fiscal_year", "year_end", "owed_june30", "principal", "interest", "total", "wwta", "hcs",
                                              "status", "source_label", "source_url"])
    write_csv(tmp / "sale_years.csv", sale_years_out, ["sale", "fiscal_year", "principal", "interest"])
    shutil.copy(ROOT / "data" / "debt_projects_2024.csv", tmp / "projects_2024.csv")


if __name__ == "__main__":
    main()
