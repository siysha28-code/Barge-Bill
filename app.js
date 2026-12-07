/* Browser app: reading, dashboard, trace and export. Nothing is sent to any server. */
(() => {
  const $ = id => document.getElementById(id);
  const { money } = Engine;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const mon = m => new Date(m + "-15T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  const abs = p => new URL(p, location.href).href;
  pdfjsLib.GlobalWorkerOptions.workerSrc = abs("vendor/pdf.worker.min.js");

  const BASE = ["2026-06", "2026-07", "2026-08"];
  const state = { invoices: [], ap: null, notices: [], pm: null, diesel: { ...DIESEL }, period: "base", res: null, history: [], decisions: {}, reviewer: "", sort: "amount" };
  let ocrWorker = null;

  const status = (msg, err) => $("status").innerHTML = err ? `<span class="err">${esc(msg)}</span>` : esc(msg);

  /* ---------- reading PDFs ---------- */
  async function openPdf(bytes) { return pdfjsLib.getDocument({ data: bytes.slice(), standardFontDataUrl: abs("vendor/standard_fonts/"), isEvalSupported: false }).promise; }

  async function render(page, scale) {
    const vp = page.getViewport({ scale }); const c = document.createElement("canvas"); c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise; return c;
  }

  async function ocr(canvas, pageNo) {
    if (!ocrWorker) ocrWorker = Tesseract.createWorker("eng", 1, { workerPath: abs("vendor/worker.min.js"), corePath: abs("vendor/"), langPath: abs("vendor/"), gzip: true });
    const w = await ocrWorker;
    await w.setParameters({ tessedit_pageseg_mode: "6", preserve_interword_spaces: "1" });
    const { data } = await w.recognize(canvas);
    return data.lines.map(l => ({ text: l.words.map(w => w.text).join(" "), page: pageNo, box: { top: l.bbox.y0 / canvas.height, bottom: l.bbox.y1 / canvas.height } }));
  }

  async function readPdf(bytes, file) {
    const pdf = await openPdf(bytes); const lines = []; let scanned = false;
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p), vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const text = tc.items.filter(i => i.str.trim()).map(i => { const [x, y] = vp.convertToViewportPoint(i.transform[4], i.transform[5]); return { str: i.str, x: x / vp.width, y: y / vp.height, w: i.width / vp.width, h: (i.height || 10) / vp.height, page: p }; });
      if (text.map(t => t.str).join("").length > 40) lines.push(...Parser.toLines(text));
      else { scanned = true; status(`Reading scanned page in ${file} (OCR, can take a few seconds)...`); lines.push(...await ocr(await render(page, 3), p)); }
    }
    const inv = Parser.parseInvoice(lines, { file, ocr: scanned });
    inv.bytes = bytes; return inv;
  }

  // Export stays locked while invoices are being read, so a half-loaded state can never be exported.
  let busy = 0;
  const setBusy = d => { busy = Math.max(0, busy + d); const b = $("export"); b.disabled = busy > 0; b.title = busy > 0 ? "Available once every invoice has been read" : ""; };

  async function addFiles(list) {
    setBusy(1);
    try { await readFiles(list); } finally { setBusy(-1); }
  }
  async function readFiles(list) {
    const errors = []; let added = [], n = 0;
    for (const f of list) {
      status(`Reading ${++n} of ${list.length}: ${f.name}`);
      if (document.body.classList.contains("loading")) { $("loadtext").textContent = `Reading invoice ${n} of ${list.length}`; $("loadbar").max = list.length; $("loadbar").value = n - 1; }
      try {
        const inv = await readPdf(new Uint8Array(await f.arrayBuffer()), f.name);
        const dup = state.invoices.some(i => i.number === inv.number);
        state.invoices.push(inv); added.push({ inv, dup }); refresh();
      } catch (e) { errors.push(`${f.name}: ${e.message}`); }
    }
    // If any upload falls outside June to August, show all months so the change is visible.
    if (state.period === "base" && added.some(a => !BASE.includes(a.inv.date.slice(0, 7)))) { state.period = "all"; refresh(); }
    const msg = added.map(a => a.dup ? `${a.inv.number} was already loaded and is counted once` : `${a.inv.number} (${mon(a.inv.date.slice(0, 7))}) added`);
    const head = msg.length > 4 ? `${msg.length} PDFs read.` : msg.join(". ");
    const outside = state.period === "base" ? added.filter(a => !BASE.includes(a.inv.date.slice(0, 7))).length : 0;
    status([head, outside ? `${outside} dated outside June to August: choose "All months loaded" under Period to see them.` : "", ...errors].filter(Boolean).join("  "), errors.length > 0);
  }

  /* ---------- source data ---------- */
  async function sheets(buf) {
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
    return wb.worksheets.map(ws => { const rows = []; for (let i = 1; i <= ws.rowCount; i++) { const r = []; for (let c = 1; c <= ws.columnCount; c++) { let v = ws.getRow(i).getCell(c).value; if (v instanceof Date) v = v.toISOString().slice(0, 10); else if (v && typeof v === "object") v = v.result ?? v.text ?? (v.richText || []).map(t => t.text).join(""); r.push(v ?? null); } rows.push(r); } return { name: ws.name, rows }; });
  }
  const loadAP = async buf => { const s = await sheets(buf); state.ap = Engine.readAP(s[0].rows, s[1].rows); };
  const loadPM = async buf => { state.pm = Engine.readPM(await sheets(buf)); };
  const get = async p => { const r = await fetch(p); if (!r.ok) throw new Error(`Could not load ${p}`); return r; };

  async function loadPack() {
    setBusy(1);
    $("loadtext").textContent = "Loading June to August invoices"; $("loadbar").removeAttribute("value");
    document.body.classList.add("loading"); // half-loaded totals would be wrong, so none are shown
    try { await loadPackFiles(); } finally { document.body.classList.remove("loading"); setBusy(-1); }
  }
  async function loadPackFiles() {
    state.invoices = []; state.decisions = {}; state.period = "base"; refresh();
    status("Loading June to August...");
    await loadAP(await (await get("data/ap_export.xlsx")).arrayBuffer());
    await loadPM(await (await get("data/pm_tracker_sabine.xlsx")).arrayBuffer());
    state.notices = Engine.readNotices(await (await get("data/notices_ascension.csv")).text());
    const names = await (await get("data/invoices/manifest.json")).json();
    const files = await Promise.all(names.map(async n => new File([await (await get("data/invoices/" + n)).arrayBuffer()], n)));
    await addFiles(files);
    status("");
  }

  async function startEmpty() {
    state.invoices = []; state.decisions = {}; state.ap = null; state.pm = null; state.period = "base";
    state.notices = Engine.readNotices(await (await get("data/notices_ascension.csv")).text());
    refresh(); status("Empty copy: no invoices loaded. Upload a PDF to see the dashboard change.");
  }

  /* ---------- dashboard ---------- */
  const monthsFor = () => state.period === "base" ? BASE : state.period === "all" ? [...new Set([...state.res.months, ...state.res.unknown.map(u => u.date.slice(0, 7))])].sort() : [state.period];
  let traces = [];
  const link = (label, fn, cls = "num") => { traces.push(fn); return `<a class="${cls}" tabindex="0" data-t="${traces.length - 1}">${label}</a>`; };
  const num = (v, title, lines, extra) => link(money(v), () => showList(title, lines, extra, v));
  const table = (head, rows, foot) => `<div class="scroll"><table><thead><tr>${head.map(h => `<th${h[1] ? ' class="n"' : ""}>${h[0]}</th>`).join("")}</tr></thead><tbody>${rows.join("") || `<tr><td colspan="${head.length}">Nothing to show.</td></tr>`}</tbody>${foot ? `<tfoot>${foot}</tfoot>` : ""}</table></div>`;
  const tag = d => `<span class="tag ${d.split(" ")[0]}">${d}</span>`;
  const apLine = u => ({ ap: u, billed: u.total });
  // Due date = invoice date + the "Net Due in N Days" printed on that invoice. The data does not say whether it was paid.
  const dueInfo = i => {
    if (!i || !i.terms) return null;
    const due = Date.parse(i.date) + i.terms * 864e5, n = new Date();
    const left = Math.round((due - Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
    const date = new Date(due).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    const days = `${Math.abs(left)} day${Math.abs(left) === 1 ? "" : "s"}`;
    return { left, date, late: left < 0, soon: left >= 0 && left <= 7, text: left < 0 ? `Due ${date}, ${days} ago` : left === 0 ? `Due today, ${date}` : `Due ${date}, in ${days}` };
  };
  const dueTag = i => { const d = dueInfo(i); return d ? `<span class="due${d.late ? " late" : d.soon ? " soon" : ""}">${d.text}</span>` : `<span class="due">No due date on invoice</span>`; };
  const invLines = i => state.res.lines.filter(l => l.inv === i);
  const invLink = n => { const i = state.res.invoices.find(i => i.number === n); if (i) return link(n, () => showList(n, invLines(i)), "link"); const a = state.ap && state.ap.invoices.find(a => a.ref === n); return a ? link(n, () => showAP(a), "link") : esc(n); };

  // Largest dispute first, keeping the lines of one invoice together. "date" keeps invoice date order.
  const orderDisputed = lines => {
    if (state.sort === "date") return [...lines];
    const total = {}; lines.forEach(l => total[l.invoice] = (total[l.invoice] || 0) + l.billed - l.owed);
    return [...lines].sort((a, b) => total[b.invoice] - total[a.invoice] || a.invoice.localeCompare(b.invoice) || (b.billed - b.owed) - (a.billed - a.owed));
  };

  let cur = null;
  function refresh() {
    state.res = Engine.evaluate({ invoices: state.invoices, ap: state.ap, notices: state.notices, pm: state.pm, diesel: state.diesel });
    traces = [];
    const all = [...new Set([...state.res.months, ...state.res.unknown.map(u => u.date.slice(0, 7))])].sort();
    $("period").innerHTML = `<option value="base">June to August 2026</option><option value="all">All months loaded</option>` + all.map(m => `<option value="${m}">${mon(m)}</option>`).join("");
    $("period").value = state.period;
    const months = monthsFor(), s = Engine.summarize(state.res, months); cur = s;
    const label = state.period === "base" ? "June to August 2026" : state.period === "all" ? "all months loaded" : mon(state.period);
    const billable = s.billing.reduce((a, b) => a + b.total, 0);
    const byJob = name => s.billing.filter(b => b.name === name);
    const jobSum = name => Engine.r2(byJob(name).reduce((a, b) => a + b.total, 0));
    const jobLines = name => byJob(name).flatMap(b => [...b.idleLines, ...b.fuelLines]);
    const ordered = orderDisputed(s.disputed);
    const disputedInv = [...new Set(ordered.map(l => l.inv))];
    const allBilled = [...s.lines, ...s.unknown.map(apLine)];
    const jobLink = name => link(money(jobSum(name)), () => showBilling(`${name}, ${label}`, byJob(name)));

    const nl = s.disputed.length, ni = disputedInv.length;
    $("a1").innerHTML = !s.invs.length && !s.unknown.length ? "Upload invoices to check them." :
      `${nl ? `<b>Not yet.</b> ${nl} line${nl === 1 ? " on" : "s on"} ${ni} invoice${ni === 1 ? "" : "s"} ${nl === 1 ? "breaks" : "break"} the contract.` : "No contract errors found on the invoices checked."}${nl ? ` <span class="why" id="signoff"></span>` : ""}`;
    $("a2").innerHTML = `We can bill <b class="good">${link(money(billable), () => showBilling("All client billing", s.billing))}</b> <span class="why">by month of invoice date, net of any fuel credit</span>`;

    const IC = {
      billed: '<svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h7"/></svg>',
      bad: '<svg viewBox="0 0 24 24"><path d="M12 3 2 20h20zm0 6v5m0 3v.5"/></svg>',
      warn: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5m0 3v.5"/></svg>',
      good: '<svg viewBox="0 0 24 24"><path d="M5 12.5 10 17l9-10"/></svg>',
    };
    const kpi = (cls, ic, l, v, sub) => `<div class="kpi ${cls}"><div class="l"><i>${IC[ic]}</i>${l}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
    $("kpis").innerHTML =
      kpi("", "billed", `Pelican billed`, num(s.billed, "Total billed", allBilled), `${num(s.billedPdf, "Billed, read from PDFs", s.lines)} from ${s.invs.length} PDF${s.invs.length === 1 ? "" : "s"} + ${num(s.unknownAP, "Billed, AP only", s.unknown.map(apLine))} AP only`) +
      kpi("bad", "bad", "To dispute", num(s.dispute, "Amount to dispute (billed minus owed)", s.disputed, "dispute"), "") +
      kpi("warn", "warn", "Cannot check", num(s.cannot, "Cannot check", [...s.unknown.map(apLine), ...s.pending]), `${s.unknown.length} invoices with no PDF${s.unread ? ", plus unread rows" : ""}${s.pending.length ? `, ${s.pending.length} lines missing data` : ""}`) +
      kpi("good", "billed", "We owe", num(s.owed, "What we owe on the invoices checked", s.lines.filter(l => l.owed != null)), "Checked invoices, errors taken out");

    // The large drop box is only needed on an empty copy. Dragging a file anywhere brings it back.
    $("drop").classList.toggle("hide", state.invoices.length > 0);
    $("ov-disputes").innerHTML = disputedInv.length ? `<div class="dlist">${disputedInv.map(i => { const ls = s.disputed.filter(l => l.inv === i), amt = ls.reduce((a, l) => a + l.billed - l.owed, 0);
      return `<div class="ditem"><div class="dn">${invLink(i.number)} <span class="dm">${esc(i.job ? i.job.name : "?")}, ${i.type}</span><div>${dueTag(i)}</div></div><div class="da">${num(amt, `${i.number}: to dispute`, ls, "dispute")}</div></div>`; }).join("")}</div>` :
      `<div class="empty">${s.invs.length ? "No contract errors on the invoices checked." : "Upload invoices to check them."}</div>`;

    $("billing-detail").innerHTML = table([["Client"], ["Month"], ["Idle time", 1], ["Fuel", 1], ["Total", 1], ["How it is worked out"]],
      s.billing.map(b => `<tr><td><b>${esc(b.name)}</b><div class="why">${esc(b.job.split(" ")[0])}</div></td><td>${mon(b.month)}</td><td class="n">${link(money(b.idle), () => showBilling(`${b.name}, ${mon(b.month)}`, [b]))}</td><td class="n">${link(money(b.fuel), () => showBilling(`${b.name}, ${mon(b.month)}`, [b]))}</td><td class="n"><b>${link(money(b.total), () => showBilling(`${b.name}, ${mon(b.month)}`, [b]))}</b></td><td class="why">${esc(b.reason)}</td></tr>`),
      `<tr><td colspan="2">Total, ${label}</td><td class="n">${link(money(s.billing.reduce((a, b) => a + b.idle, 0)), () => showBilling("All client billing", s.billing))}</td><td class="n">${link(money(s.billing.reduce((a, b) => a + b.fuel, 0)), () => showBilling("All client billing", s.billing))}</td><td class="n">${link(money(billable), () => showBilling("All client billing", s.billing))}</td><td></td></tr>`);

    $("plabel").textContent = label.charAt(0).toUpperCase() + label.slice(1);
    const badge = (id, n) => $(id).textContent = n ? n : "";
    badge("nb-disputes", s.disputed.length); badge("nb-invoices", s.invs.length); badge("nb-unknown", s.unknown.length + s.pending.length);

    const jobs = ["Sabine Pass", "Ascension", "Tensas"];
    $("billing").innerHTML = table([["Client"], ...months.map(m => [mon(m), 1]), ["Total", 1]],
      jobs.map(j => `<tr><td><b>${j}</b></td>${months.map(m => { const b = byJob(j).find(b => b.month === m); return `<td class="n">${b ? link(money(b.total), () => showBilling(`${j}, ${mon(m)}`, [b])) : "-"}</td>`; }).join("")}<td class="n">${link(money(jobSum(j)), () => showBilling(`${j}, ${label}`, byJob(j)))}</td></tr>`),
      `<tr><td>Total</td>${months.map(m => { const bs = s.billing.filter(b => b.month === m); return `<td class="n">${link(money(bs.reduce((a, b) => a + b.total, 0)), () => showBilling(`All clients, ${mon(m)}`, bs))}</td>`; }).join("")}<td class="n">${link(money(billable), () => showBilling("All client billing", s.billing))}</td></tr>`);

    $("disputes").innerHTML = table([["Invoice"], ["Line"], ["Barge"], ["Charge"], ["Billed", 1], ["We owe", 1], ["Dispute", 1], ["Due date"], ["Why"], ["Your decision"]],
      ordered.map(l => `<tr><td>${invLink(l.invoice)}</td><td>${l.line}</td><td>${esc(l.barge)}</td><td>${l.kind}</td><td class="n">${num(l.billed, "Billed", [l])}</td><td class="n">${num(l.owed, "We owe", [l])}</td><td class="n">${num(l.billed - l.owed, "Dispute", [l], "dispute")}</td><td>${dueTag(l.inv)}</td><td class="why">${esc(l.reasons.join(" "))}</td><td class="dec">${decisionCell(l)}</td></tr>`),
      s.disputed.length ? `<tr><td colspan="4">${disputedInv.length} invoices</td><td class="n">${num(s.disputed.reduce((a, l) => a + l.billed, 0), "Billed on disputed lines", s.disputed)}</td><td class="n">${num(s.disputed.reduce((a, l) => a + l.owed, 0), "Owed on disputed lines", s.disputed)}</td><td class="n">${num(s.dispute, "Dispute", s.disputed, "dispute")}</td><td></td><td></td><td></td></tr>` : "");
    renderReview();
    renderTrust(s);
    document.querySelectorAll("[data-sort]").forEach(b => b.classList.toggle("on", b.dataset.sort === state.sort));

    $("unknown").innerHTML = table([["Invoice"], ["Date"], ["Description (AP)"], ["Amount", 1], ["Status"]],
      [...s.unknown.map(u => `<tr><td>${invLink(u.ref)}</td><td>${u.date}</td><td>${esc(u.desc)}</td><td class="n">${num(u.total, u.ref, [apLine(u)])}</td><td>${tag("Cannot check")} unknown, not billed to a client</td></tr>`),
       ...s.invs.filter(i => i.type !== "credit" && Math.abs(i.total - i.rows.reduce((a, r) => a + r.amount, 0)) > 0.005).map(i => `<tr><td>${invLink(i.number)}</td><td>${i.date}</td><td>Rows that could not be read</td><td class="n">${num(i.total - i.rows.reduce((a, r) => a + r.amount, 0), i.number, invLines(i))}</td><td>Check this PDF by hand</td></tr>`),
       ...s.pending.map(l => `<tr><td>${invLink(l.invoice)}</td><td>${l.inv.date}</td><td>Line ${l.line} ${esc(l.barge)}</td><td class="n">${num(l.billed, l.id, [l])}</td><td>${esc(l.reasons.join(" "))}</td></tr>`)]);

    $("invoices").innerHTML = table([["Invoice"], ["Date"], ["Job"], ["Type"], ["Billed", 1], ["We owe", 1], ["Result"]],
      s.invs.map(i => { const ls = invLines(i); const bad = ls.filter(l => l.decision === "Dispute").length, cant = ls.some(l => l.decision === "Cannot check");
        return `<tr><td>${invLink(i.number)}${i.ocr ? ' <span class="why">(scan, read by OCR)</span>' : ""}</td><td>${i.date}</td><td>${esc(i.job ? i.job.name : "?")}</td><td>${i.type}</td><td class="n">${num(i.total, i.number, ls)}</td><td class="n">${num(ls.reduce((a, l) => a + (l.owed || 0), 0), i.number + " owed", ls)}</td><td>${bad ? tag("Dispute") + ` ${bad} line${bad > 1 ? "s" : ""} <a class="link" tabindex="0" data-note="${esc(i.number)}">Draft dispute note</a>` : cant ? tag("Cannot check") : i.warnings.length ? tag("Cannot check") + " review" : tag("Accept")}</td></tr>`; }));

    const refs = new Set([...s.invs.map(i => i.number), ...s.unknown.map(u => u.ref)]);
    const probs = state.res.problems.filter(p => refs.has(p.invoice) || state.period === "all");
    $("problems").innerHTML = table([["Invoice"], ["Problem"], ["What the accounts team should do"]], probs.map(p => `<tr><td>${invLink(p.invoice)}</td><td>${esc(p.problem)}</td><td>${esc(p.action)}</td></tr>`));
    badge("nb-problems", probs.length);
    $("prices").innerHTML = Object.keys(state.diesel).sort().slice(-24).map(m => `<span>${mon(m)} $${state.diesel[m].toFixed(3)}</span>`).join("");
    Actions.render({ state, money, r2: Engine.r2, link, table, showList, showBilling, showAP, download, refresh, DEC, dueInfo }, s);
  }


  /* ---------- reviewer sign-off (the tool recommends, a person decides) ---------- */
  const DEC = { approve: "Approved", hold: "On hold", pay: "Pay anyway" };
  const decisionCell = l => {
    const d = state.decisions[l.id] || { d: "", note: "" };
    const opt = (v, t) => `<option value="${v}"${d.d === v ? " selected" : ""}>${t}</option>`;
    const need = d.d === "pay" && !d.note.trim();
    return `<select data-d="${esc(l.id)}" aria-label="Decision for ${esc(l.invoice)} line ${l.line}">${opt("", "Pending review")}${opt("approve", "Approve dispute")}${opt("hold", "Hold, need info")}${opt("pay", "Pay anyway")}</select>` +
      `<input data-n="${esc(l.id)}" class="${need ? "need" : ""}" placeholder="${d.d === "pay" ? "Reason required" : "Note (optional)"}" value="${esc(d.note)}" aria-label="Note">`;
  };
  function renderReview() {
    const ds = cur ? cur.disputed : [], el = $("review"); if (!el) return;
    if (!ds.length) { el.innerHTML = ""; return; }
    const t = { approve: [0, 0], hold: [0, 0], pay: [0, 0], none: [0, 0] }; let need = 0;
    ds.forEach(l => { const d = state.decisions[l.id], k = d && d.d ? d.d : "none"; t[k][0]++; t[k][1] += l.billed - l.owed; if (k === "pay" && !d.note.trim()) need++; });
    const decided = ds.length - t.none[0];
    const stat = (cls, name, k) => `<span class="stat ${cls}"><b>${t[k][0]}</b> ${name} <span class="why">${money(Engine.r2(t[k][1]))}</span></span>`;
    el.innerHTML = `<div class="review"><div><b>Reviewer sign-off.</b> The tool only recommends. Nothing is paid, billed or sent until a person decides on each line.</div>
      <div class="rrow">${stat("a", "approved to dispute", "approve")}${stat("h", "on hold", "hold")}${stat("p", "pay anyway", "pay")}${stat("n", "pending review", "none")}</div>
      ${need ? `<div class="err">${need} "Pay anyway" line${need > 1 ? "s need" : " needs"} a reason before it counts.</div>` : ""}
      <div class="rrow"><label>Reviewer <input id="reviewer" value="${esc(state.reviewer)}" placeholder="Your name"></label><button data-csv>Download decision log (CSV)</button><span class="why">Headline numbers stay contract-based. Decisions are recorded, they do not change the math.</span></div></div>`;
    const so = $("signoff"); if (so) so.textContent = `Reviewed: ${decided} of ${ds.length}.`;
  }
  function setDecision(id, patch) {
    const o = state.decisions[id] || { d: "", note: "", at: "" };
    Object.assign(o, patch, { at: new Date().toISOString() });
    if (!o.d && !o.note) delete state.decisions[id]; else state.decisions[id] = o;
    renderReview();
    Actions.refreshLog();
  }
  function decisionCsv() {
    const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["logged_at", "reviewer", "invoice", "line", "barge", "charge", "billed", "contract_amount", "difference", "tool_finding", "reviewer_decision", "reviewer_note", "tool_reason"];
    const rows = state.res.lines.filter(l => l.decision === "Dispute").map(l => { const d = state.decisions[l.id] || {};
      return [d.at || "", state.reviewer, l.invoice, l.line, l.barge, l.kind, l.billed.toFixed(2), l.owed.toFixed(2), (l.billed - l.owed).toFixed(2), "Dispute", DEC[d.d] || "Pending review", d.note || "", l.reasons.join(" ")].map(q).join(","); });
    return "﻿" + [head.map(q).join(","), ...rows].join("\r\n");
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = Object.assign(document.createElement("a"), { href: url, download: name }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function showNote(num) {
    const inv = state.res.invoices.find(i => i.number === num); if (!inv) return;
    const ls = invLines(inv).filter(l => l.decision === "Dispute" && !["hold", "pay"].includes((state.decisions[l.id] || {}).d));
    if (!ls.length) { openTrace(`Dispute note: ${num}`, `<p>No lines left to dispute on this invoice. Each one is on hold or marked pay anyway.</p>`); return; }
    const tot = Engine.r2(ls.reduce((a, l) => a + l.billed - l.owed, 0));
    const text = [`Subject: Pelican River Towing invoice ${num}: dispute of ${money(tot)}`, "", "Hello,", "",
      `We checked invoice ${num} (dated ${inv.date}) against our contract and dispute the lines below.`, "",
      ...ls.flatMap(l => [`Line ${l.line}, ${l.barge}, ${l.kind}: billed ${money(l.billed)}, contract amount ${money(l.owed)}, difference ${money(Engine.r2(l.billed - l.owed))}.`, `  Reason: ${l.reasons.join(" ")}`]), "",
      `Please issue a credit memo for ${money(tot)} or send support for the billed amounts.`, "", "Regards", state.reviewer || "[your name]"].join("\n");
    openTrace(`Dispute note: ${num}`, `<p>Draft only. This tool sends nothing. Read it, then paste it into your email.${ls.length < invLines(inv).filter(l => l.decision === "Dispute").length ? " Lines on hold or marked pay anyway are left out." : ""}</p><textarea id="notetext" readonly rows="14">${esc(text)}</textarea><p><button class="primary" data-copytext>Copy to clipboard</button> <span id="copied" class="why"></span></p>`);
  }
  function renderTrust(s) {
    const el = $("trust"); if (!el) return;
    if (!s.invs.length) { el.innerHTML = ""; return; }
    const rowsOk = i => i.type === "credit" || Math.abs(i.total - i.rows.reduce((a, r) => a + r.amount, 0)) <= 0.005;
    const ok = s.invs.filter(i => rowsOk(i) && !i.warnings.length).length, bad = s.invs.length - ok, ocrN = s.invs.filter(i => i.ocr).length;
    el.innerHTML = `<div class="trust ${bad ? "warn" : ""}"><b>Self-check:</b> ${ok} of ${s.invs.length} PDFs read cleanly, meaning the line items add up to the invoice total.${bad ? ` ${bad} need a look (see Cannot check).` : ""}${ocrN ? ` ${ocrN} read from a scan by OCR.` : ""}${s.unknown.length ? ` ${s.unknown.length} invoices have no PDF, so they are marked unknown and never billed to a client.` : ""} Click any number to see the invoice line behind it.</div>`;
  }

  /* ---------- trace ---------- */
  function openTrace(title, html, push = true) {
    if (push) state.history.push({ title, html });
    $("ttitle").textContent = title; $("tbody").innerHTML = html; $("back").hidden = state.history.length < 2;
    if (!$("trace").open) $("trace").showModal();
    $("trace").scrollTop = 0;
  }
  function lineRow(l, mode) {
    if (l.ap) return `<tr><td>${link(l.ap.ref, () => showAP(l.ap), "link")}</td><td>AP row ${l.ap.rows.map(r => r.sheetRow).join(", ")}</td><td></td><td>AP only, no PDF</td><td class="n">${link(money(l.ap.total), () => showAP(l.ap))}</td><td class="n">unknown</td><td>${tag("Cannot check")}</td></tr>`;
    const go = () => showLine(l);
    return `<tr><td>${link(l.invoice, go, "link")}</td><td>${link("line " + l.line, go, "link")}</td><td>${esc(l.barge)}</td><td>${l.kind}</td><td class="n">${link(money(l.billed), go)}</td><td class="n">${l.owed == null ? "unknown" : link(money(l.owed), go)}</td>${mode === "dispute" ? `<td class="n"><b>${link(money(l.billed - l.owed), go)}</b></td>` : ""}<td>${tag(l.decision)}</td></tr>`;
  }
  const lineTable = (lines, mode) => table([["Invoice"], ["Line"], ["Barge"], ["Charge"], ["Billed", 1], ["We owe", 1], ...(mode === "dispute" ? [["Difference", 1]] : []), ["Decision"]], (mode === "dispute" ? orderDisputed(lines) : lines).map(l => lineRow(l, mode)));
  function showList(title, lines, mode, value) { openTrace(title + (value != null ? `: ${money(value)}` : ""), `<p>${lines.length} source line${lines.length === 1 ? "" : "s"}. Click any line to see it on the invoice.${mode === "dispute" ? (state.sort === "date" ? " Sorted by invoice date." : " Largest amount first.") : ""}</p>` + lineTable(lines, mode)); }
  function showBilling(title, bs) {
    openTrace(title, bs.map(b => {
      let html = `<div class="box"><p><b>${esc(b.job)}, ${mon(b.month)}</b>: idle time ${money(b.idle)} + fuel ${money(b.fuel)} = <b>${money(b.total)}</b></p><p>${esc(b.reason)}</p></div>`;
      if (b.idleLines.length) html += `<h4>Idle time lines${b.name === "Sabine Pass" ? " (owed, before the 10% markup)" : ""}</h4>` + lineTable(b.idleLines);
      if (b.fuelLines.length) html += `<h4>${b.name === "Ascension" ? "Freight lines that give the tons" : "Fuel escalator lines (owed, before the 10% markup)"}</h4>` + lineTable(b.fuelLines);
      if (b.lost && b.lost.length) html += `<h4>Not billable: notice late or missing</h4>` + lineTable(b.lost);
      return html;
    }).join(""));
  }
  function showAP(a) {
    openTrace(`${a.ref}: AP export only`, `<div class="box"><p>${tag("Cannot check")} No PDF of its own, so the amount is unknown against contract and is not billed to a client.</p><p>${esc(a.desc)}, dated ${a.date}, ${money(a.total)}. Attachment: ${esc(a.file || "none")}</p></div>` +
      table([["AP Lines tab row"], ["Company"], ["Transaction"], ["AP line"], ["Job"], ["Amount", 1]], a.rows.map(r => `<tr><td>${r.sheetRow}</td><td>${r.co}</td><td>${r.trans}</td><td>${r.apLine}</td><td>${esc(r.job)}</td><td class="n">${money(r.amount)}</td></tr>`)));
  }
  async function showLine(l) {
    let extra = "";
    if (l.notice) extra += `<p><b>Client notice:</b> ${esc(l.notice.text)}. ${l.notice.ok ? "Billable." : "Not billable."}</p>`;
    openTrace(`${l.invoice} line ${l.line} ${l.barge}`, `<div class="box"><p>${tag(l.decision)} Billed <b>${money(l.billed)}</b>, we owe <b>${l.owed == null ? "unknown" : money(l.owed)}</b></p>${l.reasons.map(r => `<p>${esc(r)}</p>`).join("")}${l.checks.map(r => `<p class="why">${esc(r)}</p>`).join("")}${extra}</div><div class="page" id="pg"></div>`);
    const pdf = await openPdf(l.inv.bytes), page = await pdf.getPage(l.row.page || 1), c = await render(page, 1.6);
    const host = $("pg"); if (!host) return; host.innerHTML = ""; host.appendChild(c);
    const h = document.createElement("div"); h.className = "hl"; h.style.top = `calc(${l.row.box.top * 100}% - 3px)`; h.style.height = `calc(${(l.row.box.bottom - l.row.box.top) * 100}% + 7px)`; host.appendChild(h);
    $("trace").scrollTop = 0;
  }

  /* ---------- events ---------- */
  document.addEventListener("click", e => { const a = e.target.closest("[data-t]"); if (a) { if (!$("trace").open) state.history = []; traces[+a.dataset.t](); } });
  document.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.dataset && (e.target.dataset.t || e.target.dataset.note)) e.target.click(); });
  document.addEventListener("click", async e => {
    const so = e.target.closest("[data-sort]"); if (so) { state.sort = so.dataset.sort; refresh(); return; }
    const n = e.target.closest("[data-note]"); if (n) { if (!$("trace").open) state.history = []; showNote(n.dataset.note); return; }
    if (e.target.closest("[data-csv]")) { download("decision_log.csv", decisionCsv(), "text/csv;charset=utf-8"); return; }
    if (e.target.closest("[data-copytext]")) {
      const ta = $("notetext"), say = m => $("copied").textContent = m;
      try { await navigator.clipboard.writeText(ta.value); say("Copied."); }
      catch { ta.select(); try { say(document.execCommand("copy") ? "Copied." : "Select the text and copy it by hand."); } catch { say("Select the text and copy it by hand."); } }
    }
  });
  document.addEventListener("change", e => {
    const t = e.target;
    if (t.matches && t.matches("select[data-d]")) {
      setDecision(t.dataset.d, { d: t.value });
      const inp = t.parentElement.querySelector("input[data-n]"), d = state.decisions[t.dataset.d] || { d: "", note: "" };
      inp.placeholder = d.d === "pay" ? "Reason required" : "Note (optional)"; inp.classList.toggle("need", d.d === "pay" && !d.note.trim());
      if (d.d === "pay" && !d.note.trim()) inp.focus();
    } else if (t.id === "reviewer") state.reviewer = t.value.trim();
  });
  document.addEventListener("input", e => {
    const t = e.target;
    if (t.matches && t.matches("input[data-n]")) { setDecision(t.dataset.n, { note: t.value }); const d = state.decisions[t.dataset.n] || { d: "", note: "" }; t.classList.toggle("need", d.d === "pay" && !d.note.trim()); }
  });
  $("close").onclick = () => $("trace").close();
  // Back goes to the previous view; on the first view it closes the popup.
  $("back").onclick = () => { state.history.pop(); const p = state.history[state.history.length - 1]; if (p) openTrace(p.title, p.html, false); else $("trace").close(); };
  // A click outside a popup closes it. The press must start outside too, so dragging to select text does not.
  ["trace", "person"].forEach(id => {
    const d = $(id); let down = false;
    const outside = e => { const r = d.getBoundingClientRect(); return e.target === d && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom); };
    d.addEventListener("mousedown", e => down = outside(e));
    d.addEventListener("click", e => { if (down && outside(e)) d.close(); down = false; });
  });
  $("trace").addEventListener("close", () => { state.history = []; refresh(); });
  $("period").onchange = e => { state.period = e.target.value; refresh(); };
  $("files").onchange = async e => { await addFiles([...e.target.files]); e.target.value = ""; };
  const drop = $("drop");
  ["dragover", "dragenter"].forEach(t => document.addEventListener(t, e => { e.preventDefault(); drop.classList.add("over"); }));
  document.addEventListener("dragleave", () => drop.classList.remove("over"));
  document.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("over"); const f = [...e.dataTransfer.files].filter(f => /\.pdf$/i.test(f.name)); if (f.length) addFiles(f); });
  $("empty").onclick = startEmpty;
  $("reload").onclick = () => loadPack().catch(e => status(e.message, true));
  const source = (id, fn) => $(id).onchange = async e => { try { await fn(e.target.files[0]); refresh(); status("Source data updated."); } catch (x) { status("Could not read that file: " + x.message, true); } };
  source("apfile", async f => loadAP(await f.arrayBuffer()));
  source("pmfile", async f => loadPM(await f.arrayBuffer()));
  source("noticefile", async f => state.notices = Engine.readNotices(await f.text()));
  $("priceform").onsubmit = e => { e.preventDefault(); state.diesel[$("pm_month").value] = +$("pm_value").value; refresh(); status("Diesel price saved for this session."); };
  $("export").onclick = async () => {
    if (busy) return;
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await (await get("data/results_template.xlsx")).arrayBuffer());
    Engine.fillTemplate(wb, state.res);
    const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "results_template.xlsx" }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  /* ---------- pages ---------- */
  function route() {
    const want = location.hash.slice(1), views = [...document.querySelectorAll(".view")];
    const v = views.find(x => x.dataset.view === want) || views[0];
    views.forEach(x => x.classList.toggle("on", x === v));
    document.querySelectorAll("#nav a").forEach(a => a.classList.toggle("on", a.dataset.view === v.dataset.view));
    $("ptitle").textContent = v.dataset.title;
    $("pfor").textContent = `View for: ${v.dataset.for}`;
    document.title = `${v.dataset.title} | Barge Bill Check | Bayou Ridge Group`;
    window.scrollTo(0, 0);
  }
  window.addEventListener("hashchange", route);
  route();

  window.__app = state;
  (new URLSearchParams(location.search).has("empty") ? startEmpty() : loadPack()).catch(e => status(e.message, true));
})();
