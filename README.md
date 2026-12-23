# 宽基 ETF · A队动向实时追踪

以 34 只核心宽基 ETF 的成交额、内外盘与规模加权走势，实时追踪「A队」资金动向的大屏应用。

- 纯 **Node.js** 工程，零第三方运行时依赖（Node ≥ 22.5，使用内置 `node:sqlite`、`fetch`、`zlib`、`crypto`）
- 两级缓存：**进程内存 + SQLite**，支持 TTL、并发合并与上游异常时的 stale 兜底
- 数据沉淀：日K、日度买卖估算、每日快照全部落 SQLite
- 前端：原生 HTML/CSS/JS + 本地 ECharts 5，包含实时大屏、时点回放、日度买卖/净买入上下双图、底部 KPI 历史折线图；图表通用规范抽在 `public/chart-kit.js`（时间带 + 折线顶底数值 + 月份标签）
- **顶部日期穿梭机**：年月日日期选择器（范围最近 1 个月），选中后整页切换为该日收盘及之前的数据；带骨架屏 Loading、卡片入场与背景氛围动效
- **A股市场全景**（五模块，自动刷新 + 手动刷新）：
  - 市场量能：周期（日/周/月）、范围（全部/近1年/近6月/近3月）、对比（当前值/窗口均值）、副图（总市值/流通市值/换手率/不显示）与重置；量能水位（P 分位、渐变轨道与游标、谷/峰/窗口均值）；成交额主图叠加 MA5/MA20、P10–P90 与 P20–P80 分位带、P50/窗口均值线及空心圆事件胶囊（天量/地量/均额上穿下穿/放量/缩量/N连放/N连缩等）
  - 融资融券：融资/融券余额、融资买入占比、两融占流通市值、风险区与 ETF 两融、杠杆事件色带（快速去杠杆/加杠杆，色带内文字标注）、事件胶囊（N连增/N连减/单日急跌按类型着色）、最新融资/融券余额 + 20日变化胶囊，以及净买入/5日累计/5日变化率副图与两融占流通市值副图
  - 市场水位分布：5 项指标 0~100 分位尺（实心=窗口分位，空心=近 250 日分位），并列示相对中位/峰值/谷值偏离
  - 市场涨跌分布：全市场涨/平/跌家数与占比、涨跌中位数、情绪标签（普跌/偏弱/分化/偏强/普涨）、按板块规则精准统计的涨停/跌停家数、成交额/总市值；13 档涨跌分布直方图（红涨绿跌灰平，柱顶家数，中位数黄色竖线按档内位置映射）；成交额/总市值 11 档分层结构（只数、权重占比、红灰绿堆叠条与涨跌幅中位数）
  - 杠杆结构：支持「行业分布 / 分层分布」切换；行业分布按东财 EM2016 一级行业（28 个）统计两融标的只数、融资/融券余额、占比与渗透率，分层分布按总市值 6 档统计（均附横向条形图、明细表与摘要）
- 底部访问统计：每次打开页面访问 +1，累计值持久化在 SQLite

## 目录结构

```text
etf-a-team-monitor/
├── package.json (v2.4.3)
├── README.md
├── public/                    # 前端静态资源
│   ├── index.html
│   ├── styles.css
│   ├── chart-kit.js           # 图表通用组件：时间带 dataZoom / 折线顶底标注 / 月份标签
│   ├── app.js
│   └── assets/echarts.min.js
├── data/                      # SQLite 数据文件（运行时生成）
│   └── etf-tracker.db
└── src/
    ├── index.js               # 启动入口 + 30 秒调度循环
    ├── app.js                 # HTTP 服务、静态资源（ETag/gzip/缓存头）、API 路由
    ├── config.js              # 34 只 ETF 池、指数、分档规则常量、缓存 TTL
    ├── utils.js               # 时间/数值工具
    ├── db.js                  # SQLite 表结构与数据访问
    ├── cache.js               # 两级缓存（内存 + SQLite kv_cache）
    └── services/
        ├── collector.js       # 上游采集：腾讯行情/分时、新浪日K
        ├── calculator.js      # 指标计算：实时大屏、时点回放、日度资金流、20 日基线
        ├── history.js         # 日K同步、日度资金流重建、基线维护
        ├── dashboard.js       # 大屏状态编排与每日快照
        └── panorama.js        # A股市场全景五模块（量能/两融/水位分布/涨跌分布/杠杆结构）
```

## 快速开始

```bash
# 要求 Node.js >= 22.5（内置 node:sqlite）
npm run check     # 语法检查
npm start         # 默认监听 0.0.0.0:3000
PORT=8080 npm start
npm run dev       # node --watch 热重载（开发）
```

启动后访问 `http://localhost:3000`。首次启动会拉取 34 只 ETF 的近 260 个交易日日K并写入 SQLite（约 10 秒），期间大屏先以兜底基线展示，历史同步完成后自动刷新。

## 功能

1. **实时大屏**：估算买入/卖出/净方向、买卖结构环形图、成交额份额饼图、5 档「A队是否上班」判断与刻度条、底部 5 项核心 KPI。
2. **时点回放**：09:30~15:00 分钟成交额曲线，滑块拖动回放任意分钟累计净额，最新时点与实时内外盘口径对齐。
3. **每日主动买卖与净买入**（上下双图，共用时间轴）：
   - 上：估算买入 / 估算卖出：**折线图**（左轴买卖额）
   - 下：净买入：**柱状图**（左轴，正红负绿，零轴居中）
   - 鼠标悬停任一图都显示完整明细（买入、卖出、净买入、净额占比与成交额），十字线联动贯穿两图
   - 支持 3M / 6M / 1Y / 全部 快捷范围 + 底部**时间带**（dataZoom 滑块）同时缩放两图；再次点击当前范围可重置缩放
   - 折线（估算买入 / 估算卖出）自动标注可见区间**最高 / 最低数值**，随缩放重算
4. **底部 KPI 卡片点击折线图**：点击底部 5 张 KPI 卡片切换对应日度历史折线（默认展开第一个「成交额 / 20日基线」），支持 3M / 6M / 1Y / 全部、底部**时间带**缩放与悬停明细，折线自动标注最高/最低值：
   - 成交额 / 20日基线（倍，参考线 1×）
   - 重点池成交额与 20 日均额（亿元）
   - 规模加权涨跌（%，按当前规模固定权重）
   - 主动买卖估算净买入（亿元）
   - 市场量能（沪深两市日成交额，亿元）
5. **重点池明细**：点击「重点池 34 只」查看全部 ETF 的价格、涨跌幅、成交额、外盘占比、估算净额、规模。
6. **访问统计**：页面底部显示累计访问次数，每次打开页面访问 +1，写入 SQLite `visit_stats`。
7. **时间穿梭机（历史日期回看）**：顶部日期选择器按「年/月/日」展示，仅允许选择最近 1 个月内的日期（`min`/`max` 随最新交易日动态更新）。选中后整页刷新为该日收盘及之前的数据：
   - 主面板用本地日K重建该日收盘快照（买卖结构、成交额份额、5 档判断、底部 5 项 KPI），并带该日分时回放（腾讯多日分时仅保留近 5 个交易日，更早日期显示空态提示）
   - 每日主动买卖图、底部 KPI 历史折线图统一截断到所选日期（`?to=` / `?date=`），X 轴与区间汇总随之收缩
   - 市场全景在历史模式保持展示：量能/两融/水位分布时间序列按所选日期重建并截断（`GET /api/panorama?date=`），涨跌分布/杠杆结构/两融个股明细标注为最新披露截面
   - 选中周末/假日自动对齐到上一交易日并在顶部提示；顶部琥珀色「历史快照」横幅 +「回到最新」按钮；`?date=YYYY-MM-DD` 可分享/刷新保持
   - 切换日期瞬间整页展示闪烁骨架屏（最小展示约 460ms 防闪烁），数据到达后卡片依次上浮入场；实时模式仍每 30 秒静默轮询

## 图表组件规范（`public/chart-kit.js`）

为避免新图表遗漏交互，所有 ECharts 图表统一走 `ChartKit`：

| 组件/方法 | 作用 | 使用要求 |
|---|---|---|
| `ChartKit.timeZoom(opts)` | 生成底部时间带（inside 滚轮缩放 + slider 手柄），配置与深色主题统一 | 所有时间序列图必须挂载；与 grid 的 `left/right/bottom` 对齐 |
| `ChartKit.attachExtremes(chart, series, opts)` | 只在折线图的**最高点 / 最低点**标注数值（红「最高」/绿「最低」），`datazoom` 缩放后按可见区间自动重算 | 所有折线图必须调用；柱状图自动跳过 |
| `ChartKit.monthFormatter(dates)` | X 轴按月去重显示标签（不依赖 index，缩放后不重复） | 日度类目轴统一使用 |

当前已接入：分时回放折线（顶底）、每日主动买卖上折线（顶底 + 时间带）、底部 KPI 历史折线（顶底 + 时间带）、市场全景七张图表（量能主/副图、两融余额/净买入/占比图、涨跌分布直方图、杠杆条形图，三张两融图 dataZoom 联动）。

## 缓存设计

| 层级 | 载体 | 说明 |
| --- | --- | --- |
| L1 | 进程内存 `Map` | 命中毫秒级；保存 `value / updatedAt / expiresAt`，过期后仍保留旧值用于兜底 |
| L2 | SQLite `kv_cache` 表 | JSON 持久化；服务重启后仍可作为 stale 数据兜底 |
| 并发合并 | `inflight` Map | 同一 key 的并发请求只触发一次上游拉取 |
| 降级策略 | stale-while-error | 上游失败时优先返回过期内存值，其次 SQLite 旧值 |

主要缓存项与 TTL（`src/config.js`）：

- `quotes:latest`：25 秒（腾讯实时行情）
- `playback:bars:{date}`：55 秒（34 只 ETF 分时原始数据）
- `playback:computed:latest`：24 小时（计算结果，重启兜底）
- `baseline:{date}`：12 小时；日K元数据 `meta:kline_sync`：12 小时（实际按 6 小时 TTL 检查）
- `playback:day:{date}`：7 天（历史日期分时回放结果，仅近 5 个交易日可生成）
- `panorama:industry_map`：7 天（东财 F10 `RPT_F10_BASIC_ORGINFO` 的 EM2016 一级行业映射，供杠杆结构行业分布使用）
- `panorama:latest`：`PANORAMA_TTL`（全景五模块聚合结果；市场量能日度指标与两融明细另落 SQLite 表）
- 静态资源：带内容哈希的 `/assets/*` 7 天 immutable，JS/CSS 5 分钟，HTML no-cache；ETag 协商 304 + gzip

## SQLite 表结构

| 表 | 用途 |
| --- | --- |
| `kv_cache(key, value, updated_at, expires_at)` | 通用缓存（行情、分时原始数据、回放结果、基线、同步元信息） |
| `etf_daily_kline(symbol, trade_date, open, high, low, close, volume)` | 34 只 ETF 近 260 个交易日日K |
| `daily_flow(trade_date, amount_yi, buy_yi, sell_yi, net_yi, updated_at)` | 日度主动买卖估算（折线/柱状图数据源） |
| `daily_snapshot(trade_date, payload, updated_at)` | 每个交易日的看板快照 |
| `visit_stats(id, total, updated_at)` | 累计访问次数（单行计数器，每次页面访问 +1） |
| `daily_market_metrics(trade_date, ...)` | 市场量能日度宽表（沪深京成交额、总市值/流通市值、换手率、涨跌家数、主力净流入等），全景模块历史序列数据源 |
| `margin_detail_daily(trade_date, ...)` | 两融标的明细日度数据（融资/融券余额、买入额、标的总市值等），用于杠杆结构分层统计 |

## API

| 接口 | 说明 |
| --- | --- |
| `GET /api/dashboard` | 实时大屏全量快照（指标 + 分时回放）；数据过期会自动触发后台刷新；返回 `mode:live` 与 `date_range` |
| `GET /api/dashboard?date=YYYY-MM-DD` | 时间穿梭：返回该日收盘历史快照（`mode:history`、`effective_date`、`date_adjusted`、`playback_available`）；非交易日自动对齐上一交易日，最新交易日等价实时模式 |
| `GET /api/history?from=YYYY-MM-DD&to=YYYY-MM-DD` | 日度买卖/净买入序列与区间汇总；`from`/`to` 可单独使用（`to` 用于穿梭机截断） |
| `GET /api/kpi-history?date=YYYY-MM-DD` | 底部 5 张 KPI 卡片的日度历史序列（baseline / pool_amount / weighted_chg / net_flow / market）；`date` 可选，截断至该日 |
| `GET /api/panorama` | A股市场全景五模块聚合数据（量能/两融/水位分布/涨跌分布/杠杆结构），命中缓存直接返回 `ok:true, loading:false` |
| `GET /api/panorama?date=YYYY-MM-DD` | 历史回看全景视图：量能/两融/水位序列截断至该日；涨跌分布/杠杆结构为最新截面 |
| `GET /api/panorama?refresh=1` | 强制刷新全景数据；后台拉取期间返回 `refreshing:true`，首次构建返回 `loading:true`，前端自动退避轮询 |
| `GET /api/stats` | 累计访问统计 `{ ok, visits, updated_at }` |
| `GET /api/health` | 运行状态、缓存命中统计、最近错误 |

`/api/history` 返回示例：

```json
{
  "ok": true,
  "count": 126,
  "from": "2026-06-26",
  "to": "2026-12-23",
  "summary": { "total_net_yi": -1226.3, "up_days": 54, "down_days": 72 },
  "items": [
    { "date": "2026-12-23", "amount_yi": 870.56, "buy_yi": 468.97, "sell_yi": 401.59, "net_yi": 67.38 }
  ]
}
```

## 数据源

| 模块 | 来源 | 频率 |
| --- | --- | --- |
| 实时行情（34 ETF + 三大指数，含外盘/内盘/成交额） | 腾讯财经 `qt.gtimg.cn`（GBK 解码） | 交易时段 30 秒 |
| 时点回放分钟数据 | 腾讯 `proxy.finance.qq.com/ifzqgtimg/.../minute/query` | 交易时段约 60 秒 |
| 昨日全市场成交额 | 腾讯 `.../day/query` 指数多日分时 | 每日同步一次 |
| 日K与 20 日基线 | 新浪 `quotes.sina.cn/.../getKLineData`（260 个交易日） | 6 小时 TTL，收盘后补拉 |
| 沪深两市历史成交额与上证收盘 | 搜狐 `q.stock.sohu.com/hisHq`（zs_000001 + zs_399001） | 6 小时 TTL（缓存于 `kv_cache: market:history`，含 `byDate` 与 `shMeta`） |
| 市场量能指数日K（成交额/换手率等） | **优先腾讯** `web.ifzq.gtimg.cn/appstock/app/newfqkline/get` → 东财 `push2his` → 搜狐 | 全景缓存 TTL，日度指标落 `daily_market_metrics` |
| 涨跌分布（13 档直方图与涨/平/跌家数） | **优先东财直连** `push2ex.eastmoney.com/getTopicZDFenBu`（23 档实时聚合为 13 档，中位数分档线性估算）→ 接口不可用时才按文档分页拉取全A快照兜底 | 全景缓存 TTL |
| 全A快照（分层结构、精准涨跌停、两融占比） | 东财 `push2` 分页 `pz=500` 并发 4 路 → 新浪兜底 | 全景缓存 TTL |
| 融资融券汇总与明细 | 东财 `datacenter-web`：汇总 `RPTA_RZRQ_LSHJ`、明细 `RPTA_WEB_RZRQ_GGMX`（两融为 T-1 数据） | 全景缓存 TTL，明细落 `margin_detail_daily` |
| 个股一级行业映射（杠杆结构行业分布） | 东财 `datacenter-web`：`RPT_F10_BASIC_ORGINFO` 的 `EM2016` 首段（A股，分页 500 条） | 缓存 7 天（`kv_cache: panorama:industry_map`） |
| 全景接口配额控制 | 东财优先按需增量拉取，全量同步仅在缓存缺失/手动刷新时兜底 | 缓存优先 |
| 历史日期分时回放 | 腾讯 `.../day/query`（每只 ETF 近 5 个交易日分钟数据，并发 5 路拉取） | 按日期缓存 7 天（`kv_cache: playback:day:YYYY-MM-DD`） |

### 估算口径

- **实时买卖**：按 `外盘 / (外盘 + 内盘)` 拆分成交额；内外盘缺失时按涨跌幅方向平滑降级。
- **日度买卖**（折线/柱状图）：公开接口无历史逐日内外盘，采用日K推算偏移：
  `bias = 0.10 * clamp((close-open)/(high-low), -1, 1) + 0.05 * clamp(pctChg/3, -1, 1)`，
  `buyRatio = clamp(0.5 + bias, 0.35, 0.65)`；单日成交额 ≈ 成交量 × OHLC 均价。
- **收盘后最新一日**：用实时内外盘口径覆盖当日 `daily_flow`，与大屏首页保持一致。
- 以上均为估算值，仅用于观察资金方向，不构成投资建议。

## 调度

- 交易时段（周一至周五 09:25~15:05）：每 30 秒刷新实时指标；约每 60 秒更新分时回放。
- 非交易时段：每 5 分钟检查一次跨日与基线；历史检查每 5 分钟一次（内部按 TTL 决定是否真正拉取）。
- 静态资源走 ETag/304 与 gzip，降低重复传输。
