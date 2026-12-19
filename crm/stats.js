/* Septic Specialists — work tracking by day / week / month.
   WorkStats.team(el)  : office view, every employee with revenue (tap a row for their board)
   WorkStats.board(el, {staffId}) : one employee's board (their own, or any for the office) */
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  async function api(path) {
    const res = await fetch("/api/crm" + path, { credentials: "same-origin" });
    let d = {}; try { d = await res.json(); } catch {}
    if (!res.ok) throw new Error(d.error || `Something went wrong (${res.status}).`);
    return d;
  }
  const money = (n) => "$" + Math.round(n || 0).toLocaleString("en-US");
  const num = (n) => (Math.round((n || 0) * 10) / 10).toLocaleString("en-US");
  const todayNY = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  const D = (s) => new Date(s + "T12:00:00Z");
  const fmt = (s, o) => D(s).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
  const label = (r) => r.period === "day" ? fmt(r.from, { weekday: "long", month: "long", day: "numeric", year: "numeric" })
    : r.period === "week" ? `Week of ${fmt(r.from, { month: "short", day: "numeric" })} – ${fmt(r.to, { month: "short", day: "numeric", year: "numeric" })}`
    : fmt(r.from, { month: "long", year: "numeric" });
  const shift = (date, period, dir) => {
    const d = D(date);
    if (period === "day") d.setUTCDate(d.getUTCDate() + dir);
    else if (period === "week") d.setUTCDate(d.getUTCDate() + 7 * dir);
    else { d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + dir); }
    return d.toISOString().slice(0, 10);
  };
  const TYPE_LABEL = { install: "Install", service: "Service call", pump: "Pump-out", other: "Other" };

  const st = document.createElement("style");
  st.textContent = `.ws-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px}
.ws-seg{display:inline-flex;border:1px solid var(--line);border-radius:999px;overflow:hidden;background:#fff}
.ws-seg button{border:0;background:none;padding:8px 14px;font:inherit;font-weight:700;cursor:pointer;color:var(--forest-2)}
.ws-seg button.on{background:var(--forest);color:#fff}
.ws-nav{display:inline-flex;align-items:center;gap:6px}.ws-nav b{min-width:150px;text-align:center;font-size:.95rem}
.ws-nav button{width:38px;height:38px;border-radius:10px;border:1px solid var(--line);background:#fff;cursor:pointer;font-size:1.1rem}
.ws-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:14px}
.ws-kpi{background:#fff;border:1px solid var(--line);border-radius:14px;padding:12px 14px}
.ws-kpi .n{font-size:1.6rem;font-weight:800;color:var(--forest);line-height:1.1}.ws-kpi .l{font-size:.8rem;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:.03em}
.ws-kpi.money .n{color:#1d6b2a}
.ws-table{width:100%;border-collapse:collapse;background:#fff;border:1px solid var(--line);border-radius:14px;overflow:hidden;font-size:.92rem}
.ws-table th{font-size:.74rem;text-transform:uppercase;letter-spacing:.03em;color:var(--muted);text-align:right;padding:10px 10px;background:var(--paper)}
.ws-table td{padding:10px;text-align:right;border-top:1px solid var(--line)}
.ws-table th:first-child,.ws-table td:first-child{text-align:left}
.ws-table tr.click{cursor:pointer}.ws-table tr.click:hover td{background:#fafcf6}
.ws-table .who{display:flex;align-items:center;gap:8px;font-weight:700;color:var(--ink,#1c2616)}.ws-table .who i{width:10px;height:10px;border-radius:50%;flex:none}
.ws-table .who small{display:block;font-weight:500;color:var(--muted)}
.ws-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}
.ws-chart{background:#fff;border:1px solid var(--line);border-radius:14px;padding:12px;margin-bottom:14px}
.ws-chart h4{margin:0 0 8px;font-size:.85rem;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}
.ws-jobs{display:flex;flex-direction:column;gap:8px}
.ws-job{display:flex;gap:10px;align-items:center;background:#fff;border:1px solid var(--line);border-radius:12px;padding:10px 12px;text-decoration:none;color:inherit}
.ws-job div{flex:1;min-width:0}.ws-job b{color:var(--forest)}.ws-job small{display:block;color:var(--muted)}
.ws-tag{font-size:.72rem;font-weight:800;border-radius:999px;padding:2px 8px;background:var(--paper);border:1px solid var(--line);color:var(--forest-2);white-space:nowrap}
.ws-tag.install{background:#e8f1fb;border-color:#c9dcf2;color:#24548c}.ws-tag.pump{background:#fdf1dc;border-color:#f0d9a8;color:#7a5200}.ws-tag.service{background:#eef6dc;border-color:#d5e6b3;color:#2e5a12}
.ws-note{font-size:.8rem;color:var(--muted);margin-top:10px}`;
  document.head.appendChild(st);

  const state = { period: "week", date: todayNY() };
  const bar = (r, rerun) => {
    const h = `<div class="ws-bar"><div class="ws-seg">${["day", "week", "month"].map((p) => `<button type="button" data-p="${p}" class="${state.period === p ? "on" : ""}">${p[0].toUpperCase() + p.slice(1)}</button>`).join("")}</div>
      <div class="ws-nav"><button type="button" data-d="-1" aria-label="Previous">‹</button><b>${esc(label(r))}</b><button type="button" data-d="1" aria-label="Next">›</button></div>
      ${state.date !== todayNY() ? `<button type="button" class="btn small ghost" data-today>Today</button>` : ""}</div>`;
    const wire = (el) => {
      el.querySelectorAll("[data-p]").forEach((b) => b.addEventListener("click", () => { state.period = b.dataset.p; rerun(); }));
      el.querySelectorAll("[data-d]").forEach((b) => b.addEventListener("click", () => { state.date = shift(state.date, state.period, +b.dataset.d); rerun(); }));
      const t = el.querySelector("[data-today]"); if (t) t.addEventListener("click", () => { state.date = todayNY(); rerun(); });
    };
    return { h, wire };
  };
  // Simple bar chart (SVG) of one value per day.
  function chart(daily, key, title, fmtv) {
    if (!daily || daily.length < 2 || !daily.some((d) => d[key])) return "";
    const max = Math.max(1, ...daily.map((d) => d[key] || 0)), W = 640, H = 150, pad = 22, bw = (W - pad) / daily.length;
    const bars = daily.map((d, i) => {
      const v = d[key] || 0, h = ((H - 40) * v) / max, x = pad + i * bw + bw * 0.15, y = H - 20 - h;
      const lab = daily.length <= 7 ? fmt(d.date, { weekday: "short" }) : (i % Math.ceil(daily.length / 10) === 0 ? String(+d.date.slice(8)) : "");
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw * 0.7).toFixed(1)}" height="${Math.max(h, v ? 2 : 0).toFixed(1)}" rx="3" fill="#6EA83A"><title>${esc(fmt(d.date, { month: "short", day: "numeric" }))}: ${esc(fmtv(v))}</title></rect>
        ${v && daily.length <= 14 ? `<text x="${(x + bw * 0.35).toFixed(1)}" y="${(y - 4).toFixed(1)}" font-size="10" text-anchor="middle" fill="#2E5A12">${esc(fmtv(v))}</text>` : ""}
        <text x="${(x + bw * 0.35).toFixed(1)}" y="${H - 6}" font-size="10" text-anchor="middle" fill="#7a8570">${esc(lab)}</text>`;
    }).join("");
    return `<div class="ws-chart"><h4>${esc(title)}</h4><svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(title)}">${bars}</svg></div>`;
  }

  /* ---------- office: everyone ---------- */
  async function team(el, { onPick } = {}) {
    el.innerHTML = `<div class="mini">Loading…</div>`;
    let r; try { r = await api(`/stats/team?period=${state.period}&date=${state.date}`); } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
    const b = bar(r, () => team(el, { onPick }));
    const t = r.totals;
    const daily = r.days.map((d, i) => ({ date: d, revenue: r.rows.reduce((a, x) => a + (x.daily[i] ? x.daily[i].revenue : 0), 0), jobs: r.rows.reduce((a, x) => a + (x.daily[i] ? x.daily[i].jobs : 0), 0) }));
    el.innerHTML = b.h + `<div class="ws-kpis">
        <div class="ws-kpi money"><div class="n">${money(t.revenue)}</div><div class="l">Revenue completed</div></div>
        <div class="ws-kpi"><div class="n">${t.installs}</div><div class="l">Installs</div></div>
        <div class="ws-kpi"><div class="n">${t.service}</div><div class="l">Service calls</div></div>
        <div class="ws-kpi"><div class="n">${t.pumpouts}</div><div class="l">Pump-outs</div></div>
        <div class="ws-kpi"><div class="n">${num(t.loads)}</div><div class="l">Loads delivered</div></div>
        <div class="ws-kpi"><div class="n">${num(t.hours)}</div><div class="l">Hours booked</div></div></div>
      ${chart(daily, "revenue", "Revenue by day", money)}
      ${r.rows.length ? `<div class="ws-wrap"><table class="ws-table"><thead><tr><th>Employee</th><th>Revenue</th><th>Installs</th><th>Service</th><th>Pump-outs</th><th>Loads</th><th>Jobs</th><th>Hours</th></tr></thead><tbody>
        ${r.rows.map((x) => `<tr class="click" data-sid="${x.staff_id}"><td><span class="who"><i style="background:${esc(x.color || "#8DC63F")}"></i><span>${esc(x.name)}<small>${esc(x.job_title || "")}</small></span></span></td>
          <td><b>${money(x.revenue)}</b></td><td>${x.installs}</td><td>${x.service}</td><td>${x.pumpouts}</td><td>${num(x.loads)}</td><td>${x.jobs}</td><td>${num(x.hours)}</td></tr>`).join("")}
        </tbody></table></div>` : `<div class="empty">No work booked in this period.</div>`}
      <div class="ws-note">Counts are jobs each person was booked on in this period (up to now). Revenue is completed jobs in this period, split between everyone booked on the job by their hours. ${r.unassigned_revenue ? `${money(r.unassigned_revenue)} came from completed jobs nobody was booked on.` : ""} Loads come from truck receipts.</div>`;
    b.wire(el);
    el.querySelectorAll("[data-sid]").forEach((tr) => tr.addEventListener("click", () => onPick && onPick(+tr.dataset.sid)));
  }

  /* ---------- one person's board ---------- */
  async function board(el, { staffId, jobHref } = {}) {
    el.innerHTML = `<div class="mini">Loading…</div>`;
    let r; try { r = await api(staffId ? `/stats/staff/${staffId}?period=${state.period}&date=${state.date}` : `/stats/me?period=${state.period}&date=${state.date}`); }
    catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
    const b = bar(r, () => board(el, { staffId, jobHref }));
    const x = r.staff, rev = r.show_revenue;
    el.innerHTML = b.h + `<div class="ws-kpis">
        ${rev ? `<div class="ws-kpi money"><div class="n">${money(x.revenue)}</div><div class="l">Revenue</div></div>` : ""}
        <div class="ws-kpi"><div class="n">${x.installs}</div><div class="l">Installs</div></div>
        <div class="ws-kpi"><div class="n">${x.service}</div><div class="l">Service calls</div></div>
        <div class="ws-kpi"><div class="n">${x.pumpouts}</div><div class="l">Pump-outs</div></div>
        <div class="ws-kpi"><div class="n">${num(x.loads)}</div><div class="l">Loads delivered</div></div>
        <div class="ws-kpi"><div class="n">${num(x.hours)}</div><div class="l">Hours</div></div></div>
      ${rev ? chart(x.daily, "revenue", "Revenue by day", money) : chart(x.daily, "jobs", "Jobs by day", (v) => String(v))}
      ${x.loads ? chart(x.daily, "loads", "Loads by day", num) : ""}
      <h3 style="margin:6px 0 8px">Jobs</h3>
      ${x.list.length ? `<div class="ws-jobs">${x.list.map((j) => `<${jobHref ? `a href="${jobHref(j.job_id)}"` : "div"} class="ws-job"><div><b>#${esc(j.job_no)}</b> · ${esc(j.customer || "")}
          <small>${esc(j.street || "")}${j.dates.length ? " · " + j.dates.map((d) => fmt(d, { month: "short", day: "numeric" })).join(", ") : ""}${j.hours ? ` · ${num(j.hours)} h` : ""}${j.loads ? ` · ${num(j.loads)} loads` : ""}${rev && j.revenue ? ` · <b>${money(j.revenue)}</b>` : ""}</small></div>
          <span class="ws-tag ${esc(j.type)}">${esc(TYPE_LABEL[j.type] || j.type)}</span></${jobHref ? "a" : "div"}>`).join("")}</div>` : `<div class="empty">Nothing in this period yet.</div>`}`;
    b.wire(el);
  }

  window.WorkStats = { team, board, state };
})();
