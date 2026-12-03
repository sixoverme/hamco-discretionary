/*
  County debt page.

  Reads site/data/debt/, which scripts/build_debt.py builds from the county's yearly debt
  service schedule. To update the page, rebuild those files. No code changes are needed.
*/

(function () {
  "use strict";

  const DATA = "data/debt/";

  const SERIES = {
    principal: { label: "Principal", swatch: "s-principal", color: "--series-1" },
    interest: { label: "Interest", swatch: "s-interest", color: "--series-2" },
    owed: { label: "Still owed", swatch: "s-owed", color: "--series-1" },
  };

  const AUDIT_URL = "https://www.hamiltontn.gov/PDF/Auditing/Times%20Free%20Press%20(Shifting%20Priorities)%20Article%20-%20Audit%201.21.2025.pdf";

  const state = { view: "payments", table: false, open: new Set() };
  let DB = null;

  // ---------- Loading ----------

  async function load() {
    const text = async (p) => (await fetch(p, { cache: "no-cache" })).text();
    const csv = async (name) => parseCSV(await text(DATA + name));
    const [cfg, summary, years, sales, slices, saleYears, projects] = await Promise.all([
      fetch("config.json", { cache: "no-cache" }).then((r) => r.json()),
      fetch(DATA + "summary.json", { cache: "no-cache" }).then((r) => r.json()),
      csv("years.csv"), csv("sales.csv"), csv("slices.csv"), csv("sale_years.csv"), csv("projects_2024.csv"),
    ]);
    const n = (v) => (v === "" || v == null ? null : +v);
    years.forEach((r) => ["fiscal_year", "owed_june30", "principal", "interest", "total", "wwta", "hcs"].forEach((k) => { r[k] = n(r[k]); }));
    sales.forEach((r) => ["original", "owed", "interest_to_come", "paid_last_fy", "premium"].forEach((k) => { r[k] = n(r[k]); }));
    slices.forEach((r) => ["original", "owed", "interest_to_come"].forEach((k) => { r[k] = n(r[k]); }));
    saleYears.forEach((r) => ["fiscal_year", "principal", "interest"].forEach((k) => { r[k] = n(r[k]); }));
    DB = { cfg, summary, years, sales, slices, saleYears, projects };
  }

  function parseCSV(text) {
    text = text.replace(/^﻿/, "");
    const rows = [];
    let row = [], field = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { row.push(field); field = ""; }
      else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
      else if (c !== "\r") field += c;
    }
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    const [head, ...body] = rows;
    const keys = head.map((h) => h.trim().toLowerCase());
    return body
      .filter((r) => r.some((v) => v.trim() !== ""))
      .map((r) => Object.fromEntries(keys.map((k, j) => [k, (r[j] ?? "").trim()])));
  }

  // ---------- Formatting ----------

  const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  const isoDate = (s) => new Date(s + "T12:00:00");
  const longDate = (s) => isoDate(s).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const shortDate = (s) => isoDate(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const monthYear = (s) => isoDate(s).toLocaleDateString("en-US", { month: "short", year: "numeric" });
  const fyOf = (s) => { const d = isoDate(s); return d.getMonth() >= 6 ? d.getFullYear() + 1 : d.getFullYear(); };

  function millions(v) {
    if (Math.abs(v) >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (Math.abs(v) >= 1e3) return "$" + Math.round(v / 1e3) + "K";
    return "$" + Math.round(v);
  }

  function axisLabel(v) {
    if (v === 0) return "$0";
    return v >= 1e6 ? "$" + Math.round(v / 1e6) + "M" : millions(v);
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "style") node.style.cssText = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function svg(tag, attrs, ...children) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    children.flat(Infinity).forEach((c) => c != null && node.append(c instanceof Node ? c : document.createTextNode(String(c))));
    return node;
  }

  const link = (href, text) => el("a", { href, target: "_blank", rel: "noopener" }, text);
  const css = (name) => getComputedStyle(document.querySelector(".viz-root")).getPropertyValue(name).trim();

  // ---------- Header and tiles ----------

  function renderHeader() {
    const { cfg, summary } = DB;
    document.title = `What Hamilton County Owes, ${cfg.jurisdiction}`;
    document.getElementById("jurisdiction").textContent = cfg.jurisdiction;
    const notice = document.getElementById("notice");
    notice.textContent = "Built from the county's own debt schedules and financial reports. Not an official county website.";
    notice.hidden = false;
    document.getElementById("lede").textContent =
      `Every bond the county is still paying off, what it paid for, and what is left to pay. ` +
      `Figures are from the county's debt schedule as of ${longDate(summary.as_of)}.`;

    const { owed, due } = summary;
    const tile = (label, value, sub) => el("div", { class: "tile" },
      el("div", { class: "label" }, label), el("div", { class: "value" }, value), el("div", { class: "sub" }, sub));
    document.getElementById("tiles").replaceChildren(
      tile("Still owed", millions(owed.principal), `Borrowed money left to repay, as of ${shortDate(summary.as_of)}`),
      tile("Interest still to come", millions(owed.interest), `${millions(owed.total)} in all, with the last payment in FY${owed.final_fy}`),
      tile(`Due this year, FY${summary.schedule_fy}`, millions(due.total), `${millions(due.principal)} principal and ${millions(due.interest)} interest`));

    document.getElementById("res-824-9").href = "http://resolutions.hamiltontn.gov/resolutions/2024/824-9.pdf";
    document.getElementById("about-schedule").textContent =
      `Balances, payments and maturities come from the county Finance Division's debt service schedule for FY${summary.schedule_fy}, ` +
      `as of ${longDate(summary.as_of)}. Every bond's maturities add up to the totals the county printed, and the interest ` +
      `computed from each maturity matches the county's figure for every year.`;
  }

  // ---------- By year ----------

  function yearRows() {
    return state.view === "payments"
      ? DB.years.filter((r) => r.total != null)
      : DB.years.filter((r) => r.owed_june30 > 0);
  }

  function paymentsHint() {
    const rows = DB.years.filter((r) => r.total != null);
    let jump = null;
    for (let i = 1; i < rows.length; i++) {
      const d = rows[i].total - rows[i - 1].total;
      if (d > 0 && (!jump || d > jump.d)) jump = { d, fy: rows[i].fiscal_year };
    }
    const parts = ["Principal and interest due each fiscal year, July to June."];
    if (jump) {
      const sale = DB.sales
        .filter((s) => fyOf(s.sale_date) === jump.fy - 1)
        .sort((a, b) => b.original - a.original)[0];
      parts.push(sale
        ? `The biggest jump came in FY${jump.fy}, the first full year of payments on the bonds sold in ${isoDate(sale.sale_date).toLocaleDateString("en-US", { month: "long", year: "numeric" })}.`
        : `The biggest jump came in FY${jump.fy}.`);
    }
    const back = DB.summary.due.repaid_by_wwta + DB.summary.due.repaid_by_schools;
    if (back > 0) parts.push(`The sewer authority and the school system pay the county back for their parts, ${millions(back)} this year.`);
    return parts.join(" ");
  }

  // Picks a round tick step that covers the data in at most five steps.
  function niceScale(v) {
    const raw = v / 5;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= raw);
    const n = Math.ceil(v / step);
    return { max: step * n, ticks: Array.from({ length: n + 1 }, (_, i) => i * step) };
  }

  function renderYears() {
    const payments = state.view === "payments";
    const data = yearRows();
    const current = DB.summary.schedule_fy;
    const wrap = document.getElementById("years-chart");
    const table = document.getElementById("years-table");

    document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
    document.getElementById("years-hint").textContent = payments
      ? paymentsHint()
      : "Borrowed money still owed at the end of each fiscal year, June 30. It rises when the county sells bonds and falls as they are paid down.";
    const toggle = document.getElementById("years-toggle");
    toggle.textContent = state.table ? "Show as chart" : "Show as table";
    toggle.setAttribute("aria-pressed", String(state.table));
    wrap.hidden = state.table;
    table.hidden = !state.table;

    const status = (r) => (r.status === "past" ? "Paid" : r.fiscal_year === current ? "Due this year" : "Scheduled");
    table.replaceChildren(
      el("thead", {}, el("tr", {},
        el("th", {}, "Fiscal year"), el("th", { class: "num" }, "Principal"), el("th", { class: "num" }, "Interest"),
        el("th", { class: "num" }, "Total"), el("th", { class: "num" }, "Repaid by sewer authority"),
        el("th", { class: "num" }, "Repaid by schools"), el("th", { class: "num" }, "Still owed June 30"), el("th", {}, ""))),
      el("tbody", {}, DB.years.map((r) => el("tr", {},
        el("td", {}, `FY${r.fiscal_year}`),
        ["principal", "interest", "total", "wwta", "hcs", "owed_june30"].map((k) =>
          el("td", { class: "num" }, r[k] == null ? "" : dollars.format(r[k]))),
        el("td", { class: "muted small" }, status(r))))));

    // Drawn at the container's real width so text stays at its set size.
    const W = Math.max(300, wrap.clientWidth || 1040), H = 310, padL = 56, padR = 8, padT = 44, padB = 30;
    const keys = payments ? ["principal", "interest"] : ["owed_june30"];
    const value = (d) => keys.reduce((a, k) => a + (d[k] || 0), 0);
    const { max, ticks } = niceScale(Math.max(...data.map(value)));
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const band = plotW / data.length;
    const colW = Math.max(3, Math.min(22, band - 2));
    const y = (v) => padT + plotH - (v / max) * plotH;
    const g = svg("svg", {
      viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img",
      "aria-label": payments ? "Bond payments by fiscal year, principal and interest. A table version is available."
        : "Bond debt still owed at the end of each fiscal year. A table version is available.",
    });

    ticks.forEach((t) => {
      g.append(svg("line", { class: t === 0 ? "baseline" : "gridline", x1: padL, x2: W - padR, y1: y(t), y2: y(t) }));
      g.append(svg("text", { class: "tick", x: padL - 8, y: y(t) + 4, "text-anchor": "end" }, axisLabel(t)));
    });

    // Paid years sit left of a dashed line, scheduled years right of it.
    const firstScheduled = data.findIndex((d) => d.status !== "past");
    if (firstScheduled > 0) {
      const x = padL + band * firstScheduled;
      g.append(svg("line", { class: "divider", x1: x, x2: x, y1: 4, y2: padT + plotH }));
      g.append(svg("text", { class: "era", x: x - 6, y: 14, "text-anchor": "end" }, "Paid"));
      g.append(svg("text", { class: "era", x: x + 6, y: 14 }, "Scheduled"));
    }

    // Labels only the highest bar and, with room, this year's.
    const peak = data.reduce((a, d) => (value(d) > value(a) ? d : a), data[0]);
    const labelled = new Set([peak.fiscal_year]);
    const cur = data.find((d) => d.fiscal_year === current);
    if (cur && band >= 34) labelled.add(current);
    const sparse = band < 34;
    const clearance = Math.ceil(40 / band);

    data.forEach((d, i) => {
      const cx = padL + band * i + band / 2;
      const x = cx - colW / 2;
      const group = svg("g", { class: "col" });
      let base = 0;
      const segs = keys.filter((k) => d[k] > 0);
      segs.forEach((k, j) => {
        const top = y(base + d[k]);
        const bottom = y(base);
        const h = Math.max(0, bottom - top - (j > 0 ? 2 : 0));
        const isTop = j === segs.length - 1;
        const r = isTop ? Math.min(3, h, colW / 2) : 0;
        const path = isTop
          ? `M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + colW - r} Q${x + colW},${top} ${x + colW},${top + r} V${top + h} Z`
          : `M${x},${top} H${x + colW} V${top + h} H${x} Z`;
        const series = payments ? SERIES[k] : SERIES.owed;
        group.append(svg("path", { d: path, fill: css(series.color) }));
        base += d[k];
      });

      const title = payments
        ? `FY${d.fiscal_year}, ${d.status === "past" ? "paid" : "scheduled"}: ${dollars.format(d.total)}`
        : `June 30, ${d.fiscal_year}${d.status === "past" ? "" : ", scheduled"}`;
      const rows = payments
        ? [{ name: "Principal", value: d.principal, cls: "s-principal" }, { name: "Interest", value: d.interest, cls: "s-interest" }]
        : [{ name: "Still owed", value: d.owed_june30, cls: "s-owed" }];
      if (payments && d.wwta) rows.push({ name: "Repaid by sewer authority", value: d.wwta });
      if (payments && d.hcs) rows.push({ name: "Repaid by schools", value: d.hcs });
      const show = (e) => { group.classList.add("active"); showTip(e, title, rows); };
      const hide = () => { group.classList.remove("active"); hideTip(); };
      g.append(svg("rect", {
        class: "col-hit", x: padL + band * i, y: padT, width: band, height: plotH, tabindex: "0",
        "aria-label": `${title}. ` + rows.map((r) => `${r.name} ${dollars.format(r.value)}`).join(", "),
        onpointermove: show, onpointerleave: hide, onfocus: show, onblur: hide,
      }), group);

      const fy = d.fiscal_year;
      // Crowded axes label every fifth year plus this year, kept clear of each other.
      const showTick = !sparse || fy === current || (fy % 5 === 0 && Math.abs(fy - current) >= clearance);
      if (showTick) {
        const label = sparse || band >= 44 ? `FY${String(fy).slice(2)}` : `’${String(fy).slice(2)}`;
        g.append(svg("text", { class: `tick${fy === current ? " selected-year" : ""}`, x: cx, y: H - 8, "text-anchor": "middle" }, label));
      }
      if (labelled.has(fy)) {
        g.append(svg("text", { class: `total-label${fy === peak.fiscal_year ? " strong" : ""}`, x: cx, y: y(value(d)) - 6, "text-anchor": "middle" }, millions(value(d))));
      }
    });

    const legend = payments
      ? el("ul", { class: "legend", style: "margin-bottom:8px" },
        ["principal", "interest"].map((k) => el("li", {}, el("span", { class: `swatch ${SERIES[k].swatch}` }), SERIES[k].label)))
      : null;
    wrap.replaceChildren(...[legend, g].filter(Boolean));
  }

  // ---------- Each bond ----------

  function renderBonds() {
    const table = document.getElementById("bonds");
    const head = el("thead", {}, el("tr", {},
      el("th", {}, "Bond"), el("th", {}, "Sold"), el("th", {}, "What it paid for"),
      el("th", { class: "num" }, "Borrowed"), el("th", { class: "num" }, "Still owed"),
      el("th", { class: "num" }, "Interest to come"), el("th", { class: "num" }, "Last payment")));
    const body = el("tbody", {});
    DB.sales.forEach((s) => {
      const open = state.open.has(s.sale);
      const toggle = () => {
        if (state.open.has(s.sale)) state.open.delete(s.sale); else state.open.add(s.sale);
        syncURL();
        renderBonds();
        const btn = document.querySelector(`button[data-bond="${s.sale}"]`);
        if (btn) btn.focus({ preventScroll: true });
      };
      body.append(el("tr", { class: "row", "aria-expanded": String(open), onclick: (e) => { if (!e.target.closest("a, button")) toggle(); } },
        el("td", { class: "b-name" }, el("button", { type: "button", class: "expand", "data-bond": s.sale, "aria-expanded": String(open), onclick: toggle },
          el("span", { class: "chevron", "aria-hidden": "true" }, "›"), ` Series ${s.sale}`)),
        el("td", { class: "b-sold" }, monthYear(s.sale_date)),
        el("td", { class: "b-what" }, s.purpose || el("span", { class: "muted" }, "Not yet described")),
        el("td", { class: "num b-borrowed" }, millions(s.original)),
        el("td", { class: "num b-owed" }, millions(s.owed)),
        el("td", { class: "num b-interest" }, millions(s.interest_to_come)),
        el("td", { class: "num b-paid" }, monthYear(s.final_due))));
      if (open) body.append(bondRecord(s));
    });
    const totals = DB.sales.reduce((a, s) => ({ owed: a.owed + s.owed, interest: a.interest + s.interest_to_come }), { owed: 0, interest: 0 });
    const foot = el("tfoot", {}, el("tr", {},
      el("td", { colspan: "4" }, el("strong", {}, "All bonds")),
      el("td", { class: "num b-owed" }, el("strong", {}, millions(totals.owed))),
      el("td", { class: "num b-interest" }, el("strong", {}, millions(totals.interest))),
      el("td", { class: "b-empty" })));
    table.replaceChildren(head, body, foot);
  }

  function bondRecord(s) {
    const parts = DB.slices.filter((p) => p.sale === s.sale);
    const years = DB.saleYears.filter((r) => r.sale === s.sale);
    const rate = (p) => (p.rate_low === p.rate_high ? `${+p.rate_low}%` : `${+p.rate_low}% to ${+p.rate_high}%`);
    const sources = (s.sources || "").split(";").filter(Boolean).map((x) => x.split("|"));

    const partsTable = el("table", {},
      el("thead", {}, el("tr", {}, el("th", {}, "Part"), el("th", { class: "num" }, "Borrowed"), el("th", { class: "num" }, "Still owed"),
        el("th", { class: "num" }, "Interest to come"), el("th", { class: "num" }, "Rate"), el("th", { class: "num" }, "Last payment"))),
      el("tbody", {}, parts.map((p) => el("tr", {},
        el("td", {}, p.label), el("td", { class: "num" }, dollars.format(p.original)), el("td", { class: "num" }, dollars.format(p.owed)),
        el("td", { class: "num" }, dollars.format(p.interest_to_come)), el("td", { class: "num" }, rate(p)),
        el("td", { class: "num" }, shortDate(p.final_due))))));

    const scheduleTable = el("div", { class: "schedule-wrap" }, el("table", {},
      el("thead", {}, el("tr", {}, el("th", {}, "Fiscal year"), el("th", { class: "num" }, "Principal"), el("th", { class: "num" }, "Interest"), el("th", { class: "num" }, "Total"))),
      el("tbody", {}, years.map((r) => el("tr", {},
        el("td", {}, `FY${r.fiscal_year}`), el("td", { class: "num" }, dollars.format(r.principal)),
        el("td", { class: "num" }, dollars.format(r.interest)), el("td", { class: "num" }, dollars.format(r.principal + r.interest)))))));

    const facts = el("dl", {},
      el("dt", {}, "Sold"), el("dd", {}, longDate(s.sale_date)),
      el("dt", {}, "Commission vote"), el("dd", {}, s.resolution_url ? link(s.resolution_url, `Resolution ${s.resolution_no}`) : el("span", { class: "missing" }, "Not found")),
      s.premium ? [el("dt", {}, "Paid above face value"), el("dd", {}, `${dollars.format(s.premium)} by investors at the sale, on top of the ${dollars.format(s.original)} borrowed`)] : null,
      el("dt", {}, `Repaid in FY${DB.summary.schedule_fy - 1}`), el("dd", {}, dollars.format(s.paid_last_fy)),
      el("dt", {}, "Sources"), el("dd", {}, sources.length ? sources.map(([label, url], i) => [i ? ", " : "", link(url, label)]) : el("span", { class: "missing" }, "None yet")));

    return el("tr", { class: "record", id: `bond-${s.sale}` }, el("td", { colspan: "7" },
      el("div", { class: "record-grid" },
        el("div", {}, el("h3", {}, "The sale"), facts),
        el("div", {}, el("h3", {}, "Payments left"), scheduleTable),
        el("div", { class: "record-wide" }, el("h3", {}, "Parts"), el("div", { class: "table-scroll" }, partsTable)))));
  }

  // ---------- 2024 projects ----------

  function renderProjects() {
    document.getElementById("projects").replaceChildren(
      el("thead", {}, el("tr", {}, el("th", {}, "Project"), el("th", { class: "num" }, "Proposed, Aug 2024"),
        el("th", { class: "num" }, "School board plan, Nov 2024"), el("th", {}, ""))),
      el("tbody", {}, DB.projects.map((p) => el("tr", { class: p.kind === "county" ? "p-county" : "" },
        el("td", { class: "p-name" }, p.project),
        el("td", { class: "num p-was" }, p.proposed),
        el("td", { class: "num p-now" }, p.school_board_plan),
        el("td", { class: "p-note" }, p.note)))),
      el("tfoot", {}, el("tr", {}, el("td", { colspan: "4", class: "small muted" },
        "Both lists come from the county auditor's January 2025 report, Exhibits IV and V. ",
        link(AUDIT_URL, "Read the report")))));
  }

  // ---------- Sources and downloads ----------

  function renderFooter() {
    const { cfg, summary } = DB;
    const seen = new Map();
    const add = (label, url) => { if (url && !seen.has(url)) seen.set(url, label); };
    add(`County debt service schedules, FY${summary.schedule_fy}`, summary.source_url);
    DB.years.forEach((r) => add(r.source_label.replace(/,? (Schedule IX|p\. \S+).*$/, ""), r.source_url));
    DB.sales.forEach((s) => (s.sources || "").split(";").filter(Boolean).forEach((x) => { const [l, u] = x.split("|"); add(l.replace(/, p\. .*$/, ""), u); }));
    add("County auditor's report on the 2024 school bond projects, January 2025", AUDIT_URL);
    add("County Commission resolution archive", "http://resolutions.hamiltontn.gov/ResolutionSearch/ResolutionSearch.aspx");
    add("EMMA, the municipal bond disclosure site", "https://emma.msrb.org/");
    document.getElementById("sources").replaceChildren(...[...seen].map(([url, label]) => el("li", {}, link(url, label))));

    const files = [
      ["years.csv", "Payments and balances by year"], ["sales.csv", "One row per bond sale"],
      ["slices.csv", "Each sale's parts"], ["maturities.csv", "Every maturity, with its rate and interest to come"],
      ["sale_years.csv", "Each sale's payments by year"], ["projects_2024.csv", "The 2024 school bond list"],
    ];
    document.getElementById("downloads").replaceChildren(...files.map(([f, label]) =>
      el("li", {}, el("a", { href: DATA + f, download: "" }, `${label} (CSV)`))));

    const credit = document.getElementById("credit");
    const a = (o) => link(o.url, o.link_text || o.url);
    const parts = [];
    if (cfg.credit && cfg.credit.text) parts.push([cfg.credit.text, cfg.credit.url ? [" · ", a(cfg.credit)] : []]);
    if (cfg.more && cfg.more.url) parts.push([cfg.more.text ? `${cfg.more.text} ` : "", a(cfg.more)]);
    if (parts.length) {
      credit.replaceChildren(...parts.flatMap((part, i) => [i ? " · " : "", ...part.flat()]));
      credit.hidden = false;
    }
  }

  // ---------- Tooltip ----------

  const tip = () => document.getElementById("tooltip");

  function showTip(e, title, rows) {
    const t = tip();
    t.replaceChildren(
      el("div", { class: "t-title" }, title),
      ...rows.map((r) => el("div", { class: "t-row" },
        el("span", { class: `t-key ${r.cls || ""}` }),
        el("span", { class: "t-val" }, dollars.format(r.value)),
        el("span", { class: "t-name" }, r.name))));
    t.hidden = false;
    let x, y;
    if (e.clientX || e.clientY) { x = e.clientX; y = e.clientY; }
    else { const b = e.target.getBoundingClientRect(); x = b.left + b.width / 2; y = b.top; }
    const w = t.offsetWidth, h = t.offsetHeight;
    t.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, x + 14)) + "px";
    t.style.top = (y - h - 12 < 8 ? y + 16 : y - h - 12) + "px";
  }

  function hideTip() { tip().hidden = true; }

  // ---------- Theme, URL, events ----------

  function setupTheme() {
    const root = document.documentElement;
    const media = matchMedia("(prefers-color-scheme: dark)");
    const buttons = document.querySelectorAll("[data-set-theme]");
    const current = () => root.getAttribute("data-theme") || (media.matches ? "dark" : "light");
    const sync = () => buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.setTheme === current())));
    const redraw = () => { if (DB) renderYears(); };
    buttons.forEach((b) => b.addEventListener("click", () => {
      root.setAttribute("data-theme", b.dataset.setTheme);
      try { localStorage.setItem("theme", b.dataset.setTheme); } catch (e) { /* private mode */ }
      sync();
      redraw();
    }));
    media.addEventListener("change", () => { sync(); redraw(); });
    sync();
  }

  function syncURL() {
    const p = new URLSearchParams();
    if (state.view !== "payments") p.set("view", state.view);
    if (state.open.size === 1) p.set("bond", [...state.open][0]);
    history.replaceState(null, "", p.toString() ? `?${p}` : location.pathname);
  }

  function setupEvents() {
    document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => {
      state.view = b.dataset.view;
      syncURL();
      renderYears();
    }));
    document.getElementById("years-toggle").addEventListener("click", () => {
      state.table = !state.table;
      renderYears();
    });
    let timer, lastWidth = window.innerWidth;
    window.addEventListener("resize", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (window.innerWidth !== lastWidth) { lastWidth = window.innerWidth; renderYears(); }
      }, 150);
    });
  }

  setupTheme();

  load()
    .then(() => {
      const p = new URLSearchParams(location.search);
      if (p.get("view") === "owed") state.view = "owed";
      if (p.get("bond") && DB.sales.some((s) => s.sale === p.get("bond"))) state.open.add(p.get("bond"));
      renderHeader();
      setupEvents();
      renderYears();
      renderBonds();
      renderProjects();
      renderFooter();
      const open = document.querySelector(".record");
      if (open) open.previousElementSibling.scrollIntoView({ block: "center" });
    })
    .catch((err) => {
      document.querySelector(".page").append(el("p", { class: "notice" }, "The data files could not be loaded. ", String(err)));
      console.error(err);
    });
})();
