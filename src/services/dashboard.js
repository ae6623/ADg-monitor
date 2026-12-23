'use strict';

/**
 * 大屏状态与刷新编排：实时行情（内存/SQLite 缓存 + 过期兜底）、时点回放、每日快照归档。
 */

const { CORE_ETF_POOL, FALLBACK, CACHE_TTL } = require('../config');
const { fetchQuotes, fetchMinuteBars } = require('./collector');
const { computeDashboard, computePlayback } = require('./calculator');
const history = require('./history');
const cache = require('../cache');
const db = require('../db');
const { sleep, formatDateTime, nowShanghai, dateStrOf } = require('../utils');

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

module.exports = {
  state,
  refreshRealtime,
  refreshPlayback,
  restoreCachedPlayback,
  getSnapshot,
};
