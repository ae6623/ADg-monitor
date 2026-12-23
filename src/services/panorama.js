'use strict';

/**
 * 市场全景分析：量能（含自动事件）、融资融券、市场水位分布、杠杆结构（市值分层）。
 * 数据源：东财指数日K / 大盘资金流 / 两融汇总与明细 / 全A快照，
 * 历史宽表落 SQLite daily_market_metrics，两融个股明细落 margin_detail_daily。
 */

const {
  MARKET_CAP_BUCKETS,
  RISK_ZONE_MARGIN_RATIO_PCT,
  EVENT_THRESHOLDS,
  PANORAMA_TTL,
} = require('../config');
const {
  fetchIndexKlines,
  fetchEastmoneyFundFlow,
  fetchEastmoneyMarginSummary,
  fetchEastmoneyMarginDetail,
  fetchEastmoneyBreadthDistribution,
  fetchEastmoneyIndustryMap,
  fetchAShareSnapshot,
} = require('./collector');
const db = require('../db');
const { round, nowShanghai, formatDateTime, hhmmOf } = require('../utils');

const state = {
  data: null,
  updatedAt: 0,
  error: null,
  syncing: null,
};

const mem = new Map();

function isTradingWindow() {
  const d = nowShanghai();
  const day = d.getDay();
  const hm = hhmmOf(d);
  return day >= 1 && day <= 5 && hm >= '09:10' && hm <= '15:10';
}

/** 内存 + SQLite 两级缓存，失败回退旧值 */
async function loadCached(key, ttlMs, loader, force = false) {
  const now = Date.now();
  const m = mem.get(key);
  if (!force && m && now - m.at < ttlMs) return m.value;
  let sqliteRec = null;
  try {
    sqliteRec = db.kvGet(key);
  } catch {
    sqliteRec = null;
  }
  if (!force && sqliteRec && sqliteRec.value && now - sqliteRec.updatedAt < ttlMs) {
    mem.set(key, { at: sqliteRec.updatedAt, value: sqliteRec.value });
    return sqliteRec.value;
  }
  try {
    const value = await loader();
    if (value === undefined || value === null) throw new Error('empty');
    mem.set(key, { at: Date.now(), value });
    try {
      db.kvSet(key, value, ttlMs);
    } catch {
      /* ignore */
    }
    return value;
  } catch (e) {
    const fallback = (m && m.value) || (sqliteRec && sqliteRec.value);
    if (fallback) {
      console.warn(`[panorama] ${key} 刷新失败（${e.message}），使用缓存旧值`);
      return fallback;
    }
    throw e;
  }
}

// ==================== 指标计算 ====================

function calcPercentile(series, value) {
  const clean = series.filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
  if (!clean.length) return 50;
  let cnt = 0;
  for (const v of clean) if (Number(v) <= Number(value)) cnt++;
  return round((cnt / clean.length) * 100, 1);
}

function percentileOf(arr, p) {
  const sorted = arr
    .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
    .map(Number)
    .sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function computeMa(values, n) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] || 0;
    if (i >= n) sum -= values[i - n] || 0;
    out.push(i >= n - 1 ? round(sum / n, 2) : null);
  }
  return out;
}

/** 模块 1：市场量能 KPI + 均线 + 分位带 + 自动事件标注 */
function buildVolumeModule(metrics, shPctByDate) {
  const window = 283;
  const all = metrics.filter((r) => r.total_amount_yi !== null && r.total_amount_yi !== undefined);
  const ma5All = computeMa(all.map((r) => Number(r.total_amount_yi) || 0), 5);
  const ma20All = computeMa(all.map((r) => Number(r.total_amount_yi) || 0), 20);
  const full = all.map((r, i) => ({
    date: r.date,
    total_amount_yi: round(r.total_amount_yi, 1),
    ma5: ma5All[i],
    ma20: ma20All[i],
    main_net_inflow_yi: r.main_net_inflow_yi,
    turnover_pct: r.turnover_pct,
    total_mcap_wan_yi: r.total_mcap_wan_yi !== null && r.total_mcap_wan_yi !== undefined ? round(r.total_mcap_wan_yi, 2) : null,
    float_mcap_wan_yi: r.float_mcap_wan_yi !== null && r.float_mcap_wan_yi !== undefined ? round(r.float_mcap_wan_yi, 2) : null,
  }));
  const df = full.slice(-window);
  if (!df.length) return null;

  const amounts = df.map((r) => r.total_amount_yi);
  const latest = df[df.length - 1];
  const prev = df.length > 1 ? df[df.length - 2] : latest;
  const weekAgo = df.length > 5 ? df[df.length - 6] : latest;

  const p10 = percentileOf(amounts, 10);
  const p20 = percentileOf(amounts, 20);
  const p50 = percentileOf(amounts, 50);
  const p80 = percentileOf(amounts, 80);
  const p90 = percentileOf(amounts, 90);
  const volMin = Math.min(...amounts);
  const volMax = Math.max(...amounts);
  const volP = calcPercentile(amounts, latest.total_amount_yi);

  const events = [];
  const pushEvent = (i, type, extra) => {
    const row = df[i];
    if (!row) return;
    events.push({ date: row.date, type, value: row.total_amount_yi, ...(extra || {}) });
  };

  let maxIdx = 0;
  let minIdx = 0;
  for (let i = 1; i < df.length; i++) {
    if (df[i].total_amount_yi > df[maxIdx].total_amount_yi) maxIdx = i;
    if (df[i].total_amount_yi < df[minIdx].total_amount_yi) minIdx = i;
  }
  pushEvent(maxIdx, '天量');
  if (minIdx !== maxIdx) pushEvent(minIdx, '地量');

  let upStreak = 0;
  let downStreak = 0;
  for (let i = 1; i < df.length; i++) {
    const cur = df[i];
    const prv = df[i - 1];

    if (prv.ma5 !== null && prv.ma20 !== null && cur.ma5 !== null && cur.ma20 !== null) {
      if (prv.ma5 <= prv.ma20 && cur.ma5 > cur.ma20) pushEvent(i, '均额上穿');
      else if (prv.ma5 >= prv.ma20 && cur.ma5 < cur.ma20) pushEvent(i, '均额下穿');
    }

    if (cur.ma20 && cur.ma20 > 0) {
      const ratio = cur.total_amount_yi / cur.ma20;
      if (ratio >= EVENT_THRESHOLDS.vol_surge_ratio) pushEvent(i, '放量', { note: `${ratio.toFixed(2)}×MA20` });
      else if (ratio <= EVENT_THRESHOLDS.vol_shrink_ratio) pushEvent(i, '缩量', { note: `${ratio.toFixed(2)}×MA20` });
    }

    if (cur.total_amount_yi > prv.total_amount_yi) {
      upStreak++;
      if (downStreak >= EVENT_THRESHOLDS.consecutive_days) {
        pushEvent(i - 1, `${downStreak}连缩`);
      }
      downStreak = 0;
    } else if (cur.total_amount_yi < prv.total_amount_yi) {
      downStreak++;
      if (upStreak >= EVENT_THRESHOLDS.consecutive_days) {
        pushEvent(i - 1, `${upStreak}连放`);
      }
      upStreak = 0;
    } else {
      if (upStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(i - 1, `${upStreak}连放`);
      if (downStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(i - 1, `${downStreak}连缩`);
      upStreak = 0;
      downStreak = 0;
    }

    // 地量反转：前一日处于低位（<=P10），次日放量 >20% 且大盘收阳
    if (prv.total_amount_yi <= p10 && cur.total_amount_yi >= prv.total_amount_yi * 1.2) {
      const pct = shPctByDate.get(cur.date);
      if (pct !== undefined && pct > 0) pushEvent(i, '地量反转');
    }
  }
  const lastIdx = df.length - 1;
  if (upStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(lastIdx, `${upStreak}连放`);
  if (downStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(lastIdx, `${downStreak}连缩`);

  events.sort((a, b) => a.date.localeCompare(b.date));

  // 资金温度：近 20 日主力净流入占成交额比重的历史分位
  const flowRows = all.filter((r) => r.main_net_inflow_yi !== null && r.main_net_inflow_yi !== undefined);
  const flowRatios = [];
  for (let i = 19; i < flowRows.length; i++) {
    let net = 0;
    let amt = 0;
    for (let j = i - 19; j <= i; j++) {
      net += Number(flowRows[j].main_net_inflow_yi) || 0;
      amt += Number(flowRows[j].total_amount_yi) || 0;
    }
    if (amt > 0) flowRatios.push(round((net / amt) * 100, 3));
  }
  const latestRatio = flowRatios.length ? flowRatios[flowRatios.length - 1] : 0;
  const capitalTemp = flowRatios.length ? calcPercentile(flowRatios, latestRatio) : 50;

  // 市场温度：成交额分位、换手率分位、赚钱效应、主力资金分位加权合成
  const turnoverSeries = df.map((r) => r.turnover_pct).filter((v) => v !== null && v !== undefined);
  const latestTurnover = turnoverSeries.length ? Number(turnoverSeries[turnoverSeries.length - 1]) : 0;
  const turnoverP = turnoverSeries.length ? calcPercentile(turnoverSeries, latestTurnover) : 50;
  const breadth = metrics.breadth || {};
  const up = Number(breadth.up_count) || 0;
  const down = Number(breadth.down_count) || 0;
  const breadthScore = up + down > 0 ? round((up / (up + down)) * 100, 1) : 50;
  const marketTemp = round(0.35 * volP + 0.2 * turnoverP + 0.25 * breadthScore + 0.2 * capitalTemp, 1);

  const sumFlow = (n) => {
    const vals = df
      .slice(-n)
      .map((r) => r.main_net_inflow_yi)
      .filter((v) => v !== null && v !== undefined);
    return vals.length ? round(vals.reduce((s, v) => s + Number(v), 0), 1) : 0;
  };

  return {
    kpis: {
      total_amount_wan_yi: round(latest.total_amount_yi / 1e4, 2),
      total_amount_yi: latest.total_amount_yi,
      dod_pct: prev.total_amount_yi > 0 ? round((latest.total_amount_yi / prev.total_amount_yi - 1) * 100, 1) : 0,
      wow_pct: weekAgo.total_amount_yi > 0 ? round((latest.total_amount_yi / weekAgo.total_amount_yi - 1) * 100, 1) : 0,
      total_mcap_wan_yi: round(Number(breadth.total_mcap_wan_yi) || 0, 2),
      float_mcap_wan_yi: round(Number(breadth.float_mcap_wan_yi) || 0, 2),
      turnover_pct: round(latestTurnover, 2),
      ma5_wan_yi: latest.ma5 !== null ? round(latest.ma5 / 1e4, 2) : 0,
      ma20_wan_yi: latest.ma20 !== null ? round(latest.ma20 / 1e4, 2) : 0,
      amount_percentile: volP,
      up_count: up,
      down_count: down,
      main_net_inflow_yi: round(Number(latest.main_net_inflow_yi) || 0, 1),
      main_5d_yi: sumFlow(5),
      main_20d_yi: sumFlow(20),
      capital_temp: capitalTemp,
      capital_ratio_pct: round(latestRatio, 2),
      market_temp: marketTemp,
      turnover_percentile: turnoverP,
      breadth_score: breadthScore,
    },
    bands: {
      p10: round(p10, 1),
      p20: round(p20, 1),
      p50: round(p50, 1),
      p80: round(p80, 1),
      p90: round(p90, 1),
      min: round(volMin, 1),
      max: round(volMax, 1),
    },
    events,
    series: df.map((r) => ({
      date: r.date,
      total_amount_yi: r.total_amount_yi,
      ma5: r.ma5,
      ma20: r.ma20,
      main_net_inflow_yi: r.main_net_inflow_yi !== null && r.main_net_inflow_yi !== undefined ? round(r.main_net_inflow_yi, 1) : null,
      turnover_pct: r.turnover_pct,
      total_mcap_wan_yi: r.total_mcap_wan_yi,
      float_mcap_wan_yi: r.float_mcap_wan_yi,
    })),
    mcap_series: df.map((r) => ({
      date: r.date,
      total_mcap_wan_yi: r.total_mcap_wan_yi,
      float_mcap_wan_yi: r.float_mcap_wan_yi,
    })),
  };
}

/** 模块 2：融资融券 KPI + 风险区 + ETF 两融 + 杠杆异动事件 */
function buildMarginModule(marginItems, detail, breadth, marketAmountYi, metrics = []) {
  const df = (marginItems || []).slice(-500).map((r) => ({ ...r }));
  if (!df.length) return null;
  const latest = df[df.length - 1];
  const rzPeak = Math.max(...df.map((r) => r.rz_balance_yi));
  const rz20dAgo = df.length > 20 ? df[df.length - 21].rz_balance_yi : latest.rz_balance_yi;
  const rq20dAgo = df.length > 20 ? df[df.length - 21].rq_balance_yi : latest.rq_balance_yi;

  for (let i = 0; i < df.length; i++) {
    df[i].rz_1d_pct = i > 0 && df[i - 1].rz_balance_yi > 0 ? ((df[i].rz_balance_yi / df[i - 1].rz_balance_yi - 1) * 100) : null;
    df[i].rz_5d_pct = i >= 5 && df[i - 5].rz_balance_yi > 0 ? ((df[i].rz_balance_yi / df[i - 5].rz_balance_yi - 1) * 100) : null;
  }

  const floatByDate = new Map(
    (metrics || []).map((m) => [m.date, m.float_mcap_wan_yi])
  );
  let netBuy5d = 0;
  for (let i = 0; i < df.length; i++) {
    netBuy5d += Number(df[i].rz_net_buy_yi) || 0;
    if (i >= 5) netBuy5d -= Number(df[i - 5].rz_net_buy_yi) || 0;
    df[i].rz_net_buy_5d_yi = i >= 4 ? round(netBuy5d, 1) : null;
    const fw = floatByDate.get(df[i].date);
    const totalMargin = Number(df[i].rz_balance_yi || 0) + Number(df[i].rq_balance_yi || 0);
    df[i].margin_to_float_pct = fw > 0 ? round((totalMargin / (fw * 1e4)) * 100, 2) : null;
  }

  const etfRows = (detail || []).filter((r) => r.is_etf);
  const etfMarginYi = etfRows.reduce((s, r) => s + r.rz_bal_yi + r.rq_bal_yi, 0);
  const totalMarginYi = latest.rz_balance_yi + latest.rq_balance_yi;

  // 风险区：个股融资余额 / 流通市值 >= 8%
  const caps = breadth.caps || {};
  let riskCount = 0;
  let riskRzYi = 0;
  const riskStocks = [];
  for (const row of detail || []) {
    if (row.is_etf) continue;
    const cap = caps[row.code];
    const floatMcap = cap && cap.float_mcap_yi > 0 ? cap.float_mcap_yi : row.float_mcap_yi;
    if (!floatMcap || floatMcap <= 0) continue;
    const ratio = (row.rz_bal_yi / floatMcap) * 100;
    if (ratio >= RISK_ZONE_MARGIN_RATIO_PCT) {
      riskCount++;
      riskRzYi += row.rz_bal_yi;
      riskStocks.push({
        code: row.code,
        name: cap && cap.name ? cap.name : row.name,
        rz_bal_yi: round(row.rz_bal_yi, 2),
        float_mcap_yi: round(floatMcap, 1),
        ratio_pct: round(ratio, 2),
        pct_chg: round((cap && cap.pct_chg) || row.pct_chg || 0, 2),
      });
    }
  }
  riskStocks.sort((a, b) => b.ratio_pct - a.ratio_pct);

  const events = [];
  const bands = [];
  let upStreak = 0;
  let downStreak = 0;
  let curBand = null;
  const closeBand = (endDate) => {
    if (curBand) {
      curBand.end = endDate;
      bands.push(curBand);
      curBand = null;
    }
  };
  const pushEvent = (i, type, extra) => {
    const r = df[i];
    if (!r) return;
    events.push({
      date: r.date,
      type,
      value: round(r.rz_balance_yi, 1),
      ...(extra || {}),
    });
  };
  for (let i = 0; i < df.length; i++) {
    const r = df[i];
    const fastType =
      r.rz_5d_pct !== null
        ? r.rz_5d_pct >= EVENT_THRESHOLDS.fast_leverage_5d_pct
          ? '快速加杠杆'
          : r.rz_5d_pct <= -EVENT_THRESHOLDS.fast_leverage_5d_pct
            ? '快速去杠杆'
            : null
        : null;
    if (fastType) {
      if (curBand && curBand.type === fastType) curBand.end = r.date;
      else {
        closeBand(r.date);
        curBand = { start: r.date, end: r.date, type: fastType };
      }
    } else {
      closeBand(r.date);
    }
    if (r.rz_1d_pct !== null && r.rz_1d_pct <= EVENT_THRESHOLDS.single_day_drop_pct) {
      pushEvent(i, '单日急跌', { note: `${r.rz_1d_pct.toFixed(2)}%` });
    }

    if (i > 0) {
      const diff = r.rz_balance_yi - df[i - 1].rz_balance_yi;
      if (diff > 0) {
        upStreak++;
        if (downStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(i - 1, `${downStreak}连减`);
        downStreak = 0;
      } else if (diff < 0) {
        downStreak++;
        if (upStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(i - 1, `${upStreak}连增`);
        upStreak = 0;
      } else {
        if (upStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(i - 1, `${upStreak}连增`);
        if (downStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(i - 1, `${downStreak}连减`);
        upStreak = 0;
        downStreak = 0;
      }
    }
  }
  closeBand(df[df.length - 1].date);
  const lastI = df.length - 1;
  if (upStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(lastI, `${upStreak}连增`);
  if (downStreak >= EVENT_THRESHOLDS.consecutive_days) pushEvent(lastI, `${downStreak}连减`);
  events.sort((a, b) => a.date.localeCompare(b.date));

  const floatMcapWanYi = Number(breadth.float_mcap_wan_yi) || 0;
  const marketAmt = Number(marketAmountYi) || 0;
  return {
    margin_date: latest.date,
    kpis: {
      rz_balance_wan_yi: round(latest.rz_balance_yi / 1e4, 2),
      rz_balance_yi: round(latest.rz_balance_yi, 1),
      rz_vs_peak_pct: rzPeak > 0 ? round((latest.rz_balance_yi / rzPeak - 1) * 100, 1) : 0,
      rz_20d_pct: rz20dAgo > 0 ? round((latest.rz_balance_yi / rz20dAgo - 1) * 100, 1) : 0,
      rz_net_buy_yi: round(latest.rz_net_buy_yi, 1),
      rz_buy_yi: round(latest.rz_buy_yi, 1),
      rz_buy_share_pct: marketAmt > 0 ? round((latest.rz_buy_yi / marketAmt) * 100, 2) : 0,
      rq_balance_yi: round(latest.rq_balance_yi, 1),
      rq_20d_pct: rq20dAgo > 0 ? round((latest.rq_balance_yi / rq20dAgo - 1) * 100, 1) : 0,
      rq_share_pct: totalMarginYi > 0 ? round((latest.rq_balance_yi / totalMarginYi) * 100, 2) : 0,
      margin_to_float_pct: floatMcapWanYi > 0 ? round((totalMarginYi / (floatMcapWanYi * 1e4)) * 100, 2) : 0,
      risk_zone_count: riskCount,
      risk_zone_rz_yi: round(riskRzYi, 1),
      risk_zone_share_pct: latest.rz_balance_yi > 0 ? round((riskRzYi / latest.rz_balance_yi) * 100, 1) : 0,
      etf_margin_yi: round(etfMarginYi, 2),
      etf_margin_share_pct: totalMarginYi > 0 ? round((etfMarginYi / totalMarginYi) * 100, 2) : 0,
      rz_5d_pct: latest.rz_5d_pct !== null ? round(latest.rz_5d_pct, 2) : 0,
      rz_1d_pct: latest.rz_1d_pct !== null ? round(latest.rz_1d_pct, 2) : 0,
    },
    bands,
    events,
    risk_stocks: riskStocks.slice(0, 15),
    series: df.map((r) => ({
      date: r.date,
      rz_balance_yi: round(r.rz_balance_yi, 1),
      rq_balance_yi: round(r.rq_balance_yi, 1),
      rz_net_buy_yi: round(r.rz_net_buy_yi, 1),
      rz_net_buy_5d_yi: r.rz_net_buy_5d_yi,
      rz_5d_pct: r.rz_5d_pct !== null ? round(r.rz_5d_pct, 2) : null,
      rz_1d_pct: r.rz_1d_pct !== null ? round(r.rz_1d_pct, 2) : null,
      margin_to_float_pct: r.margin_to_float_pct,
    })),
  };
}

/** 模块 3：市场水位分布（5 大指标统一 0~100 分位尺） */
function buildPercentileDistribution(metrics) {
  const mapping = [
    { label: '融资余额', col: 'rz_balance_yi', unit: '亿', decimals: 1, scale: 1 },
    { label: '融券余额', col: 'rq_balance_yi', unit: '亿', decimals: 1, scale: 1 },
    { label: '总市值', col: 'total_mcap_wan_yi', unit: '万亿', decimals: 2, scale: 1 },
    { label: '成交额', col: 'total_amount_yi', unit: '亿', decimals: 0, scale: 1 },
    { label: '换手率', col: 'turnover_pct', unit: '%', decimals: 2, scale: 1 },
  ];
  const winRows = metrics.slice(-500);
  const yearRows = metrics.slice(-250);
  const rows = [];
  for (const item of mapping) {
    const valid = (list) =>
      list
        .map((r) => r[item.col])
        .filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)))
        .map(Number);
    const sWin = valid(winRows);
    const sYear = valid(yearRows);
    if (!sWin.length) continue;
    const cur = sWin[sWin.length - 1];
    const sorted = sWin.slice().sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    const peak = Math.max(...sWin);
    const trough = Math.min(...sWin);
    rows.push({
      metric: item.label,
      col: item.col,
      unit: item.unit,
      decimals: item.decimals,
      current: round(cur, item.decimals),
      window_p: calcPercentile(sWin, cur),
      year_1_p: sYear.length ? calcPercentile(sYear, cur) : calcPercentile(sWin, cur),
      median: round(med, item.decimals),
      vs_median_pct: med > 0 ? round((cur / med - 1) * 100, 1) : 0,
      peak: round(peak, item.decimals),
      vs_peak_pct: peak > 0 ? round((cur / peak - 1) * 100, 1) : 0,
      trough: round(trough, item.decimals),
      vs_trough_pct: trough > 0 ? round((cur / trough - 1) * 100, 1) : 0,
      window_days: sWin.length,
      year_days: sYear.length,
    });
  }
  return rows;
}

/** 模块 4：杠杆结构（按总市值 6 分层 + 按一级行业统计只数、融资/融券余额与渗透率） */
function buildLeverageStructure(detail, caps, industryMap = {}) {
  const bucketMap = new Map();
  for (const [name] of MARKET_CAP_BUCKETS) {
    bucketMap.set(name, { bucket: name, count: 0, rz_bal_yi: 0, rq_bal_yi: 0, total_mcap_yi: 0, float_mcap_yi: 0 });
  }
  const indMap = new Map();
  let industryMatched = 0;
  for (const row of detail || []) {
    if (row.is_etf) continue;
    const cap = caps[row.code];
    if (!cap || !(cap.total_mcap_yi > 0)) continue;
    const mcap = cap.total_mcap_yi;
    for (const [name, low, high] of MARKET_CAP_BUCKETS) {
      if (mcap >= low && mcap < high) {
        const b = bucketMap.get(name);
        b.count++;
        b.rz_bal_yi += row.rz_bal_yi;
        b.rq_bal_yi += row.rq_bal_yi;
        b.total_mcap_yi += mcap;
        b.float_mcap_yi += cap.float_mcap_yi || 0;
        break;
      }
    }
    const ind = (industryMap && industryMap[row.code]) || '';
    if (ind) {
      industryMatched++;
      let g = indMap.get(ind);
      if (!g) {
        g = { bucket: ind, count: 0, rz_bal_yi: 0, rq_bal_yi: 0, total_mcap_yi: 0 };
        indMap.set(ind, g);
      }
      g.count++;
      g.rz_bal_yi += row.rz_bal_yi;
      g.rq_bal_yi += row.rq_bal_yi;
      g.total_mcap_yi += mcap;
    }
  }
  const totalRz = Array.from(bucketMap.values()).reduce((s, b) => s + b.rz_bal_yi, 0);
  const result = MARKET_CAP_BUCKETS.map(([name]) => {
    const b = bucketMap.get(name);
    const penetration = b.total_mcap_yi > 0 ? (b.rz_bal_yi / b.total_mcap_yi) * 100 : 0;
    const share = totalRz > 0 ? (b.rz_bal_yi / totalRz) * 100 : 0;
    return {
      bucket: name,
      count: b.count,
      rz_bal_yi: round(b.rz_bal_yi, 1),
      rq_bal_yi: round(b.rq_bal_yi, 1),
      total_mcap_wan_yi: round(b.total_mcap_yi / 1e4, 2),
      rz_share_pct: round(share, 1),
      penetration_pct: round(penetration, 2),
    };
  });
  const industries = Array.from(indMap.values())
    .map((b) => {
      const penetration = b.total_mcap_yi > 0 ? (b.rz_bal_yi / b.total_mcap_yi) * 100 : 0;
      const share = totalRz > 0 ? (b.rz_bal_yi / totalRz) * 100 : 0;
      return {
        bucket: b.bucket,
        count: b.count,
        rz_bal_yi: round(b.rz_bal_yi, 1),
        rq_bal_yi: round(b.rq_bal_yi, 1),
        total_mcap_wan_yi: round(b.total_mcap_yi / 1e4, 2),
        rz_share_pct: round(share, 1),
        penetration_pct: round(penetration, 2),
      };
    })
    .sort((a, b) => b.rz_bal_yi - a.rz_bal_yi);
  const maxLayer = result.reduce((a, b) => (b.rz_bal_yi > a.rz_bal_yi ? b : a), result[0]);
  const maxPen = result.reduce((a, b) => (b.penetration_pct > a.penetration_pct ? b : a), result[0]);
  const maxInd = industries.reduce((a, b) => (!a || b.rz_bal_yi > a.rz_bal_yi ? b : a), null);
  const maxIndPen = industries.reduce((a, b) => (!a || b.penetration_pct > a.penetration_pct ? b : a), null);
  return {
    buckets: result,
    industries,
    summary: {
      total_stocks: result.reduce((s, x) => s + x.count, 0),
      total_rz_wan_yi: round(totalRz / 1e4, 2),
      largest_bucket: maxLayer ? `${maxLayer.bucket} · ${maxLayer.rz_share_pct}%` : '--',
      highest_penetration: maxPen ? `${maxPen.bucket} · ${maxPen.penetration_pct}%` : '--',
      industry_matched: industryMatched,
      total_industries: industries.length,
      largest_industry: maxInd ? `${maxInd.bucket} · ${maxInd.rz_share_pct}%` : '--',
      highest_industry_penetration: maxIndPen
        ? `${maxIndPen.bucket} · ${maxIndPen.penetration_pct}%`
        : '--',
    },
  };
}

// ==================== 市场涨跌分布（全A快照） ====================

const BREADTH_AMOUNT_BUCKETS = [
  { label: '<0.1亿', low: 0, high: 0.1 },
  { label: '0.1~0.2亿', low: 0.1, high: 0.2 },
  { label: '0.2~0.5亿', low: 0.2, high: 0.5 },
  { label: '0.5~1亿', low: 0.5, high: 1 },
  { label: '1~2亿', low: 1, high: 2 },
  { label: '2~5亿', low: 2, high: 5 },
  { label: '5~10亿', low: 5, high: 10 },
  { label: '10~20亿', low: 10, high: 20 },
  { label: '20~50亿', low: 20, high: 50 },
  { label: '50~100亿', low: 50, high: 100 },
  { label: '>100亿', low: 100, high: Infinity },
];

// 与 docs/a-.md 规范对齐：成交额 11 档、总市值 11 档（亿元）
const BREADTH_MCAP_BUCKETS = [
  { label: '<20亿', low: 0, high: 20 },
  { label: '20~30亿', low: 20, high: 30 },
  { label: '30~50亿', low: 30, high: 50 },
  { label: '50~80亿', low: 50, high: 80 },
  { label: '80~100亿', low: 80, high: 100 },
  { label: '100~200亿', low: 100, high: 200 },
  { label: '200~500亿', low: 200, high: 500 },
  { label: '500~1000亿', low: 500, high: 1000 },
  { label: '1000~3000亿', low: 1000, high: 3000 },
  { label: '3000~5000亿', low: 3000, high: 5000 },
  { label: '>5000亿', low: 5000, high: Infinity },
];

// keys 对应东财 getTopicZDFenBu 的 -11..11 分档
const BREADTH_BINS = [
  { label: '≤ -10%', sub: '跌停/深跌', side: 'down', keys: [-11], test: (p) => p <= -10 },
  { label: '(-10,-8%]', sub: '(-10%,-8%]', side: 'down', keys: [-10, -9], test: (p) => p > -10 && p <= -8 },
  { label: '(-8,-6%]', sub: '(-8%,-6%]', side: 'down', keys: [-8, -7], test: (p) => p > -8 && p <= -6 },
  { label: '(-6,-4%]', sub: '(-6%,-4%]', side: 'down', keys: [-6, -5], test: (p) => p > -6 && p <= -4 },
  { label: '(-4,-2%]', sub: '(-4%,-2%]', side: 'down', keys: [-4, -3], test: (p) => p > -4 && p <= -2 },
  { label: '(-2,0)', sub: '(-2%,0)', side: 'down', keys: [-2, -1], test: (p) => p > -2 && p < 0 },
  { label: '0%', sub: '平盘', side: 'flat', keys: [0], test: (p) => p === 0 },
  { label: '(0,2%)', sub: '(0,2%)', side: 'up', keys: [1, 2], test: (p) => p > 0 && p < 2 },
  { label: '[2,4%)', sub: '[2%,4%)', side: 'up', keys: [3, 4], test: (p) => p >= 2 && p < 4 },
  { label: '[4,6%)', sub: '[4%,6%)', side: 'up', keys: [5, 6], test: (p) => p >= 4 && p < 6 },
  { label: '[6,8%)', sub: '[6%,8%)', side: 'up', keys: [7, 8], test: (p) => p >= 6 && p < 8 },
  { label: '[8,10%)', sub: '[8%,10%)', side: 'up', keys: [9, 10], test: (p) => p >= 8 && p < 10 },
  { label: '≥ 10%', sub: '涨停/大涨', side: 'up', keys: [11], test: (p) => p >= 10 },
];

function fenbuVal(counts, k) {
  const v = Number(counts && counts[String(k)]);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

function estimateMedianFromFenbu(counts, total) {
  const half = total / 2;
  let cum = 0;
  for (let k = -11; k <= 11; k++) {
    const c = fenbuVal(counts, k);
    if (!c) continue;
    if (cum + c >= half) {
      const frac = (half - cum) / c;
      if (k === 0) return 0;
      if (k < 0) {
        const lo = k <= -11 ? -11 : k;
        const hi = k + 1;
        return lo + frac * (hi - lo);
      }
      const lo = k - 1;
      const hi = k >= 11 ? 11 : k;
      return lo + frac * (hi - lo);
    }
    cum += c;
  }
  return 0;
}

/** 按板块规则精准判定涨停/跌停（主板 10%、ST 5%、创业板/科创板 20%、北交所 30%） */
function detectLimitCounts(list) {
  let zt = 0;
  let dt = 0;
  for (const item of list) {
    const price = Number(item.price) || 0;
    const pre = Number(item.pre_close) || 0;
    if (!(price > 0) || !(pre > 0)) continue;
    const code = String(item.code || '');
    const name = String(item.name || '').toUpperCase();
    let limit = 0.1;
    if (code.startsWith('8') || code.startsWith('4') || code.startsWith('92')) limit = 0.3;
    else if (code.startsWith('300') || code.startsWith('301') || code.startsWith('688')) limit = 0.2;
    else if (name.includes('ST')) limit = 0.05;
    const ztPrice = Math.round((pre * (1 + limit) + 1e-8) * 100) / 100;
    const dtPrice = Math.round((pre * (1 - limit) + 1e-8) * 100) / 100;
    if (price >= ztPrice) zt++;
    else if (price <= dtPrice) dt++;
  }
  return { zt, dt };
}

function sentimentOf(upRatio, downRatio) {
  if (downRatio >= 70) return { label: '↓ 普跌', tone: 'down' };
  if (downRatio >= 55) return { label: '↘ 偏弱', tone: 'down' };
  if (upRatio >= 70) return { label: '↑ 普涨', tone: 'up' };
  if (upRatio >= 55) return { label: '↗ 偏强', tone: 'up' };
  return { label: '→ 分化', tone: 'flat' };
}

function medianOf(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildBucketRows(list, defs, field, total, totalVal) {
  const rows = defs.map((d) => ({
    label: d.label,
    count: 0,
    up: 0,
    flat: 0,
    down: 0,
    valueSum: 0,
    amount_yi: 0,
    total_mcap_wan_yi: 0,
    pcts: [],
  }));
  for (const item of list) {
    const v = Number(item[field]);
    if (!Number.isFinite(v) || v < 0) continue;
    let idx = -1;
    for (let i = 0; i < defs.length; i++) {
      if (v >= defs[i].low && v < defs[i].high) {
        idx = i;
        break;
      }
    }
    if (idx < 0) continue;
    const b = rows[idx];
    b.count++;
    if (item.pct > 0) b.up++;
    else if (item.pct < 0) b.down++;
    else b.flat++;
    b.valueSum += v;
    b.amount_yi += Number(item.amount_yi) || 0;
    b.total_mcap_wan_yi += (Number(item.total_mcap_yi) || 0) / 1e4;
    b.pcts.push(item.pct);
  }
  return rows.map((b) => {
    const med = b.count > 0 ? round(medianOf(b.pcts), 2) : 0;
    return {
      label: b.label,
      bucket: b.label,
      count: b.count,
      share_pct: total > 0 ? round((b.count / total) * 100, 1) : 0,
      weight_pct: totalVal > 0 ? round((b.valueSum / totalVal) * 100, 1) : 0,
      up: b.up,
      flat: b.flat,
      down: b.down,
      up_pct: b.count > 0 ? round((b.up / b.count) * 100, 1) : 0,
      flat_pct: b.count > 0 ? round((b.flat / b.count) * 100, 1) : 0,
      down_pct: b.count > 0 ? round((b.down / b.count) * 100, 1) : 0,
      amount_wan_yi: round(b.amount_yi / 1e4, 2),
      total_mcap_wan_yi: round(b.total_mcap_wan_yi, 2),
      median_pct: med,
      median_chg: med,
    };
  });
}

function formatQdate(qdate) {
  const raw = String(qdate || '');
  return /^\d{8}$/.test(raw) ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}` : raw || null;
}

function buildBreadthDistribution(breadth, zdFenbu, fallback = {}) {
  const b = breadth || {};
  const caps = b.caps || {};
  const list = [];
  for (const code of Object.keys(caps)) {
    const c = caps[code] || {};
    const pctRaw = Number(c.pct_chg);
    const pct = Number.isFinite(pctRaw) ? pctRaw : 0;
    const amountYi = Number(c.amount_yi) || 0;
    const mcapYi = Number(c.total_mcap_yi) || 0;
    const price = Number(c.price) || 0;
    const preClose = Number(c.pre_close) || 0;
    // 过滤停牌/无价无成交无涨跌的异常记录
    if (!(price > 0 || amountYi > 0 || pct !== 0)) continue;
    list.push({
      code,
      name: c.name || '',
      pct,
      amount_yi: amountYi,
      total_mcap_yi: mcapYi,
      price,
      pre_close: preClose,
    });
  }
  const layerTotal = list.length;
  const totalAmountYi = list.reduce((s, x) => s + x.amount_yi, 0);
  const totalMcapYi = list.reduce((s, x) => s + x.total_mcap_yi, 0);
  const limits = detectLimitCounts(list);
  const amountWanYi =
    Number(b.snapshot_amount_yi) > 0
      ? round(Number(b.snapshot_amount_yi) / 1e4, 2)
      : totalAmountYi > 0
        ? round(totalAmountYi / 1e4, 2)
        : round(Number(fallback.amountWanYi) || 0, 2);
  const mcapWanYi =
    Number(b.total_mcap_wan_yi) > 0
      ? round(Number(b.total_mcap_wan_yi), 2)
      : totalMcapYi > 0
        ? round(totalMcapYi / 1e4, 2)
        : round(Number(fallback.mcapWanYi) || 0, 2);
  const bucketsAmount = buildBucketRows(list, BREADTH_AMOUNT_BUCKETS, 'amount_yi', layerTotal, totalAmountYi);
  const bucketsMcap = buildBucketRows(list, BREADTH_MCAP_BUCKETS, 'total_mcap_yi', layerTotal, totalMcapYi);

  // 优先使用东财涨跌分布接口（23 档实时），失败时回退全A快照计算
  const counts = zdFenbu && zdFenbu.counts;
  let source = 'snapshot';
  let asOf = (b && b.as_of) || null;
  let summary = null;
  let distribution = null;

  if (counts) {
    let total = 0;
    let up = 0;
    let flat = 0;
    let down = 0;
    for (let k = -11; k <= 11; k++) {
      const c = fenbuVal(counts, k);
      total += c;
      if (k > 0) up += c;
      else if (k < 0) down += c;
      else flat += c;
    }
    if (total > 0) {
      source = 'eastmoney';
      asOf = formatQdate(zdFenbu.qdate) || asOf;
      const median = estimateMedianFromFenbu(counts, total);
      const upPct = round((up / total) * 100, 1);
      const flatPct = round((flat / total) * 100, 1);
      const downPct = round((down / total) * 100, 1);
      const senti = sentimentOf(upPct, downPct);
      summary = {
        total,
        up_count: up,
        flat_count: flat,
        down_count: down,
        up_pct: upPct,
        flat_pct: flatPct,
        down_pct: downPct,
        median_pct: round(median, 2),
        median_chg_pct: round(median, 2),
        limit_up_count: limits.zt,
        limit_down_count: limits.dt,
        amount_wan_yi: amountWanYi,
        total_mcap_wan_yi: mcapWanYi,
        down_ratio_pct: downPct,
        sentiment_label: senti.label,
        sentiment_tone: senti.tone,
      };
      distribution = BREADTH_BINS.map((bin) => ({
        label: bin.label,
        sub: bin.sub,
        side: bin.side,
        count: bin.keys.reduce((s, k) => s + fenbuVal(counts, k), 0),
      })).map((x) => ({ ...x, share_pct: round((x.count / total) * 100, 2) }));
    }
  }

  if (!distribution) {
    const total = layerTotal;
    if (!total) {
      return {
        as_of: asOf,
        distribution_source: source,
        layer_source: 'snapshot',
        layer_total: 0,
        snapshot_total: 0,
        summary: {
          total: 0,
          up_count: 0,
          flat_count: 0,
          down_count: 0,
          up_pct: 0,
          flat_pct: 0,
          down_pct: 0,
          median_pct: 0,
          median_chg_pct: 0,
          limit_up_count: limits.zt,
          limit_down_count: limits.dt,
          amount_wan_yi: amountWanYi,
          total_mcap_wan_yi: mcapWanYi,
          down_ratio_pct: 0,
          sentiment_label: '→ 分化',
          sentiment_tone: 'flat',
        },
        distribution: [],
        buckets_amount: bucketsAmount,
        buckets_mcap: bucketsMcap,
      };
    }
    let up = 0;
    let flat = 0;
    let down = 0;
    const bins = BREADTH_BINS.map((bin) => ({
      label: bin.label,
      sub: bin.sub,
      side: bin.side,
      count: 0,
    }));
    const allPcts = [];
    for (const item of list) {
      const pct = item.pct;
      allPcts.push(pct);
      if (pct > 0) up++;
      else if (pct < 0) down++;
      else flat++;
      for (let i = 0; i < BREADTH_BINS.length; i++) {
        if (BREADTH_BINS[i].test(pct)) {
          bins[i].count++;
          break;
        }
      }
    }
    const upPct = round((up / total) * 100, 1);
    const flatPct = round((flat / total) * 100, 1);
    const downPct = round((down / total) * 100, 1);
    const senti = sentimentOf(upPct, downPct);
    const median = round(medianOf(allPcts), 2);
    summary = {
      total,
      up_count: up,
      flat_count: flat,
      down_count: down,
      up_pct: upPct,
      flat_pct: flatPct,
      down_pct: downPct,
      median_pct: median,
      median_chg_pct: median,
      limit_up_count: limits.zt,
      limit_down_count: limits.dt,
      amount_wan_yi: amountWanYi,
      total_mcap_wan_yi: mcapWanYi,
      down_ratio_pct: downPct,
      sentiment_label: senti.label,
      sentiment_tone: senti.tone,
    };
    distribution = bins.map((x) => ({ ...x, share_pct: round((x.count / total) * 100, 2) }));
  }

  return {
    as_of: asOf,
    distribution_source: source,
    layer_source: 'snapshot',
    layer_total: layerTotal,
    snapshot_total: layerTotal,
    summary,
    distribution,
    buckets_amount: bucketsAmount,
    buckets_mcap: bucketsMcap,
  };
}

// ==================== 同步编排 ====================

async function buildPanorama({ force = false, quoteDate = null } = {}) {
  const ttlBreadth = isTradingWindow() ? PANORAMA_TTL.breadthTrading : PANORAMA_TTL.breadthIdle;

  const klines = await loadCached(
    'panorama:index_klines',
    PANORAMA_TTL.klines,
    () => fetchIndexKlines(600),
    force
  );
  const fundFlow = await loadCached(
    'panorama:fundflow',
    PANORAMA_TTL.fundFlow,
    () => fetchEastmoneyFundFlow(),
    force
  );
  const marginSummary = await loadCached(
    'panorama:margin_summary',
    PANORAMA_TTL.marginSummary,
    () => fetchEastmoneyMarginSummary(500),
    force
  );
  // 涨跌分布优先走东财 push2ex 直连接口；全A快照仅用于分层结构/精准涨跌停/两融等明细模块
  const [zdRes, breadthRes] = await Promise.all([
    loadCached('panorama:zd_fenbu', ttlBreadth, () => fetchEastmoneyBreadthDistribution(), force)
      .then((v) => ({ ok: true, v }))
      .catch((e) => ({ ok: false, e })),
    loadCached('panorama:breadth:v2', ttlBreadth, () => fetchAShareSnapshot(), force)
      .then((v) => ({ ok: true, v }))
      .catch((e) => ({ ok: false, e })),
  ]);
  const zdFenbu = zdRes.ok ? zdRes.v : null;
  if (!zdRes.ok) {
    console.warn(`[panorama] 东财涨跌分布接口不可用（${zdRes.e.message}），回退全A快照分页计算`);
  }
  let breadth = breadthRes.ok ? breadthRes.v : null;
  if (!breadth) {
    if (!zdFenbu) throw new Error(`全A快照不可用：${breadthRes.e.message}`);
    console.warn(`[panorama] 全A快照不可用（${breadthRes.e.message}），仅保留直连涨跌分布`);
    breadth = {
      stock_count: 0,
      up_count: 0,
      down_count: 0,
      total_mcap_wan_yi: 0,
      float_mcap_wan_yi: 0,
      snapshot_amount_yi: 0,
      caps: {},
    };
  }

  const marginDate = marginSummary.length ? marginSummary[marginSummary.length - 1].date : '';
  let detail = [];
  if (marginDate) {
    try {
      detail = await loadCached(
        `panorama:margin_detail:${marginDate}`,
        PANORAMA_TTL.marginDetail,
        async () => {
          const rows = await fetchEastmoneyMarginDetail(marginDate);
          if (!rows.length) throw new Error('两融明细为空');
          db.replaceMarginDetail(marginDate, rows);
          return rows;
        },
        force
      );
      if (!detail.length) detail = db.getMarginDetail(marginDate);
    } catch (e) {
      const stored = db.getMarginDetail(marginDate);
      if (stored.length) detail = stored;
      console.warn(`[panorama] 两融明细不可用: ${e.message}`);
    }
  }

  const flowByDate = new Map((fundFlow || []).map((r) => [r.date, r]));
  const marginByDate = new Map((marginSummary || []).map((r) => [r.date, r]));
  const shPctByDate = new Map((klines || []).map((r) => [r.date, r.sh_pct_chg]));

  const existing = new Map(db.getDailyMetrics(0).map((r) => [r.date, r]));
  const ratio = breadth.float_mcap_wan_yi > 0 ? breadth.total_mcap_wan_yi / breadth.float_mcap_wan_yi : 0;
  const klineDates = new Set((klines || []).map((k) => k.date));
  const liveDate = quoteDate && klineDates.has(quoteDate) ? quoteDate : klines.length ? klines[klines.length - 1].date : null;

  const mergedRows = [];
  for (const k of klines || []) {
    const ex = existing.get(k.date);
    const m = marginByDate.get(k.date) || {};
    const flow = flowByDate.get(k.date);
    const ltsz = m.ltsz_wan_yi > 0 ? m.ltsz_wan_yi : null;
    const isLiveSnapshot = liveDate === k.date && breadth.stock_count > 0;
    let floatWan = ltsz;
    let totalWan = ltsz && ratio > 0 ? round(ltsz * ratio, 2) : null;
    let turnover = ltsz && ltsz > 0 ? round((k.amount_yi / (ltsz * 1e4)) * 100, 3) : null;
    let amountYi = round(k.amount_yi, 1);
    let upCount = null;
    let downCount = null;
    if (isLiveSnapshot) {
      amountYi = round(k.amount_yi > 0 ? k.amount_yi : breadth.snapshot_amount_yi, 1);
      floatWan = round(breadth.float_mcap_wan_yi, 2);
      totalWan = round(breadth.total_mcap_wan_yi, 2);
      turnover = floatWan > 0 ? round((amountYi / (floatWan * 1e4)) * 100, 3) : null;
      upCount = breadth.up_count;
      downCount = breadth.down_count;
    } else if (ex && ex.up_count !== null && ex.up_count !== undefined) {
      // 保留此前已采集的真实快照行，不被估算值覆盖
      amountYi = ex.total_amount_yi;
      floatWan = ex.float_mcap_wan_yi;
      totalWan = ex.total_mcap_wan_yi;
      turnover = ex.turnover_pct;
      upCount = ex.up_count;
      downCount = ex.down_count;
    }
    mergedRows.push({
      trade_date: k.date,
      total_amount_yi: amountYi,
      float_mcap_wan_yi: floatWan,
      total_mcap_wan_yi: totalWan,
      turnover_pct: turnover,
      up_count: upCount,
      down_count: downCount,
      rz_balance_yi: m.rz_balance_yi !== undefined ? round(m.rz_balance_yi, 1) : null,
      rq_balance_yi: m.rq_balance_yi !== undefined ? round(m.rq_balance_yi, 1) : null,
      rz_buy_yi: m.rz_buy_yi !== undefined ? round(m.rz_buy_yi, 1) : null,
      main_net_inflow_yi: flow ? round(flow.main_net_yi, 2) : null,
    });
  }
  db.upsertDailyMetrics(mergedRows);

  const metrics = db.getDailyMetrics(500);
  const marketAmountYi = metrics.length ? Number(metrics[metrics.length - 1].total_amount_yi) || 0 : 0;
  const metricsWithBreadth = Object.assign(metrics, { breadth: {
    up_count: breadth.up_count,
    down_count: breadth.down_count,
    total_mcap_wan_yi: breadth.total_mcap_wan_yi,
    float_mcap_wan_yi: breadth.float_mcap_wan_yi,
  } });

  const volume = buildVolumeModule(metricsWithBreadth, shPctByDate);
  const margin = buildMarginModule(marginSummary, detail, breadth, marketAmountYi, metrics);
  const distribution = buildPercentileDistribution(metrics);
  let industryMap = {};
  if (detail.length) {
    try {
      industryMap = await loadCached(
        'panorama:industry_map',
        7 * 24 * 3600 * 1000,
        () => fetchEastmoneyIndustryMap(),
        false
      );
    } catch (e) {
      console.warn(`[panorama] 行业映射不可用: ${e.message}`);
    }
  }
  const leverage = buildLeverageStructure(detail, breadth.caps || {}, industryMap);
  const breadthDistribution = buildBreadthDistribution(breadth, zdFenbu, {
    amountWanYi: volume.kpis ? volume.kpis.total_amount_wan_yi : 0,
    mcapWanYi: volume.kpis ? volume.kpis.total_mcap_wan_yi : 0,
  });

  return {
    ok: true,
    updated_at: formatDateTime(nowShanghai()),
    market_date: liveDate,
    margin_date: marginDate,
    t1_note: '行情截面为最新交易日，两融明细为 T-1 日披露口径',
    meta: {
      index_days: (klines || []).length,
      stock_count: breadth.stock_count,
      margin_stocks: detail.length,
      margin_etfs: detail.filter((r) => r.is_etf).length,
      metrics_days: metrics.length,
    },
    volume,
    margin,
    distribution,
    breadth_distribution: breadthDistribution,
    leverage_structure: leverage,
  };
}

/** 构造指定历史日期的全景视图：时间序列截断至该日，快照模块沿用最新截面 */
async function getPanoramaForDate(date) {
  const live = state.data;
  if (!live) return null;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= (live.market_date || '')) return live;

  let klines = (mem.get('panorama:index_klines') || {}).value || [];
  if (!klines.length) {
    try {
      klines = await loadCached('panorama:index_klines', PANORAMA_TTL.klines, () => fetchIndexKlines(600), false);
    } catch {
      klines = [];
    }
  }
  let marginSummary = (mem.get('panorama:margin_summary') || {}).value || [];
  if (!marginSummary.length) {
    try {
      marginSummary = await loadCached(
        'panorama:margin_summary',
        PANORAMA_TTL.marginSummary,
        () => fetchEastmoneyMarginSummary(500),
        false
      );
    } catch {
      marginSummary = [];
    }
  }

  const metricsAll = db.getDailyMetrics(0);
  const metricsHist = metricsAll.filter((r) => r.date <= date);
  if (!metricsHist.length) return live;
  const sel = metricsHist[metricsHist.length - 1];
  const effDate = sel.date || date;

  const shPctByDate = new Map(
    (klines || []).filter((k) => k.date <= effDate).map((k) => [k.date, k.sh_pct_chg])
  );
  const breadthHist = {
    up_count: Number(sel.up_count) || 0,
    down_count: Number(sel.down_count) || 0,
    total_mcap_wan_yi: Number(sel.total_mcap_wan_yi) || 0,
    float_mcap_wan_yi: Number(sel.float_mcap_wan_yi) || 0,
  };
  const metricsWithBreadth = Object.assign(metricsHist.slice(), { breadth: breadthHist });
  const volume = buildVolumeModule(metricsWithBreadth, shPctByDate);

  const marginHistRaw = (marginSummary || []).filter((r) => r.date <= effDate);
  let detail = [];
  if (live.margin_date) {
    detail =
      (mem.get(`panorama:margin_detail:${live.margin_date}`) || {}).value ||
      db.getMarginDetail(live.margin_date);
  }
  const margin = marginHistRaw.length
    ? buildMarginModule(marginHistRaw, detail, breadthHist, Number(sel.total_amount_yi) || 0, metricsHist)
    : live.margin;
  const distribution = buildPercentileDistribution(metricsHist);
  const snapshotDate = live.market_date || effDate;

  return {
    ...live,
    mode: 'history',
    effective_date: effDate,
    requested_date: date,
    market_date: effDate,
    margin_date: (margin && margin.margin_date) || live.margin_date,
    snapshot_date: snapshotDate,
    t1_note: `历史回看：量能/两融/水位序列截至 ${effDate}；涨跌分布、杠杆结构与两融个股明细为最新披露截面（${snapshotDate}）`,
    volume: volume || live.volume,
    margin: margin || live.margin,
    distribution: distribution && distribution.length ? distribution : live.distribution,
  };
}

/** 返回最新全景数据；过期时后台/同步刷新。首次无数据时等待本次构建 */
async function getPanorama({ force = false, quoteDate = null } = {}) {
  const fresh = state.data && !force && Date.now() - state.updatedAt < PANORAMA_TTL.result;
  if (fresh) return state.data;
  if (state.syncing) {
    if (state.data) return state.data;
    return state.syncing;
  }
  const task = (async () => {
    try {
      const data = await buildPanorama({ force, quoteDate });
      state.data = data;
      state.updatedAt = Date.now();
      state.error = null;
      return data;
    } catch (e) {
      state.error = e.message;
      console.warn(`[panorama] 构建失败: ${e.message}`);
      if (state.data) return state.data;
      return null;
    } finally {
      state.syncing = null;
    }
  })();
  state.syncing = task;
  return task;
}

/** 调度入口：有缓存直接返回并异步刷新，无缓存时触发构建 */
function ensurePanorama(opts = {}) {
  if (state.syncing) return state.syncing;
  const fresh = state.data && !opts.force && Date.now() - state.updatedAt < PANORAMA_TTL.result;
  if (fresh) return Promise.resolve(state.data);
  if (state.data && !opts.force) {
    getPanorama(opts).catch(() => {});
    return Promise.resolve(state.data);
  }
  return getPanorama(opts);
}

module.exports = {
  getPanorama,
  getPanoramaForDate,
  ensurePanorama,
  state,
  // 导出纯计算函数便于测试
  calcPercentile,
  buildVolumeModule,
  buildMarginModule,
  buildPercentileDistribution,
  buildBreadthDistribution,
  buildLeverageStructure,
};
