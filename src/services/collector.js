'use strict';

/**
 * 上游数据采集层：只负责“取数 + 规范化”，不做缓存与指标计算。
 * 数据源：
 *   - 腾讯财经批量行情 qt.gtimg.cn（34 只 ETF + 三大指数，含内外盘/成交额）
 *   - 腾讯分时 proxy.finance.qq.com/ifzqgtimg（当日分钟数据 / 多日指数分时）
 *   - 新浪财经日K quotes.sina.cn（用于日度历史与 20 日基线）
 */

const { CORE_ETF_POOL, INDEX_SYMBOLS, HTTP_HEADERS } = require('../config');
const { hhmmOf, toMin, sleep } = require('../utils');

async function fetchText(target, { encoding = 'utf-8', headers = {}, timeout = 9000, retries = 1 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await fetch(target, { headers, signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const text = new TextDecoder(encoding).decode(buf);
      if (text.includes('waf.tencent.com')) throw new Error('WAF blocked');
      return text;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await sleep(250);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

// ==================== 腾讯实时行情 ====================

async function fetchQuotes() {
  const symbols = CORE_ETF_POOL.map((x) => x[0]).concat(INDEX_SYMBOLS);
  const text = await fetchText(`https://qt.gtimg.cn/q=${symbols.join(',')}`, {
    encoding: 'gbk',
    headers: HTTP_HEADERS.qq,
    retries: 2,
  });

  const result = {};
  for (const line of text.split(';')) {
    if (!line.includes('=') || !line.includes('~')) continue;
    const idx = line.indexOf('=');
    const varName = line.slice(0, idx).trim();
    const raw = line.slice(idx + 1).trim().replace(/^"|"$/g, '');
    const f = raw.split('~');
    if (f.length < 46) continue;
    const sym = varName.replace(/^v_/, '');
    const num = (i) => {
      const v = parseFloat(f[i]);
      return Number.isFinite(v) ? v : 0;
    };
    result[sym] = {
      symbol: sym,
      name: f[1],
      price: num(3),
      pre_close: num(4),
      volume: num(6),
      outer_vol: num(7),
      inner_vol: num(8),
      quote_time: f[30] || '',
      pct_chg: num(32),
      amount_yi: num(37) / 10000, // 万元 -> 亿元
      scale_yi: num(44), // 总市值（亿元），作为规模权重
    };
  }
  return result;
}

// ==================== 新浪日K ====================

function parseSinaKline(text) {
  const m = /\((\[.*\])\)/s.exec(text);
  if (!m) return [];
  try {
    return JSON.parse(m[1]);
  } catch {
    return [];
  }
}

async function fetchSinaDaily(symbol, datalen = 260) {
  const target =
    `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_${symbol}_240=/CN_MarketDataService.getKLineData` +
    `?symbol=${symbol}&scale=240&ma=no&datalen=${datalen}`;
  const text = await fetchText(target, { headers: HTTP_HEADERS.sina, retries: 1 });
  const rows = parseSinaKline(text);
  return rows
    .map((r) => ({
      date: String(r.day).slice(0, 10),
      open: parseFloat(r.open),
      high: parseFloat(r.high),
      low: parseFloat(r.low),
      close: parseFloat(r.close),
      volume: parseFloat(r.volume),
    }))
    .filter((r) => r.date && Number.isFinite(r.close) && Number.isFinite(r.volume));
}

// ==================== 腾讯分时 ====================

function parseMinuteRows(arr) {
  const bars = [];
  let prevCumAmount = 0;
  let prevPrice = null;
  for (const row of arr || []) {
    const p = String(row).trim().split(/\s+/);
    if (p.length < 4) continue;
    const rawTime = p[0];
    const hhmm = `${rawTime.slice(0, 2)}:${rawTime.slice(2, 4)}`;
    const mins = toMin(hhmm);
    const inSession = (mins >= 570 && mins <= 690) || (mins >= 780 && mins <= 900);
    if (!inSession) continue;
    const price = parseFloat(p[1]);
    const cumAmount = parseFloat(p[3]);
    if (!Number.isFinite(price) || !Number.isFinite(cumAmount)) continue;
    const amount = Math.max(0, cumAmount - prevCumAmount) / 1e8;
    prevCumAmount = cumAmount;
    let dir = 0;
    if (prevPrice !== null) {
      if (price > prevPrice) dir = 1;
      else if (price < prevPrice) dir = -1;
    }
    prevPrice = price;
    bars.push({ time: hhmm, price, amount_yi: amount, dir });
  }
  return bars;
}

async function fetchMinuteBars(symbol) {
  const target = `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/minute/query?code=${symbol}`;
  const text = await fetchText(target, { headers: HTTP_HEADERS.qq, retries: 1 });
  const json = JSON.parse(text);
  const node = json && json.data && json.data[symbol] && json.data[symbol].data;
  const arr = (node && node.data) || [];
  const date = node && node.date ? String(node.date) : '';
  return { date, bars: parseMinuteRows(arr) };
}

/** 历史某一交易日分时（腾讯多日分时接口，仅保留近 5 个交易日） */
async function fetchMinuteBarsForDate(symbol, dateIso) {
  const target = `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/day/query?code=${symbol}`;
  const text = await fetchText(target, { headers: HTTP_HEADERS.qq, retries: 1 });
  const json = JSON.parse(text);
  const node = json && json.data && json.data[symbol] && json.data[symbol].data;
  const days = Array.isArray(node) ? node : [];
  const want = String(dateIso).replace(/-/g, '');
  const hit = days.find((d) => String(d && d.date) === want);
  if (!hit || !Array.isArray(hit.data)) return [];
  return parseMinuteRows(hit.data);
}

/** 昨日全市场成交额：腾讯多日分时接口（取上一交易日收盘累计成交额） */
async function fetchPrevMarketAmount(quoteDate) {
  let total = 0;
  for (const sym of INDEX_SYMBOLS) {
    try {
      const target = `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/day/query?code=${sym}`;
      const text = await fetchText(target, { headers: HTTP_HEADERS.qq, retries: 1 });
      const json = JSON.parse(text);
      const days = (json && json.data && json.data[sym] && json.data[sym].data) || [];
      const prevDays = days.filter((d) => {
        const ds = String(d.date);
        const iso = `${ds.slice(0, 4)}-${ds.slice(4, 6)}-${ds.slice(6, 8)}`;
        return iso < quoteDate;
      });
      if (prevDays.length) {
        const arr = prevDays[prevDays.length - 1].data || [];
        if (arr.length) {
          const parts = arr[arr.length - 1].trim().split(/\s+/);
          const amt = parseFloat(parts[3]);
          if (Number.isFinite(amt)) total += amt / 1e8;
        }
      }
    } catch (e) {
      console.warn(`[collector] prev market ${sym} failed: ${e.message}`);
    }
    await sleep(60);
  }
  return total;
}

// ==================== 搜狐指数历史（沪深两市成交额） ====================

/**
 * 搜狐历史行情：返回 [{ date, amount_yi }]
 * 行结构：[日期, 开, 收, 涨跌, 涨跌幅, 低, 高, 成交量, 成交额(万元), ...]
 */
async function fetchSohuIndexDaily(code, start, end) {
  const target = `https://q.stock.sohu.com/hisHq?code=${code}&start=${start}&end=${end}&stat=1&order=D&period=d`;
  const headers = {
    'User-Agent': HTTP_HEADERS.qq['User-Agent'],
    Referer: 'https://q.stock.sohu.com/',
  };
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const text = await fetchText(target, { headers, timeout: 9000, retries: 1 });
      const json = JSON.parse(text);
      const arr = json && json[0] && json[0].hq;
      if (!Array.isArray(arr) || !arr.length) throw new Error('empty sohu hq');
      return arr
        .map((row) => ({
          date: String(row[0]).slice(0, 10),
          close: parseFloat(row[2]),
          pct_chg: parseFloat(String(row[4]).replace('%', '')),
          amount_yi: parseFloat(row[8]) / 1e4, // 万元 -> 亿元
        }))
        .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Number.isFinite(r.amount_yi) && r.amount_yi > 0);
    } catch (e) {
      lastErr = e;
      await sleep(900);
    }
  }
  throw lastErr;
}

module.exports = {
  fetchQuotes,
  fetchSinaDaily,
  fetchMinuteBars,
  fetchMinuteBarsForDate,
  fetchPrevMarketAmount,
  fetchSohuIndexDaily,
  hhmmOf,
};
