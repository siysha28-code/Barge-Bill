// Source: U.S. Energy Information Administration, "Gulf Coast No 2 Diesel Retail Prices", monthly, $/gal
// https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=EMD_EPD2D_PTE_R30_DPG&f=M
// EIA release 12/1/2026. Pulled 2026-12-07. Months not listed can be typed into the tool.
(function (g) {
  const years = {
    2019: [2.797,2.803,2.874,2.901,2.908,2.834,2.802,2.761,2.786,2.804,2.790,2.774],
    2020: [2.802,2.674,2.502,2.274,2.174,2.182,2.196,2.179,2.167,2.145,2.181,2.339],
    2021: [2.443,2.604,2.940,2.925,2.995,3.040,3.080,3.070,3.116,3.361,3.471,3.361],
    2022: [3.463,3.804,4.937,4.885,5.248,5.393,5.135,4.706,4.717,4.885,4.826,4.309],
    2023: [4.277,4.132,3.959,3.867,3.619,3.500,3.590,4.080,4.254,4.167,3.898,3.639],
    2024: [3.583,3.795,3.724,3.701,3.536,3.453,3.525,3.370,3.206,3.258,3.178,3.179],
    2025: [3.356,3.398,3.284,3.246,3.164,3.245,3.429,3.377,3.395,3.317,3.440,3.281],
    2026: [3.226,3.414,4.660,5.202,5.124,4.606,4.700,5.253,5.978,5.871,5.520],
  };
  const D = {};
  for (const y in years) years[y].forEach((v, i) => { D[`${y}-${String(i + 1).padStart(2, "0")}`] = v; });
  g.DIESEL = D;
  if (typeof module !== "undefined") module.exports = D;
})(typeof window !== "undefined" ? window : global);
