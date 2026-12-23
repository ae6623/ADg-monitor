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
  close,
};
