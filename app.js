/* Browser app: reading, dashboard, trace and export. Nothing is sent to any server. */
(() => {
  const $ = id => document.getElementById(id);
  const { money } = Engine;
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const mon = m => new Date(m + "-15T00:00:00Z").toLocaleString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  const abs = p => new URL(p, location.href).href;
  pdfjsLib.GlobalWorkerOptions.workerSrc = abs("vendor/pdf.worker.min.js");

  const BASE = ["2026-06", "2026-07", "2026-08"];
  const state = { invoices: [], ap: null, notices: [], pm: null, diesel: { ...DIESEL }, period: "base", res: null, history: [], decisions: {}, reviewer: "" };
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

  async function addFiles(list) {
    const errors = []; let added = [], n = 0;
    for (const f of list) {
      status(`Reading ${++n} of ${list.length}: ${f.name}`);
      try {
        const inv = await readPdf(new Uint8Array(await f.arrayBuffer()), f.name);
        const dup = state.invoices.some(i => i.number === inv.number);
        state.invoices.push(inv); added.push({ inv, dup }); refresh();
      } catch (e) { errors.push(`${f.name}: ${e.message}`); }
    }
    // If everything uploaded falls outside June to August, show all months so the change is visible.
    if (state.period === "base" && added.length && added.every(a => !BASE.includes(a.inv.date.slice(0, 7)))) { state.period = "all"; refresh(); }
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
    state.invoices = []; state.decisions = {}; state.period = "base"; refresh();
    status("Loading June to August...");
    await loadAP(await (await get("data/ap_export.xlsx")).arrayBuffer());
    await loadPM(await (await get("data/pm_tracker_sabine.xlsx")).arrayBuffer());
    state.notices = Engine.readNotices(await (await get("data/notices_ascension.csv")).text());
    const names = await (await get("data/invoices/manifest.json")).json();
    const files = await Promise.all(names.map(async n => new File([await (await get("data/invoices/" + n)).arrayBuffer()], n)));
    await addFiles(files);
    status(`${state.res.invoices.length} invoices read from PDF and checked.`);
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
  const invLines = i => state.res.lines.filter(l => l.inv === i);
  const invLink = n => { const i = state.res.invoices.find(i => i.number === n); if (i) return link(n, () => showList(n, invLines(i)), "link"); const a = state.ap && state.ap.invoices.find(a => a.ref === n); return a ? link(n, () => showAP(a), "link") : esc(n); };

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
    const disputedInv = [...new Set(s.disputed.map(l => l.inv))];
    const allBilled = [...s.lines, ...s.unknown.map(apLine)];

    $("answers").innerHTML = !s.invs.length && !s.unknown.length ? "" : `
      <div class="answer"><h2>1. Are we paying the barge line the right amount?</h2><p>${s.disputed.length ? `<b>Not yet.</b> Dispute ${money(s.dispute)} on ${s.disputed.length} lines across ${disputedInv.length} invoices.` : "No contract errors found on the invoices checked."}${s.cannot ? ` A further ${money(s.cannot)} cannot be checked, so hold it until we have what is missing.` : ""}${s.disputed.length ? ` <span class="why" id="signoff"></span>` : ""}</p></div>
      <div class="answer"><h2>2. How much of this cost can we bill to each client?</h2><p>Sabine Pass <b>${money(jobSum("Sabine Pass"))}</b>, Ascension <b>${money(jobSum("Ascension"))}</b>, Tensas <b>${money(jobSum("Tensas"))}</b>.</p></div>`;

    const kpi = (cls, l, v, sub) => `<div class="kpi ${cls}"><div class="l">${l}</div><div class="v">${v}</div><div class="s">${sub}</div></div>`;
    $("kpis").innerHTML =
      kpi("", `Pelican billed, ${label}`, num(s.billed, "Total billed", allBilled), `${num(s.billedPdf, "Billed, read from PDFs", s.lines)} from ${s.invs.length} PDFs + ${num(s.unknownAP, "Billed, AP only", s.unknown.map(apLine))} from AP only`) +
      kpi("bad", "To dispute", num(s.dispute, "Amount to dispute (billed minus owed)", s.disputed, "dispute"), `${s.disputed.length} lines on ${disputedInv.length} invoices`) +
      kpi("warn", "Cannot check", num(s.cannot, "Cannot check", [...s.unknown.map(apLine), ...s.pending]), `${s.unknown.length} invoices with no PDF${s.unread ? ", plus unread rows" : ""}${s.pending.length ? `, ${s.pending.length} lines missing data` : ""}`) +
      kpi("good", "Can bill clients", link(money(billable), () => showBilling("All client billing", s.billing)), "Net of any fuel credit");

    const jobs = ["Sabine Pass", "Ascension", "Tensas"];
    $("billing").innerHTML = table([["Client"], ...months.map(m => [mon(m), 1]), ["Total", 1]],
      jobs.map(j => `<tr><td><b>${j}</b></td>${months.map(m => { const b = byJob(j).find(b => b.month === m); return `<td class="n">${b ? link(money(b.total), () => showBilling(`${j}, ${mon(m)}`, [b])) : "-"}</td>`; }).join("")}<td class="n">${link(money(jobSum(j)), () => showBilling(`${j}, ${label}`, byJob(j)))}</td></tr>`),
      `<tr><td>Total</td>${months.map(m => { const bs = s.billing.filter(b => b.month === m); return `<td class="n">${link(money(bs.reduce((a, b) => a + b.total, 0)), () => showBilling(`All clients, ${mon(m)}`, bs))}</td>`; }).join("")}<td class="n">${link(money(billable), () => showBilling("All client billing", s.billing))}</td></tr>`);

    $("disputes").innerHTML = table([["Invoice"], ["Line"], ["Barge"], ["Charge"], ["Billed", 1], ["We owe", 1], ["Dispute", 1], ["Why"], ["Your decision"]],
      s.disputed.map(l => `<tr><td>${invLink(l.invoice)}</td><td>${l.line}</td><td>${esc(l.barge)}</td><td>${l.kind}</td><td class="n">${num(l.billed, "Billed", [l])}</td><td class="n">${num(l.owed, "We owe", [l])}</td><td class="n">${num(l.billed - l.owed, "Dispute", [l], "dispute")}</td><td class="why">${esc(l.reasons.join(" "))}</td><td class="dec">${decisionCell(l)}</td></tr>`),
      s.disputed.length ? `<tr><td colspan="4">${disputedInv.length} invoices</td><td class="n">${num(s.disputed.reduce((a, l) => a + l.billed, 0), "Billed on disputed lines", s.disputed)}</td><td class="n">${num(s.disputed.reduce((a, l) => a + l.owed, 0), "Owed on disputed lines", s.disputed)}</td><td class="n">${num(s.dispute, "Dispute", s.disputed, "dispute")}</td><td></td><td></td></tr>` : "");
    renderReview();
    renderTrust(s);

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
    $("prices").innerHTML = Object.keys(state.diesel).sort().slice(-24).map(m => `<span>${mon(m)} $${state.diesel[m].toFixed(3)}</span>`).join("");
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
    const so = $("signoff"); if (so) so.textContent = `Reviewer sign-off: ${decided} of ${ds.length} disputed lines decided.`;
  }
  function setDecision(id, patch) {
    const o = state.decisions[id] || { d: "", note: "", at: "" };
    Object.assign(o, patch, { at: new Date().toISOString() });
    if (!o.d && !o.note) delete state.decisions[id]; else state.decisions[id] = o;
    renderReview();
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
    return `<tr><td>${link(l.invoice, go, "link")}</td><td>${link("line " + l.line, go, "link")}</td><td>${esc(l.barge)}</td><td>${l.kind}</td><td class="n">${link(money(l.billed), go)}</td><td class="n">${l.owed == null ? "unknown" : link(money(l.owed), go)}</td><td>${tag(l.decision)}</td></tr>`;
  }
  const lineTable = (lines, mode) => table([["Invoice"], ["Line"], ["Barge"], ["Charge"], ["Billed", 1], ["We owe", 1], ["Decision"]], lines.map(l => lineRow(l, mode)));
  function showList(title, lines, mode, value) { openTrace(title + (value != null ? `: ${money(value)}` : ""), `<p>${lines.length} source line${lines.length === 1 ? "" : "s"}. Click any line to see it on the invoice.</p>` + lineTable(lines, mode)); }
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
  $("back").onclick = () => { state.history.pop(); const p = state.history[state.history.length - 1]; if (p) openTrace(p.title, p.html, false); };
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
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await (await get("data/results_template.xlsx")).arrayBuffer());
    Engine.fillTemplate(wb, state.res);
    const url = URL.createObjectURL(new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "results_template.xlsx" }); a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  window.__app = state;
  (new URLSearchParams(location.search).has("empty") ? startEmpty() : loadPack()).catch(e => status(e.message, true));
})();
