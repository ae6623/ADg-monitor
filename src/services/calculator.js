'use strict';

/**
 * 指标计算引擎：大屏实时指标、时点回放、日度买卖估算与 20 日基线。
 */

const { CORE_ETF_POOL, INTRADAY_PROGRESS, FALLBACK } = require('../config');
const { round, clamp, toMin, formatDateTime, nowShanghai, prevTradeDate } = require('../utils');

function progressAt(hhmm) {
  if (!hhmm) return 1;
  const t = hhmm.length >= 5 ? hhmm.slice(0, 5) : hhmm;
  const pts = INTRADAY_PROGRESS;
  if (t <= pts[0][0]) return pts[0][1];
  if (t >= pts[pts.length - 1][0]) return 1;
  for (let i = 0; i < pts.length - 1; i++) {
    const [t0, p0] = pts[i];
    const [t1, p1] = pts[i + 1];
    if (t >= t0 && t <= t1) {
      const m0 = toMin(t0);
      const m1 = toMin(t1);
      const m = toMin(t);
      if (m1 === m0) return p1;
      return p0 + ((p1 - p0) * (m - m0)) / (m1 - m0);
    }
  }
  return 1;
}

function judgeStatus(netRatio) {
  if (netRatio >= 12) return { level: '明显偏买', headline: '明显偏买，护盘买盘显著' };
  if (netRatio > 3) return { level: '偏买', headline: '偏买，关注买盘变化' };
  if (netRatio >= -3) return { level: '买卖接近', headline: '买卖接近，资金观望' };
  if (netRatio > -12) return { level: '偏卖', headline: '偏卖，注意抛压变化' };
  return { level: '明显偏卖', headline: '明显偏卖，主动兑现明显' };
}

// ==================== 实时大屏指标 ====================

function computeDashboard({ quotes, baseline, quoteDate }) {
  let sumBuy = 0;
  let sumSell = 0;
  let totalAmount = 0;
  const catAmount = new Map();
  const details = [];
  let weightedNum = 0;
  let weightedDen = 0;
  let latestHHMM = null;

  for (const [sym, code, name, cat] of CORE_ETF_POOL) {
    const q = quotes[sym];
    if (!q) continue;
    const amt = q.amount_yi || 0;
    const outer = q.outer_vol || 0;
    const inner = q.inner_vol || 0;

    let buyRatio;
    if (outer + inner > 0) buyRatio = outer / (outer + inner);
    else if (q.pct_chg > 0) buyRatio = 0.55;
    else if (q.pct_chg < 0) buyRatio = 0.45;
    else buyRatio = 0.5;

    const estBuy = amt * buyRatio;
    const estSell = amt - estBuy;
    sumBuy += estBuy;
    sumSell += estSell;
    totalAmount += amt;
    catAmount.set(cat, (catAmount.get(cat) || 0) + amt);

    const scale = q.scale_yi > 0 ? q.scale_yi : Math.max(amt * 20, 1);
    weightedNum += scale * q.pct_chg;
    weightedDen += scale;

    if (q.quote_time && q.quote_time.length >= 12) {
      latestHHMM = `${q.quote_time.slice(8, 10)}:${q.quote_time.slice(10, 12)}`;
    }

    details.push({
      symbol: sym,
      code,
      name,
      category: cat,
      price: q.price,
      pct_chg: q.pct_chg,
      amount_yi: round(amt, 2),
      outer_vol: outer,
      inner_vol: inner,
      buy_ratio_pct: round(buyRatio * 100, 1),
      est_buy_yi: round(estBuy, 2),
      est_sell_yi: round(estSell, 2),
      est_net_yi: round(estBuy - estSell, 2),
      scale_yi: round(q.scale_yi, 1),
    });
  }

  const netAmount = sumBuy - sumSell;
  const netRatio = totalAmount > 0 ? (netAmount / totalAmount) * 100 : 0;
  const buyPct = totalAmount > 0 ? (sumBuy / totalAmount) * 100 : 50;
  const sellPct = 100 - buyPct;

  const hhmm = latestHHMM || '15:00';
  const progress = progressAt(hhmm);
  const pool20dAvgYi =
    baseline && baseline.pool20dAvgYi > 0 ? baseline.pool20dAvgYi : FALLBACK.pool20dAvgYi;
  const expectedNowYi = pool20dAvgYi * progress;
  const baselineMultiple = expectedNowYi > 0 ? totalAmount / expectedNowYi : 1;
  const vsFullPct = pool20dAvgYi > 0 ? ((totalAmount - pool20dAvgYi) / pool20dAvgYi) * 100 : 0;
  const weightedChg = weightedDen > 0 ? weightedNum / weightedDen : 0;

  const sh = quotes.sh000001 || {};
  const sz = quotes.sz399001 || {};
  const bj = quotes.bj899050 || {};
  const marketNow = (sh.amount_yi || 0) + (sz.amount_yi || 0) + (bj.amount_yi || 0);
  const predictedMarket = progress > 0 ? marketNow / progress : marketNow;
  const prevMarket =
    baseline && baseline.prevMarketYi > 0 ? baseline.prevMarketYi : FALLBACK.prevMarketYi;
  const marketDiff = predictedMarket - prevMarket;
  const marketDiffPct = prevMarket > 0 ? (marketDiff / prevMarket) * 100 : 0;

  const pieBreakdown = Array.from(catAmount.entries())
    .map(([category, amount]) => ({
      category,
      amount_yi: round(amount, 2),
      pct: totalAmount > 0 ? round((amount / totalAmount) * 100, 1) : 0,
    }))
    .sort((a, b) => b.amount_yi - a.amount_yi);

  return {
    generated_at: formatDateTime(nowShanghai()),
    quote_date: quoteDate,
    quote_time: hhmm,
    shares_date: prevTradeDate(quoteDate),
    pool_size: CORE_ETF_POOL.length,
    summary: {
      est_buy_yi: round(sumBuy, 2),
      est_sell_yi: round(sumSell, 2),
      est_net_yi: round(netAmount, 2),
      total_amount_yi: round(totalAmount, 2),
      buy_pct: round(buyPct, 2),
      sell_pct: round(sellPct, 2),
      net_ratio_pct: round(netRatio, 2),
      judgment: judgeStatus(netRatio),
    },
    sh_index: {
      price: round(sh.price || 0, 2),
      pct_chg: round(sh.pct_chg || 0, 2),
      amount_yi: round(sh.amount_yi || 0, 1),
    },
    pie_breakdown: pieBreakdown,
    bottom_kpis: {
      baseline_multiple: round(baselineMultiple, 2),
      history_progress_pct: round(progress * 100, 1),
      pool_20d_avg_yi: round(pool20dAvgYi, 1),
      vs_20d_full_pct: round(vsFullPct, 1),
      scale_weighted_chg_pct: round(weightedChg, 2),
      market_predicted_yi: Math.round(predictedMarket),
      market_now_yi: round(marketNow, 1),
      market_diff_yi: Math.round(marketDiff),
      market_diff_pct: round(marketDiffPct, 1),
      prev_market_yi: round(prevMarket, 1),
    },
    details,
    data_source: '腾讯财经实时行情 · 腾讯分时 · 新浪日K',
  };
}

// ==================== 时点回放 ====================

function computePlayback(allBars, latestSummary) {
  const agg = new Map();
  for (const sym of Object.keys(allBars)) {
    let lastDir = 0;
    for (const bar of allBars[sym]) {
      let dir = bar.dir;
      if (dir === 0) dir = lastDir;
      if (bar.time === '09:30') dir = 0;
      lastDir = dir;
      let item = agg.get(bar.time);
      if (!item) {
        item = { amount: 0, buy: 0, sell: 0 };
        agg.set(bar.time, item);
      }
      item.amount += bar.amount_yi;
      if (dir > 0) item.buy += bar.amount_yi;
      else if (dir < 0) item.sell += bar.amount_yi;
      else {
        item.buy += bar.amount_yi / 2;
        item.sell += bar.amount_yi / 2;
      }
    }
  }

  const times = Array.from(agg.keys()).sort();
  const raw = [];
  let cumBuy = 0;
  let cumSell = 0;
  let cumAmt = 0;
  for (const t of times) {
    const m = agg.get(t);
    cumBuy += m.buy;
    cumSell += m.sell;
    cumAmt += m.amount;
    raw.push({ time: t, minuteAmount: m.amount, net: cumBuy - cumSell, amount: cumAmt });
  }

  // 与实时内外盘估算对齐：把偏差按累计成交额比例平滑分摊，末点完全等于实时净额
  const finalRaw = raw.length ? raw[raw.length - 1] : null;
  const targetNet =
    latestSummary && latestSummary.est_net_yi !== undefined ? latestSummary.est_net_yi : null;
  const totalAmt = finalRaw ? finalRaw.amount : 0;
  const drift = finalRaw && targetNet !== null ? targetNet - finalRaw.net : 0;

  return raw.map((r) => {
    const w = totalAmt > 0 ? r.amount / totalAmt : 0;
    const net = r.net + drift * w;
    const netPct = r.amount > 0 ? (net / r.amount) * 100 : 0;
    return {
      time: r.time,
      minute_amount_yi: round(r.minuteAmount, 2),
      cum_net_yi: round(net, 2),
      cum_net_pct: round(netPct, 2),
      cum_amount_yi: round(r.amount, 2),
    };
  });
}

// ==================== 日K -> 日度买卖估算 / 20日基线 / 历史大屏 ====================

/**
 * 单只 ETF 某交易日（bars[i]，需有前一日收盘）的估算：
 *   bias = 0.10 * clamp((close-open)/(high-low), -1, 1) + 0.05 * clamp(pctChg/3, -1, 1)
 *   buyRatio = 0.5 + bias，限制在 [0.35, 0.65]
 *   单日成交额 ≈ 成交量 × 当日均价（OHLC 均值）
 */
function estimateDayFromBars(bars, i) {
  if (!bars || i < 1 || i >= bars.length) return null;
  const b = bars[i];
  const prev = bars[i - 1];
  if (!prev.close || !b.close) return null;
  const avgPrice = (b.open + b.high + b.low + b.close) / 4;
  const amountYi = (b.volume * avgPrice) / 1e8;
  if (!Number.isFinite(amountYi) || amountYi <= 0) return null;
  const pctChg = ((b.close - prev.close) / prev.close) * 100;
  const amp = b.high - b.low;
  const pos = amp > 0 ? (b.close - b.open) / amp : 0;
  const bias = 0.1 * clamp(pos, -1, 1) + 0.05 * clamp(pctChg / 3, -1, 1);
  const buyRatio = clamp(0.5 + bias, 0.35, 0.65);
  return {
    amount: amountYi,
    buy: amountYi * buyRatio,
    sell: amountYi * (1 - buyRatio),
    pctChg,
    buyRatio,
    price: b.close,
  };
}

/**
 * 日度主动买卖估算：
 * 公开接口不提供历史每日内外盘，因此以“日K涨跌与振幅”推算主动买卖偏移。
 */
function computeDailyFlow(klinesMap, { minCoverage = 20 } = {}) {
  const byDate = new Map();
  for (const [, bars] of klinesMap.entries()) {
    for (let i = 1; i < bars.length; i++) {
      const est = estimateDayFromBars(bars, i);
      if (!est) continue;
      let item = byDate.get(bars[i].date);
      if (!item) {
        item = { amount: 0, buy: 0, sell: 0, count: 0 };
        byDate.set(bars[i].date, item);
      }
      item.amount += est.amount;
      item.buy += est.buy;
      item.sell += est.sell;
      item.count++;
    }
  }

  return Array.from(byDate.entries())
    .filter(([, v]) => v.count >= minCoverage)
    .map(([date, v]) => ({
      date,
      amount_yi: round(v.amount, 2),
      buy_yi: round(v.buy, 2),
      sell_yi: round(v.sell, 2),
      net_yi: round(v.buy - v.sell, 2),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 历史日期大屏快照：用本地日K重建该交易日收盘后的完整面板（结构与实时 computeDashboard 对齐）。
 * 用于顶部「穿梭机」日期回看。
 */
function computeHistoricalDashboard({
  date,
  klinesMap,
  pool20dAvgYi,
  scales = {},
  shIndex = null,
  prevMarketYi = 0,
  dayMarketYi = 0,
  sharesDate = '',
}) {
  let sumBuy = 0;
  let sumSell = 0;
  let totalAmount = 0;
  const catAmount = new Map();
  const details = [];
  let weightedNum = 0;
  let weightedDen = 0;
  const hasScales = Object.keys(scales).length > 0;

  for (const [sym, code, name, cat] of CORE_ETF_POOL) {
    const bars = klinesMap.get(sym) || [];
    let idx = -1;
    for (let i = bars.length - 1; i >= 0; i--) {
      if (bars[i].date === date) {
        idx = i;
        break;
      }
      if (bars[i].date < date) break;
    }
    if (idx < 1) continue;
    const est = estimateDayFromBars(bars, idx);
    if (!est) continue;

    sumBuy += est.buy;
    sumSell += est.sell;
    totalAmount += est.amount;
    catAmount.set(cat, (catAmount.get(cat) || 0) + est.amount);

    const w = hasScales ? Number(scales[sym]) || 0 : 1;
    if (w > 0) {
      weightedNum += w * est.pctChg;
      weightedDen += w;
    }

    const scale = Number(scales[sym]) > 0 ? Number(scales[sym]) : 0;
    details.push({
      symbol: sym,
      code,
      name,
      category: cat,
      price: round(est.price, 3),
      pct_chg: round(est.pctChg, 2),
      amount_yi: round(est.amount, 2),
      outer_vol: 0,
      inner_vol: 0,
      buy_ratio_pct: round(est.buyRatio * 100, 1),
      est_buy_yi: round(est.buy, 2),
      est_sell_yi: round(est.sell, 2),
      est_net_yi: round(est.buy - est.sell, 2),
      scale_yi: scale > 0 ? round(scale, 1) : 0,
    });
  }

  if (details.length < 10) return null;

  const netAmount = sumBuy - sumSell;
  const netRatio = totalAmount > 0 ? (netAmount / totalAmount) * 100 : 0;
  const buyPct = totalAmount > 0 ? (sumBuy / totalAmount) * 100 : 50;
  const sellPct = 100 - buyPct;

  const avg = pool20dAvgYi > 0 ? pool20dAvgYi : FALLBACK.pool20dAvgYi;
  const baselineMultiple = avg > 0 ? totalAmount / avg : 1;
  const vsFullPct = avg > 0 ? ((totalAmount - avg) / avg) * 100 : 0;
  const weightedChg = weightedDen > 0 ? weightedNum / weightedDen : 0;

  const market = dayMarketYi > 0 ? dayMarketYi : 0;
  const prevMkt = prevMarketYi > 0 ? prevMarketYi : 0;
  const marketDiff = prevMkt > 0 ? market - prevMkt : 0;
  const marketDiffPct = prevMkt > 0 ? (marketDiff / prevMkt) * 100 : 0;

  const pieBreakdown = Array.from(catAmount.entries())
    .map(([category, amount]) => ({
      category,
      amount_yi: round(amount, 2),
      pct: totalAmount > 0 ? round((amount / totalAmount) * 100, 1) : 0,
    }))
    .sort((a, b) => b.amount_yi - a.amount_yi);

  const sh = shIndex || {};

  return {
    generated_at: formatDateTime(nowShanghai()),
    mode: 'history',
    quote_date: date,
    quote_time: '15:00',
    shares_date: sharesDate || prevTradeDate(date),
    pool_size: CORE_ETF_POOL.length,
    summary: {
      est_buy_yi: round(sumBuy, 2),
      est_sell_yi: round(sumSell, 2),
      est_net_yi: round(netAmount, 2),
      total_amount_yi: round(totalAmount, 2),
      buy_pct: round(buyPct, 2),
      sell_pct: round(sellPct, 2),
      net_ratio_pct: round(netRatio, 2),
      judgment: judgeStatus(netRatio),
    },
    sh_index: {
      price: round(sh.price || 0, 2),
      pct_chg: round(sh.pct_chg || 0, 2),
      amount_yi: round(sh.amount_yi || 0, 1),
    },
    pie_breakdown: pieBreakdown,
    bottom_kpis: {
      baseline_multiple: round(baselineMultiple, 2),
      history_progress_pct: 100,
      pool_20d_avg_yi: round(avg, 1),
      vs_20d_full_pct: round(vsFullPct, 1),
      scale_weighted_chg_pct: round(weightedChg, 2),
      market_predicted_yi: Math.round(market),
      market_now_yi: round(market, 1),
      market_diff_yi: Math.round(marketDiff),
      market_diff_pct: round(marketDiffPct, 1),
      prev_market_yi: round(prevMkt, 1),
    },
    details,
    data_source: '新浪日K · 搜狐指数历史',
  };
}

/** 近 N 个交易日日均成交额基线（剔除当日） */
function computeBaselineFromKlines(klinesMap, quoteDate, days = 20) {
  const perEtf = {};
  let totalAvg = 0;
  for (const [sym, code] of CORE_ETF_POOL) {
    const bars = (klinesMap.get(sym) || []).filter((b) => b.date < quoteDate);
    const slice = bars.slice(-days);
    if (!slice.length) continue;
    let avg = 0;
    for (const b of slice) {
      const avgPrice = (b.open + b.high + b.low + b.close) / 4;
      avg += (b.volume * avgPrice) / 1e8;
    }
    avg /= slice.length;
    if (avg > 0) {
      perEtf[code] = round(avg, 3);
      totalAvg += avg;
    }
  }
  return { pool20dAvgYi: round(totalAvg, 1), perEtf };
}

module.exports = {
  progressAt,
  judgeStatus,
  computeDashboard,
  computePlayback,
  computeDailyFlow,
  computeBaselineFromKlines,
  estimateDayFromBars,
  computeHistoricalDashboard,
};
