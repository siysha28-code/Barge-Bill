// Turns positioned text (from the PDF text layer or from OCR) into a structured invoice.
(function (g) {
  const num = s => Number(String(s).replace(/[$,\s]/g, ""));
  const isoDate = s => { const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/); if (!m) return null;
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`; };
  const stamp = (mm, dd, yy, hh, mi) => Date.UTC(+yy, +mm - 1, +dd, +hh, +mi);

  const DATE = "(\\d\\d?/\\d\\d?/\\d{4})";
  const MONEY = "-?\\$?\\s?-?([\\d,]+\\.\\d\\d)";
  const BARGE = "([A-Z]{3}\\s?\\d{3,5}[a-z]?)";
  const reFreight = new RegExp(`^${BARGE}\\s+${DATE}\\s+(?:${DATE}\\s+)?(Escalator\\s+)?\\$\\s?([\\d.,]+)\\s+([\\d,]+\\.\\d+)\\s+([\\d,]+\\.\\d+)\\s+\\$\\s?([\\d,]+\\.\\d\\d)`, "i");
  const reStorage = new RegExp(`^${BARGE}\\s+${DATE}\\s+(\\d\\d?:\\d\\d)\\s+${DATE}\\s+(\\d\\d?:\\d\\d)\\s+(\\S{1,3}(?:\\s\\S{1,2})?)\\s+\\$\\s?([\\d,.]+)\\s+\\$\\s?([\\d,]+\\.\\d\\d)`);
  const T = "(\\d\\d/\\d\\d)\\s+(\\d\\d:\\d\\d)";
  const reDem = new RegExp(`^${BARGE}\\s+(.+?)\\s+${T}\\s+${T}\\s+${T}\\s+${T}\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+\\$\\s?([\\d,.]+)\\s+\\$\\s?([\\d,]+\\.\\d\\d)`);

  function parseInvoice(lines, meta) {
    const all = lines.map(l => l.text).join("\n");
    const grab = re => { const m = all.match(re); return m ? m[1].trim() : null; };
    const inv = {
      file: meta.file, ocr: !!meta.ocr, rows: [], warnings: [],
      number: grab(/Number:\s*([A-Z]{2}\d{2}-\d{4,8})/i) || grab(/\b((?:FR|DA|DS|CM)\d{2}-\d{4,8})\b/),
      date: isoDate(grab(/Date:\s*(\d\d?\/\d\d?\/\d{2,4})/i) || ""),
      terms: +grab(/Net\s*Due\s*in\s*(\d{1,3})\s*Days/i) || null,
      typeText: grab(/Type:\s*(All Purpose Demurrage|Demurrage|Freight|Storage|Credit Memo)/i),
      contract: grab(/Contract\s*(?:No\.?)?:?\s*(5\d{4})/i),
      origin: grab(/Origin:\s*(.+?)(?:\s{2,}|\s+Dest|\n)/i),
      dest: grab(/Dest\.?:\s*([^\n]+)/i),
      total: null,
    };
    if (!inv.number) throw new Error("No invoice number found. Is this a Pelican River Towing invoice?");
    if (!inv.date) throw new Error(`${inv.number}: no invoice date found`);
    const prefix = inv.number.slice(0, 2).toUpperCase();
    const t = (inv.typeText || "").toLowerCase();
    inv.type = t.includes("credit") || prefix === "CM" ? "credit" : t.includes("demurrage") || prefix === "DA" ? "demurrage" :
      t.includes("storage") || prefix === "DS" ? "storage" : "freight";
    if (!inv.dest) inv.dest = grab(/Storage at (.+?) fleet/i);

    if (inv.type === "credit") {
      const ref = grab(/Reference invoice:\s*([A-Z]{2}\d{2}-\d{4,8})/i);
      const amt = grab(/Credit amount:\s*-?\s*\$?\s*-?([\d,]+\.\d\d)/i);
      const barge = grab(/Barge\s+([A-Z]{3}\d{3,5}[a-z]?)/);
      const rel = grab(/released\s+(\d\d\/\d\d\/\d{4})/i);
      if (!amt) throw new Error(`${inv.number}: credit amount not found`);
      const line = lines.find(l => /Credit amount/i.test(l.text));
      const why = lines.filter(l => /Barge |reverses/i.test(l.text)).map(l => l.text).join(" ");
      inv.total = -num(amt);
      inv.rows.push({ kind: "credit", barge: barge || "", ref, released: rel ? isoDate(rel) : null, amount: -num(amt), note: why, box: line.box, page: line.page });
    } else {
      const invYear = +inv.date.slice(0, 4), invMonth = +inv.date.slice(5, 7);
      for (const l of lines) {
        const s = l.text.replace(/\|/g, " ").replace(/\s+/g, " ").trim();
        let m;
        if (inv.type === "freight" && (m = s.match(reFreight))) {
          inv.rows.push({ kind: m[4] ? "escalator" : "freight", barge: m[1].replace(/\s/g, ""), load: isoDate(m[2]), unload: m[3] ? isoDate(m[3]) : null,
            rate: num(m[5]), actual: num(m[6]), tons: num(m[7]), amount: num(m[8]), box: l.box, page: l.page });
        } else if (inv.type === "storage" && (m = s.match(reStorage))) {
          const at = (d, h) => { const [mm, dd, yy] = d.split("/"), [H, M] = h.split(":"); return stamp(mm, dd, yy, H, M); };
          let billedDays = +m[6];
          if (!/^\d+$/.test(m[6])) { billedDays = num(m[8]) / num(m[7]); inv.warnings.push(`Days on the ${m[1]} row could not be read; taken as amount divided by rate (${billedDays}).`); }
          inv.rows.push({ kind: "storage", barge: m[1].replace(/\s/g, ""), in: at(m[2], m[3]), out: at(m[4], m[5]), days: billedDays, rate: num(m[7]), amount: num(m[8]), box: l.box, page: l.page });
        } else if (inv.type === "demurrage" && (m = s.match(reDem))) {
          const at = (d, h) => { const [mm, dd] = d.split("/"), [H, M] = h.split(":"); const y = +mm > invMonth + 1 ? invYear - 1 : invYear; return stamp(mm, dd, y, H, M); };
          inv.rows.push({ kind: "demurrage", barge: m[1].replace(/\s/g, ""), originName: m[2], op: at(m[3], m[4]), or: at(m[5], m[6]), dp: at(m[7], m[8]), dr: at(m[9], m[10]),
            origDays: +m[11], destDays: +m[12], total: +m[13], free: +m[14], net: +m[15], rate: num(m[16]), amount: num(m[17]), box: l.box, page: l.page });
        } else if (/^[A-Z]{3}\d{3,5}[a-z]?\s.*\$/.test(s)) {
          inv.warnings.push(`A barge row could not be read: "${s}"`);
        }
      }
      const totals = [...all.matchAll(/(?:Total|Invoice Amount):?[^$\n]*\$\s?([\d,]+\.\d\d)/gi)].map(x => num(x[1]));
      inv.total = totals.length ? totals[totals.length - 1] : null;
      const sum = inv.rows.reduce((a, r) => a + r.amount, 0);
      if (!inv.rows.length) inv.warnings.push("No invoice rows could be read.");
      if (inv.total == null) { inv.warnings.push("Invoice total not found."); inv.total = Math.round(sum * 100) / 100; }
      else if (Math.abs(sum - inv.total) > 0.005) inv.warnings.push(`Rows add to ${sum.toFixed(2)} but the invoice total is ${inv.total.toFixed(2)}.`);
    }
    inv.rows.forEach((r, i) => r.line = i + 1);
    return inv;
  }

  // items: [{str,x,y,h,w,page}] with y measured from the top of the page, as fractions of page size.
  function toLines(items) {
    const sorted = items.filter(i => i.str.trim()).sort((a, b) => a.page - b.page || a.y - b.y);
    const lines = [];
    for (const it of sorted) {
      const last = lines[lines.length - 1];
      if (last && last.page === it.page && Math.abs(it.y - last.y) < Math.max(it.h, 0.006) * 0.6) { last.items.push(it); }
      else lines.push({ page: it.page, y: it.y, items: [it] });
    }
    return lines.map(l => {
      l.items.sort((a, b) => a.x - b.x);
      let text = "", end = null;
      for (const i of l.items) { text += end == null ? i.str : (i.x - end > 0.025 ? "  " : " ") + i.str; end = i.x + i.w; }
      const top = Math.min(...l.items.map(i => i.y - i.h)), bottom = Math.max(...l.items.map(i => i.y));
      return { text, page: l.page, box: { top, bottom } };
    });
  }

  const api = { parseInvoice, toLines };
  g.Parser = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof window !== "undefined" ? window : global);
