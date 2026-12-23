'use strict';

/**
 * 上游数据采集层：只负责“取数 + 规范化”，不做缓存与指标计算。
 * 数据源：
 *   - 腾讯财经批量行情 qt.gtimg.cn（34 只 ETF + 三大指数，含内外盘/成交额）
 *   - 腾讯分时 proxy.finance.qq.com/ifzqgtimg（当日分钟数据 / 多日指数分时）
 *   - 新浪财经日K quotes.sina.cn（用于日度历史与 20 日基线）
 */

const { CORE_ETF_POOL, INDEX_SYMBOLS, HTTP_HEADERS } = require('../config');
const { hhmmOf, toMin, sleep, round, dateStrOf, nowShanghai } = require('../utils');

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

// ==================== 东方财富（全景分析：量能 / 两融 / 杠杆结构） ====================

const https = require('https');

let push2BlockedUntil = 0;

function isPush2Url(url) {
  return /:\/\/push2(?:his)?\.eastmoney\.com\//.test(url);
}

/** 东财接口统一 JSON GET（https 模块直连，强制 IPv4 + Connection: close 更稳定） */
function fetchEastmoneyJson(url, { timeout = 12000, retries = 3 } = {}) {
  return new Promise((resolve, reject) => {
    const push2 = isPush2Url(url);
    if (push2 && Date.now() < push2BlockedUntil) {
      reject(new Error('push2 cooldown'));
      return;
    }
    let attempt = 0;
    const failed = (err) => {
      if (push2 && /socket hang up|ECONNRESET|ETIMEDOUT|timeout|socket/i.test(err.message || '')) {
        push2BlockedUntil = Date.now() + 5 * 60 * 1000;
      }
      reject(err);
    };
    const run = () => {
      attempt++;
      const req = https.get(
        url,
        {
          family: 4,
          headers: {
            'User-Agent': HTTP_HEADERS.qq['User-Agent'],
            Referer: 'https://data.eastmoney.com/',
            Connection: 'close',
          },
        },
        (res) => {
          let body = '';
          res.on('data', (d) => {
            body += d;
          });
          res.on('end', () => {
            if (res.statusCode !== 200) {
              if (attempt <= retries) return setTimeout(run, 400 * attempt);
              return failed(new Error(`HTTP ${res.statusCode}`));
            }
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              if (attempt <= retries) return setTimeout(run, 400 * attempt);
              failed(new Error('invalid json'));
            }
          });
        }
      );
      req.on('error', (e) => {
        if (attempt <= retries) return setTimeout(run, 400 * attempt);
        failed(e);
      });
      req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    };
    run();
  });
}

function toNum(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 沪深京三市指数日K（成交额，亿元）与上证收盘
 * 返回 [{ date, sh_amount_yi, sz_amount_yi, bj_amount_yi, amount_yi, sh_close, sh_pct_chg }]
 */
let tencentKlineChain = Promise.resolve();

/** 腾讯K线串行队列：相邻请求间隔约 300ms，避免触发 HTML 拦截页 */
function tencentSerial(fn) {
  const run = tencentKlineChain.then(() => sleep(300)).then(fn);
  tencentKlineChain = run.catch(() => {});
  return run;
}

function fetchTencentText(target, { timeout = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      target,
      {
        family: 4,
        headers: {
          'User-Agent': HTTP_HEADERS.qq['User-Agent'],
          Accept: '*/*',
          Referer: 'https://gu.qq.com/',
          Connection: 'close',
        },
      },
      (res) => {
        let body = '';
        res.on('data', (d) => {
          body += d;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
          resolve(body);
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
  });
}

/**
 * 腾讯指数日K（newfqkline 带成交额）：沪深京三大指数，优先数据源。
 * 行结构：[日期, 开, 收, 高, 低, 成交量, {}, 换手率, 成交额(万元), ...]
 */
async function fetchTencentIndexKlines(limit = 600) {
  const indexes = [
    ['sh', 'sh000001'],
    ['sz', 'sz399001'],
    ['bj', 'bj899050'],
  ];
  const maps = {};
  for (const [key, sym] of indexes) {
    let rows = null;
    let lastErr;
    for (let attempt = 0; attempt < 2 && !rows; attempt++) {
      try {
        const text = await tencentSerial(() =>
          fetchTencentText(
            `https://web.ifzq.gtimg.cn/appstock/app/newfqkline/get?param=${sym},day,,,${limit},qfq`
          )
        );
        if (/^\s*</.test(text)) throw new Error('返回 HTML 拦截页');
        const json = JSON.parse(text);
        const node = json && json.data && json.data[sym];
        const arr = (node && (node.qfqday || node.day)) || [];
        if (!Array.isArray(arr) || !arr.length) throw new Error(`腾讯K线无数据(${sym})`);
        rows = arr;
      } catch (e) {
        lastErr = e;
        if (attempt < 1) await sleep(700);
      }
    }
    if (!rows) throw lastErr;
    const parsed = rows
      .map((r) => ({
        date: String(r[0] || '').slice(0, 10),
        close: Number(r[2]),
        amount_yi: Number(r[8]) / 1e4,
      }))
      .filter(
        (r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && Number.isFinite(r.close) && Number.isFinite(r.amount_yi) && r.amount_yi > 0
      )
      .sort((a, b) => a.date.localeCompare(b.date));
    const map = {};
    let prevClose = 0;
    for (const r of parsed) {
      map[r.date] = {
        amount_yi: round(r.amount_yi, 2),
        close: r.close,
        pct_chg: prevClose > 0 ? round(((r.close - prevClose) / prevClose) * 100, 2) : 0,
      };
      prevClose = r.close;
    }
    maps[key] = map;
  }
  const dates = Object.keys(maps.sh).sort().slice(-limit);
  return dates.map((date) => {
    const sh = maps.sh[date] || { amount_yi: 0, close: 0, pct_chg: 0 };
    const sz = maps.sz[date] || { amount_yi: 0 };
    const bj = maps.bj[date] || { amount_yi: 0 };
    return {
      date,
      sh_amount_yi: sh.amount_yi,
      sz_amount_yi: sz.amount_yi,
      bj_amount_yi: bj.amount_yi,
      amount_yi: round(sh.amount_yi + sz.amount_yi + bj.amount_yi, 2),
      sh_close: sh.close,
      sh_pct_chg: sh.pct_chg,
    };
  });
}

/** 指数日K：腾讯优先 → 东财 → 搜狐 */
async function fetchIndexKlines(limit = 600) {
  try {
    return await fetchTencentIndexKlines(limit);
  } catch (e) {
    console.warn(`[collector] 腾讯指数日K不可用（${e.message}），回退东财`);
  }
  try {
    return await fetchEastmoneyIndexKlinesDirect(limit);
  } catch (e) {
    console.warn(`[collector] 东财指数日K不可用（${e.message}），回退搜狐`);
  }
  return fetchSohuIndexKlines(limit);
}

const fetchEastmoneyIndexKlines = fetchIndexKlines;

/** 搜狐三大指数日K兜底（成交额万元 -> 亿元，含北证50） */
async function fetchSohuIndexKlines(limit = 600) {
  const endD = nowShanghai();
  const startD = new Date(endD.getTime() - Math.ceil(limit * 1.7) * 24 * 3600 * 1000);
  const start = dateStrOf(startD).replace(/-/g, '');
  const end = dateStrOf(endD).replace(/-/g, '');
  const indexes = [
    ['sh', 'zs_000001'],
    ['sz', 'zs_399001'],
    ['bj', 'zs_899050'],
  ];
  const maps = {};
  for (const [key, code] of indexes) {
    try {
      const rows = await fetchSohuIndexDaily(code, start, end);
      const map = {};
      for (const r of rows) {
        map[r.date] = {
          amount_yi: round(r.amount_yi, 2),
          close: r.close,
          pct_chg: Number.isFinite(r.pct_chg) ? r.pct_chg : 0,
        };
      }
      maps[key] = map;
    } catch (e) {
      if (key === 'sh') throw e;
      console.warn(`[collector] 搜狐指数 ${code} 失败: ${e.message}`);
      maps[key] = {};
    }
    await sleep(150);
  }
  const dates = Object.keys(maps.sh).sort().slice(-limit);
  return dates.map((date) => {
    const sh = maps.sh[date] || { amount_yi: 0, close: 0, pct_chg: 0 };
    const sz = maps.sz[date] || { amount_yi: 0 };
    const bj = maps.bj[date] || { amount_yi: 0 };
    return {
      date,
      sh_amount_yi: sh.amount_yi,
      sz_amount_yi: sz.amount_yi,
      bj_amount_yi: bj.amount_yi,
      amount_yi: round(sh.amount_yi + sz.amount_yi + bj.amount_yi, 2),
      sh_close: sh.close,
      sh_pct_chg: sh.pct_chg,
    };
  });
}

async function fetchEastmoneyIndexKlinesDirect(limit = 600) {
  const indexes = [
    ['sh', '1.000001'],
    ['sz', '0.399001'],
    ['bj', '0.899050'],
  ];
  const maps = {};
  for (const [key, secid] of indexes) {
    const url =
      `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
      `&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57&klt=101&fqt=1&lmt=${limit}&end=20500101`;
    const json = await fetchEastmoneyJson(url);
    const klines = (json && json.data && json.data.klines) || [];
    const map = {};
    let prevClose = 0;
    for (const line of klines) {
      const p = line.split(',');
      const date = p[0];
      const close = toNum(p[2]);
      const amountYi = toNum(p[6]) / 1e8;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      map[date] = {
        amount_yi: amountYi,
        close,
        pct_chg: prevClose > 0 ? ((close - prevClose) / prevClose) * 100 : 0,
      };
      prevClose = close;
    }
    maps[key] = map;
    await sleep(150);
  }
  const dates = Object.keys(maps.sh).sort();
  return dates.map((date) => {
    const sh = maps.sh[date] || { amount_yi: 0, close: 0, pct_chg: 0 };
    const sz = maps.sz[date] || { amount_yi: 0 };
    const bj = maps.bj[date] || { amount_yi: 0 };
    return {
      date,
      sh_amount_yi: sh.amount_yi,
      sz_amount_yi: sz.amount_yi,
      bj_amount_yi: bj.amount_yi,
      amount_yi: sh.amount_yi + sz.amount_yi + bj.amount_yi,
      sh_close: sh.close,
      sh_pct_chg: sh.pct_chg,
    };
  });
}

/** 大盘主力净流入（上证指数，东方财富，约半年日频） 返回 [{ date, main_net_yi }] */
async function fetchEastmoneyFundFlow() {
  try {
    return await fetchEastmoneyFundFlowDirect();
  } catch (e) {
    console.warn(`[collector] 东财大盘资金流不可用（${e.message}），回退新浪`);
    return fetchSinaFundFlow();
  }
}

async function fetchEastmoneyFundFlowDirect() {
  const url =
    'https://push2his.eastmoney.com/api/qt/stock/fflow/daykline/get?lmt=0&klt=101&secid=1.000001' +
    '&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65';
  const json = await fetchEastmoneyJson(url);
  const klines = (json && json.data && json.data.klines) || [];
  return klines
    .map((line) => {
      const p = line.split(',');
      return { date: p[0], main_net_yi: toNum(p[1]) / 1e8 };
    })
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** 新浪全市场（沪深A）资金流兜底：netamount 为主力净流入（元），返回 [{ date, main_net_yi }] */
async function fetchSinaFundFlow(limit = 250) {
  const url =
    'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/' +
    `MoneyFlow.ssl_bkzj_zjlrqs?page=1&num=${limit}&sort=opendate&asc=0&bankuai=hs_a`;
  const text = await fetchSinaText(url);
  const arr = JSON.parse(text);
  if (!Array.isArray(arr) || !arr.length) throw new Error('新浪大盘资金流为空');
  return arr
    .map((r) => ({
      date: String(r.opendate || '').slice(0, 10),
      main_net_yi: round(toNum(r.netamount) / 1e8, 2),
    }))
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * 全市场两融历史汇总（东财 RPTA_RZRQ_LSHJ，近 500 个交易日）
 * 返回 [{ date, rz_balance_yi, rq_balance_yi, rz_buy_yi, rz_repay_yi, rz_net_buy_yi, ltsz_wan_yi }]
 */
async function fetchEastmoneyMarginSummary(limit = 500) {
  const url =
    `https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_RZRQ_LSHJ&columns=ALL` +
    `&pageNumber=1&pageSize=${limit}&sortColumns=dim_date&sortTypes=-1&source=WEB&client=WEB`;
  const json = await fetchEastmoneyJson(url);
  const rows = (json && json.result && json.result.data) || [];
  return rows
    .map((r) => ({
      date: String(r.DIM_DATE || '').slice(0, 10),
      rz_balance_yi: toNum(r.RZYE) / 1e8,
      rq_balance_yi: toNum(r.RQYE) / 1e8,
      rz_buy_yi: toNum(r.RZMRE) / 1e8,
      rz_repay_yi: toNum(r.RZCHE) / 1e8,
      rz_net_buy_yi: toNum(r.RZJME) / 1e8,
      ltsz_wan_yi: toNum(r.LTSZ) / 1e12,
    }))
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** ETF 判定：沪市 5 开头（51/52/56/58…），深市 15/16/18 开头（159/158/LOF 等） */
function isEtfCode(code) {
  return /^(5\d|15\d|16\d|18\d)/.test(String(code || ''));
}

/**
 * 指定交易日的全部两融标的明细（个股 + ETF）
 * 返回 [{ code, name, rz_bal_yi, rq_bal_yi, rz_buy_yi, rz_net_yi, float_mcap_yi, price, pct_chg, market, is_etf }]
 */
async function fetchEastmoneyMarginDetail(dateIso) {
  const cols = 'DATE,SCODE,SECNAME,RZYE,RQYE,RZMRE,RZJME,SZ,RZYEZB,SPJ,ZDF,MARKET';
  const base =
    'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPTA_WEB_RZRQ_GGMX' +
    `&columns=${encodeURIComponent(cols)}&pageSize=500&sortColumns=SCODE&sortTypes=1` +
    `&filter=${encodeURIComponent(`(DATE='${dateIso}')`)}&source=WEB&client=WEB`;
  const first = await fetchEastmoneyJson(`${base}&pageNumber=1`);
  const firstRows = (first && first.result && first.result.data) || [];
  const pages = (first && first.result && first.result.pages) || 1;
  let rows = firstRows;
  for (let p = 2; p <= pages; p++) {
    try {
      const j = await fetchEastmoneyJson(`${base}&pageNumber=${p}`);
      rows = rows.concat((j && j.result && j.result.data) || []);
    } catch (e) {
      console.warn(`[panorama] margin detail page ${p} failed: ${e.message}`);
    }
    await sleep(80);
  }
  return rows
    .map((r) => {
      const code = String(r.SCODE || '').padStart(6, '0');
      return {
        code,
        name: r.SECNAME || '',
        rz_bal_yi: toNum(r.RZYE) / 1e8,
        rq_bal_yi: toNum(r.RQYE) / 1e8,
        rz_buy_yi: toNum(r.RZMRE) / 1e8,
        rz_net_yi: toNum(r.RZJME) / 1e8,
        float_mcap_yi: toNum(r.SZ) / 1e8,
        price: toNum(r.SPJ),
        pct_chg: toNum(r.ZDF),
        market: r.MARKET || '',
        is_etf: isEtfCode(code),
      };
    })
    .filter((r) => r.code && r.code !== '000000');
}

function fetchSinaText(target, { timeout = 10000, retries = 2 } = {}) {
  return new Promise((resolve, reject) => {
    let attempt = 0;
    const run = () => {
      attempt++;
      const req = https.get(
        target,
        {
          family: 4,
          headers: {
            'User-Agent': HTTP_HEADERS.qq['User-Agent'],
            Referer: 'https://finance.sina.com.cn',
            Connection: 'close',
          },
        },
        (res) => {
          let body = '';
          res.on('data', (d) => {
            body += d;
          });
          res.on('end', () => {
            if (res.statusCode !== 200) {
              if (attempt <= retries) return setTimeout(run, 300 * attempt);
              return reject(new Error(`HTTP ${res.statusCode}`));
            }
            resolve(body);
          });
        }
      );
      req.on('error', (e) => {
        if (attempt <= retries) return setTimeout(run, 300 * attempt);
        reject(e);
      });
      req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
    };
    run();
  });
}

/** 新浪全A快照兜底（字段：mktcap/nomc 万元，amount 元，changepercent %） */
async function fetchSinaAShareSnapshot() {
  const countText = await fetchSinaText(
    'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeStockCount?node=hs_a'
  );
  const expected = parseInt(String(countText).replace(/[^0-9]/g, ''), 10) || 5500;
  const pages = Math.ceil(expected / 100);
  const rows = [];
  let failPages = 0;
  let nextPage = 1;
  const worker = async () => {
    while (nextPage <= pages) {
      const p = nextPage++;
      let lastErr;
      let ok = false;
      for (let a = 0; a < 3 && !ok; a++) {
        try {
          const text = await fetchSinaText(
            `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${p}&num=100&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=page`,
            { retries: 1 }
          );
          const arr = JSON.parse(text);
          if (!Array.isArray(arr)) throw new Error('invalid page body');
          for (const r of arr) rows.push(r);
          ok = true;
        } catch (e) {
          lastErr = e;
          await sleep(200 * (a + 1));
        }
      }
      if (!ok) {
        failPages++;
        console.warn(`[collector] 新浪快照第 ${p} 页失败: ${lastErr && lastErr.message}`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (rows.length < expected * 0.85) {
    throw new Error(`新浪全A快照不完整（${rows.length}/${expected}，失败页 ${failPages}）`);
  }
  let upCount = 0;
  let downCount = 0;
  let totalMcapYuan = 0;
  let floatMcapYuan = 0;
  let totalAmountYuan = 0;
  const caps = {};
  for (const r of rows) {
    const symbol = String(r.symbol || '');
    const code = String(r.code || symbol.slice(2) || '').padStart(6, '0');
    if (!symbol && !r.code) continue;
    const pct = toNum(r.changepercent);
    if (pct > 0) upCount++;
    else if (pct < 0) downCount++;
    const totalMcapWan = toNum(r.mktcap);
    const floatMcapWan = toNum(r.nmc);
    const amountYuan = toNum(r.amount);
    totalMcapYuan += totalMcapWan * 1e4;
    floatMcapYuan += floatMcapWan * 1e4;
    totalAmountYuan += amountYuan;
    caps[code] = {
      name: r.name || '',
      total_mcap_yi: totalMcapWan / 1e4,
      float_mcap_yi: floatMcapWan / 1e4,
      amount_yi: amountYuan / 1e8,
      pct_chg: pct,
      price: toNum(r.trade),
      pre_close: toNum(r.settlement),
    };
  }
  return {
    stock_count: rows.length,
    up_count: upCount,
    down_count: downCount,
    total_mcap_wan_yi: totalMcapYuan / 1e12,
    float_mcap_wan_yi: floatMcapYuan / 1e12,
    snapshot_amount_yi: totalAmountYuan / 1e8,
    caps,
  };
}

/**
 * 全 A 股快照（沪深京）：涨跌家数、总市值、流通市值、成交额、个股市值表
 * 东财 push2 不可达时自动回退新浪。
 */
async function fetchAShareSnapshot() {
  try {
    return await fetchEastmoneyAShareSnapshot();
  } catch (e) {
    console.warn(`[collector] 东财全A快照不可用（${e.message}），回退新浪`);
    return fetchSinaAShareSnapshot();
  }
}

async function fetchEastmoneyAShareSnapshot() {
  const fsParam = 'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048';
  const fields = 'f12,f14,f2,f3,f6,f18,f20,f21';
  const pageSize = 500;
  const build = (page) =>
    `https://push2.eastmoney.com/api/qt/clist/get?pn=${page}&pz=${pageSize}&po=1&np=1&fltt=2&invt=2&fid=f12` +
    `&fs=${encodeURIComponent(fsParam)}&fields=${fields}`;
  const first = await fetchEastmoneyJson(build(1));
  const total = (first && first.data && first.data.total) || 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  let rows = ((first && first.data && first.data.diff) || []).slice();
  if (pages > 1) {
    const chunks = new Array(pages + 1);
    chunks[1] = rows;
    let nextPage = 2;
    let failed = 0;
    const worker = async () => {
      while (nextPage <= pages) {
        const p = nextPage++;
        try {
          const json = await fetchEastmoneyJson(build(p));
          chunks[p] = (json && json.data && json.data.diff) || [];
        } catch (e) {
          failed++;
          console.warn(`[panorama] snapshot page ${p} failed: ${e.message}`);
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    rows = [];
    for (let p = 1; p <= pages; p++) {
      if (chunks[p]) rows = rows.concat(chunks[p]);
    }
    if (failed) console.warn(`[panorama] 全A快照分页失败 ${failed}/${pages - 1}`);
  }
  if (rows.length < total * 0.8) throw new Error(`全A快照不完整（${rows.length}/${total}）`);

  let upCount = 0;
  let downCount = 0;
  let totalMcapYuan = 0;
  let floatMcapYuan = 0;
  let totalAmountYuan = 0;
  const caps = {};
  for (const r of rows) {
    const code = String(r.f12 || '');
    if (!code) continue;
    const pct = toNum(r.f3);
    if (pct > 0) upCount++;
    else if (pct < 0) downCount++;
    const totalMcap = toNum(r.f20);
    const floatMcap = toNum(r.f21);
    const amount = toNum(r.f6);
    totalMcapYuan += totalMcap;
    floatMcapYuan += floatMcap;
    totalAmountYuan += amount;
    caps[code] = {
      name: r.f14 || '',
      total_mcap_yi: totalMcap / 1e8,
      float_mcap_yi: floatMcap / 1e8,
      amount_yi: amount / 1e8,
      pct_chg: pct,
      price: toNum(r.f2),
      pre_close: toNum(r.f18),
    };
  }
  return {
    stock_count: rows.length,
    up_count: upCount,
    down_count: downCount,
    total_mcap_wan_yi: totalMcapYuan / 1e12,
    float_mcap_wan_yi: floatMcapYuan / 1e12,
    snapshot_amount_yi: totalAmountYuan / 1e8,
    caps,
  };
}

/**
 * 东财涨跌分布接口（push2ex）：返回当日 -11..11 共 23 档家数。
 * -11 = ≤-10%，-10..-1 = 按 1% 分档，0 = 平盘，1..10 = 按 1% 分档，11 = ≥10%。
 */
async function fetchEastmoneyBreadthDistribution() {
  const url =
    'https://push2ex.eastmoney.com/getTopicZDFenBu?ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt';
  const json = await fetchEastmoneyJson(url);
  const data = json && json.data;
  if (!data || !Array.isArray(data.fenbu)) throw new Error('涨跌分布接口返回异常');
  const counts = {};
  for (const item of data.fenbu) {
    if (item && typeof item === 'object') Object.assign(counts, item);
  }
  const total = Object.keys(counts).reduce((s, k) => s + (Number(counts[k]) || 0), 0);
  if (!total) throw new Error('涨跌分布接口为空');
  return { qdate: data.qdate || null, counts };
}

/**
 * 全A个股所属一级行业（东财 EM2016 首段，用于杠杆结构行业分布）
 * 返回 { [code]: industry }
 */
async function fetchEastmoneyIndustryMap() {
  const base =
    'https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_F10_BASIC_ORGINFO' +
    `&columns=${encodeURIComponent('SECURITY_CODE,EM2016')}` +
    '&pageSize=500&sortColumns=SECURITY_CODE&sortTypes=1' +
    `&filter=${encodeURIComponent('(SECURITY_TYPE in ("深交所主板A股","上交所主板A股","深交所创业板A股","上交所科创板A股","北京证券交易所A股"))')}` +
    '&source=WEB&client=WEB';
  const first = await fetchEastmoneyJson(`${base}&pageNumber=1`, { timeout: 15000 });
  const firstRows = (first && first.result && first.result.data) || [];
  const pages = (first && first.result && first.result.pages) || 1;
  const rows = firstRows.slice();
  let next = 2;
  const workers = Array.from({ length: Math.min(3, Math.max(0, pages - 1)) }, async () => {
    while (next <= pages) {
      const p = next++;
      try {
        const j = await fetchEastmoneyJson(`${base}&pageNumber=${p}`, { timeout: 15000 });
        const list = (j && j.result && j.result.data) || [];
        rows.push(...list);
      } catch (e) {
        console.warn(`[collector] industry map page ${p} failed: ${e.message}`);
      }
    }
  });
  await Promise.all(workers);
  const map = {};
  for (const r of rows) {
    const code = String(r.SECURITY_CODE || '').padStart(6, '0');
    const ind = String(r.EM2016 || '').split('-')[0].trim();
    if (code && code !== '000000' && ind) map[code] = ind;
  }
  if (!Object.keys(map).length) throw new Error('行业映射为空');
  return map;
}

module.exports = {
  fetchQuotes,
  fetchSinaDaily,
  fetchMinuteBars,
  fetchMinuteBarsForDate,
  fetchPrevMarketAmount,
  fetchSohuIndexDaily,
  fetchTencentIndexKlines,
  fetchIndexKlines,
  fetchEastmoneyIndexKlines,
  fetchEastmoneyFundFlow,
  fetchEastmoneyMarginSummary,
  fetchEastmoneyMarginDetail,
  fetchEastmoneyBreadthDistribution,
  fetchEastmoneyIndustryMap,
  fetchAShareSnapshot,
  isEtfCode,
  hhmmOf,
};
