'use strict';

/**
 * 大屏状态与刷新编排：实时行情（内存/SQLite 缓存 + 过期兜底）、时点回放、每日快照归档。
 */

const { CORE_ETF_POOL, FALLBACK, CACHE_TTL } = require('../config');
const { fetchQuotes, fetchMinuteBars, fetchMinuteBarsForDate } = require('./collector');
const { computeDashboard, computePlayback, computeHistoricalDashboard, computeBaselineFromKlines } = require('./calculator');
const history = require('./history');
const cache = require('../cache');
const db = require('../db');
const { sleep, formatDateTime, nowShanghai, dateStrOf, shiftMonth } = require('../utils');

const state = {
  dashboard: null,
  playback: [],
  playbackRaw: {},
  lastRefreshAt: 0,
  lastPlaybackAt: 0,
  playbackUpdatedAt: 0,
  errors: [],
};

function pushError(msg) {
  state.errors.push(`${formatDateTime(nowShanghai())} ${msg}`);
  if (state.errors.length > 12) state.errors.shift();
}

async function refreshRealtime() {
  try {
    const quotes = await cache.wrap('quotes:latest', {
      ttlMs: CACHE_TTL.quotes,
      loader: fetchQuotes,
      persistent: true,
    });
    if (!quotes || !Object.keys(quotes).length) throw new Error('行情接口返回空数据');

    const first = quotes[CORE_ETF_POOL[0][0]];
    let quoteDate = dateStrOf(nowShanghai());
    if (first && first.quote_time && first.quote_time.length >= 8) {
      quoteDate = `${first.quote_time.slice(0, 4)}-${first.quote_time.slice(4, 6)}-${first.quote_time.slice(6, 8)}`;
    }

    let baseline = history.getBaseline(quoteDate);
    if (!baseline) {
      // 历史基线尚未同步完成时，先触发一次后台同步，并使用兜底常量
      history.ensureHistory({ quoteDate }).catch(() => {});
      baseline = { pool20dAvgYi: FALLBACK.pool20dAvgYi, prevMarketYi: FALLBACK.prevMarketYi };
    }

    const dashboard = computeDashboard({ quotes, baseline, quoteDate });
    state.dashboard = dashboard;
    state.lastRefreshAt = Date.now();

    // 每日快照写入 SQLite
    try {
      const brief = { ...dashboard, details: undefined };
      db.saveDailySnapshot(quoteDate, brief);
    } catch (e) {
      pushError(`snapshot: ${e.message}`);
    }
    // 收盘后把实时口径写回当日 daily_flow，保证历史图最后一天与大屏一致
    try {
      history.syncTodayLiveFlow(dashboard);
    } catch (e) {
      pushError(`sync flow: ${e.message}`);
    }
    return dashboard;
  } catch (e) {
    pushError(`realtime: ${e.message}`);
    // 缓存层已做过期兜底；若仍失败则沿用上次状态
    return state.dashboard;
  }
}

async function fetchAllMinutes() {
  const allBars = {};
  let ok = 0;
  for (const [sym] of CORE_ETF_POOL) {
    try {
      const { date, bars } = await fetchMinuteBars(sym);
      if (bars.length) {
        allBars[sym] = bars;
        ok++;
      }
    } catch (e) {
      console.warn(`[playback] minute ${sym} failed: ${e.message}`);
    }
    await sleep(65);
  }
  if (ok < 10) throw new Error(`分时数据不足（${ok}/${CORE_ETF_POOL.length}）`);
  return allBars;
}

async function refreshPlayback(force = false) {
  const now = Date.now();
  if (!force && now - state.lastPlaybackAt < 55000) return state.playback;
  try {
    const key = `playback:bars:${(state.dashboard && state.dashboard.quote_date) || dateStrOf(nowShanghai())}`;
    const bars = await cache.wrap(key, {
      ttlMs: CACHE_TTL.playback,
      loader: fetchAllMinutes,
      persistent: true,
    });
    state.playbackRaw = bars;
    const playback = computePlayback(bars, state.dashboard && state.dashboard.summary);
    state.playback = playback;
    state.lastPlaybackAt = Date.now();
    state.playbackUpdatedAt = Date.now();
    try {
      cache.set(
        'playback:computed:latest',
        { date: (state.dashboard && state.dashboard.quote_date) || '', items: playback },
        24 * 60 * 60 * 1000
      );
    } catch {
      /* ignore */
    }
    return playback;
  } catch (e) {
    pushError(`playback: ${e.message}`);
    restoreCachedPlayback();
    return state.playback;
  }
}

/** 启动或上游全挂时，恢复 SQLite 中上次计算好的回放 */
function restoreCachedPlayback() {
  if (state.playback.length) return;
  try {
    const rec = db.kvGet('playback:computed:latest');
    const payload = rec && rec.value;
    if (payload && Array.isArray(payload.items) && payload.items.length) {
      state.playback = payload.items;
      state.playbackUpdatedAt = rec.updatedAt;
    }
  } catch {
    /* ignore */
  }
}

function getSnapshot() {
  const d = state.dashboard;
  if (!d) {
    return { ok: false, generated_at: formatDateTime(nowShanghai()), playback: state.playback, errors: state.errors };
  }
  return {
    ok: true,
    generated_at: formatDateTime(nowShanghai()),
    ...d,
    playback: state.playback,
    playback_count: state.playback.length,
    last_refresh_at: state.lastRefreshAt,
    last_playback_at: state.lastPlaybackAt,
  };
}

// ==================== 时间穿梭（历史日期回看） ====================

const histCache = new Map(); // date -> { at, data }
const histPlaybackInflight = new Map();
const HIST_CACHE_TTL = 5 * 60 * 1000;

function getLiveDate() {
  if (state.dashboard && state.dashboard.quote_date) return state.dashboard.quote_date;
  return dateStrOf(nowShanghai());
}

/** 日期选择器允许范围：最近 1 个月 ~ 最新交易日 */
function getDateRange() {
  const max = getLiveDate();
  return { min: shiftMonth(max, -1), max };
}

/** 历史日期的分时回放（腾讯多日分时接口仅保留近 5 个交易日） */
async function getHistoricalPlayback(date, flowDates, summary) {
  const recent = flowDates.slice(-5);
  if (!recent.includes(date)) {
    return {
      playback: [],
      playback_available: false,
      playback_note: '该日期暂无分时回放（仅保留近 5 个交易日分钟数据）',
    };
  }
  const key = `playback:day:${date}`;
  const rec = db.kvGet(key);
  if (rec && rec.value && Array.isArray(rec.value.playback) && rec.value.playback.length) {
    return { playback: rec.value.playback, playback_available: true };
  }
  if (histPlaybackInflight.has(date)) return histPlaybackInflight.get(date);

  const task = (async () => {
    const symbols = CORE_ETF_POOL.map((x) => x[0]);
    const allBars = {};
    let ok = 0;
    let cursor = 0;
    async function worker() {
      while (cursor < symbols.length) {
        const sym = symbols[cursor++];
        try {
          const bars = await fetchMinuteBarsForDate(sym, date);
          if (bars && bars.length) {
            allBars[sym] = bars;
            ok++;
          }
        } catch (e) {
          console.warn(`[history-playback] ${sym} ${date} failed: ${e.message}`);
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker(), worker()]);
    if (ok < 10) {
      return {
        playback: [],
        playback_available: false,
        playback_note: '该日期分时数据暂不可用',
      };
    }
    const playback = computePlayback(allBars, summary);
    try {
      db.kvSet(key, { date, playback }, 7 * 24 * 3600 * 1000);
    } catch {
      /* ignore */
    }
    return { playback, playback_available: true };
  })();
  histPlaybackInflight.set(date, task);
  try {
    return await task;
  } finally {
    histPlaybackInflight.delete(date);
  }
}

/**
 * 历史日期大屏：根据本地日K + 资金流 + 市场历史重建那一天收盘后的面板，
 * 并附带该日分时回放（近 5 个交易日可用）。
 */
async function getHistoricalDashboard(requestedDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate || '')) return { error: '日期格式无效' };
  const liveDate = getLiveDate();
  const minDate = shiftMonth(liveDate, -1);

  const flows = db.getDailyFlow();
  if (!flows.length) return { error: '历史数据尚未就绪' };

  // 严格早于实时日期的交易日可作为历史回看目标
  const candidates = flows.map((f) => f.date).filter((d) => d >= minDate && d < liveDate);
  if (!candidates.length) return { error: '最近一个月暂无可回看的历史交易日' };

  let effective = null;
  for (const d of candidates) {
    if (d <= requestedDate) effective = d;
    else break;
  }
  if (!effective) effective = candidates[0];

  const cached = histCache.get(effective);
  if (cached && Date.now() - cached.at < HIST_CACHE_TTL) {
    return {
      ...cached.data,
      requested_date: requestedDate,
      date_adjusted: cached.data.effective_date !== requestedDate,
    };
  }

  const idx = flows.findIndex((f) => f.date === effective);
  const flowRow = idx >= 0 ? flows[idx] : null;
  const prevFlow = idx > 0 ? flows[idx - 1] : null;
  const klinesMap = db.getAllKlines();
  const base = computeBaselineFromKlines(klinesMap, effective);

  // 实时规模权重（与底部 KPI 历史折线口径一致）
  const scales = {};
  if (state.dashboard && Array.isArray(state.dashboard.details)) {
    for (const r of state.dashboard.details) {
      if (r.symbol && r.scale_yi > 0) scales[r.symbol] = r.scale_yi;
    }
  }

  let mh = null;
  try {
    mh = await history.loadMarketHistory();
  } catch (e) {
    console.warn(`[history] load market history failed: ${e.message}`);
  }
  const byDate = (mh && mh.byDate) || {};
  const shMeta = (mh && mh.shMeta) || {};
  const sh = shMeta[effective] || null;
  const dayMarketYi = Number(byDate[effective]) || 0;
  const prevMarketYi = prevFlow ? Number(byDate[prevFlow.date]) || 0 : 0;

  const dashboard = computeHistoricalDashboard({
    date: effective,
    klinesMap,
    pool20dAvgYi: base.pool20dAvgYi,
    scales,
    shIndex: sh ? { price: sh.close, pct_chg: sh.pct_chg, amount_yi: sh.amount_yi } : null,
    prevMarketYi,
    dayMarketYi,
    sharesDate: prevFlow ? prevFlow.date : '',
  });
  if (!dashboard) return { error: `${effective} 历史数据不足，无法回看` };

  const pb = await getHistoricalPlayback(effective, flows.map((f) => f.date), {
    est_net_yi: flowRow ? flowRow.net_yi : 0,
  });
  dashboard.playback = pb.playback;
  dashboard.playback_available = pb.playback_available;
  if (pb.playback_note) dashboard.playback_note = pb.playback_note;
  dashboard.effective_date = effective;
  dashboard.requested_date = requestedDate;
  dashboard.date_adjusted = effective !== requestedDate;
  dashboard.date_range = { min: minDate, max: liveDate };

  histCache.set(effective, { at: Date.now(), data: dashboard });
  if (histCache.size > 40) histCache.delete(histCache.keys().next().value);
  return dashboard;
}

module.exports = {
  state,
  refreshRealtime,
  refreshPlayback,
  restoreCachedPlayback,
  getSnapshot,
  getDateRange,
  getHistoricalDashboard,
};
