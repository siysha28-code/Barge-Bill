// Contract terms transcribed from Contracts.pdf. No invoice figures live in this file.
(function (g) {
  const RULES = {
    jobs: {
      "51207": { code: "3108.002", name: "Sabine Pass", dest: /Gulf Terminal/i },
      "51219": { code: "3115.006", name: "Ascension", dest: /River Road/i },
      "51233": { code: "3120.001", name: "Tensas", dest: /Tensas Landing/i },
    },
    // [origin pattern, destination pattern, $ per ton]
    freight: [
      [/Riverbend/i, /Gulf Terminal/i, 18.40],
      [/Ohio Valley/i, /Gulf Terminal/i, 19.85],
      [/Riverbend/i, /River Road/i, 16.65],
      [/Riverbend/i, /Tensas Landing/i, 12.90],
    ],
    minTons: 1500,
    escalator: { base: 2.50, factor: [[/Riverbend/i, 1.75], [/Ohio Valley/i, 1.40]] },
    demurrage: { freeDays: 8, rate: 300 },
    storage: { rate: 400 },
    sabine: { markup: 0.10 },
    ascension: { p1: 4.90, band: 0.05, galPerTon: 1.60, capTons: 40000, capFrom: "2026-06", noticeDays: 7 },
    // 2026 holidays are settled by the brief. Other years use the same three holidays by their usual rule.
    holidays(year) {
      if (year === 2026) return ["2026-05-25", "2026-07-04", "2026-09-07"];
      const iso = (m, d) => `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      let may = 31; while (new Date(Date.UTC(year, 4, may)).getUTCDay() !== 1) may--;
      let sep = 1; while (new Date(Date.UTC(year, 8, sep)).getUTCDay() !== 1) sep++;
      return [iso(5, may), iso(7, 4), iso(9, sep)];
    },
  };
  g.RULES = RULES;
  if (typeof module !== "undefined") module.exports = RULES;
})(typeof window !== "undefined" ? window : global);
