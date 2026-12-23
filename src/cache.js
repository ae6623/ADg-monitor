'use strict';

/**
 * 两级缓存：进程内存（毫秒级命中） + SQLite kv_cache（跨重启持久化 / 上游异常兜底）。
 * - 新鲜期内直接返回内存值；
 * - 过期后触发 loader 刷新，并写入两级缓存；
 * - 刷新失败时回退到过期内存值或 SQLite 中的旧值（stale-while-error）。
 * 同一 key 的并发请求会合并为一次上游拉取（in-flight dedupe）。
 */

const db = require('./db');

const memory = new Map();
const inflight = new Map();
const stats = { hits: 0, misses: 0, staleHits: 0, errors: 0 };

function peek(key) {
  return memory.get(key) || null;
}

function set(key, value, ttlMs) {
  const now = Date.now();
  const entry = { value, updatedAt: now, expiresAt: now + ttlMs };
  memory.set(key, entry);
  try {
    db.kvSet(key, value, ttlMs);
  } catch (e) {
    console.warn(`[cache] persist ${key} failed: ${e.message}`);
  }
  return value;
}

async function wrap(key, { ttlMs, loader, persistent = true, fallbackStale = true }) {
  const now = Date.now();
  const mem = memory.get(key);
  if (mem && mem.expiresAt > now) {
    stats.hits++;
    return mem.value;
  }
  if (inflight.has(key)) return inflight.get(key);

  stats.misses++;
  const task = (async () => {
    try {
      const value = await loader();
      if (value === undefined || value === null) throw new Error(`loader returned ${value}`);
      set(key, value, ttlMs);
      return value;
    } catch (e) {
      stats.errors++;
      // 1) 内存里的过期值（保留在 memory 中）
      if (fallbackStale && mem && mem.value !== undefined) {
        stats.staleHits++;
        console.warn(`[cache] ${key} refresh failed (${e.message}), use memory stale`);
        return mem.value;
      }
      // 2) SQLite 持久化的旧值（支持跨重启兜底）
      if (fallbackStale && persistent) {
        try {
          const old = db.kvGet(key);
          if (old && old.value !== null && old.value !== undefined) {
            stats.staleHits++;
            memory.set(key, { value: old.value, updatedAt: old.updatedAt, expiresAt: old.expiresAt });
            console.warn(`[cache] ${key} refresh failed (${e.message}), use sqlite stale`);
            return old.value;
          }
        } catch (dbErr) {
          console.warn(`[cache] sqlite stale read failed: ${dbErr.message}`);
        }
      }
      throw e;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}

function del(key) {
  memory.delete(key);
  try {
    db.kvDelete(key);
  } catch {
    /* ignore */
  }
}

function getStats() {
  return {
    keys: memory.size,
    inflight: inflight.size,
    ...stats,
  };
}

module.exports = { wrap, set, peek, del, getStats };
