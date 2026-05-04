const defaultStrategies = [
  { id: "arb", name: "套利策略", type: "套利", weight: 8.39, ret: 4.0, volIndex: 1.31, strategyFactor: 2.14, pressureFactor: 1.39 },
  { id: "macro", name: "复合多策略", type: "复合多策略", weight: 9.84, ret: 6.26, volIndex: 4.94, strategyFactor: 1.32, pressureFactor: 1.22 },
  { id: "inner", name: "内外盘", type: "内外盘", weight: 2.64, ret: 6.0, volIndex: 2.0, strategyFactor: 2.0, pressureFactor: 1.5 },
  { id: "neutral", name: "股票中性", type: "市场中性", weight: 10.97, ret: 4.51, volIndex: 5.13, strategyFactor: 1.36, pressureFactor: 1.17 },
  { id: "cta", name: "CTA", type: "CTA", weight: 11.53, ret: 5.46, volIndex: 3.97, strategyFactor: 1.39, pressureFactor: 1.24 },
  { id: "priority", name: "优先", type: "固收优先", weight: 54.71, ret: 4.87, volIndex: 0.0, strategyFactor: 1.0, pressureFactor: 1.0 },
  { id: "zz500", name: "500指增", type: "权益指增", weight: 0.79, ret: 25.0, volIndex: 20.15, strategyFactor: 1.14, pressureFactor: 1.05 },
  { id: "zz1000", name: "1000指增", type: "权益指增", weight: 1.13, ret: 23.4, volIndex: 22.19, strategyFactor: 1.13, pressureFactor: 1.06 }
];

let strategies = structuredClone(defaultStrategies);

const baseCorr = [
  [1, 0.3016, 0.2, 0.2358, 0.2183, 0, 0.4442, 0.4604],
  [0.3016, 1, 0.3, 0.051, 0.4343, 0, 0.531, 0.4937],
  [0.2, 0.3, 1, 0.05, 0.25, 0, 0.1, 0.1],
  [0.2358, 0.051, 0.05, 1, -0.1597, 0, 0.1505, 0.2312],
  [0.2183, 0.4343, 0.25, -0.1597, 1, 0, 0.2878, 0.2585],
  [0, 0, 0, 0, 0, 1, 0, 0],
  [0.4442, 0.531, 0.1, 0.1505, 0.2878, 0, 1, 0.9798],
  [0.4604, 0.4937, 0.1, 0.2312, 0.2585, 0, 0.9798, 1]
];

let activeScenario = "base";
let corr = structuredClone(baseCorr);
let lastDrawdowns = [];
let lastPathReturns = [];
let activeWeightRow = null;
let pressureCorrConvergence = 0.2;
let optimizerNotice = "";

const stressScenarios = [
  {
    name: "股市大跌",
    assumption: "沪深300下跌15%，中证1000下跌20%，权益类与复合策略承压。",
    volMultiplier: 1.3,
    shocks: { zz500: -12, zz1000: -18, neutral: -2, macro: -3, arb: -1 }
  },
  {
    name: "小盘股踩踏",
    assumption: "中证1000下跌25%，微盘流动性恶化，小盘量化与指增策略冲击更明显。",
    volMultiplier: 1.5,
    shocks: { zz1000: -22, zz500: -10, neutral: -3, macro: -4, arb: -1.5 }
  },
  {
    name: "CTA失效",
    assumption: "商品趋势反转，CTA阶段性回撤8%-12%，复合策略同步受影响。",
    volMultiplier: 1.2,
    shocks: { cta: -10, macro: -3, inner: -2 }
  },
  {
    name: "债市冲击",
    assumption: "利率上行，债券下跌，固收优先、套利和复合策略面临估值压力。",
    volMultiplier: 1.2,
    shocks: { priority: -1, arb: -1.5, macro: -2, neutral: -1 }
  },
  {
    name: "相关性上升",
    assumption: "原本低相关资产在危机中一起下跌，组合分散效果下降。",
    volMultiplier: 1.45,
    shocks: { arb: -1.5, macro: -3, inner: -2, neutral: -2.5, cta: -3, zz500: -8, zz1000: -10 }
  },
  {
    name: "流动性危机",
    assumption: "赎回压力加大，策略被迫降仓或卖出，流动性弱的策略承压。",
    volMultiplier: 1.6,
    shocks: { arb: -2.5, macro: -4, inner: -3, neutral: -3, cta: -2.5, zz1000: -8 }
  },
  {
    name: "量化拥挤交易",
    assumption: "同类模型集中平仓，超额收益快速回撤，市场中性和指增策略受冲击。",
    volMultiplier: 1.5,
    shocks: { neutral: -5, zz500: -6, zz1000: -9, arb: -2, macro: -3 }
  }
];

const fmtPct = (value, digits = 2) => `${(value * 100).toFixed(digits)}%`;
const normalCdf = (x) => 0.5 * (1 + erf(x / Math.SQRT2));

function sortStrategiesByVol() {
  const oldOrder = strategies.map((s) => s.id);
  const oldCorr = corr.map((row) => row.slice());
  strategies.sort((a, b) => {
    const customDelta = Number(a.id.startsWith("custom")) - Number(b.id.startsWith("custom"));
    if (customDelta !== 0) return customDelta;
    return volForScenario(a) - volForScenario(b) || a.name.localeCompare(b.name, "zh-CN");
  });
  const newOrder = strategies.map((s) => oldOrder.indexOf(s.id));
  corr = newOrder.map((oldI) => newOrder.map((oldJ) => oldCorr[oldI][oldJ]));
}

function resetCorrToCurrentOrder() {
  const defaultOrder = defaultStrategies.map((s) => s.id);
  const currentOrder = strategies.map((s) => defaultOrder.indexOf(s.id));
  corr = currentOrder.map((oldI, i) =>
    currentOrder.map((oldJ, j) => (oldI >= 0 && oldJ >= 0 ? baseCorr[oldI][oldJ] : i === j ? 1 : 0))
  );
}

function volForScenario(strategy) {
  const estimated = strategy.volIndex * strategy.strategyFactor;
  if (activeScenario === "index") return strategy.volIndex;
  if (activeScenario === "stress") return estimated * strategy.pressureFactor;
  return estimated;
}

function setVolForScenario(strategy, value) {
  const vol = Math.max(0, Number(value) || 0);
  if (activeScenario === "index") {
    strategy.volIndex = vol;
    return;
  }
  if (activeScenario === "base") {
    strategy.strategyFactor = strategy.volIndex > 0 ? vol / strategy.volIndex : 1;
    return;
  }
  const estimated = strategy.volIndex * strategy.strategyFactor;
  strategy.pressureFactor = estimated > 0 ? vol / estimated : 1;
}

function erf(x) {
  const sign = x >= 0 ? 1 : -1;
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * Math.abs(x));
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return sign * y;
}

function scenarioKey() {
  if (activeScenario === "index") return "Index";
  if (activeScenario === "stress") return "Stress";
  return "Base";
}

function renderRows() {
  sortStrategiesByVol();
  const tbody = document.querySelector("#strategyRows");
  tbody.innerHTML = "";
  strategies.forEach((strategy, index) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>
        <input class="param-input" data-row="${index}" data-key="name" type="text" value="${strategy.name}">
        <button class="delete-row-btn" data-delete-row="${index}" title="删除策略" aria-label="删除策略">×</button>
      </td>
      <td><input class="param-input weight-input" data-row="${index}" data-key="weight" type="number" step="0.01" value="${strategy.weight.toFixed(2)}"></td>
      <td><input class="param-input" data-row="${index}" data-key="ret" type="number" step="0.01" value="${strategy.ret.toFixed(2)}"></td>
      <td><input class="param-input" data-row="${index}" data-key="volCurrent" type="number" step="0.01" value="${volForScenario(strategy).toFixed(2)}"></td>
    `;
    tbody.appendChild(tr);
  });
}

function currentVectors(strategySet = strategies) {
  return {
    weights: strategySet.map((s) => s.weight / 100),
    returns: strategySet.map((s) => s.ret / 100),
    vols: strategySet.map((s) => volForScenario(s) / 100)
  };
}

function stressedCorr(extraLift = 0) {
  const lift = pressureCorrConvergence + extraLift;
  return corr.map((row, i) =>
    row.map((value, j) => {
      if (i === j) return 1;
      if (strategies[i].id === "priority" || strategies[j].id === "priority") return 0;
      return Math.max(-1, Math.min(1, value + lift * (1 - value)));
    })
  );
}

function portfolioStats(options = {}) {
  const strategySet = options.strategySet || strategies;
  const { weights, returns, vols } = currentVectors(strategySet);
  const volLift = options.volLift || 1;
  const liftedVols = vols.map((vol, i) => (strategySet[i].id === "priority" ? 0 : vol * volLift));
  const matrix = options.matrix || (options.useStressCorr ? stressedCorr(options.extraCorrLift || 0) : corr);
  const expectedReturn = weights.reduce((sum, w, i) => sum + w * returns[i], 0);
  let variance = 0;
  for (let i = 0; i < weights.length; i += 1) {
    for (let j = 0; j < weights.length; j += 1) {
      variance += weights[i] * weights[j] * liftedVols[i] * liftedVols[j] * matrix[i][j];
    }
  }
  const vol = Math.sqrt(Math.max(variance, 0));
  const marginal = liftedVols.map((_, i) => {
    if (vol === 0) return 0;
    let covWithPortfolio = 0;
    for (let j = 0; j < weights.length; j += 1) {
      covWithPortfolio += weights[j] * liftedVols[i] * liftedVols[j] * matrix[i][j];
    }
    return covWithPortfolio / vol;
  });
  const riskContribution = marginal.map((m, i) => (vol ? (weights[i] * m) / vol : 0));
  return { expectedReturn, vol, riskContribution, matrix };
}

function mulberry32(seed) {
  return function random() {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalPair(random) {
  const u1 = Math.max(random(), 1e-12);
  const u2 = random();
  const radius = Math.sqrt(-2 * Math.log(u1));
  return [radius * Math.cos(2 * Math.PI * u2), radius * Math.sin(2 * Math.PI * u2)];
}

function cholesky(matrix) {
  const n = matrix.length;
  const lower = Array.from({ length: n }, () => Array(n).fill(0));
  for (let i = 0; i < n; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let sum = 0;
      for (let k = 0; k < j; k += 1) sum += lower[i][k] * lower[j][k];
      if (i === j) lower[i][j] = Math.sqrt(Math.max(matrix[i][i] - sum, 1e-10));
      else lower[i][j] = (matrix[i][j] - sum) / lower[j][j];
    }
  }
  return lower;
}

function estimateDrawdown() {
  const paths = Number(document.querySelector("#pathsInput").value || 5000);
  const { weights, returns, vols } = currentVectors();
  const { matrix } = portfolioStats({ useStressCorr: true });
  const lower = cholesky(matrix);
  const random = mulberry32(123456789);
  const drawdowns = [];
  const pathReturns = [];

  for (let path = 0; path < paths; path += 1) {
    let value = 1;
    let peak = 1;
    let maxDrawdown = 0;
    for (let day = 0; day < 252; day += 1) {
      const z = [];
      while (z.length < strategies.length) z.push(...normalPair(random));
      let portfolioReturn = 0;
      for (let i = 0; i < strategies.length; i += 1) {
        let shock = 0;
        for (let j = 0; j <= i; j += 1) shock += lower[i][j] * z[j];
        const dailyReturn = returns[i] / 252 + (vols[i] / Math.sqrt(252)) * shock;
        portfolioReturn += weights[i] * dailyReturn;
      }
      value *= 1 + portfolioReturn;
      peak = Math.max(peak, value);
      maxDrawdown = Math.max(maxDrawdown, (peak - value) / peak);
    }
    drawdowns.push(maxDrawdown);
    pathReturns.push(value - 1);
  }

  drawdowns.sort((a, b) => a - b);
  pathReturns.sort((a, b) => a - b);
  lastDrawdowns = drawdowns;
  lastPathReturns = pathReturns;
  return {
    p50: drawdowns[Math.floor(paths * 0.5)],
    p75: drawdowns[Math.floor(paths * 0.75)],
    p95: drawdowns[Math.floor(paths * 0.95)]
  };
}

function setupCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * dpr;
  canvas.height = canvas.clientHeight * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  return ctx;
}

function drawBarChart(canvas, labels, values) {
  const ctx = setupCanvas(canvas);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const left = 78;
  const top = 18;
  const rowH = (h - 34) / labels.length;
  const max = Math.max(...values.map(Math.abs), 0.01);

  ctx.font = "12px Microsoft YaHei, Arial";
  labels.forEach((label, i) => {
    const y = top + i * rowH + rowH * 0.55;
    const value = values[i];
    const barW = ((w - left - 34) * Math.max(value, 0)) / max;
    ctx.fillStyle = "#70675d";
    ctx.fillText(label, 8, y + 4);
    ctx.fillStyle = value >= 0 ? "rgba(184,59,47,0.68)" : "rgba(22,128,93,0.68)";
    ctx.fillRect(left, y - 10, barW, 18);
    ctx.fillStyle = "#1f1a16";
    ctx.fillText(`${(value * 100).toFixed(1)}%`, left + barW + 8, y + 4);
  });
}

function drawScatter(canvas) {
  const ctx = setupCanvas(canvas);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const left = 64;
  const right = 34;
  const top = 28;
  const bottom = 52;
  const plotW = w - left - right;
  const plotH = h - top - bottom;
  const vols = strategies.map((s) => volForScenario(s));
  const rets = strategies.map((s) => s.ret);
  const maxVol = Math.ceil(Math.max(...vols, 1) / 5) * 5;
  const maxRet = Math.ceil(Math.max(...rets, 1) / 5) * 5;

  ctx.font = "12px Microsoft YaHei, Arial";
  for (let i = 0; i <= 5; i += 1) {
    const x = left + (plotW * i) / 5;
    const y = top + plotH - (plotH * i) / 5;
    ctx.strokeStyle = i === 0 ? "#8c8175" : "#e8ded0";
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + plotH);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + plotW, y);
    ctx.stroke();
    ctx.fillStyle = "#70675d";
    ctx.fillText(`${((maxVol * i) / 5).toFixed(0)}%`, x - 8, top + plotH + 18);
    ctx.fillText(`${((maxRet * i) / 5).toFixed(0)}%`, 20, y + 4);
  }

  ctx.fillStyle = "#70675d";
  ctx.font = "13px Microsoft YaHei, Arial";
  ctx.fillText("年化波动率", left + plotW / 2 - 32, h - 14);
  ctx.save();
  ctx.translate(14, top + plotH / 2 + 34);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText("预期收益率", 0, 0);
  ctx.restore();

  const placedLabels = [];
  strategies.forEach((s, i) => {
    const radius = 4 + Math.sqrt(Math.max(s.weight, 0)) * 2.4;
    const rawX = left + (vols[i] / maxVol) * plotW;
    const rawY = top + plotH - (rets[i] / maxRet) * plotH;
    const x = Math.max(left + radius, Math.min(left + plotW - radius, rawX));
    const y = Math.max(top + radius, Math.min(top + plotH - radius, rawY));
    ctx.fillStyle = s.ret >= 0 ? "rgba(184,59,47,0.72)" : "rgba(22,128,93,0.72)";
    if (s.id === "priority") ctx.fillStyle = "rgba(38,54,74,0.72)";
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#1f1a16";
    ctx.font = "12px Microsoft YaHei, Arial";
    const label = `${s.name} ${s.weight.toFixed(1)}%`;
    const labelWidth = ctx.measureText(label).width;
    let labelX = x + radius + 8;
    let labelY = y + 4;
    if (labelX + labelWidth > w - 8) labelX = x - radius - labelWidth - 8;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const overlap = placedLabels.some((box) =>
        labelX < box.x + box.w &&
        labelX + labelWidth > box.x &&
        labelY - 12 < box.y + box.h &&
        labelY + 4 > box.y
      );
      if (!overlap) break;
      labelY += attempt % 2 === 0 ? 16 : -32;
      labelY = Math.max(top + 12, Math.min(top + plotH - 6, labelY));
    }
    const anchorX = labelX > x ? labelX - 5 : labelX + labelWidth + 5;
    const anchorY = labelY - 4;
    const bubbleX = x + (labelX > x ? radius + 2 : -radius - 2);
    const elbowX = labelX > x ? anchorX - 10 : anchorX + 10;
    ctx.strokeStyle = "#ded4c5";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(bubbleX, y);
    ctx.lineTo(elbowX, y);
    ctx.lineTo(anchorX, anchorY);
    ctx.stroke();
    ctx.fillText(label, Math.max(8, labelX), labelY);
    placedLabels.push({ x: labelX, y: labelY - 12, w: labelWidth, h: 16 });
  });
}

function drawNormal(canvas, expectedReturn, vol) {
  const ctx = setupCanvas(canvas);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const left = 50;
  const right = 22;
  const top = 24;
  const bottom = 42;
  const plotW = w - left - right;
  const plotH = h - top - bottom;
  const minX = expectedReturn - 3 * vol;
  const maxX = expectedReturn + 3 * vol;
  const density = (x) => Math.exp(-0.5 * ((x - expectedReturn) / vol) ** 2);
  const xFor = (xVal) => left + ((xVal - minX) / (maxX - minX)) * plotW;

  ctx.strokeStyle = "#e8ded0";
  ctx.beginPath();
  ctx.moveTo(left, top + plotH);
  ctx.lineTo(left + plotW, top + plotH);
  ctx.stroke();

  const shade = (low, high, color) => {
    ctx.beginPath();
    ctx.moveTo(xFor(low), top + plotH);
    for (let i = 0; i <= 90; i += 1) {
      const xVal = low + ((high - low) * i) / 90;
      const y = top + plotH - density(xVal) * plotH * 0.86;
      ctx.lineTo(xFor(xVal), y);
    }
    ctx.lineTo(xFor(high), top + plotH);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };

  shade(expectedReturn - 2 * vol, expectedReturn + 2 * vol, "rgba(164,123,60,0.13)");
  shade(expectedReturn - vol, expectedReturn + vol, "rgba(184,59,47,0.18)");

  ctx.beginPath();
  for (let i = 0; i <= 160; i += 1) {
    const xVal = minX + ((maxX - minX) * i) / 160;
    const x = left + (plotW * i) / 160;
    const y = top + plotH - density(xVal) * plotH * 0.86;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.strokeStyle = "#b83b2f";
  ctx.lineWidth = 2;
  ctx.stroke();

  [-2, -1, 0, 1, 2].forEach((sigma) => {
    const xVal = expectedReturn + sigma * vol;
    const x = left + ((xVal - minX) / (maxX - minX)) * plotW;
    ctx.strokeStyle = sigma === 0 ? "#70675d" : "#ded4c5";
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + plotH);
    ctx.stroke();
    ctx.fillStyle = "#70675d";
    ctx.font = "15px Microsoft YaHei, Arial";
    ctx.fillText(`${(xVal * 100).toFixed(1)}%`, x - 18, top + plotH + 20);
  });
  ctx.fillStyle = "#70675d";
  ctx.font = "16px Microsoft YaHei, Arial";
  ctx.fillText("年度收益率概率分布", left, 16);

  const labelX = left + plotW - 190;
  ctx.font = "15px Microsoft YaHei, Arial";
  ctx.fillStyle = "#70675d";
  ctx.fillText(`68%概率: ${fmtPct(expectedReturn - vol)} 至 ${fmtPct(expectedReturn + vol)}`, labelX, top + 26);
  ctx.fillStyle = "#70675d";
  ctx.fillText(`95%概率: ${fmtPct(expectedReturn - 2 * vol)} 至 ${fmtPct(expectedReturn + 2 * vol)}`, labelX, top + 48);
}

function drawDrawdownHistogram(canvas, drawdowns) {
  const ctx = setupCanvas(canvas);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const left = 48;
  const right = 18;
  const top = 22;
  const bottom = 42;
  const plotW = w - left - right;
  const plotH = h - top - bottom;
  const bins = 18;
  const maxDd = Math.max(...drawdowns, 0.01);
  const counts = Array(bins).fill(0);
  drawdowns.forEach((dd) => {
    const idx = Math.min(bins - 1, Math.floor((dd / maxDd) * bins));
    counts[idx] += 1;
  });
  const maxCount = Math.max(...counts, 1);

  ctx.strokeStyle = "#e8ded0";
  ctx.beginPath();
  ctx.moveTo(left, top + plotH);
  ctx.lineTo(left + plotW, top + plotH);
  ctx.stroke();

  counts.forEach((count, i) => {
    const barW = plotW / bins - 4;
    const barH = (count / maxCount) * plotH;
    const x = left + (plotW * i) / bins + 2;
    const y = top + plotH - barH;
    ctx.fillStyle = "rgba(22,128,93,0.66)";
    ctx.fillRect(x, y, barW, barH);
  });

  ctx.fillStyle = "#70675d";
  ctx.font = "12px Microsoft YaHei, Arial";
  for (let i = 0; i <= 4; i += 1) {
    const x = left + (plotW * i) / 4;
    ctx.fillText(`${((maxDd * i * 100) / 4).toFixed(1)}%`, x - 12, top + plotH + 20);
  }
  ctx.fillStyle = "#70675d";
  ctx.font = "13px Microsoft YaHei, Arial";
  ctx.fillText("最大回撤分布", left, 16);
  const p25 = drawdowns[Math.floor(drawdowns.length * 0.25)] || 0;
  const p50 = drawdowns[Math.floor(drawdowns.length * 0.5)] || 0;
  const p75 = drawdowns[Math.floor(drawdowns.length * 0.75)] || 0;
  ctx.textAlign = "right";
  ctx.fillStyle = "#a47b3c";
  ctx.fillText(`25%分位 ${fmtPct(p25)}`, w - right, top + 18);
  ctx.fillStyle = "#26364a";
  ctx.fillText(`50%分位 ${fmtPct(p50)}`, w - right, top + 38);
  ctx.fillStyle = "#70675d";
  ctx.fillText(`75%分位 ${fmtPct(p75)}`, w - right, top + 58);
  ctx.textAlign = "left";
}

function drawReturnHistogram(canvas, returns) {
  const ctx = setupCanvas(canvas);
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const left = 52;
  const right = 18;
  const top = 22;
  const bottom = 42;
  const plotW = w - left - right;
  const plotH = h - top - bottom;
  const bins = 20;
  const minReturn = Math.min(...returns, -0.01);
  const maxReturn = Math.max(...returns, 0.01);
  const span = Math.max(maxReturn - minReturn, 0.01);
  const counts = Array(bins).fill(0);
  returns.forEach((value) => {
    const idx = Math.min(bins - 1, Math.max(0, Math.floor(((value - minReturn) / span) * bins)));
    counts[idx] += 1;
  });
  const maxCount = Math.max(...counts, 1);

  ctx.strokeStyle = "#e8ded0";
  ctx.beginPath();
  ctx.moveTo(left, top + plotH);
  ctx.lineTo(left + plotW, top + plotH);
  ctx.stroke();

  counts.forEach((count, i) => {
    const x0 = minReturn + (span * i) / bins;
    const barW = plotW / bins - 4;
    const barH = (count / maxCount) * plotH;
    const x = left + (plotW * i) / bins + 2;
    const y = top + plotH - barH;
    ctx.fillStyle = x0 >= 0 ? "rgba(184,59,47,0.66)" : "rgba(22,128,93,0.66)";
    ctx.fillRect(x, y, barW, barH);
  });

  ctx.fillStyle = "#70675d";
  ctx.font = "12px Microsoft YaHei, Arial";
  for (let i = 0; i <= 4; i += 1) {
    const value = minReturn + (span * i) / 4;
    const x = left + (plotW * i) / 4;
    ctx.fillText(`${(value * 100).toFixed(1)}%`, x - 14, top + plotH + 20);
  }
  ctx.fillStyle = "#70675d";
  ctx.font = "13px Microsoft YaHei, Arial";
  ctx.fillText("模拟收益率分布", left, 16);
  const p25 = returns[Math.floor(returns.length * 0.25)] || 0;
  const p50 = returns[Math.floor(returns.length * 0.5)] || 0;
  const p75 = returns[Math.floor(returns.length * 0.75)] || 0;
  ctx.textAlign = "right";
  ctx.fillStyle = "#a47b3c";
  ctx.fillText(`25%分位 ${fmtPct(p25)}`, w - right, top + 18);
  ctx.fillStyle = "#26364a";
  ctx.fillText(`50%分位 ${fmtPct(p50)}`, w - right, top + 38);
  ctx.fillStyle = "#70675d";
  ctx.fillText(`75%分位 ${fmtPct(p75)}`, w - right, top + 58);
  ctx.textAlign = "left";
}

function percentile(sortedValues, p) {
  if (!sortedValues.length) return 0;
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.floor(sortedValues.length * p)));
  return sortedValues[index];
}

function renderMonteCarloRiskMetrics() {
  const target = selectedTargetReturn();
  const p5 = percentile(lastPathReturns, 0.05);
  const p1 = percentile(lastPathReturns, 0.01);
  const targetHit = lastPathReturns.length
    ? lastPathReturns.filter((value) => value >= target).length / lastPathReturns.length
    : 0;
  const var95 = Math.max(0, -p5);
  const worst5 = lastPathReturns.filter((value) => value <= p5);
  const cvar95 = Math.max(0, -(worst5.reduce((sum, value) => sum + value, 0) / Math.max(worst5.length, 1)));
  const dd95 = percentile(lastDrawdowns, 0.95);
  const cards = [
    { title: "5%收益分位", value: fmtPct(p5), note: "差的时候收益大概到哪" },
    { title: "1%收益分位", value: fmtPct(p1), note: "极差收益路径的下沿" },
    { title: "目标达成概率", value: fmtPct(targetHit), note: "收益超过目标的路径占比" },
    { title: "95% VaR", value: fmtPct(var95), note: "5%尾部下可能亏多少" },
    { title: "95% CVaR", value: fmtPct(cvar95), note: "最差5%路径的平均亏损" },
    { title: "回撤95%分位", value: fmtPct(dd95), note: "较差路径可能回撤多深" }
  ];
  document.querySelector("#mcRiskMetrics").innerHTML = cards
    .map((card) => `<div class="mc-risk-card"><span>${card.title}</span><strong>${card.value}</strong><small>${card.note}</small></div>`)
    .join("");
}

function renderStressTests(baseVol) {
  const wrap = document.querySelector("#stressScenarioGrid");
  if (!wrap) return;
  wrap.innerHTML = stressScenarios
    .map((scenario) => {
      const contributions = strategies
        .map((strategy) => {
          const shock = (scenario.shocks[strategy.id] || 0) / 100;
          return {
            name: strategy.name,
            shock,
            contribution: (strategy.weight / 100) * shock
          };
        })
        .filter((item) => item.contribution < 0)
        .sort((a, b) => a.contribution - b.contribution);
      const totalLoss = contributions.reduce((sum, item) => sum + item.contribution, 0);
      const pressureVol = baseVol * scenario.volMultiplier;
      const topSources = contributions.slice(0, 3).map((item) => `${item.name} ${fmtPct(item.contribution)}`).join("、") || "无明显损失来源";
      const calcText = `组合压力损失 = Σ(策略权重 × 场景冲击) = ${fmtPct(totalLoss)}`;
      return `<article class="stress-scenario-card">
        <h3>${scenario.name}<span class="stress-loss">${fmtPct(totalLoss)}</span></h3>
        <p><strong>场景假设：</strong>${scenario.assumption}</p>
        <p><strong>计算过程：</strong>${calcText}</p>
        <div class="stress-detail">
          <div><span>压力波动</span><strong>${fmtPct(pressureVol)}</strong></div>
          <div><span>波动放大</span><strong>${scenario.volMultiplier.toFixed(1)}x</strong></div>
          <div><span>主要损失来源</span><strong>${topSources}</strong></div>
        </div>
      </article>`;
    })
    .join("");
}

function updateTargetReadout() {
  const slider = document.querySelector("#targetReturnSlider");
  document.querySelector("#targetReturnReadout").textContent = `${Number(slider.value).toFixed(2)}%`;
}

function selectedTargetReturn() {
  return Number(document.querySelector("#targetReturnSlider").value || 0) / 100;
}

function positionTargetMarks() {
  document.querySelectorAll("[data-target-return]").forEach((button) => {
    const value = Number(button.dataset.targetReturn);
    const slider = document.querySelector("#targetReturnSlider");
    const min = Number(slider.min);
    const max = Number(slider.max);
    const pct = ((value - min) / (max - min)) * 100;
    button.style.left = `${pct}%`;
  });
}

function covarianceMatrix() {
  const vols = strategies.map((strategy) => volForScenario(strategy) / 100);
  return corr.map((row, i) => row.map((value, j) => value * vols[i] * vols[j]));
}

function varianceForWeights(weights, cov) {
  let variance = 0;
  for (let i = 0; i < weights.length; i += 1) {
    for (let j = 0; j < weights.length; j += 1) {
      variance += weights[i] * weights[j] * cov[i][j];
    }
  }
  return variance;
}

function returnForWeights(weights, returns) {
  return weights.reduce((sum, weight, index) => sum + weight * returns[index], 0);
}

function capsForStrategies() {
  return strategies.map((strategy) => (strategy.id === "priority" ? 0.6 : 0.3));
}

function minimumWeights() {
  const minWeight = strategies.length * 0.01 >= 0.95 ? 0 : 0.01;
  return strategies.map(() => minWeight);
}

function maxReturnWeights(returns, caps, mins) {
  const weights = mins.slice();
  let remaining = 1 - weights.reduce((sum, weight) => sum + weight, 0);
  returns
    .map((ret, index) => ({ ret, index }))
    .sort((a, b) => b.ret - a.ret)
    .forEach(({ index }) => {
      const allocation = Math.min(Math.max(caps[index] - weights[index], 0), remaining);
      weights[index] += allocation;
      remaining -= allocation;
    });
  return weights;
}

function normalizedBaseWeights(mins, caps) {
  let weights = strategies.map((strategy, index) => Math.min(caps[index], Math.max(mins[index], strategy.weight / 100)));
  let total = weights.reduce((sum, weight) => sum + weight, 0);
  if (total <= 0) return mins.slice();
  weights = weights.map((weight) => weight / total);
  weights = weights.map((weight, index) => Math.min(caps[index], Math.max(mins[index], weight)));
  total = weights.reduce((sum, weight) => sum + weight, 0);
  const priorityIndex = strategies.findIndex((strategy) => strategy.id === "priority");
  const adjustIndex = priorityIndex >= 0 ? priorityIndex : weights.length - 1;
  weights[adjustIndex] = Math.min(caps[adjustIndex], Math.max(mins[adjustIndex], weights[adjustIndex] + 1 - total));
  return weights;
}

function optimizeWeightsForTarget(targetReturn) {
  const returns = strategies.map((strategy) => strategy.ret / 100);
  const caps = capsForStrategies();
  const mins = minimumWeights();
  const cov = covarianceMatrix();
  const baseWeights = normalizedBaseWeights(mins, caps);
  const maxWeights = maxReturnWeights(returns, caps, mins);
  const maxReturn = returnForWeights(maxWeights, returns);
  const target = Math.min(targetReturn, maxReturn);
  let weights = baseWeights.slice();
  const driftPenalty = 0.00008;

  if (returnForWeights(weights, returns) < target - 1e-8) {
    [0.05, 0.02, 0.01, 0.005, 0.002, 0.001].forEach((step) => {
      let guard = 0;
      while (returnForWeights(weights, returns) < target - 1e-8 && guard < 1200) {
        guard += 1;
        let bestMove = null;
        let bestScore = Infinity;
        for (let from = 0; from < weights.length; from += 1) {
          if (weights[from] <= mins[from] + 1e-9) continue;
          for (let to = 0; to < weights.length; to += 1) {
            if (from === to || returns[to] <= returns[from] || weights[to] >= caps[to] - 1e-9) continue;
            const delta = Math.min(step, weights[from] - mins[from], caps[to] - weights[to]);
            if (delta <= 1e-9) continue;
            const trial = weights.slice();
            trial[from] -= delta;
            trial[to] += delta;
            const improvement = delta * (returns[to] - returns[from]);
            const variance = varianceForWeights(trial, cov);
            const drift = trial.reduce((sum, weight, index) => sum + (weight - baseWeights[index]) ** 2, 0);
            const score = (variance + driftPenalty * drift) / improvement;
            if (score < bestScore) {
              bestScore = score;
              bestMove = { from, to, delta };
            }
          }
        }
        if (!bestMove) break;
        weights[bestMove.from] -= bestMove.delta;
        weights[bestMove.to] += bestMove.delta;
      }
    });
  }
  if (returnForWeights(weights, returns) < target - 1e-8) weights = maxWeights.slice();

  [0.05, 0.02, 0.01, 0.005, 0.002, 0.001].forEach((step) => {
    let improved = true;
    let guard = 0;
    while (improved && guard < 800) {
      improved = false;
      guard += 1;
      const currentVariance = varianceForWeights(weights, cov);
      const currentReturn = returnForWeights(weights, returns);
      let bestMove = null;
      let bestVariance = currentVariance;
      for (let from = 0; from < weights.length; from += 1) {
          if (weights[from] <= mins[from] + 1e-9) continue;
        for (let to = 0; to < weights.length; to += 1) {
          if (from === to || weights[to] >= caps[to] - 1e-9) continue;
          const delta = Math.min(step, weights[from] - mins[from], caps[to] - weights[to]);
          const newReturn = currentReturn + delta * (returns[to] - returns[from]);
          if (newReturn < target - 1e-8) continue;
          const trial = weights.slice();
          trial[from] -= delta;
          trial[to] += delta;
          const drift = trial.reduce((sum, weight, index) => sum + (weight - baseWeights[index]) ** 2, 0);
          const objective = varianceForWeights(trial, cov) + driftPenalty * drift;
          const currentDrift = weights.reduce((sum, weight, index) => sum + (weight - baseWeights[index]) ** 2, 0);
          const currentObjective = currentVariance + driftPenalty * currentDrift;
          if (objective < currentObjective - 1e-12 && objective < bestVariance - 1e-12) {
            bestVariance = objective;
            bestMove = { from, to, delta };
          }
        }
      }
      if (bestMove) {
        weights[bestMove.from] -= bestMove.delta;
        weights[bestMove.to] += bestMove.delta;
        improved = true;
      }
    }
  });

  const finalReturn = returnForWeights(weights, returns);
  const finalVol = Math.sqrt(Math.max(varianceForWeights(weights, cov), 0));
  return {
    weights,
    finalReturn,
    finalVol,
    maxReturn,
    feasible: targetReturn <= maxReturn + 1e-8
  };
}

function applyTargetReturn() {
  const target = Number(document.querySelector("#targetReturnSlider").value) / 100;
  const result = optimizeWeightsForTarget(target);
  strategies.forEach((strategy, index) => {
    strategy.weight = result.weights[index] * 100;
  });
  optimizerNotice = result.feasible
    ? `已生成目标配置：预期收益${fmtPct(result.finalReturn)}，年化波动${fmtPct(result.finalVol)}。`
    : `目标收益超过当前约束下可达上限，已生成最高可达收益配置：${fmtPct(result.maxReturn)}。`;
}

function renderProbabilities(expectedReturn, vol) {
  const targetReturn = selectedTargetReturn();
  const lower99 = expectedReturn - 2.326 * vol;
  const rows = [
    { title: "68%概率", text: `${fmtPct(expectedReturn - vol)} 至 ${fmtPct(expectedReturn + vol)}` },
    { title: "95%概率", text: `${fmtPct(expectedReturn - 2 * vol)} 至 ${fmtPct(expectedReturn + 2 * vol)}` },
    { title: "99%概率下限", text: fmtPct(lower99), note: "可理解为在正态分布假设下，只有1%的概率年度收益低于这个数值。" },
    { title: "年度亏损概率", text: fmtPct(normalCdf((0 - expectedReturn) / vol)) },
    { title: `收益低于目标${fmtPct(targetReturn, 1)}概率`, text: fmtPct(normalCdf((targetReturn - expectedReturn) / vol)) }
  ];
  document.querySelector("#probabilityRows").innerHTML = rows
    .map((row) => `<div class="prob-row ${row.note ? "with-note" : ""}"><strong>${row.title}</strong><span>${row.text}${row.note ? `<small>${row.note}</small>` : ""}</span></div>`)
    .join("");
}

function updateWeightAssist(rowIndex = null) {
  const assist = document.querySelector("#weightAssist");
  const total = strategies.reduce((sum, s) => sum + s.weight, 0);
  assist.classList.toggle("ok", Math.abs(total - 100) < 0.01);
  assist.classList.toggle("warning", Math.abs(total - 100) >= 0.01);
  if (optimizerNotice) {
    assist.textContent = optimizerNotice;
    return;
  }
  if (rowIndex === null || Number.isNaN(rowIndex)) {
    assist.textContent =
      Math.abs(total - 100) < 0.01
        ? "权重合计为100%，当前配置可用于测算。"
        : `权重合计为${total.toFixed(2)}%，请调整至100%。`;
    return;
  }
  const otherTotal = strategies.reduce((sum, s, index) => (index === rowIndex ? sum : sum + s.weight), 0);
  const suggested = 100 - otherTotal;
  assist.textContent = `${strategies[rowIndex].name}建议权重：${suggested.toFixed(2)}%（100% - 其他策略权重合计）。`;
}

function renderFactorRows() {
  const wrap = document.querySelector("#factorRows");
  wrap.innerHTML = "";
  strategies.forEach((strategy, index) => {
    wrap.insertAdjacentHTML(
      "beforeend",
      `<div class="factor-row">
        <input data-factor-row="${index}" data-factor-key="name" type="text" value="${strategy.name}">
        <input data-factor-row="${index}" data-factor-key="strategyFactor" type="number" min="0" step="0.01" value="${strategy.strategyFactor.toFixed(2)}">
        <input data-factor-row="${index}" data-factor-key="pressureFactor" type="number" min="0" step="0.01" value="${strategy.pressureFactor.toFixed(2)}">
      </div>`
    );
  });
}

function renderSuggestions(stats) {
  const riskRows = strategies.map((s, i) => ({ ...s, risk: stats.riskContribution[i] })).sort((a, b) => b.risk - a.risk);
  const topRisk = riskRows[0];
  const priority = strategies.find((s) => s.id === "priority");
  const expected = stats.expectedReturn;
  const suggestions = [];

  if (topRisk.risk > 0.25) {
    suggestions.push(`当前最大风险贡献来自${topRisk.name}，风险贡献约${(topRisk.risk * 100).toFixed(1)}%，建议设置单策略风险预算上限。`);
  }
  if (expected < 0.06) {
    suggestions.push("组合预期收益低于6%，若目标收益上移，可优先比较复合多策略、CTA与少量指增的边际风险贡献。");
  } else if (expected > 0.09) {
    suggestions.push("组合预期收益已经偏积极，需要重点观察压力回撤和权益类策略的相关性抬升。");
  } else {
    suggestions.push("组合处于平衡区间，可围绕风险贡献前三项做小幅再平衡，而不是单看配置占比。");
  }
  if (priority && priority.weight < 30) {
    suggestions.push("优先占比低于30%，组合安全垫下降，适合同时设置最大回撤和权益敞口约束。");
  }

  document.querySelector("#suggestions").innerHTML = suggestions
    .map((text, index) => `<div class="suggestion-item"><strong>建议 ${index + 1}</strong><span>${text}</span></div>`)
    .join("");
}

function renderCorrMatrix() {
  const wrap = document.querySelector("#corrMatrix");
  wrap.style.gridTemplateColumns = `110px repeat(${strategies.length}, 76px)`;
  wrap.innerHTML = `<div class="corr-head"></div>${strategies.map((s) => `<div class="corr-head">${s.name}</div>`).join("")}`;
  corr.forEach((row, i) => {
    wrap.insertAdjacentHTML("beforeend", `<div class="corr-head">${strategies[i].name}</div>`);
    row.forEach((value, j) => {
      const alpha = Math.min(1, Math.abs(value));
      const color = value >= 0 ? `rgba(184,59,47,${0.1 + alpha * 0.55})` : `rgba(22,128,93,${0.1 + alpha * 0.55})`;
      const disabled = i === j ? "disabled" : "";
      wrap.insertAdjacentHTML(
        "beforeend",
        `<div class="corr-cell" style="background:${color}">
          <input class="corr-input" data-i="${i}" data-j="${j}" ${disabled} type="number" min="-1" max="1" step="0.01" value="${value.toFixed(2)}">
        </div>`
      );
    });
  });
}

function refresh() {
  const stats = portfolioStats();
  const stressStats = portfolioStats({ useStressCorr: true });
  const dd = estimateDrawdown();
  const weightSum = strategies.reduce((sum, s) => sum + s.weight, 0);
  document.querySelector("#weightStatus").textContent = `占比合计 ${weightSum.toFixed(2)}%`;
  document.querySelector("#weightStatus").style.color = Math.abs(weightSum - 100) < 0.01 ? "#16805d" : "#b83b2f";
  document.querySelector("#expectedReturn").textContent = fmtPct(stats.expectedReturn);
  document.querySelector("#portfolioVol").textContent = fmtPct(stats.vol);
  document.querySelector("#medianDrawdown").textContent = fmtPct(dd.p50);
  document.querySelector("#stressDrawdown").textContent = fmtPct(dd.p95);
  document.querySelector("#riskSum").textContent = `压力相关下波动 ${fmtPct(stressStats.vol)}`;
  updateTargetReadout();
  renderProbabilities(stats.expectedReturn, Math.max(stats.vol, 0.0001));
  renderSuggestions(stats);
  drawNormal(document.querySelector("#normalCanvas"), stats.expectedReturn, Math.max(stats.vol, 0.0001));
  renderMonteCarloRiskMetrics();
  renderStressTests(stats.vol);
  drawDrawdownHistogram(document.querySelector("#drawdownCanvas"), lastDrawdowns);
  drawReturnHistogram(document.querySelector("#returnDistCanvas"), lastPathReturns);
  drawBarChart(
    document.querySelector("#riskCanvas"),
    strategies.map((s) => s.name),
    stats.riskContribution
  );
  drawScatter(document.querySelector("#scatterCanvas"));
  renderCorrMatrix();
  renderFactorRows();
  updateWeightAssist(activeWeightRow);
}

document.addEventListener("input", (event) => {
  const target = event.target;
  if (target.matches("[data-row]")) {
    const row = Number(target.dataset.row);
    const key = target.dataset.key;
    if (key === "type" || key === "name") strategies[row][key] = target.value;
    else if (key === "volCurrent") setVolForScenario(strategies[row], target.value);
    else strategies[row][key] = Number(target.value);
    optimizerNotice = "";
    if (key === "weight") activeWeightRow = row;
    if (key === "volCurrent" || key === "name") renderRows();
    refresh();
  }
  if (target.matches("[data-factor-row]")) {
    const row = Number(target.dataset.factorRow);
    const key = target.dataset.factorKey;
    if (key === "name") strategies[row].name = target.value;
    else strategies[row][key] = Number(target.value);
    optimizerNotice = "";
    renderRows();
    refresh();
  }
  if (target.matches(".corr-input")) {
    const i = Number(target.dataset.i);
    const j = Number(target.dataset.j);
    const value = Math.max(-1, Math.min(1, Number(target.value)));
    corr[i][j] = value;
    corr[j][i] = value;
    refresh();
  }
  if (target.id === "targetReturnSlider") updateTargetReadout();
  if (target.id === "pathsInput") refresh();
});

document.addEventListener("focusin", (event) => {
  const target = event.target;
  if (target.matches('[data-key="weight"]')) {
    activeWeightRow = Number(target.dataset.row);
    updateWeightAssist(activeWeightRow);
  }
});

document.addEventListener("focusout", (event) => {
  const target = event.target;
  if (target.matches('[data-key="weight"]')) {
    const row = Number(target.dataset.row);
    if (target.value === "") {
      const otherTotal = strategies.reduce((sum, s, index) => (index === row ? sum : sum + s.weight), 0);
      strategies[row].weight = Math.max(0, 100 - otherTotal);
      optimizerNotice = "";
      renderRows();
      refresh();
    }
  }
});

document.addEventListener("click", (event) => {
  const target = event.target;
  if (target.matches(".scenario-btn")) {
    activeScenario = target.dataset.scenario;
    activeWeightRow = null;
    optimizerNotice = "";
    document.querySelectorAll(".scenario-btn").forEach((btn) => btn.classList.toggle("active", btn === target));
    renderRows();
    refresh();
  }
  if (target.id === "runTargetBtn") {
    applyTargetReturn();
    activeWeightRow = null;
    renderRows();
    refresh();
  }
  if (target.matches("[data-target-return]")) {
    document.querySelector("#targetReturnSlider").value = target.dataset.targetReturn;
    updateTargetReadout();
  }
  if (target.id === "addStrategyBtn") {
    const nextIndex = strategies.filter((strategy) => strategy.id.startsWith("custom")).length + 1;
    strategies.push({
      id: `custom${Date.now()}`,
      name: `新增策略${nextIndex}`,
      type: "自定义",
      weight: 0,
      ret: 5,
      volIndex: 5,
      strategyFactor: 1.2,
      pressureFactor: 1.25
    });
    corr.forEach((row) => row.push(0));
    corr.push(Array.from({ length: strategies.length }, (_, index) => (index === strategies.length - 1 ? 1 : 0)));
    activeWeightRow = null;
    optimizerNotice = "";
    renderRows();
    refresh();
  }
  if (target.id === "resetParamsBtn") {
    strategies = structuredClone(defaultStrategies);
    activeScenario = "base";
    activeWeightRow = null;
    optimizerNotice = "";
    corr = structuredClone(baseCorr);
    document.querySelectorAll(".scenario-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.scenario === "base"));
    renderRows();
    refresh();
  }
  if (target.matches("[data-delete-row]")) {
    const row = Number(target.dataset.deleteRow);
    if (strategies.length <= 1) return;
    strategies.splice(row, 1);
    corr.splice(row, 1);
    corr.forEach((corrRow) => corrRow.splice(row, 1));
    activeWeightRow = null;
    optimizerNotice = "";
    renderRows();
    refresh();
  }
  if (target.id === "resetBtn") {
    strategies = structuredClone(defaultStrategies);
    activeScenario = "base";
    activeWeightRow = null;
    optimizerNotice = "";
    corr = structuredClone(baseCorr);
    document.querySelectorAll(".scenario-btn").forEach((btn) => btn.classList.toggle("active", btn.dataset.scenario === "base"));
    document.querySelector("#pathsInput").value = 5000;
    renderRows();
    refresh();
  }
});

renderRows();
positionTargetMarks();
refresh();
