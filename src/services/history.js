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
const { fetchSinaDaily, fetchPrevMarketAmount } = require('./collector');
const {
  computeDailyFlow,
  computeBaselineFromKlines,
} = require('./calculator');
const { sleep, nowShanghai, hhmmOf, round } = require('../utils');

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

module.exports = {
  ensureHistory,
  getBaseline,
  getHistory,
  syncTodayLiveFlow,
};
