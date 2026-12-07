/* Follow-through: who does what next and how soon, a contact card for each owner, a meeting agenda when one is needed,
   and a log of what was done and how it turned out. Real timings from the log replace the estimates.
   Everything is worked out from the loaded data. The log is saved in this browser only.
   The tool never sends anything itself. */
(() => {
  const ROLES = {
    ceo: { title: "CEO", email: "ceo@example.com" },
    reviewer: { title: "Accounts Reviewer", email: "accounts.reviewer@example.com" },
    accounts: { title: "Accounts Manager", email: "accounts.manager@example.com" },
    pm: { title: "Project Manager", email: "project.manager@example.com" },
  };
  // Priority: Now, This week or Later. Days are starting estimates, replaced by our own average once 3 of a type are done.
  // Only the dispute figure comes from a benchmark (APQC median of 5 days to resolve an invoice error).
  const PRI = ["Now", "This week", "Later"];
  const DAYS = { dispute: 5, missing: 5, pending: 2, double: 1, problems: 14, bill: 3, pmlog: 2, notices: 7, cap: 14, meeting: 3 };
  const BIG = 5000;
  const KIND = { escalator: "fuel escalator", freight: "freight", demurrage: "demurrage", storage: "storage", credit: "credit" };
  const OUTCOMES = { dispute: ["Credited in full", "Credited in part", "Refused by Pelican"], other: ["Completed", "Partly done", "Could not be done"] };
  const DAY = 864e5;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window: keep it for this visit only */ } };
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  let log = load("bbc.actions", []), contacts = load("bbc.contacts", {}), items = [], ctx = null, open = null, meeting = null, clearArmed = false;
  const when = t => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

  function build(s) {
    const { state, money, r2 } = ctx, out = [];
    const refs = new Set([...s.invs.map(i => i.number), ...s.unknown.map(u => u.ref)]);
    const add = a => { const x = { invoices: [], amount: null, detail: [], ...a }; const t = timing(x.id.split("-")[0]);
      out.push({ ...x, type: x.id.split("-")[0], days: t.days, actual: t.n, key: [x.id, x.amount, ...x.invoices].join("|") }); };
    const apLine = u => ({ ap: u, billed: u.total });

    for (const kind of [...new Set(s.disputed.map(l => l.kind))]) {
      const ls = s.disputed.filter(l => l.kind === kind), v = r2(ls.reduce((a, l) => a + l.billed - l.owed, 0));
      const per = [...new Set(ls.map(l => l.invoice))].map(n => [n, r2(ls.filter(l => l.invoice === n).reduce((a, l) => a + l.billed - l.owed, 0))]).sort((a, b) => b[1] - a[1]);
      const share = s.dispute ? Math.round(v / s.dispute * 100) : 0;
      const dues = ls.map(l => ({ n: l.invoice, d: ctx.dueInfo(l.inv) })).filter(x => x.d);
      const upcoming = dues.filter(x => !x.d.late).sort((a, b) => a.d.left - b.d.left)[0];
      const oldest = dues.filter(x => x.d.late).sort((a, b) => a.d.left - b.d.left)[0];
      const when = upcoming ? (upcoming.d.left ? `pay date in ${plural(upcoming.d.left, "day")}` : "pay date today") : oldest ? `due ${plural(-oldest.d.left, "day")} ago` : "";
      const step = upcoming ? `${upcoming.n} is due ${upcoming.d.date}. Send the dispute before then, pay what we owe and hold back the disputed part.`
        : oldest ? `The oldest, ${oldest.n}, was due ${oldest.d.date}. Within 1 day, confirm if it was paid. Paid: ask Pelican for a credit. Not paid: pay what we owe and hold back the disputed part.` : "";
      add({ id: `dispute-${kind}`, role: "reviewer", when, check: step, pri: upcoming && upcoming.d.soon ? "Now" : v >= BIG || share >= 50 ? "This week" : "Later", amount: v, invoices: per.map(p => p[0]),
        short: `Dispute ${KIND[kind] || kind}: ${money(v)}`,
        title: `Dispute ${money(v)} of ${KIND[kind] || kind} charges with Pelican (${plural(per.length, "invoice")}${share < 100 ? `, ${share}% of all disputes` : ""})`,
        ask: "Please review these and send the dispute to Pelican River Towing. Each invoice has a draft dispute note on the Invoices page.",
        detail: per.map(([n, a]) => `${n}: ${money(a)}`),
        show: () => ctx.showList(`${KIND[kind] || kind} disputes`, ls, "dispute", v) });
    }
    if (s.unknown.length) add({ id: "missing", role: "accounts", pri: "This week", amount: s.unknownAP, invoices: s.unknown.map(u => u.ref),
      short: `${plural(s.unknown.length, "missing PDF")}: ${money(s.unknownAP)}`,
      title: `Hold ${money(s.unknownAP)} and get ${plural(s.unknown.length, "missing PDF")} from Pelican`,
      ask: "Please hold payment and ask Pelican for these PDFs. We cannot check them or bill them to a client yet.",
      detail: s.unknown.map(u => `${u.ref}: ${money(u.total)}`),
      show: () => ctx.showList("No PDF to check", s.unknown.map(apLine), null, s.unknownAP) });
    if (s.pending.length) add({ id: "pending", role: "accounts", pri: "This week", amount: s.pendingAmt, invoices: [...new Set(s.pending.map(l => l.invoice))],
      short: `Missing data: ${money(s.pendingAmt)}`,
      title: `Add the missing data for ${plural(s.pending.length, "line")} (${money(s.pendingAmt)})`,
      ask: "These lines cannot be checked until the missing data is added.",
      detail: s.pending.map(l => `${l.invoice} line ${l.line}: ${l.reasons.join(" ")}`),
      show: () => ctx.showList("Lines missing data", s.pending, null, s.pendingAmt) });
    for (const a of (state.ap ? state.ap.invoices : []).filter(a => a.entries.length > 1 && refs.has(a.ref))) add({ id: "double", role: "accounts", pri: "Now", amount: a.total, invoices: [a.ref],
      short: `${a.ref} entered twice: ${money(a.total)}`,
      title: `Check ${a.ref} is not paid twice: ${money(a.total)} is entered ${a.entries.length} times`,
      ask: "Please void the extra entry in AP and confirm only one payment goes out.",
      check: "The data does not show what has been paid. Check the payment record first.",
      show: () => { const i = state.res.invoices.find(i => i.number === a.ref); i ? ctx.showList(a.ref, state.res.lines.filter(l => l.inv === i)) : ctx.showAP(a); } });
    const probs = state.res.problems.filter(p => refs.has(p.invoice));
    if (probs.length) add({ id: "problems", role: "accounts", pri: "Later", invoices: [...new Set(probs.map(p => p.invoice))],
      short: `Fix ${plural(probs.length, "data problem")}`,
      title: `Fix ${plural(probs.length, "data problem")} in AP and the project log`,
      ask: "Please correct these at the source. The Data problems page lists each one and what to do.",
      show: () => { location.hash = "problems"; } });

    const billable = r2(s.billing.reduce((a, b) => a + b.total, 0));
    if (billable) add({ id: "bill", role: "pm", pri: "Now", check: "The data does not show what has already been billed. Check before billing again.", amount: billable,
      short: `Bill clients: ${money(billable)}`,
      title: `Bill clients ${money(billable)}`,
      ask: "Please include these barge costs in the client billing.",
      detail: [...new Set(s.billing.map(b => b.name))].map(n => `${n}: ${money(r2(s.billing.filter(b => b.name === n).reduce((a, b) => a + b.total, 0)))}`),
      show: () => ctx.showBilling("All client billing", s.billing) });
    const missingLog = probs.filter(p => p.problem.startsWith("Missing from the Sabine Pass PM log"));
    if (missingLog.length) add({ id: "pmlog", role: "pm", pri: "This week", invoices: missingLog.map(p => p.invoice),
      short: `Sabine log gap: ${missingLog.length === 1 ? missingLog[0].invoice : plural(missingLog.length, "invoice")}`,
      title: `Add ${missingLog.map(p => p.invoice).join(", ")} to the Sabine Pass log so the client is billed`,
      ask: "These are on Pelican's invoices but missing from the project log.",
      detail: missingLog.map(p => `${p.invoice}: ${p.problem}`),
      show: () => ctx.showList("Missing from the Sabine Pass log", state.res.lines.filter(l => missingLog.some(p => p.invoice === l.invoice))) });
    const lost = s.billing.flatMap(b => b.lost || []);
    if (lost.length) { const v = r2(lost.reduce((a, l) => a + l.owed, 0));
      add({ id: "notices", role: "pm", pri: "Now", amount: v, invoices: [...new Set(lost.map(l => l.invoice))],
        short: `Late Ascension notices: ${money(v)}`,
        title: `Send Ascension notices within 7 days: ${money(v)} could not be billed`,
        ask: "Written notice was late or missing. Please send each notice within 7 days of the barge being released.",
        detail: lost.map(l => `${l.invoice} ${l.barge}: ${money(l.owed)}${l.notice ? ` (${l.notice.text})` : ""}`),
        show: () => ctx.showList("Not billable: notice late or missing", lost) }); }
    const cap = s.billing.find(b => b.fuelCalc && b.fuelCalc.used < b.fuelCalc.tons);
    if (cap) add({ id: "cap", role: "ceo", pri: "Later", invoices: [],
      short: "Ascension fuel cap used up",
      title: "Ascension has used up its 40,000 ton fuel cap, so later fuel changes cannot be billed to them",
      ask: "Please factor this into the Ascension forecast: from here on, Bayou Ridge carries the fuel price change, up or down.",
      show: () => ctx.showBilling("Ascension, month the cap was reached", [cap]) });
    return out;
  }

  // Days to allow for a type of action: our own average once there are 3 finished ones, otherwise the estimate.
  function timing(type) {
    const done = log.filter(e => e.type === type && e.status === "Done" && Number.isFinite(e.days));
    return done.length >= 3 ? { days: Math.max(1, Math.round(done.reduce((a, e) => a + e.days, 0) / done.length)), n: done.length } : { days: DAYS[type] || 5, n: 0 };
  }
  const overdue = e => e.status !== "Done" && e.due && Date.now() > Date.parse(e.due);
  const day = t => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric" });
  const lastFor = a => [...log].reverse().find(e => e.key === a.key);
  const chip = a => { const e = lastFor(a); if (!e) return "";
    return e.status === "Done" ? `<span class="chip done">Done: ${esc(e.outcome || "")}</span>` : overdue(e) ? `<span class="chip late">Overdue since ${day(e.due)}</span>` : `<span class="chip">Open, due ${day(e.due)}</span>`; };
  const priTag = p => `<span class="pri p${PRI.indexOf(p)}">${p}</span>`;
  const sortItems = list => [...list].sort((a, b) => PRI.indexOf(a.pri) - PRI.indexOf(b.pri) || (b.amount || 0) - (a.amount || 0));

  function box(list, withOwner) {
    if (!list.length) return `<div class="empty">Nothing to do for this period.</div>`;
    return `<ul class="todo">${sortItems(list).map(a => `<li>${priTag(a.pri)}<div class="tt">${ctx.link(esc(a.title), a.show, "tl")}${chip(a)}<div class="why">Allow about ${plural(a.days, "day")} (${a.actual ? `our average over ${a.actual}` : "estimate"})${a.when ? `. ${esc(a.check)}` : ""}</div></div>${withOwner ? `<span class="owner">${ROLES[a.role].title}</span>` : ""}<button class="sm" data-notify="${items.indexOf(a)}">${a.role === "ceo" ? "Open" : "Notify"}</button></li>`).join("")}</ul>`;
  }

  // Right of the CEO's two questions: what needs attention, by urgency. The full list sits further down.
  const OWNER = { reviewer: "Reviewer", accounts: "Accounts", pm: "PM", ceo: "CEO" };
  function needsYou() {
    if (!items.length) return "";
    const row = a => { const e = lastFor(a), st = !e ? "" : e.status === "Done" ? "done" : overdue(e) ? "late" : "open";
      return `<li class="${st}">${ctx.link(esc(a.short), a.show, "tl")}<span>${st === "done" ? "Done \u2713" : `${st === "late" ? "Overdue. " : ""}${OWNER[a.role]}, ${plural(a.days, "day")}${a.when ? `, ${a.when}` : ""}`}</span></li>`; };
    const lane = (p, i, max) => { const list = sortItems(items).filter(a => a.pri === p);
      return list.length ? `<h3 class="l${i}">${p}</h3><ul>${list.slice(0, max).map(row).join("")}</ul>${list.length > max ? `<a class="jump" href="#overview" data-jump>${list.length - max} more</a>` : ""}` : ""; };
    const later = items.filter(a => a.pri === "Later").length;
    return `<div class="card needs"><div class="card-h"><h2>Needs you</h2></div>${lane("Now", 0, 3)}${lane("This week", 1, 3)}
      <div class="needs-f"><a class="jump" href="#overview" data-jump>${later ? `${plural(later, "later item")} and full list` : "Full list and notify"} \u2193</a>
      ${meeting ? `<button class="sm" data-agenda title="${esc(meeting.why)}">Meeting agenda</button>` : ""}
      <span class="why">${meeting ? `Suggested: ${esc(meeting.topic.toLowerCase())}. ` : ""}Days are estimates.</span></div></div>`;
  }

  // A meeting is suggested only when something calls for one: a repeated, large billing error, or a missed target date.
  function buildMeeting(s) {
    const { money, r2 } = ctx, late = log.filter(overdue);
    const kinds = [...new Set(s.disputed.map(l => l.kind))].map(k => { const ls = s.disputed.filter(l => l.kind === k);
      return { k, ls, invs: [...new Set(ls.map(l => l.invoice))], v: r2(ls.reduce((a, l) => a + l.billed - l.owed, 0)) }; })
      .filter(x => x.invs.length > 1 && x.v >= BIG).sort((a, b) => b.v - a.v);
    const top = kinds[0];
    if (!top && !late.length) return null;
    const topic = top ? `${KIND[top.k].replace(/^./, c => c.toUpperCase())} billing errors` : "Overdue barge billing actions";
    const why = [top ? `The same type of error is on ${plural(top.invs.length, "invoice")}, worth ${money(top.v)}.` : "", late.length ? `${plural(late.length, "action")} past the target date.` : ""].filter(Boolean).join(" ");
    const points = [];
    if (top) points.push(["What happened", top.invs.map(n => `${n}: ${top.ls.find(l => l.invoice === n).reasons[0]}`)],
      ["Decide today", [`Send Pelican one dispute covering ${top.invs.length === 2 ? "both invoices" : `all ${top.invs.length} invoices`} (${money(top.v)}).`, "Hold the disputed amount until Pelican answers."]],
      ["Stop it happening again", ["Ask Pelican how they work out this charge and agree the correct method in writing.", "Check this charge on every new invoice before approval."]]);
    if (late.length) points.push(["Overdue", late.map(e => `${e.action} (${e.owner}, due ${day(e.due)})`)]);
    points.push(["Close", ["Name one owner and one date for each decision. Record the outcome in the Action log."]]);
    const text = [`Meeting: ${topic} (20 minutes)`, "With: CEO, Accounts Manager, Accounts Reviewer", `Why: ${why}`, "",
      ...points.flatMap(([h, list], i) => [`${i + 1}. ${h}`, ...list.map(x => `   - ${x}`)])].join("\n");
    return { topic, why, text, kind: top ? top.k : null, invoices: top ? top.invs : [], amount: top ? top.v : null, key: ["meeting", topic, top ? top.v : late.length].join("|") };
  }

  function render(context, s) {
    ctx = context; items = build(s); meeting = buildMeeting(s);
    $("topact").innerHTML = needsYou();
    $("todo-all").innerHTML = box(items, true);
    document.querySelectorAll("[data-todo]").forEach(el => {
      const mine = items.filter(a => a.role === el.dataset.todo);
      el.innerHTML = mine.length ? `<div class="card"><div class="card-h"><h2>Your to do: ${ROLES[el.dataset.todo].title}</h2></div>${box(mine)}</div>` : "";
    });
    renderLog();
  }

  function renderLog() {
    const { money, table, state, DEC } = ctx;
    const done = log.filter(e => e.status === "Done"), recovered = done.reduce((a, e) => a + (e.recovered || 0), 0);
    const timed = done.filter(e => Number.isFinite(e.days));
    $("learned").innerHTML = `<div class="rrow"><span class="stat n"><b>${log.length - done.length}</b> open</span><span class="stat p"><b>${log.filter(overdue).length}</b> overdue</span><span class="stat a"><b>${done.length}</b> done</span><span class="stat a">Recovered <b>${money(recovered)}</b></span><span class="stat h">${timed.length ? `Average <b>${(timed.reduce((a, e) => a + e.days, 0) / timed.length).toFixed(1)}</b> days to finish` : "No real timings yet"}</span></div>`;
    const rows = log.map((e, i) => ({ e, i })).reverse().map(({ e, i }) => `<tr><td>${when(e.at)}</td><td>${esc(e.action)}${e.note ? `<div class="why">Note: ${esc(e.note)}</div>` : ""}<div class="why">${esc(e.invoices.join(", "))}</div></td><td>${esc(e.owner)}</td><td class="n">${e.amount == null ? "" : money(e.amount)}</td><td>${esc(e.priority)}</td><td>${e.due ? day(e.due) : ""}${overdue(e) ? ' <span class="chip late">Overdue</span>' : ""}</td><td>${e.status === "Done" ? `<b>${esc(e.outcome || "Done")}</b><div class="why">${[Number.isFinite(e.days) ? `${plural(e.days, "day")} taken` : "", e.recovered ? `${money(e.recovered)} recovered` : "", e.learned ? `Learned: ${e.learned}` : ""].filter(Boolean).map(esc).join(". ")}</div><button class="sm" data-reopen="${i}">Reopen</button>` : `<button class="sm" data-done="${i}">Mark done</button>`}</td></tr>`);
    $("actionlog").innerHTML = table([["Recorded"], ["Action"], ["Owner"], ["Amount", 1], ["Priority"], ["Due"], ["Outcome"]], rows);
    const lessons = done.filter(e => e.learned);
    $("lessons").innerHTML = lessons.length ? `<ul class="steps">${[...lessons].reverse().map(e => `<li>${esc(e.learned)} <span class="why">(${esc(e.action)}: ${esc(e.outcome)})</span></li>`).join("")}</ul>` : `<p class="muted">Nothing yet. When an action is marked done, write what you learned and it appears here.</p>`;
    const decided = Object.entries(state.decisions);
    $("decisionlog").innerHTML = table([["When"], ["Invoice line"], ["Decision"], ["Why"], ["By"]],
      decided.map(([id, d]) => `<tr><td>${when(d.at)}</td><td>${esc(id.replace("#", " line "))}</td><td>${esc(DEC[d.d] || "Note only")}</td><td>${esc(d.note)}</td><td>${esc(state.reviewer)}</td></tr>`));
    const n = log.length - done.length;
    $("nb-log").textContent = n || "";
    $("clearlog").textContent = clearArmed ? "Click again to clear" : "Clear log";
  }

  const record = (a, extra) => {
    const at = Date.now();
    log.push({ at: new Date(at).toISOString(), by: ctx.state.reviewer, due: new Date(at + a.days * DAY).toISOString(), status: "Open", ...extra, key: a.key, type: a.type, invoices: a.invoices, amount: a.amount });
    save("bbc.actions", log); ctx.refresh();
  };

  function agendaCard() {
    $("ptitle2").textContent = `Meeting: ${meeting.topic}`;
    $("pbody").innerHTML = `<p class="why">20 minutes, with the Accounts Manager and Accounts Reviewer. Written from the loaded invoices; edit before you share it.</p>
      <label>Agenda<textarea id="p-msg" rows="15">${esc(meeting.text)}</textarea></label>
      <div class="prow"><button data-copyagenda>Copy agenda</button><button class="primary" data-recordmeeting>Record meeting as an action</button></div>
      <p class="why" id="p-say">Nothing is sent or booked by this tool.</p>`;
    $("person").showModal();
  }

  function outcomeCard(i) {
    const e = log[i], isDispute = e.type === "dispute";
    $("ptitle2").textContent = "What happened?";
    $("pbody").innerHTML = `<div class="pact"><b>${esc(e.action)}</b></div>
      <label>Outcome<select id="o-out">${OUTCOMES[isDispute ? "dispute" : "other"].map(o => `<option>${o}</option>`).join("")}</select></label>
      <div class="pgrid"><label>Days it took<input id="o-days" type="number" min="0" step="1" value="${Math.max(0, Math.round((Date.now() - Date.parse(e.at)) / DAY))}"></label>${isDispute ? `<label>Amount recovered ($)<input id="o-rec" type="number" min="0" step="0.01" placeholder="0.00"></label>` : ""}</div>
      <label>What did we learn?<input id="o-learn" placeholder="So the next person does not have to work it out again"></label>
      <div class="prow"><button class="primary" data-saveoutcome="${i}">Save outcome</button></div>`;
    $("person").showModal();
  }

  function card(a) {
    open = a;
    const role = ROLES[a.role], c = contacts[a.role] || {};
    const message = [`Hello,`, "", a.ask, "", a.title, ...a.detail.map(d => `- ${d}`), "", "Thank you"].join("\n");
    $("ptitle2").textContent = role.title;
    $("pbody").innerHTML = `<p class="why">Placeholder contact. Add the real details; they are saved in this browser only.</p>
      <div class="pgrid"><label>Email<input id="p-email" type="email" value="${esc(c.email || role.email)}"></label><label>Phone<input id="p-phone" type="tel" value="${esc(c.phone || "")}" placeholder="Add phone number"></label></div>
      <div class="pact"><b>${esc(a.title)}</b><div class="why">${a.pri}. Allow about ${plural(a.days, "day")} (${a.actual ? `our average over ${a.actual}` : "estimate"}).${a.check ? " " + esc(a.check) : ""}</div></div>
      <div class="prow">Priority ${PRI.map(p => `<label><input type="radio" name="p-pri" value="${p}"${a.pri === p ? " checked" : ""}> ${p}</label>`).join("")}</div>
      <label>Message<textarea id="p-msg" rows="8">${esc(message)}</textarea></label>
      <label>Note for the log<input id="p-note" placeholder="Anything the next person should know"></label>
      <div class="prow"><button data-mail>Open email draft</button><button class="primary" data-record>Record action</button></div>
      <p class="why" id="p-say">Nothing is sent by this tool. The draft opens in your own email app.</p>`;
    $("person").showModal();
  }

  const priority = () => document.querySelector('input[name="p-pri"]:checked').value;
  function csv() {
    const q = v => { let t = String(v ?? ""); if (/^[=+\-@]/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; };
    const head = ["recorded_at", "recorded_by", "action", "owner", "invoices", "amount", "priority", "due", "status", "note", "outcome", "days_taken", "amount_recovered", "learned", "done_at"];
    return "﻿" + [head, ...log.map(e => [e.at, e.by, e.action, e.owner, e.invoices.join(" "), e.amount ?? "", e.priority, e.due, e.status, e.note, e.outcome, e.days, e.recovered, e.learned, e.doneAt])].map(r => r.map(q).join(",")).join("\r\n");
  }

  document.addEventListener("click", e => {
    const t = e.target;
    if (t.closest("[data-jump]")) { e.preventDefault(); $("todo-card").scrollIntoView({ behavior: "smooth" }); return; }
    const n = t.closest("[data-notify]"); if (n) { card(items[+n.dataset.notify]); return; }
    if (t.closest("[data-mail]")) {
      const subject = `${priority() === "Now" ? "Urgent: " : ""}${open.title}`;
      location.href = `mailto:${encodeURIComponent($("p-email").value).replace("%40", "@")}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent($("p-msg").value.slice(0, 1500))}`;
      $("p-say").textContent = "Draft opened in your email app. It is not sent until you press send there.";
      return;
    }
    if (t.closest("[data-record]")) {
      t.closest("[data-record]").disabled = true;
      $("p-say").textContent = "Recorded in the Action log.";
      record(open, { action: open.title, owner: ROLES[open.role].title, priority: priority(), note: $("p-note").value.trim() });
      return;
    }
    if (t.closest("[data-agenda]")) { agendaCard(); return; }
    if (t.closest("[data-copyagenda]")) {
      const ta = $("p-msg"), say = m => $("p-say").textContent = m;
      const byHand = () => { ta.select(); say(document.execCommand("copy") ? "Copied." : "Select the text and copy it by hand."); };
      navigator.clipboard ? navigator.clipboard.writeText(ta.value).then(() => say("Copied."), byHand) : byHand();
      return;
    }
    if (t.closest("[data-recordmeeting]")) {
      t.closest("[data-recordmeeting]").disabled = true;
      $("p-say").textContent = "Recorded in the Action log.";
      record({ ...meeting, type: "meeting", days: timing("meeting").days }, { action: `Meeting: ${meeting.topic}`, owner: ROLES.accounts.title, priority: "This week", note: "" });
      return;
    }
    const d = t.closest("[data-done]"); if (d) { outcomeCard(+d.dataset.done); return; }
    const so = t.closest("[data-saveoutcome]"); if (so) {
      const x = log[+so.dataset.saveoutcome], days = $("o-days").value;
      Object.assign(x, { status: "Done", doneAt: new Date().toISOString(), outcome: $("o-out").value, days: days === "" ? null : Math.max(0, Math.round(+days)), recovered: $("o-rec") ? Math.max(0, +$("o-rec").value || 0) : 0, learned: $("o-learn").value.trim() });
      save("bbc.actions", log); $("person").close(); ctx.refresh(); return;
    }
    const re = t.closest("[data-reopen]"); if (re) { Object.assign(log[+re.dataset.reopen], { status: "Open", outcome: "", days: null, recovered: 0, learned: "", doneAt: "" }); save("bbc.actions", log); ctx.refresh(); return; }
    if (t.closest("[data-logcsv]")) { ctx.download("action_log.csv", csv(), "text/csv;charset=utf-8"); return; }
    if (t.closest("#clearlog")) { if (clearArmed) { log = []; save("bbc.actions", log); } clearArmed = !clearArmed; ctx.refresh(); return; }
    if (t.closest("#pclose")) $("person").close();
  });
  document.addEventListener("change", e => {
    if (!open || !["p-email", "p-phone"].includes(e.target.id)) return;
    contacts[open.role] = { email: $("p-email").value.trim(), phone: $("p-phone").value.trim() };
    save("bbc.contacts", contacts);
  });

  window.Actions = { render, refreshLog: () => ctx && renderLog() };
})();
