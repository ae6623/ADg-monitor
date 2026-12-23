'use strict';

/**
 * 历史日度数据服务：
 *   - 每日拉取 34 只 ETF 的近 260 个交易日日K，写入 SQLite（etf_daily_kline）；
 *   - 由日K推算日度主动买卖与净买入，写入 daily_flow，供折线/柱状图接口使用；
 *   - 同步维护 20 日成交额基线。
 * 刷新策略：内存缓存 + SQLite；6 小时内不重复拉取；收盘后若当日K线尚未入库则补拉一次。
 */

const db = require('../db');
const { CORE_ETF_POOL } = require('../config');
const { fetchSinaDaily, fetchPrevMarketAmount, fetchSohuIndexDaily } = require('./collector');
const {
  computeDailyFlow,
  computeBaselineFromKlines,
} = require('./calculator');
const { sleep, nowShanghai, hhmmOf, round, dateStrOf } = require('../utils');

const META_KEY = 'meta:kline_sync';
let refreshing = null;

function syncMeta() {
  const rec = db.kvGet(META_KEY);
  return rec ? rec.value : null;
}

async function syncKlines(force = false, quoteDate) {
  const meta = syncMeta();
  const now = nowShanghai();
  const afterClose = hhmmOf(now) >= '15:05';
  const stale = !meta || Date.now() - meta.at > 6 * 60 * 60 * 1000;
  const needPostClose = quoteDate && meta && meta.lastDate < quoteDate && afterClose;
  if (!force && !stale && !needPostClose) return false;

  let ok = 0;
  let lastDate = meta ? meta.lastDate : '';
  const failed = [];
  for (const [symbol] of CORE_ETF_POOL) {
    try {
      const bars = await fetchSinaDaily(symbol, 260);
      if (bars.length) {
        db.replaceSymbolKlines(symbol, bars);
        ok++;
        const d = bars[bars.length - 1].date;
        if (d > lastDate) lastDate = d;
      } else {
        failed.push(symbol);
      }
    } catch (e) {
      failed.push(symbol);
      console.warn(`[history] kline ${symbol} failed: ${e.message}`);
    }
    await sleep(70);
  }

  // 只要有足够标的成功即重算；全部失败则保留旧数据
  if (ok >= 10) {
    const klinesMap = db.getAllKlines();
    const rows = computeDailyFlow(klinesMap);
    db.replaceDailyFlow(rows);
    const baseline = computeBaselineFromKlines(klinesMap, quoteDate || lastDate);
    let prevMarketYi = 0;
    try {
      prevMarketYi = round(await fetchPrevMarketAmount(quoteDate || lastDate), 1);
    } catch (e) {
      console.warn(`[history] prev market failed: ${e.message}`);
    }
    const fullBaseline = {
      date: quoteDate || lastDate,
      updatedAt: Date.now(),
      pool20dAvgYi: baseline.pool20dAvgYi,
      prevMarketYi: prevMarketYi > 0 ? prevMarketYi : undefined,
      perEtf: baseline.perEtf,
      source: 'sina-daily-kline',
    };
    db.kvSet(`baseline:${quoteDate || lastDate}`, fullBaseline, 12 * 60 * 60 * 1000);
    db.kvSet(META_KEY, { at: Date.now(), lastDate, ok, failed }, 12 * 60 * 60 * 1000);
    console.log(
      `[history] synced klines: ok=${ok}, failed=${failed.length}, flowDays=${rows.length}, lastDate=${lastDate}`
    );
    return true;
  }
  throw new Error(`同步日K失败：成功 ${ok} / ${CORE_ETF_POOL.length}`);
}

/** 保证历史数据与基线就绪（并发去重） */
async function ensureHistory({ force = false, quoteDate } = {}) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      await syncKlines(force, quoteDate);
    } catch (e) {
      console.warn(`[history] ensure failed: ${e.message}`);
    } finally {
      refreshing = null;
    }
  })();
  await refreshing;
  return getBaseline(quoteDate);
}

function getBaseline(quoteDate) {
  const date = quoteDate || (syncMeta() && syncMeta().lastDate);
  if (!date) return null;
  const rec = db.kvGet(`baseline:${date}`);
  if (rec && rec.value) return rec.value;
  // 尝试从 SQLite 中的日K即时重算
  try {
    const klinesMap = db.getAllKlines();
    if (klinesMap.size) {
      const b = computeBaselineFromKlines(klinesMap, date);
      return { date, pool20dAvgYi: b.pool20dAvgYi, perEtf: b.perEtf, source: 'sqlite-kline' };
    }
  } catch {
    /* ignore */
  }
  return null;
}

function getHistory(from, to) {
  return db.getDailyFlow(from, to);
}

/** 收盘后用实时大屏的内外盘口径覆盖当日日度估算，保证图上最后一天与首页一致 */
function syncTodayLiveFlow(dashboard) {
  if (!dashboard || !dashboard.summary) return;
  const qt = dashboard.quote_time || '';
  if (qt < '15:00') return;
  const s = dashboard.summary;
  db.upsertDailyFlow({
    date: dashboard.quote_date,
    amount_yi: s.total_amount_yi,
    buy_yi: s.est_buy_yi,
    sell_yi: s.est_sell_yi,
    net_yi: s.est_net_yi,
  });
}

// ==================== 底部 KPI 历史折线 ====================

const MARKET_HIST_KEY = 'market:history';
let marketRefreshing = null;

/** 拉取沪深两市指数日成交额（搜狐历史行情），缓存 6 小时，失败回退旧缓存 */
async function loadMarketHistory(force = false) {
  const rec = db.kvGet(MARKET_HIST_KEY);
  const cached = rec && rec.value && rec.value.byDate ? rec.value : null;
  if (
    !force &&
    cached &&
    cached.shMeta &&
    cached.updatedAt &&
    Date.now() - cached.updatedAt < 6 * 60 * 60 * 1000
  ) {
    return cached;
  }
  if (marketRefreshing) return marketRefreshing;

  marketRefreshing = (async () => {
    try {
      const now = nowShanghai();
      const startD = new Date(now.getTime() - 430 * 24 * 3600 * 1000);
      const start = dateStrOf(startD).replace(/-/g, '');
      const end = dateStrOf(now).replace(/-/g, '');
      const sh = await fetchSohuIndexDaily('zs_000001', start, end);
      await sleep(600);
      const sz = await fetchSohuIndexDaily('zs_399001', start, end);
      const byDate = {};
      const shMeta = {};
      for (const r of sh) {
        byDate[r.date] = (byDate[r.date] || 0) + r.amount_yi;
        shMeta[r.date] = {
          close: Number.isFinite(r.close) ? r.close : 0,
          pct_chg: Number.isFinite(r.pct_chg) ? r.pct_chg : 0,
          amount_yi: round(r.amount_yi, 1),
        };
      }
      for (const r of sz) byDate[r.date] = (byDate[r.date] || 0) + r.amount_yi;
      const payload = { updatedAt: Date.now(), start, end, byDate, shMeta };
      db.kvSet(MARKET_HIST_KEY, payload, 12 * 60 * 60 * 1000);
      console.log(`[history] market history synced: ${Object.keys(byDate).length} days`);
      return payload;
    } catch (e) {
      console.warn(`[history] market history failed: ${e.message}`);
      return cached;
    } finally {
      marketRefreshing = null;
    }
  })();
  return marketRefreshing;
}

/**
 * 底部 5 张 KPI 卡对应的日度历史序列（点击卡片展开折线图）：
 *   baseline     成交额 / 20日基线（倍）
 *   pool_amount  重点池成交额与20日均额（亿）
 *   weighted_chg 规模加权涨跌（%，按当前规模固定权重）
 *   net_flow     主动买卖估算净买入（亿）
 *   market       沪深两市日成交额（亿）
 */
async function getKpiHistory({ scales = {}, quoteDate = null, latestMarketYi = null, toDate = null } = {}) {
  const allFlows = db.getDailyFlow();
  if (!allFlows.length) return null;
  // 时间穿梭：仅保留所选日期及之前的数据（MA20 仍按全量历史计算后再截断）
  let flows = allFlows;
  if (toDate) {
    flows = allFlows.filter((f) => f.date <= toDate);
    if (!flows.length) return null;
  }
  const dates = flows.map((f) => f.date);
  const amount = flows.map((f) => round(f.amount_yi, 2));
  const net = flows.map((f) => round(f.net_yi, 2));

  // 前 20 交易日均额（不含当日）与倍数
  const ma20 = [];
  for (let i = 0; i < amount.length; i++) {
    if (i < 20) {
      ma20.push(null);
      continue;
    }
    let s = 0;
    for (let j = i - 20; j < i; j++) s += amount[j] || 0;
    ma20.push(round(s / 20, 2));
  }
  const ratio = amount.map((v, i) => (ma20[i] && ma20[i] > 0 ? round(v / ma20[i], 3) : null));

  // 日度规模加权涨跌：以当前各 ETF 规模为固定权重
  const klinesMap = db.getAllKlines();
  const pctByDate = new Map();
  for (const [sym, bars] of klinesMap.entries()) {
    for (let i = 1; i < bars.length; i++) {
      const prev = bars[i - 1];
      const b = bars[i];
      if (!prev.close || !b.close) continue;
      let m = pctByDate.get(b.date);
      if (!m) {
        m = new Map();
        pctByDate.set(b.date, m);
      }
      m.set(sym, ((b.close - prev.close) / prev.close) * 100);
    }
  }
  const useScale = Object.keys(scales).length > 0;
  const weighted = dates.map((date) => {
    const m = pctByDate.get(date);
    if (!m) return null;
    let num = 0;
    let den = 0;
    for (const [sym] of CORE_ETF_POOL) {
      const pct = m.get(sym);
      if (pct === undefined) continue;
      const w = useScale ? Number(scales[sym]) || 0 : 1;
      if (w <= 0) continue;
      num += w * pct;
      den += w;
    }
    return den > 0 ? round(num / den, 2) : null;
  });

  // 市场量能：沪深两市成交额（搜狐）；最新一日用实时预测覆盖
  const mh = await loadMarketHistory();
  const market = dates.map((d) => {
    const v = mh && mh.byDate ? mh.byDate[d] : null;
    return v ? round(v, 1) : null;
  });
  if (quoteDate && latestMarketYi > 0) {
    const idx = dates.indexOf(quoteDate);
    if (idx >= 0) market[idx] = round(latestMarketYi, 1);
  }

  return {
    indicators: {
      baseline: {
        key: 'baseline',
        title: '成交额 / 20日基线',
        subtitle: '重点池成交额 ÷ 前20日均额',
        unit: '×',
        decimals: 2,
        color: '#f0b64a',
        ref: 1,
        refLabel: '1×',
        dates,
        series: [{ name: '成交额 / 20日均额', data: ratio }],
        note: '日度成交额按日K成交量×均价估算；倍数为当日重点池成交额除以前20个交易日日均成交额。',
      },
      pool_amount: {
        key: 'pool_amount',
        title: '重点池成交额',
        subtitle: '日度成交额与20日均额（亿元）',
        unit: '亿',
        decimals: 1,
        colors: ['#5aa9ff', '#f0b64a'],
        dates,
        series: [
          { name: '重点池成交额', data: amount },
          { name: '20日均额', data: ma20 },
        ],
        note: '日度成交额按日K成交量×均价估算；20日均额为前20个交易日均值。',
      },
      weighted_chg: {
        key: 'weighted_chg',
        title: '规模加权涨跌',
        subtitle: '按当前 ETF 规模加权（%）',
        unit: '%',
        decimals: 2,
        color: '#ff7b70',
        ref: 0,
        dates,
        series: [{ name: '规模加权涨跌', data: weighted }],
        note: '按当前各 ETF 规模为固定权重，对每日涨跌幅加权计算，与首页实时口径一致。',
      },
      net_flow: {
        key: 'net_flow',
        title: '主动买卖估算',
        subtitle: '日度估算净买入（亿元）',
        unit: '亿',
        decimals: 1,
        color: '#ff9a62',
        ref: 0,
        dates,
        series: [{ name: '估算净买入', data: net }],
        note: '日度主动买卖按日K涨跌与振幅推算；收盘后最新一日采用实时内外盘口径。',
      },
      market: {
        key: 'market',
        title: '市场量能（预测）',
        subtitle: mh ? '沪深两市日成交额（亿元）' : '市场成交额（历史数据暂缺）',
        unit: '亿',
        decimals: 0,
        color: '#35d3a6',
        ref: 0,
        dates,
        series: [{ name: '两市成交额', data: market }],
        note: '历史为沪深两市日成交额（不含北交所）；最新一日为实时预测口径。',
      },
    },
  };
}

module.exports = {
  ensureHistory,
  getBaseline,
  getHistory,
  syncTodayLiveFlow,
  getKpiHistory,
  loadMarketHistory,
};
