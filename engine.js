// Pure checking logic: invoices + contracts + AP export + notices + PM log -> results.
(function (g) {
  const R = typeof module !== "undefined" ? require("./data/rules.js") : g.RULES;
  const DAY = 864e5;
  const r2 = x => Math.sign(x) * Math.round((Math.abs(x) + 1e-9) * 100) / 100;
  const money = x => (x < 0 ? "-$" : "$") + Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const ymd = t => new Date(t).toISOString().slice(0, 10);
  const parseDay = s => Date.parse(s + "T00:00:00Z");
  const days = (a, b) => Math.max(0, Math.ceil((b - a) / DAY - 1e-9));
  const sum = (a, f) => r2(a.reduce((s, x) => s + f(x), 0));
  const mon = m => new Date(m + "-15T00:00:00Z").toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

  function evaluate({ invoices, ap = null, notices = [], pm = null, diesel }) {
    const problems = [], seen = new Map(), list = [];
    const problem = (invoice, text, action) => problems.push({ invoice, problem: text, action });

    // Count each invoice once.
    for (const inv of invoices) {
      const prev = seen.get(inv.number);
      if (prev) {
        const same = JSON.stringify(prev.rows.map(r => [r.barge, r.amount])) === JSON.stringify(inv.rows.map(r => [r.barge, r.amount]));
        if (!same) problem(inv.number, `Two different PDFs carry this invoice number (${prev.file} and ${inv.file}). Only the first is counted.`, "Ask Pelican which version is correct.");
        continue;
      }
      seen.set(inv.number, inv); list.push(inv);
    }
    list.sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));

    const lines = [];
    for (const inv of list) {
      const job = R.jobs[inv.contract] || Object.values(R.jobs).find(j => j.dest.test(inv.dest || "")) || null;
      inv.job = job;
      if (job && inv.dest && !job.dest.test(inv.dest)) problem(inv.number, `Contract ${inv.contract} does not match the destination "${inv.dest}".`, "Confirm the job with Pelican before paying.");
      if (!job) problem(inv.number, "The job could not be identified from the contract number or destination.", "Confirm the contract number with Pelican.");
      for (const w of inv.warnings) problem(inv.number, w, "Open the PDF and check this invoice by hand.");
      for (const row of inv.rows) lines.push({ id: `${inv.number}#${row.line}`, inv, row, invoice: inv.number, line: row.line, barge: row.barge, kind: row.kind,
        month: inv.date.slice(0, 7), job, billed: row.amount, owed: row.amount, decision: "Accept", reasons: [], checks: [] });
    }
    const dispute = (l, owed, why) => { l.owed = r2(owed); l.decision = "Dispute"; l.reasons.push(why); };
    const cannot = (l, why) => { l.decision = "Cannot check"; l.owed = null; l.reasons.push(why); };

    // Index of demurrage records, used to cross-check storage and notices.
    const demRows = lines.filter(l => l.kind === "demurrage");
    const placementFor = s => demRows.filter(d => d.barge === s.barge && d.row.dp >= s.row.in - 3600e3 && d.row.dp <= s.row.out + 5 * DAY)
      .sort((a, b) => Math.abs(a.row.dp - s.row.out) - Math.abs(b.row.dp - s.row.out))[0];

    const billedTrips = new Map();
    for (const l of lines) {
      const x = l.row, inv = l.inv;
      if (l.kind === "credit") continue;
      const key = l.kind === "demurrage" ? `D|${x.barge}|${ymd(x.dr)}` : l.kind === "storage" ? `S|${x.barge}|${ymd(x.in)}` : `${l.kind}|${x.barge}|${x.load}`;
      if (billedTrips.has(key)) {
        const first = billedTrips.get(key); l.duplicateOf = first;
        dispute(l, 0, `Billed twice: the same barge trip is already on ${first.invoice} line ${first.line}.`);
        continue;
      }
      billedTrips.set(key, l);

      if (l.kind === "freight" || l.kind === "escalator") {
        const tons = Math.max(x.actual, R.minTons);
        const tonNote = Math.abs(tons - x.tons) > 0.005 ? `Billed tons should be ${tons.toFixed(2)} (actual ${x.actual.toFixed(2)}, minimum ${R.minTons}), not ${x.tons.toFixed(2)}.` : null;
        let rate = null;
        if (l.kind === "freight") {
          const f = R.freight.find(f => f[0].test(inv.origin || "") && f[1].test(inv.dest || ""));
          if (!f) { cannot(l, `No contract freight rate for ${inv.origin} to ${inv.dest}.`); continue; }
          rate = f[2]; l.checks.push(`Contract freight rate ${money(rate)} a ton`);
        } else {
          const f = R.escalator.factor.find(f => f[0].test(inv.origin || ""));
          const m = x.load.slice(0, 7), idx = diesel[m];
          if (!f) { cannot(l, `No fuel factor for origin ${inv.origin}.`); continue; }
          if (idx == null) { cannot(l, `No EIA diesel price saved for ${mon(m)} (the load month). Add it under "Diesel prices".`); continue; }
          rate = r2(Math.max(0, idx - R.escalator.base) * f[1]);
          l.checks.push(`Loaded ${x.load}. EIA index for ${mon(m)} $${idx.toFixed(3)}. (${idx.toFixed(3)} - 2.50) x ${f[1]} = ${money(rate)} a ton`);
        }
        const owed = r2(rate * tons);
        l.checks.push(`${tons.toFixed(2)} billed tons x ${money(rate)} = ${money(owed)}`);
        if (Math.abs(owed - x.amount) > 0.011) {
          const why = [];
          if (Math.abs(rate - x.rate) > 0.0001) {
            let hint = "";
            if (l.kind === "escalator") { const f = R.escalator.factor.find(f => f[0].test(inv.origin)); const other = Object.keys(diesel).find(m => m.slice(0, 4) === x.load.slice(0, 4) && m !== x.load.slice(0, 7) && Math.abs(r2((diesel[m] - 2.5) * f[1]) - x.rate) < 0.001);
              if (other) hint = ` It matches ${mon(other)} diesel, but the barge was loaded in ${mon(x.load.slice(0, 7))}.`; }
            why.push(`${l.kind === "freight" ? "Freight" : "Escalator"} rate billed ${money(x.rate)}, contract rate ${money(rate)}.${hint}`);
          }
          if (tonNote) why.push(tonNote);
          if (!why.length) why.push(`Arithmetic error: ${x.tons.toFixed(2)} x ${money(x.rate)} is not ${money(x.amount)}.`);
          dispute(l, owed, why.join(" "));
        }
      } else if (l.kind === "demurrage") {
        const o = days(x.op, x.or), d = days(x.dp, x.dr);
        // Walk the days in order, origin then destination. A holiday does not use up free time, but once the
        // free days have run out the barge is on demurrage and a holiday is charged like any other day.
        const seq = [...Array.from({ length: o }, (_, k) => ymd(x.op + k * DAY)), ...Array.from({ length: d }, (_, k) => ymd(x.dp + k * DAY))];
        let left = R.demurrage.freeDays, net = 0; const hol = [], holLate = [];
        for (const day of seq) {
          const isHol = R.holidays(+day.slice(0, 4)).includes(day);
          if (left > 0) { if (isHol) hol.push(day); else left--; }
          else { net++; if (isHol) holLate.push(day); }
        }
        const free = R.demurrage.freeDays + hol.length, owed = net * R.demurrage.rate;
        l.checks.push(`Origin ${o} days + destination ${d} days = ${o + d}. Free ${free} (8${hol.length ? " + holiday " + hol.join(", ") + " inside free time" : ""}). Chargeable ${net} x $300 = ${money(owed)}`);
        if (holLate.length) l.checks.push(`Holiday ${holLate.join(", ")} fell after free time ran out, so it is a normal demurrage day.`);
        if (Math.abs(owed - x.amount) > 0.005) {
          const why = [];
          if (o !== x.origDays || d !== x.destDays) why.push(`Day count billed ${x.origDays}+${x.destDays}, timestamps give ${o}+${d}.`);
          if (free !== x.free) why.push(`Free days billed ${x.free}, contract gives ${free}${hol.length ? ` because ${hol.join(", ")} is a holiday inside free time and does not use it up` : ""}.`);
          if (x.rate !== R.demurrage.rate) why.push(`Rate billed ${money(x.rate)}, contract $300.`);
          why.push(net !== x.net ? `Chargeable days should be ${net}, billed ${x.net}.` : `Arithmetic error: ${x.net} chargeable days x $300 is ${money(x.net * 300)}, billed ${money(x.amount)}.`);
          dispute(l, owed, why.join(" "));
        }
      } else if (l.kind === "storage") {
        const stated = days(x.in, x.out); let end = x.out;
        const p = placementFor(l); l.placement = p || null;
        if (p && p.row.dp < x.out) end = p.row.dp;
        const n = days(x.in, end), owed = n * R.storage.rate;
        l.checks.push(`Fleet in ${fmtT(x.in)} to ${end < x.out ? "dock placement " + fmtT(end) : "fleet out " + fmtT(x.out)} = ${n} days x $400 = ${money(owed)}`);
        if (p) l.checks.push(`Cross-check: ${p.invoice} line ${p.line} shows placement at the dock ${fmtT(p.row.dp)}`);
        else l.checks.push("No demurrage record loaded for this barge, so placement could not be cross-checked");
        if (Math.abs(owed - x.amount) > 0.005) {
          const why = [];
          if (end < x.out) why.push(`Storage stops when the barge is placed at the dock (${fmtT(end)}, per ${p.invoice}), but it was billed to ${fmtT(x.out)}.`);
          if (x.days !== stated) why.push(`Billed ${x.days} days, timestamps give ${stated}.`);
          if (x.rate !== R.storage.rate) why.push(`Rate billed ${money(x.rate)}, contract $400.`);
          if (!why.length) why.push("Arithmetic error on the row.");
          dispute(l, owed, why.join(" "));
        }
      }
    }

    // Credit memos reduce the invoice they name.
    for (const l of lines.filter(l => l.kind === "credit")) {
      const x = l.row; l.creditsInvoice = x.ref;
      const target = lines.filter(t => t.invoice === x.ref && t.barge === x.barge && t.kind !== "credit");
      if (!seen.has(x.ref)) { l.reasons.push(`Credit against ${x.ref || "an unnamed invoice"}, which is not loaded.`); problem(l.invoice, `Credit memo names ${x.ref}, which has not been loaded.`, `Load the PDF for ${x.ref} and confirm the credit is applied to it.`); }
      else {
        const t = target.find(t => t.decision === "Dispute" && Math.abs((t.billed - t.owed) + x.amount) < 0.005) || target.find(t => t.duplicateOf) || target.find(t => t.decision === "Dispute") || target[0];
        l.target = t || null; l.month = seen.get(x.ref).date.slice(0, 7); l.job = seen.get(x.ref).job || l.job;
        if (t && t.decision === "Dispute" && Math.abs((t.billed - t.owed) + x.amount) < 0.005) {
          // The credit has already corrected the error, so nothing is left to dispute on either row.
          t.decision = "Accept"; t.owed = t.billed; t.creditedBy = l.invoice;
          t.reasons.push(`Already corrected by credit memo ${l.invoice} (${money(x.amount)}). Nothing more to dispute.`);
          l.reasons.push(`Reverses the double billing on ${x.ref} line ${t.line}.`);
        } else {
          l.reasons.push(`Reduces ${x.ref}.`);
          if (t && t.decision === "Dispute") { const left = r2(t.billed - t.owed + x.amount); t.owed = r2(t.owed - x.amount); t.reasons.push(`Credit ${l.invoice} covers ${money(-x.amount)}; ${money(left)} is still in dispute.`); t.creditedBy = l.invoice; }
          else problem(l.invoice, `Credit of ${money(-x.amount)} against ${x.ref} does not match an error found on that invoice.`, "Apply the credit, and ask Pelican what it corrects.");
        }
      }
    }

    // Notices to the Ascension client.
    for (const l of lines.filter(l => (l.kind === "demurrage" || l.kind === "storage") && l.job && l.job.name === "Ascension")) {
      let rel = null, how = "";
      if (l.kind === "demurrage") { rel = l.row.dr; how = "demurrage record"; }
      else if (l.placement) { rel = l.placement.row.dr; how = l.placement.invoice; }
      else {
        const n = notices.find(n => n.barge === l.barge && parseDay(n.released) >= l.row.out - DAY && parseDay(n.released) <= l.row.out + 20 * DAY);
        const f = lines.find(f => f.kind === "freight" && f.barge === l.barge && f.row.unload && parseDay(f.row.unload) >= l.row.out - DAY && parseDay(f.row.unload) <= l.row.out + 20 * DAY);
        if (n) { rel = parseDay(n.released); how = "notice log"; } else if (f) { rel = parseDay(f.row.unload); how = "freight unload date"; }
      }
      if (rel == null) { l.notice = { ok: false, text: "release date unknown" }; continue; }
      const relDay = parseDay(ymd(rel));
      const n = notices.filter(n => n.barge === l.barge && Math.abs(parseDay(n.released) - relDay) <= 3 * DAY)[0];
      if (!n) l.notice = { ok: false, text: `no written notice for the ${ymd(rel)} release` };
      else {
        const gap = Math.round((parseDay(n.sent) - relDay) / DAY);
        l.notice = { ok: gap <= R.ascension.noticeDays, gap, text: `released ${ymd(rel)} (${how}), notice sent ${n.sent}, ${gap} days` };
        if (parseDay(n.released) !== relDay && l.owed > 0) problem(l.invoice, `Notice log shows ${l.barge} released ${n.released}, but ${how} shows ${ymd(rel)}.`, "Fix the notice log or confirm the release date with Pelican.");
      }
    }

    // Client billing, by month of invoice date.
    const months = [...new Set(["2026-06", "2026-07", "2026-08", ...lines.map(l => l.month)])].sort();
    const billing = [];
    let capUsed = 0;
    for (const m of months) {
      for (const job of Object.values(R.jobs)) {
        const mine = lines.filter(l => l.job === job && l.month === m && l.owed != null);
        // A credit memo follows the charge it refunds: idle time, fuel, or (for freight) neither.
        const kindOf = l => l.kind === "credit" ? (l.target ? l.target.kind : null) : l.kind;
        const idleLines = mine.filter(l => ["demurrage", "storage"].includes(kindOf(l)));
        const escLines = mine.filter(l => kindOf(l) === "escalator");
        const row = { job: `${job.code} ${job.name}`, name: job.name, month: m, idle: 0, fuel: 0, idleLines: [], fuelLines: [], reason: "" };
        const unk = ap ? ap.invoices.filter(a => !seen.has(a.ref) && a.date.slice(0, 7) === m && a.jobCode === job.code) : [];
        if (job.name === "Sabine Pass") {
          const idle = sum(idleLines, l => l.owed), fuel = sum(escLines, l => l.owed);
          row.idle = r2(idle * 1.1); row.fuel = r2(fuel * 1.1); row.idleLines = idleLines; row.fuelLines = escLines;
          row.reason = `Cost plus 10%. Idle time owed ${money(idle)}; escalator owed ${money(fuel)}. Disputed amounts are excluded.`;
        } else if (job.name === "Ascension") {
          const ok = idleLines.filter(l => l.kind === "credit" ? l.target && l.target.notice && l.target.notice.ok : l.notice && l.notice.ok);
          const late = idleLines.filter(l => l.kind !== "credit" && l.owed > 0 && !(l.notice && l.notice.ok));
          row.idle = sum(ok, l => l.owed); row.idleLines = ok; row.lost = late;
          const freight = lines.filter(l => l.job === job && l.month === m && l.kind === "freight" && !l.duplicateOf);
          const tons = r2(freight.reduce((s, l) => s + Math.max(l.row.actual, R.minTons), 0));
          const A = R.ascension, idx = diesel[m];
          let fuelText;
          if (m < A.capFrom) fuelText = "No fuel adjustment before June 2026.";
          else if (idx == null) { fuelText = `No EIA price saved for ${mon(m)}, so the fuel adjustment is not calculated.`; capUsed += tons; }
          else {
            const used = Math.max(0, Math.min(tons, A.capTons - capUsed)); capUsed += tons;
            const hi = (1 + A.band) * A.p1, lo = (1 - A.band) * A.p1;
            const diff = idx > hi ? idx - hi : idx < lo ? idx - lo : 0;
            row.fuel = r2(used * A.galPerTon * diff); row.fuelLines = diff && used ? freight : [];
            row.fuelCalc = { tons, used, idx, hi, lo, diff };
            fuelText = diff === 0 ? `Fuel: P2 $${idx.toFixed(3)} is within 5% of $4.90, so zero.` :
              `Fuel ${diff < 0 ? "credit to client" : "charge"}: ${used.toFixed(2)} t x 1.60 x (${idx.toFixed(3)} - ${(diff > 0 ? hi : lo).toFixed(3)}).`;
            if (used < tons) fuelText += ` 40,000 ton cap: ${used.toFixed(2)} of ${tons.toFixed(2)} t count.`;
          }
          row.reason = `Idle time at cost, only with notice within 7 days${late.length ? `; ${money(sum(late, l => l.owed))} lost to late or missing notice` : ""}. ${fuelText}`;
        } else row.reason = "Lump sum contract: no barge cost can be billed.";
        if (unk.length && job.name !== "Tensas") row.reason += ` Not billed, no PDF: ${unk.map(u => `${u.ref} ${money(u.total)}`).join(", ")}.`;
        row.total = r2(row.idle + row.fuel);
        billing.push(row);
      }
    }

    // AP export checks.
    const unknown = [];
    if (ap) {
      for (const a of ap.invoices) {
        const inv = seen.get(a.ref);
        const entries = a.entries;
        if (entries.length > 1) problem(a.ref, `Entered ${entries.length} times in AP (${entries.map(e => `company ${e.co}, transaction ${e.trans}`).join("; ")}), ${money(a.total)} each. Counted once.`, "Void the extra entry and confirm it has not been paid twice.");
        else if (entries[0].co !== ap.mainCo) problem(a.ref, `Booked under company ${entries[0].co}; most Pelican invoices are in company ${ap.mainCo}.`, "Confirm the company code before payment.");
        if (!inv) {
          unknown.push(a);
          const shared = a.file ? list.find(i => i.file === a.file) : null;
          problem(a.ref, !a.attachId ? `No PDF attached in AP. ${money(a.total)} cannot be checked.` :
            shared ? `The AP attachment points to ${a.file}, which is invoice ${shared.number}, not this one. ${money(a.total)} cannot be checked.` :
            `The PDF ${a.file || "(unmapped)"} for this invoice has not been loaded. ${money(a.total)} cannot be checked.`,
            "Get the correct PDF from Pelican, attach it, and hold payment and client billing until it is checked.");
          continue;
        }
        for (const e of entries) { const t = sum(a.rows.filter(r => r.co === e.co && r.trans === e.trans), r => r.amount); if (Math.abs(t - a.total) > 0.005) problem(a.ref, `AP lines add to ${money(t)}, the AP header says ${money(a.total)}.`, "Correct the AP entry."); }
        if (Math.abs(a.total - inv.total) > 0.005) problem(a.ref, `AP amount ${money(a.total)} differs from the PDF total ${money(inv.total)} by ${money(r2(a.total - inv.total))}.`, "Correct the AP entry to the PDF amount, then deduct any disputed lines.");
        if (a.date !== inv.date) problem(a.ref, `AP invoice date ${a.date} differs from the PDF date ${inv.date}.`, "Correct the AP date.");
        if (inv.job) {
          const bad = a.jobs.filter(j => j && j !== "NULL" && j !== inv.job.code);
          if (bad.length) problem(a.ref, `Coded to job ${bad.join(", ")} in AP, but the PDF is contract ${inv.contract} (${inv.job.code} ${inv.job.name}).`, `Recode to job ${inv.job.code} so the right client is billed.`);
          if (a.jobs.includes("NULL")) problem(a.ref, `Job is blank in AP. The PDF shows contract ${inv.contract}.`, `Fill in job ${inv.job.code} ${inv.job.name}.`);
        }
      }
      for (const inv of list) if (!ap.invoices.some(a => a.ref === inv.number) && inv.date.slice(0, 7) >= ap.from && inv.date.slice(0, 7) <= ap.to)
        problem(inv.number, "PDF received but the invoice is not in the AP export.", "Enter it in AP.");
    }

    // Sabine Pass PM log checks.
    if (pm) {
      const logged = new Set(pm.map(p => p.invoice));
      for (const inv of list) {
        if (!inv.job || inv.job.name !== "Sabine Pass") continue;
        const m = inv.date.slice(0, 7); if (!pm.some(p => p.month === m)) continue;
        const relevant = inv.type === "freight" ? sum(inv.rows.filter(r => r.kind === "escalator"), r => r.amount) : inv.total;
        if (!logged.has(inv.number)) { problem(inv.number, `Missing from the Sabine Pass PM log (${money(relevant)} of ${inv.type === "freight" ? "fuel escalator" : "idle time"}).`, "Tell the project manager, so the client is billed for it."); continue; }
        for (const p of pm.filter(p => p.invoice === inv.number)) {
          if (Math.abs(p.amount - relevant) > 0.005) problem(inv.number, `PM log shows ${money(p.amount)}, the PDF shows ${money(relevant)}.`, "Correct the PM log.");
          const ours = lines.filter(l => l.inv === inv && l.kind !== "credit" && (inv.type !== "freight" || l.kind === "escalator"));
          const over = sum(ours.filter(l => l.decision === "Dispute"), l => l.billed - l.owed);
          if (over > 0.005) problem(inv.number, `PM log includes ${money(over)} that does not follow the barge contract.`, `Log the owed amount, ${money(r2(relevant - over))}, so the client is not overbilled.`);
          if (p.month !== m) problem(inv.number, `PM log lists it in ${mon(p.month)}, the invoice is dated ${mon(m)}.`, "Move it to the right month.");
        }
      }
      for (const p of pm) {
        if (!seen.has(p.invoice)) problem(p.invoice, `On the PM log (${money(p.amount)}) but there is no PDF to support it.`, "Do not bill the client until the PDF is received and checked.");
        if (/storage entered as demurrage/i.test(p.note)) problem(p.invoice, "PM log records this storage invoice as demurrage.", "Log storage separately. It has different contract rules.");
      }
    }

    const order = new Map(); problems.forEach(p => { const k = p.invoice + p.problem; if (!order.has(k)) order.set(k, p); });
    return { invoices: list, lines, billing, months, unknown, problems: [...order.values()].sort((a, b) => a.invoice.slice(5).localeCompare(b.invoice.slice(5))) };
  }

  function fmtT(t) { const s = new Date(t).toISOString(); return `${s.slice(5, 7)}/${s.slice(8, 10)} ${s.slice(11, 16)}`; }

  // AP export: rows are plain arrays, as read from the two tabs.
  function readAP(lineRows, mapRows) {
    const h = lineRows.findIndex(r => r.includes("APRef")); const head = lineRows[h];
    const c = n => head.indexOf(n);
    const files = new Map(mapRows.slice(1).map(r => [String(r[0]), String(r[2])]));
    const by = new Map();
    lineRows.forEach((r, i) => {
      if (i <= h || !r[c("APRef")]) return;
      const ref = String(r[c("APRef")]).trim();
      if (!by.has(ref)) { const att = String(r[c("UniqueAttchID")] ?? "NULL"); by.set(ref, { ref, date: String(r[c("InvDate")]).slice(0, 10), desc: r[c("Description")], total: Number(r[c("InvTotal")]), attachId: att === "NULL" ? null : att, file: files.get(att) || null, jobs: [], rows: [], entries: [] }); }
      const a = by.get(ref); const co = String(r[c("APCo")]), trans = String(r[c("APTrans")]);
      if (!a.entries.some(e => e.co === co && e.trans === trans)) a.entries.push({ co, trans });
      const job = String(r[c("Job")] ?? "NULL").trim(); if (!a.jobs.includes(job)) a.jobs.push(job);
      a.rows.push({ sheetRow: i + 1, co, trans, apLine: r[c("APLine")], job, amount: Number(r[c("GrossAmt")]) });
    });
    const invoices = [...by.values()];
    for (const a of invoices) {
      a.jobCode = a.jobs.find(j => j !== "NULL") || null;
      if (!a.jobCode) { const d = a.desc.toLowerCase(); a.jobCode = /sabin|3108/.test(d) ? "3108.002" : /asc|burnside|3115/.test(d) ? "3115.006" : /tensas|waterproof|3120/.test(d) ? "3120.001" : null; }
    }
    const cos = invoices.map(a => a.entries[0].co);
    const mainCo = cos.sort((a, b) => cos.filter(x => x === b).length - cos.filter(x => x === a).length)[0];
    const ms = invoices.map(a => a.date.slice(0, 7)).sort();
    return { invoices, mainCo, from: ms[0], to: ms[ms.length - 1] };
  }

  function readNotices(csv) {
    return csv.trim().split(/\r?\n/).slice(1).map(l => { const [barge, released, sent] = l.split(",").map(s => s.trim()); return { barge, released, sent }; });
  }

  // sheets: [{name, rows}] from the PM tracker.
  function readPM(sheets) {
    const out = [];
    for (const s of sheets) {
      if (s.name === "Summary") continue;
      for (const r of s.rows) if (/^[A-Z]{2}\d{2}-\d+/.test(String(r[1] || ""))) out.push({ invoice: String(r[1]), month: String(r[0]).slice(0, 7), amount: Number(r[2]), note: String(r[4] || "") });
    }
    return out;
  }

  // Dashboard totals for a set of months. Invoices with a PDF use the PDF; the rest use AP.
  function summarize(res, months) {
    const inP = m => months.includes(m);
    const invs = res.invoices.filter(i => inP(i.date.slice(0, 7)));
    const lines = res.lines.filter(l => inP(l.inv.date.slice(0, 7)));
    const unknown = res.unknown.filter(u => inP(u.date.slice(0, 7)));
    const unread = sum(invs.filter(i => i.type !== "credit"), i => r2(i.total - i.rows.reduce((s, r) => s + r.amount, 0)));
    const disputed = lines.filter(l => l.decision === "Dispute");
    const pending = lines.filter(l => l.decision === "Cannot check");
    return { invs, lines, unknown, disputed, pending, unread,
      billedPdf: sum(invs, i => i.total), unknownAP: sum(unknown, u => u.total), pendingAmt: sum(pending, l => l.billed),
      billed: r2(sum(invs, i => i.total) + sum(unknown, u => u.total)),
      cannot: r2(sum(unknown, u => u.total) + sum(pending, l => l.billed) + unread),
      dispute: sum(disputed, l => l.billed - l.owed),
      owed: sum(lines.filter(l => l.owed != null), l => l.owed),
      billing: res.billing.filter(b => inP(b.month)) };
  }

  // Fill the template without changing its tabs or columns. wb is an ExcelJS workbook of results_template.xlsx.
  function fillTemplate(wb, res) {
    const months = ["2026-06", "2026-07", "2026-08"], s = summarize(res, months);
    const a = wb.getWorksheet("Invoice lines");
    s.disputed.forEach((l, i) => { const row = a.getRow(i + 2); [l.invoice, l.line, l.barge, r2(l.billed), "Dispute", r2(l.owed), l.reasons.join(" ")].forEach((v, k) => row.getCell(k + 1).value = v); [4, 6].forEach(k => row.getCell(k).numFmt = "0.00"); });
    const b = wb.getWorksheet("Client billing");
    for (let n = 2; n <= 10; n++) {
      const row = b.getRow(n), job = String(row.getCell(1).value), mv = row.getCell(2).value, m = (mv instanceof Date ? mv.toISOString() : String(mv)).slice(0, 7);
      const x = s.billing.find(v => v.job === job && v.month === m); if (!x) continue;
      [x.idle, x.fuel, x.total].forEach((v, k) => { row.getCell(k + 3).value = v; row.getCell(k + 3).numFmt = "0.00"; });
      row.getCell(6).value = x.reason;
    }
    const p = wb.getWorksheet("Problems");
    const refs = new Set([...s.invs.map(i => i.number), ...s.unknown.map(u => u.ref)]);
    res.problems.filter(x => refs.has(x.invoice)).forEach((x, i) => { const row = p.getRow(i + 2); [x.invoice, x.problem, x.action].forEach((v, k) => row.getCell(k + 1).value = v); });
    for (const [ws, widths] of [[a, [16, 6, 11, 13, 10, 13, 100]], [b, [24, 10, 15, 13, 13, 120]], [p, [16, 100, 80]]]) {
      widths.forEach((w, i) => ws.getColumn(i + 1).width = w);
      ws.eachRow((row, n) => { if (n > 1) row.eachCell(c => c.alignment = { vertical: "top", wrapText: true }); });
    }
    return wb;
  }

  const api = { evaluate, readAP, readNotices, readPM, summarize, fillTemplate, money, r2 };
  g.Engine = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof window !== "undefined" ? window : global);
