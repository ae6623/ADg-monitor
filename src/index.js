'use strict';

/**
 * 应用入口：启动 HTTP 服务 + 定时采集调度。
 * 交易时段每 30 秒刷新行情与指标；每约 1 分钟更新时点回放；盘后 5 分钟巡检并跨日切换。
 */

// node:sqlite 在 Node 22 仍标记为实验特性，屏蔽单条告警避免污染日志
const originalEmitWarning = process.emitWarning;
process.emitWarning = function patchedEmitWarning(warning, ...args) {
  if (String(warning).includes('SQLite')) return;
  return originalEmitWarning.call(process, warning, ...args);
};

const { PORT, HOST } = require('./config');
const { createServer } = require('./app');
const dashboard = require('./services/dashboard');
const history = require('./services/history');
const panorama = require('./services/panorama');
const db = require('./db');
const cache = require('./cache');
const { nowShanghai, hhmmOf, toMin, formatDateTime } = require('./utils');

let lastHistoryCheck = 0;
let lastPanoramaCheck = 0;

function isTradingTime(date) {
  const day = date.getDay();
  const hm = toMin(hhmmOf(date));
  return day >= 1 && day <= 5 && hm >= 9 * 60 + 25 && hm <= 15 * 60 + 5;
}

async function tick() {
  const now = nowShanghai();
  const trading = isTradingTime(now);

  if (trading || Date.now() - dashboard.state.lastRefreshAt > 5 * 60000) {
    await dashboard.refreshRealtime();
  }
  if (trading && Date.now() - dashboard.state.lastPlaybackAt > 55000) {
    await dashboard.refreshPlayback();
  }
  // 历史日K/基线：每 5 分钟检查一次（内部按 6 小时 TTL 与收盘后条件决定是否真正拉取）
  if (Date.now() - lastHistoryCheck > 5 * 60 * 1000) {
    lastHistoryCheck = Date.now();
    const qd = dashboard.state.dashboard && dashboard.state.dashboard.quote_date;
    history
      .ensureHistory({ quoteDate: qd })
      .then(() => {
        // 基线补齐后再刷新一次实时指标
        return dashboard.refreshRealtime();
      })
      .catch((e) => console.warn(`[history] background ensure failed: ${e.message}`));
  }
  // 市场全景：每 5 分钟检查一次（内部按各自 TTL 决定是否真正拉取上游）
  if (Date.now() - lastPanoramaCheck > 5 * 60 * 1000) {
    lastPanoramaCheck = Date.now();
    const qd = dashboard.state.dashboard && dashboard.state.dashboard.quote_date;
    panorama.ensurePanorama({ quoteDate: qd }).catch((e) => console.warn(`[panorama] tick failed: ${e.message}`));
  }
}

let server;
async function bootstrap() {
  server = createServer();
  server.listen(PORT, HOST, () => {
    console.log(`[etf-tracker] listening on http://${HOST}:${PORT}`);
  });

  dashboard.restoreCachedPlayback();

  // 1) 先出实时快照（优先命中内存/SQLite 缓存，冷启动约 1 秒）
  await dashboard.refreshRealtime();
  console.log(`[etf-tracker] initial dashboard ready at ${formatDateTime(nowShanghai())}`);

  // 2) 并行：历史日K/基线同步 + 分时回放
  history
    .ensureHistory({ quoteDate: dashboard.state.dashboard && dashboard.state.dashboard.quote_date })
    .then(async () => {
      await dashboard.refreshRealtime();
      history.syncTodayLiveFlow(dashboard.state.dashboard);
    })
    .catch((e) => console.warn(`[history] initial sync failed: ${e.message}`));
  dashboard.refreshPlayback(true).catch(() => {});
  panorama
    .ensurePanorama({ quoteDate: dashboard.state.dashboard && dashboard.state.dashboard.quote_date })
    .catch((e) => console.warn(`[panorama] initial sync failed: ${e.message}`));

  // 3) 30 秒调度循环
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await tick();
    } catch (e) {
      console.warn(`[scheduler] tick failed: ${e.message}`);
    } finally {
      running = false;
    }
  }, 30000);
}

bootstrap().catch((e) => {
  console.error('[etf-tracker] bootstrap failed:', e);
});

// 优雅退出：SQLite 已同步写入，关闭 HTTP 服务与数据库
function shutdown(signal) {
  console.log(`[etf-tracker] received ${signal}, shutting down (cache ${JSON.stringify(cache.getStats())})`);
  try {
    if (server) server.close();
  } catch {
    /* ignore */
  }
  try {
    db.close();
  } catch {
    /* ignore */
  }
  process.exit(0);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
