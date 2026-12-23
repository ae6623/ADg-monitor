'use strict';

/**
 * SQLite 持久化层（基于 Node.js 22 内置的 node:sqlite，无需任何第三方依赖）。
 * 承担两类职责：
 *   1) 上游数据缓存（kv_cache）：行情快照、分时回放、日K原始数据、基线等，重启后仍可兜底；
 *   2) 业务数据沉淀（etf_daily_kline / daily_flow / daily_snapshot）：日度买卖估算、每日快照。
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { DB_FILE, DATA_DIR } = require('./config');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
`);

const DDL = `
CREATE TABLE IF NOT EXISTS kv_cache (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS etf_daily_kline (
  symbol     TEXT NOT NULL,
  trade_date TEXT NOT NULL,
  open       REAL,
  high       REAL,
  low        REAL,
  close      REAL,
  volume     REAL,
  PRIMARY KEY (symbol, trade_date)
);
CREATE INDEX IF NOT EXISTS idx_kline_date ON etf_daily_kline (trade_date);

CREATE TABLE IF NOT EXISTS daily_flow (
  trade_date  TEXT PRIMARY KEY,
  amount_yi   REAL NOT NULL,
  buy_yi      REAL NOT NULL,
  sell_yi     REAL NOT NULL,
  net_yi      REAL NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_snapshot (
  trade_date  TEXT PRIMARY KEY,
  payload     TEXT NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS visit_stats (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  total      INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
INSERT OR IGNORE INTO visit_stats (id, total, updated_at) VALUES (1, 0, 0);

CREATE TABLE IF NOT EXISTS daily_market_metrics (
  trade_date          TEXT PRIMARY KEY,
  total_amount_yi     REAL,
  float_mcap_wan_yi   REAL,
  total_mcap_wan_yi   REAL,
  turnover_pct        REAL,
  up_count            INTEGER,
  down_count          INTEGER,
  rz_balance_yi       REAL,
  rq_balance_yi       REAL,
  rz_buy_yi           REAL,
  main_net_inflow_yi  REAL,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS margin_detail_daily (
  trade_date     TEXT NOT NULL,
  code           TEXT NOT NULL,
  name           TEXT,
  rz_bal_yi      REAL,
  rq_bal_yi      REAL,
  float_mcap_yi  REAL,
  is_etf         INTEGER,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (trade_date, code)
);
`;
db.exec(DDL);

const stmt = {
  kvGet: db.prepare('SELECT value, updated_at, expires_at FROM kv_cache WHERE key = ?'),
  kvSet: db.prepare(
    `INSERT INTO kv_cache (key, value, updated_at, expires_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, expires_at = excluded.expires_at`
  ),
  kvDel: db.prepare('DELETE FROM kv_cache WHERE key = ?'),

  clipKline: db.prepare('DELETE FROM etf_daily_kline WHERE symbol = ?'),
  insKline: db.prepare(
    `INSERT INTO etf_daily_kline (symbol, trade_date, open, high, low, close, volume)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(symbol, trade_date) DO UPDATE SET open=excluded.open, high=excluded.high, low=excluded.low, close=excluded.close, volume=excluded.volume`
  ),
  allKlines: db.prepare(
    'SELECT symbol, trade_date, open, high, low, close, volume FROM etf_daily_kline ORDER BY symbol, trade_date ASC'
  ),

  delAllFlow: db.prepare('DELETE FROM daily_flow'),
  insFlow: db.prepare(
    `INSERT INTO daily_flow (trade_date, amount_yi, buy_yi, sell_yi, net_yi, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ),
  upsertFlow: db.prepare(
    `INSERT INTO daily_flow (trade_date, amount_yi, buy_yi, sell_yi, net_yi, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(trade_date) DO UPDATE SET
       amount_yi=excluded.amount_yi, buy_yi=excluded.buy_yi, sell_yi=excluded.sell_yi,
       net_yi=excluded.net_yi, updated_at=excluded.updated_at`
  ),
  flowAll: db.prepare('SELECT * FROM daily_flow ORDER BY trade_date ASC'),
  flowRange: db.prepare('SELECT * FROM daily_flow WHERE trade_date >= ? AND trade_date <= ? ORDER BY trade_date ASC'),
  flowUpTo: db.prepare('SELECT * FROM daily_flow WHERE trade_date <= ? ORDER BY trade_date ASC'),
  flowFrom: db.prepare('SELECT * FROM daily_flow WHERE trade_date >= ? ORDER BY trade_date ASC'),
  flowByDate: db.prepare('SELECT * FROM daily_flow WHERE trade_date = ?'),

  saveSnap: db.prepare(
    `INSERT INTO daily_snapshot (trade_date, payload, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(trade_date) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`
  ),
  getSnap: db.prepare('SELECT payload, updated_at FROM daily_snapshot WHERE trade_date = ?'),

  incVisit: db.prepare('UPDATE visit_stats SET total = total + 1, updated_at = ? WHERE id = 1'),
  getVisit: db.prepare('SELECT total, updated_at FROM visit_stats WHERE id = 1'),

  upsertMetrics: db.prepare(
    `INSERT INTO daily_market_metrics (
       trade_date, total_amount_yi, float_mcap_wan_yi, total_mcap_wan_yi, turnover_pct,
       up_count, down_count, rz_balance_yi, rq_balance_yi, rz_buy_yi, main_net_inflow_yi, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(trade_date) DO UPDATE SET
       total_amount_yi=COALESCE(excluded.total_amount_yi, daily_market_metrics.total_amount_yi),
       float_mcap_wan_yi=COALESCE(excluded.float_mcap_wan_yi, daily_market_metrics.float_mcap_wan_yi),
       total_mcap_wan_yi=COALESCE(excluded.total_mcap_wan_yi, daily_market_metrics.total_mcap_wan_yi),
       turnover_pct=COALESCE(excluded.turnover_pct, daily_market_metrics.turnover_pct),
       up_count=COALESCE(excluded.up_count, daily_market_metrics.up_count),
       down_count=COALESCE(excluded.down_count, daily_market_metrics.down_count),
       rz_balance_yi=COALESCE(excluded.rz_balance_yi, daily_market_metrics.rz_balance_yi),
       rq_balance_yi=COALESCE(excluded.rq_balance_yi, daily_market_metrics.rq_balance_yi),
       rz_buy_yi=COALESCE(excluded.rz_buy_yi, daily_market_metrics.rz_buy_yi),
       main_net_inflow_yi=COALESCE(excluded.main_net_inflow_yi, daily_market_metrics.main_net_inflow_yi),
       updated_at=excluded.updated_at`
  ),
  allMetrics: db.prepare('SELECT * FROM daily_market_metrics ORDER BY trade_date ASC'),

  delMarginDetail: db.prepare('DELETE FROM margin_detail_daily WHERE trade_date = ?'),
  insMarginDetail: db.prepare(
    `INSERT INTO margin_detail_daily (trade_date, code, name, rz_bal_yi, rq_bal_yi, float_mcap_yi, is_etf, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(trade_date, code) DO UPDATE SET
       name=excluded.name, rz_bal_yi=excluded.rz_bal_yi, rq_bal_yi=excluded.rq_bal_yi,
       float_mcap_yi=excluded.float_mcap_yi, is_etf=excluded.is_etf, updated_at=excluded.updated_at`
  ),
  getMarginDetail: db.prepare(
    'SELECT code, name, rz_bal_yi, rq_bal_yi, float_mcap_yi, is_etf FROM margin_detail_daily WHERE trade_date = ? ORDER BY code ASC'
  ),
};

function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

// ==================== KV 缓存 ====================

function kvGet(key) {
  const row = stmt.kvGet.get(key);
  if (!row) return null;
  let value;
  try {
    value = JSON.parse(row.value);
  } catch {
    value = null;
  }
  return {
    value,
    updatedAt: Number(row.updated_at),
    expiresAt: Number(row.expires_at),
    stale: Date.now() > Number(row.expires_at),
  };
}

function kvSet(key, value, ttlMs) {
  const now = Date.now();
  stmt.kvSet.run(key, JSON.stringify(value), now, now + ttlMs);
}

function kvDelete(key) {
  stmt.kvDel.run(key);
}

// ==================== 日K ====================

function replaceSymbolKlines(symbol, bars) {
  transaction(() => {
    stmt.clipKline.run(symbol);
    for (const b of bars) {
      stmt.insKline.run(symbol, b.date, b.open, b.high, b.low, b.close, b.volume);
    }
  });
}

function getAllKlines() {
  const rows = stmt.allKlines.all();
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.symbol)) map.set(r.symbol, []);
    map.get(r.symbol).push({
      date: r.trade_date,
      open: r.open,
      high: r.high,
      low: r.low,
      close: r.close,
      volume: r.volume,
    });
  }
  return map;
}

// ==================== 日度资金流 ====================

function replaceDailyFlow(rows) {
  const now = Date.now();
  transaction(() => {
    stmt.delAllFlow.run();
    for (const r of rows) {
      stmt.insFlow.run(r.date, r.amount_yi, r.buy_yi, r.sell_yi, r.net_yi, now);
    }
  });
}

function upsertDailyFlow(row) {
  stmt.upsertFlow.run(row.date, row.amount_yi, row.buy_yi, row.sell_yi, row.net_yi, Date.now());
}

function getDailyFlow(from, to) {
  let rows;
  if (from && to) rows = stmt.flowRange.all(from, to);
  else if (to) rows = stmt.flowUpTo.all(to);
  else if (from) rows = stmt.flowFrom.all(from);
  else rows = stmt.flowAll.all();
  return rows.map((r) => ({
    date: r.trade_date,
    amount_yi: r.amount_yi,
    buy_yi: r.buy_yi,
    sell_yi: r.sell_yi,
    net_yi: r.net_yi,
  }));
}

function getDailyFlowByDate(date) {
  const r = stmt.flowByDate.get(date);
  if (!r) return null;
  return { date: r.trade_date, amount_yi: r.amount_yi, buy_yi: r.buy_yi, sell_yi: r.sell_yi, net_yi: r.net_yi };
}

// ==================== 每日快照 ====================

function saveDailySnapshot(tradeDate, payload) {
  stmt.saveSnap.run(tradeDate, JSON.stringify(payload), Date.now());
}

function getDailySnapshot(tradeDate) {
  const r = stmt.getSnap.get(tradeDate);
  if (!r) return null;
  try {
    return JSON.parse(r.payload);
  } catch {
    return null;
  }
}

// ==================== 访问统计 ====================

function getVisitStats() {
  const r = stmt.getVisit.get();
  return r ? { total: Number(r.total) || 0, updated_at: Number(r.updated_at) || 0 } : { total: 0, updated_at: 0 };
}

/** 访问 +1（同步写入 SQLite，重启不丢） */
function incrementVisit() {
  try {
    stmt.incVisit.run(Date.now());
  } catch (e) {
    console.warn(`[db] incrementVisit failed: ${e.message}`);
  }
  return getVisitStats();
}

// ==================== 全景分析：市场日度宽表 & 两融明细 ====================

function valOrNull(v) {
  return v === undefined || v === null || Number.isNaN(Number(v)) ? null : Number(v);
}

function upsertDailyMetrics(rows) {
  if (!rows || !rows.length) return 0;
  const now = Date.now();
  let n = 0;
  transaction(() => {
    for (const r of rows) {
      stmt.upsertMetrics.run(
        r.trade_date,
        valOrNull(r.total_amount_yi),
        valOrNull(r.float_mcap_wan_yi),
        valOrNull(r.total_mcap_wan_yi),
        valOrNull(r.turnover_pct),
        valOrNull(r.up_count),
        valOrNull(r.down_count),
        valOrNull(r.rz_balance_yi),
        valOrNull(r.rq_balance_yi),
        valOrNull(r.rz_buy_yi),
        valOrNull(r.main_net_inflow_yi),
        now
      );
      n++;
    }
  });
  return n;
}

function getDailyMetrics(limit = 500) {
  const rows = stmt.allMetrics.all();
  const mapped = rows.map((r) => ({
    date: r.trade_date,
    total_amount_yi: r.total_amount_yi,
    float_mcap_wan_yi: r.float_mcap_wan_yi,
    total_mcap_wan_yi: r.total_mcap_wan_yi,
    turnover_pct: r.turnover_pct,
    up_count: r.up_count,
    down_count: r.down_count,
    rz_balance_yi: r.rz_balance_yi,
    rq_balance_yi: r.rq_balance_yi,
    rz_buy_yi: r.rz_buy_yi,
    main_net_inflow_yi: r.main_net_inflow_yi,
  }));
  return limit > 0 ? mapped.slice(-limit) : mapped;
}

function replaceMarginDetail(tradeDate, rows) {
  if (!tradeDate) return 0;
  const now = Date.now();
  transaction(() => {
    stmt.delMarginDetail.run(tradeDate);
    for (const r of rows) {
      stmt.insMarginDetail.run(
        tradeDate,
        r.code,
        r.name || '',
        r.rz_bal_yi || 0,
        r.rq_bal_yi || 0,
        r.float_mcap_yi || 0,
        r.is_etf ? 1 : 0,
        now
      );
    }
  });
  return rows.length;
}

function getMarginDetail(tradeDate) {
  if (!tradeDate) return [];
  return stmt.getMarginDetail.all(tradeDate).map((r) => ({
    code: r.code,
    name: r.name || '',
    rz_bal_yi: r.rz_bal_yi || 0,
    rq_bal_yi: r.rq_bal_yi || 0,
    float_mcap_yi: r.float_mcap_yi || 0,
    is_etf: Boolean(r.is_etf),
  }));
}

function close() {
  try {
    db.close();
  } catch {
    /* ignore */
  }
}

module.exports = {
  db,
  DB_FILE,
  transaction,
  kvGet,
  kvSet,
  kvDelete,
  replaceSymbolKlines,
  getAllKlines,
  replaceDailyFlow,
  upsertDailyFlow,
  getDailyFlow,
  getDailyFlowByDate,
  saveDailySnapshot,
  getDailySnapshot,
  getVisitStats,
  incrementVisit,
  upsertDailyMetrics,
  getDailyMetrics,
  replaceMarginDetail,
  getMarginDetail,
  close,
};
