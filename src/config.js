'use strict';

const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');

/** 34 只核心宽基 ETF 池：[带市场前缀代码, 纯代码, 名称, 宽基分类] */
const CORE_ETF_POOL = [
  ['sh510300', '510300', '沪深300ETF华泰柏瑞', '沪深300'],
  ['sh510310', '510310', '沪深300ETF易方达', '沪深300'],
  ['sh510330', '510330', '沪深300ETF华夏', '沪深300'],
  ['sz159919', '159919', '沪深300ETF嘉实', '沪深300'],
  ['sh510350', '510350', '沪深300ETF工银', '沪深300'],
  ['sz159925', '159925', '沪深300ETF南方', '沪深300'],

  ['sz159338', '159338', '中证A500ETF国泰', '中证A500'],
  ['sh512050', '512050', 'A500ETF华夏', '中证A500'],
  ['sz159353', '159353', '中证A500ETF景顺', '中证A500'],
  ['sz159352', '159352', '中证A500ETF南方', '中证A500'],
  ['sh563360', '563360', '中证A500ETF华泰柏瑞', '中证A500'],
  ['sz159339', '159339', '中证A500ETF银华', '中证A500'],
  ['sh560510', '560510', 'A500ETF泰康', '中证A500'],
  ['sz159351', '159351', '中证A500ETF嘉实', '中证A500'],

  ['sh510050', '510050', '上证50ETF华夏', '上证50'],
  ['sh510100', '510100', '上证50ETF易方达', '上证50'],

  ['sh510500', '510500', '中证500ETF南方', '中证500'],
  ['sz159922', '159922', '中证500ETF嘉实', '中证500'],
  ['sh512500', '512500', '中证500ETF华夏', '中证500'],

  ['sh512100', '512100', '中证1000ETF南方', '中证1000'],
  ['sz159845', '159845', '中证1000ETF华夏', '中证1000'],
  ['sh560010', '560010', '中证1000ETF广发', '中证1000'],
  ['sz159629', '159629', '1000ETF富国', '中证1000'],

  ['sh588000', '588000', '科创50ETF华夏', '科创50'],
  ['sh588080', '588080', '科创板50ETF易方达', '科创50'],
  ['sh588050', '588050', '科创ETF工银', '科创50'],

  ['sz159915', '159915', '创业板ETF易方达', '创业板'],
  ['sz159949', '159949', '创业板50ETF华安', '创业板'],
  ['sz159952', '159952', '创业板ETF广发', '创业板'],
  ['sz159977', '159977', '创业板ETF天弘', '创业板'],

  ['sz159901', '159901', '深证100ETF易方达', '深证100'],

  ['sh588300', '588300', '双创50ETF南方', '其他'],
  ['sh563000', '563000', '中证A50ETF摩根', '其他'],
  ['sh563300', '563300', '中证2000ETF华泰柏瑞', '其他'],
];

const INDEX_SYMBOLS = ['sh000001', 'sz399001', 'bj899050'];

/** 历史平均分时成交进度曲线（09:30 -> 15:00 累计成交占比） */
const INTRADAY_PROGRESS = [
  ['09:30', 0.01],
  ['09:35', 0.08],
  ['10:00', 0.22],
  ['10:30', 0.34],
  ['11:00', 0.44],
  ['11:30', 0.54],
  ['13:00', 0.54],
  ['13:30', 0.65],
  ['14:00', 0.75],
  ['14:30', 0.86],
  ['14:45', 0.94],
  ['15:00', 1.0],
];

/** 上游接口异常时的兜底基线 */
const FALLBACK = {
  pool20dAvgYi: 840.9,
  prevMarketYi: 13514.2,
};

/** 全景分析 - 杠杆结构总市值分层（单位：亿元） */
const MARKET_CAP_BUCKETS = [
  ['0-50亿', 0, 50],
  ['50-100亿', 50, 100],
  ['100-300亿', 100, 300],
  ['300-1000亿', 300, 1000],
  ['1000-3000亿', 1000, 3000],
  ['≥3000亿', 3000, Infinity],
];

/** 风险区判定阈值：个股融资余额 / 流通市值 >= 8% */
const RISK_ZONE_MARGIN_RATIO_PCT = 8.0;

/** 量能与两融事件检测阈值 */
const EVENT_THRESHOLDS = {
  vol_surge_ratio: 1.25,
  vol_shrink_ratio: 0.75,
  consecutive_days: 3,
  fast_leverage_5d_pct: 3.0,
  single_day_drop_pct: -1.5,
};

/** 全景分析缓存 TTL（毫秒） */
const PANORAMA_TTL = {
  klines: 6 * 60 * 60 * 1000,
  fundFlow: 6 * 60 * 60 * 1000,
  marginSummary: 6 * 60 * 60 * 1000,
  marginDetail: 12 * 60 * 60 * 1000,
  breadthTrading: 5 * 60 * 1000,
  breadthIdle: 6 * 60 * 60 * 1000,
  result: 30 * 1000,
};

const HTTP_HEADERS = {
  qq: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    Referer: 'https://gu.qq.com/',
  },
  sina: {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
    Referer: 'https://finance.sina.com.cn',
  },
};

module.exports = {
  ROOT_DIR,
  PUBLIC_DIR: path.join(ROOT_DIR, 'public'),
  DATA_DIR: path.join(ROOT_DIR, 'data'),
  DB_FILE: path.join(ROOT_DIR, 'data', 'etf-tracker.db'),
  PORT: Number(process.env.PORT || 3000),
  HOST: '0.0.0.0',
  CORE_ETF_POOL,
  INDEX_SYMBOLS,
  INTRADAY_PROGRESS,
  FALLBACK,
  MARKET_CAP_BUCKETS,
  RISK_ZONE_MARGIN_RATIO_PCT,
  EVENT_THRESHOLDS,
  PANORAMA_TTL,
  HTTP_HEADERS,
  // 缓存 TTL（毫秒）
  CACHE_TTL: {
    quotes: 25 * 1000,
    playback: 55 * 1000,
    history: 6 * 60 * 60 * 1000,
    baseline: 12 * 60 * 60 * 1000,
  },
};
