'use strict';

/**
 * HTTP 服务层：静态资源（ETag + 304 + gzip + 分级缓存头）与 JSON API。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const zlib = require('zlib');
const crypto = require('crypto');

const { PUBLIC_DIR, PORT, HOST } = require('./config');
const dashboard = require('./services/dashboard');
const history = require('./services/history');
const panorama = require('./services/panorama');
const cache = require('./cache');
const db = require('./db');
const { formatDateTime, nowShanghai } = require('./utils');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const staticCache = new Map(); // filePath -> { mtimeMs, size, etag, gzip }

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function loadStatic(filePath) {
  const stat = fs.statSync(filePath);
  const cached = staticCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
  const buf = fs.readFileSync(filePath);
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    buf,
    gzip: null,
    etag: `"${crypto.createHash('md5').update(buf).digest('hex').slice(0, 16)}"`,
  };
  staticCache.set(filePath, entry);
  return entry;
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    /* ignore */
  }
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let entry;
  try {
    entry = loadStatic(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const isHtml = ext === '.html';
  const isHashedAsset = rel.includes('/assets/');
  const cacheControl = isHashedAsset
    ? 'public, max-age=604800, immutable'
    : isHtml
      ? 'no-cache'
      : 'public, max-age=300, must-revalidate';

  if (req.headers['if-none-match'] === entry.etag) {
    res.writeHead(304, { ETag: entry.etag, 'Cache-Control': cacheControl });
    res.end();
    return;
  }

  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': cacheControl,
    ETag: entry.etag,
    'Last-Modified': new Date(entry.mtimeMs).toUTCString(),
    Vary: 'Accept-Encoding',
  };

  const acceptGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const compressible = /\.(html|js|css|json|svg)$/.test(ext) && entry.size > 1024;
  if (acceptGzip && compressible) {
    if (!entry.gzip) entry.gzip = zlib.gzipSync(entry.buf, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = entry.gzip.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : entry.gzip);
  } else {
    headers['Content-Length'] = entry.buf.length;
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : entry.buf);
  }
}

function summarizeHistory(items) {
  let totalNet = 0;
  let totalBuy = 0;
  let totalSell = 0;
  let upDays = 0;
  let downDays = 0;
  for (const it of items) {
    totalNet += it.net_yi;
    totalBuy += it.buy_yi;
    totalSell += it.sell_yi;
    if (it.net_yi > 0) upDays++;
    else if (it.net_yi < 0) downDays++;
  }
  return {
    total_net_yi: Math.round(totalNet * 100) / 100,
    total_buy_yi: Math.round(totalBuy * 100) / 100,
    total_sell_yi: Math.round(totalSell * 100) / 100,
    up_days: upDays,
    down_days: downDays,
  };
}

function handleHistory(req, res, parsed) {
  const q = parsed.query || {};
  const from = typeof q.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.from) ? q.from : null;
  const to = typeof q.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? q.to : null;
  let items = history.getHistory(from, to);
  if (!items.length) {
    // 数据库尚未就绪时触发一次补齐，同时返回空列表（前端会稍后重试）
    history.ensureHistory({}).catch(() => {});
  }
  json(res, 200, {
    ok: true,
    generated_at: formatDateTime(nowShanghai()),
    count: items.length,
    from: items.length ? items[0].date : from,
    to: items.length ? items[items.length - 1].date : to,
    summary: summarizeHistory(items),
    items,
    note: '日度主动买卖按日K涨跌与振幅推算，成交额为成交量×均价近似；收盘后最新一日采用实时内外盘口径。',
  });
}

function createServer() {
  return http.createServer((req, res) => {
    const parsed = url.parse(req.url, true);
    const pathname = parsed.pathname || '/';

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      json(res, 405, { ok: false, error: 'Method Not Allowed' });
      return;
    }

    if (pathname === '/api/dashboard') {
      // 数据过期自动触发后台刷新（不阻塞本次返回；前端每 30 秒轮询）
      if (Date.now() - dashboard.state.lastRefreshAt > 25000) {
        dashboard.refreshRealtime().catch(() => {});
      }
      if (!dashboard.state.playback.length) {
        dashboard.refreshPlayback().catch(() => {});
      }
      const range = dashboard.getDateRange();
      const q = parsed.query || {};
      const dateParam =
        typeof q.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : null;
      // 指定历史日期 → 时间穿梭返回该日收盘快照；不指定或选到最新交易日 → 实时模式
      if (dateParam && dateParam < range.max && dashboard.state.dashboard) {
        dashboard
          .getHistoricalDashboard(dateParam)
          .then((h) => {
            if (!h || h.error) {
              json(res, 404, {
                ok: false,
                error: (h && h.error) || '该日期暂无可回看数据',
                date_range: range,
              });
              return;
            }
            json(res, 200, { ok: true, mode: 'history', date_range: range, ...h });
          })
          .catch((e) => {
            console.warn(`[app] historical dashboard failed: ${e.message}`);
            json(res, 500, { ok: false, error: e.message, date_range: range });
          });
        return;
      }
      json(res, 200, {
        ...dashboard.getSnapshot(),
        mode: 'live',
        date_range: range,
        requested_date: dateParam || range.max,
      });
      return;
    }

    if (pathname === '/api/history') {
      handleHistory(req, res, parsed);
      return;
    }

    if (pathname === '/api/kpi-history') {
      const d = dashboard.state.dashboard;
      const scales = {};
      let quoteDate = null;
      let latestMarketYi = null;
      if (d) {
        quoteDate = d.quote_date || null;
        if (d.bottom_kpis) latestMarketYi = d.bottom_kpis.market_predicted_yi;
        for (const r of d.details || []) {
          if (r.symbol && r.scale_yi > 0) scales[r.symbol] = r.scale_yi;
        }
      }
      const q = parsed.query || {};
      const toDate = typeof q.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : null;
      const isHist = Boolean(toDate && quoteDate && toDate < quoteDate);
      history
        .getKpiHistory({
          scales,
          quoteDate: isHist ? null : quoteDate,
          latestMarketYi: isHist ? null : latestMarketYi,
          toDate,
        })
        .then((data) => {
          if (!data) {
            json(res, 200, { ok: false, error: '历史数据尚未就绪' });
            return;
          }
          json(res, 200, { ok: true, generated_at: formatDateTime(nowShanghai()), ...data });
        })
        .catch((e) => {
          console.warn(`[app] kpi-history failed: ${e.message}`);
          json(res, 500, { ok: false, error: e.message });
        });
      return;
    }

    if (pathname === '/api/panorama') {
      const q = parsed.query || {};
      const force = q.refresh === '1';
      const dateParam =
        typeof q.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.date) ? q.date : null;
      const d = dashboard.state.dashboard;
      const quoteDate = d && d.quote_date ? d.quote_date : null;
      const stale = !panorama.state.data || Date.now() - panorama.state.updatedAt > 30000;
      // 冷启动构建设涉及全A分页，异步进行，前端先拿到 loading 后轮询
      if ((force || stale) && !panorama.state.syncing) {
        panorama.ensurePanorama({ force, quoteDate }).catch(() => {});
      }
      if (panorama.state.data) {
        const send = (payload) => {
          json(res, 200, {
            ...payload,
            loading: false,
            refreshing: Boolean(panorama.state.syncing),
            error: panorama.state.error || null,
          });
        };
        if (dateParam) {
          panorama
            .getPanoramaForDate(dateParam)
            .then((view) => send(view || panorama.state.data))
            .catch((e) => {
              console.warn(`[app] panorama history failed: ${e.message}`);
              send(panorama.state.data);
            });
        } else {
          send(panorama.state.data);
        }
      } else {
        json(res, 200, {
          ok: true,
          loading: true,
          updated_at: null,
          error: panorama.state.error || null,
        });
      }
      return;
    }

    if (pathname === '/api/stats') {
      const v = db.getVisitStats();
      json(res, 200, {
        ok: true,
        visits: v.total,
        updated_at: v.updated_at,
        updated_at_text: v.updated_at > 0 ? formatDateTime(new Date(v.updated_at + (new Date().getTimezoneOffset() + 480) * 60000)) : '',
      });
      return;
    }

    if (pathname === '/api/health') {
      json(res, 200, {
        ok: true,
        hasData: Boolean(dashboard.state.dashboard),
        lastRefreshAt: dashboard.state.lastRefreshAt,
        lastPlaybackAt: dashboard.state.lastPlaybackAt,
        playbackCount: dashboard.state.playback.length,
        errors: dashboard.state.errors.slice(-5),
        cache: cache.getStats(),
        now: formatDateTime(nowShanghai()),
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      json(res, 404, { ok: false, error: 'Not Found' });
      return;
    }

    // 页面访问计数：每次打开页面 +1，持久化到 SQLite（静态资源/API 不计）
    if ((pathname === '/' || pathname === '/index.html') && req.method === 'GET') {
      db.incrementVisit();
    }

    serveStatic(req, res, pathname);
  });
}

module.exports = { createServer, PORT, HOST };
