# 宽基 ETF · 国家队动向实时追踪 —— 数据源、算法规范与完整代码文档

本文档完整拆解「宽基 ETF · 国家队动向实时追踪」大屏的底层架构，提供**免费稳定的公开数据源映射**、**核心量化计算公式**、**可直接运行的 Python 后端代码**以及**生产环境工程落地与避坑指南**。

---

## 一、 数据源全景映射

| 页面模块 | 所需字段 | 推荐数据源（主力 / 备用） | 更新频率 |
| :--- | :--- | :--- | :--- |
| **实时行情与主动买卖估算**（买入/卖出/净方向、34只重点池、上证指数） | 最新价、昨收、涨跌幅、成交额、**外盘量、内盘量** | **主力**：腾讯财经批量接口 `qt.gtimg.cn`（单次请求批量拉取 34 只 ETF + 指数，毫秒级，直接含外盘/内盘）<br>**备用**：东方财富 `push2.eastmoney.com`（外盘 `f49`、内盘 `f161`） | 盘中每 **30 秒** 轮询 |
| **时点回放**（09:30~15:00 分钟成交额曲线 & 盘中推算） | 每分钟时间、成交价、均价、分钟成交量、分钟成交额 | 东方财富分时接口 `push2his.eastmoney.com/api/qt/stock/trends2/get` | 盘中每 **1 分钟** 增量追加 |
| **最新确认份额 & 规模加权涨跌** | 沪深两市 ETF 每日总份额、单位净值/收盘价 | **上交所 / 深交所官方披露**（通过 `akshare` 的 `fund_etf_scale_sse` / `fund_etf_scale_szse` 采集） | 盘后定时采集 + 次日补采 |
| **20日基线 & 历史成交进度** | 近 20 个交易日每日成交额、历史各分钟累计成交占比 | 东方财富历史 K 线接口 `push2his.eastmoney.com/api/qt/stock/kline/get` + 本地历史分钟快照沉淀 | 每日开盘前（08:30）预计算 |
| **市场量能（预测）** | 沪深京全市场实时成交额、昨日全市场总成交额 | 腾讯财经批量拉取 `sh000001`（上证）+ `sz399001`（深证）+ `bj899050`（北证）成交额汇总，或东财全 A 接口 | 盘中每 **30 秒** 同步 |

---

## 二、 核心指标与算法规范

### 1. 主动买卖估算（内外盘法）

实时盘口中，**外盘**代表以卖一及以上价格主动买入的成交量，**内盘**代表以买一及以下价格主动卖出的成交量。对重点池内单只 ETF $i$：

$$\text{外盘占比}_i = \frac{V_{\text{外盘}, i}}{V_{\text{外盘}, i} + V_{\text{内盘}, i}}$$

$$\text{估算买入}_i = \text{成交额}_i \times \text{外盘占比}_i, \quad \text{估算卖出}_i = \text{成交额}_i - \text{估算买入}_i$$

- **池汇总指标**：
  - $\text{总买入} = \sum \text{估算买入}_i$
  - $\text{总卖出} = \sum \text{估算卖出}_i$
  - $\text{估算净方向} = \text{总买入} - \text{总卖出}$
  - $\text{净额占成交额比 } R = \frac{\text{估算净方向}}{\text{总成交额}} \times 100\%$
- **降级保护**：若早盘刚开盘或个别标的内外盘均为 $0$，则按当前涨跌幅符号（或 $50\% / 50\%$）做平滑降级，避免除零异常。

### 2. “国家队是否上班” 5 档判定规则

按净额占成交额比 $R$ 分档：
- $R \ge +12\%$：**明显偏买**
- $+3\% < R < +12\%$：**偏买**（例如 $+6.52\%$ 对应「偏买，关注买盘变化」）
- $-3\% \le R \le +3\%$：**买卖接近**
- $-12\% < R < -3\%$：**偏卖**
- $R \le -12\%$：**明显偏卖**

### 3. 时点回放（分钟级）推算逻辑

由于公开接口仅提供“当前累计内外盘”，不提供“历史每一分钟的外盘/内盘”，系统采用**混合估算策略**：
- **历史分钟点（09:30 ~ 当前上一分钟）**：采用 **Tick Rule（分钟涨跌推算法）**。对每只 ETF 的第 $t$ 分钟，比较收盘价 $P_t$ 与 $P_{t-1}$：
  - 若 $P_t > P_{t-1}$：该分钟成交额计入主动买入；
  - 若 $P_t < P_{t-1}$：该分钟成交额计入主动卖出；
  - 若 $P_t = P_{t-1}$：沿用上一分钟方向（或按 $50\% / 50\%$ 拆入买卖）。
  - 对各分钟结果向后累计，即可支持拖动时间轴回放任意历史时点的累计净方向。
- **最新时点（如 14:45）**：直接替换为**实时内外盘估算值**，确保与顶部核心 KPI 卡片完全一致。

### 4. 底部 5 大核心 KPI 计算公式

1. **成交额 / 20 日基线（量比进度）**：
   $$\text{基线倍数} = \frac{\text{重点池当前累计成交额}}{\text{20日全天均额} \times \text{当前时点历史成交进度}}$$
   > **验算示例**：$812.4 \div (848.6 \times 94\%) = 812.4 \div 797.68 \approx 1.02\times$。

2. **重点池成交额**：
   34 只 ETF 当日累计成交额之和，与 20 日全天均额对比得出偏离百分比：
   $$\text{较全天均额} = \frac{\text{当前累计成交额} - \text{20日全天均额}}{\text{20日全天均额}} \times 100\%$$

3. **规模加权涨跌**：
   $$\text{规模加权涨跌幅} = \frac{\sum_{i=1}^{34} (\text{昨日确认份额}_i \times \text{昨收价}_i \times \text{今日涨跌幅}_i)}{\sum_{i=1}^{34} (\text{昨日确认份额}_i \times \text{昨收价}_i)}$$

4. **主动买卖估算**：
   同上述第 1 节「内外盘法」汇总结果。

5. **市场量能（预测）**：
   $$\text{预测全天成交额} = \frac{\text{当前沪深京两市实时成交额}}{\text{当前时点全市场历史成交进度}}$$
   再与前一个交易日全市场总成交额对比，计算放量/缩量金额与百分比。

---

## 三、 核心代码实现（Python 模块化架构）

### 项目目录结构

```text
etf_national_team_tracker/
├── config.py        # 34只核心宽基ETF池 & 9大分类映射
├── collector.py     # 行情/内外盘(腾讯)、分时与20日K线(东财)、份额(AkShare)采集器
├── calculator.py    # 指标计算引擎（大屏全量JSON生成）
└── server.py        # FastAPI 接口服务 + APScheduler 定时采集调度
```

### 环境依赖安装

```bash
pip install requests akshare fastapi uvicorn apscheduler pandas
```

---

### 1. `config.py`（34 只核心宽基 ETF 池配置）

```python
# config.py

# 格式: (带市场前缀代码, 纯代码, 名称, 所属宽基分类)
CORE_ETF_POOL = [
    # 沪深300 (核心主力)
    ("sh510300", "510300", "沪深300ETF(华泰柏瑞)", "沪深300"),
    ("sh510310", "510310", "沪深300ETF易方达", "沪深300"),
    ("sh510330", "510330", "华夏沪深300ETF", "沪深300"),
    ("sz159919", "159919", "嘉实沪深300ETF", "沪深300"),
    ("sh510350", "510350", "沪深300ETF工银", "沪深300"),
    ("sz159925", "159925", "沪深300ETF南方", "沪深300"),

    # 中证A500 (新晋吸金主力)
    ("sz159338", "159338", "中证A500ETF(国泰)", "中证A500"),
    ("sh512050", "512050", "A500ETF基金(华夏)", "中证A500"),
    ("sz159353", "159353", "中证A500ETF景顺", "中证A500"),
    ("sz159352", "159352", "中证A500ETF南方", "中证A500"),
    ("sh563360", "563360", "中证A500ETF华泰柏瑞", "中证A500"),
    ("sz159339", "159339", "中证A500ETF银华", "中证A500"),
    ("sh560510", "560510", "A500ETF泰康", "中证A500"),
    ("sz159351", "159351", "中证A500ETF嘉实", "中证A500"),

    # 上证50
    ("sh510050", "510050", "上证50ETF(华夏)", "上证50"),
    ("sh510100", "510100", "上证50ETF易方达", "上证50"),

    # 中证500
    ("sh510500", "510500", "中证500ETF(南方)", "中证500"),
    ("sz159922", "159922", "中证500ETF嘉实", "中证500"),
    ("sh512500", "512500", "中证500ETF华夏", "中证500"),

    # 中证1000
    ("sh512100", "512100", "中证1000ETF(南方)", "中证1000"),
    ("sz159845", "159845", "中证1000ETF华夏", "中证1000"),
    ("sh560010", "560010", "中证1000ETF广发", "中证1000"),
    ("sz159629", "159629", "1000ETF(富国)", "中证1000"),

    # 科创50
    ("sh588000", "588000", "科创50ETF(华夏)", "科创50"),
    ("sh588080", "588080", "科创板50ETF(易方达)", "科创50"),
    ("sh588050", "588050", "科创ETF(工银)", "科创50"),

    # 创业板
    ("sz159915", "159915", "创业板ETF(易方达)", "创业板"),
    ("sz159949", "159949", "创业板50ETF(华安)", "创业板"),
    ("sz159952", "159952", "创业板ETF广发", "创业板"),
    ("sz159977", "159977", "创业板ETF天弘", "创业板"),

    # 深证100
    ("sz159901", "159901", "深证100ETF(易方达)", "深证100"),

    # 其他 (双创50、中证A50、中证2000等)
    ("sh588300", "588300", "双创50ETF(南方)", "其他"),
    ("sh563000", "563000", "中证A50ETF(摩根)", "其他"),
    ("sh563300", "563300", "中证2000ETF(华泰柏瑞)", "其他"),
]

# 历史平均分时成交进度曲线（简化示例，实际建议由近20日分钟成交额动态统计）
# key: HH:MM, value: 累计成交占比 (0~1)
INTRADAY_VOLUME_PROGRESS = {
    "09:35": 0.08, "10:00": 0.22, "10:30": 0.34, "11:00": 0.44, "11:30": 0.54,
    "13:30": 0.65, "14:00": 0.75, "14:30": 0.86, "14:45": 0.94, "15:00": 1.00,
}
```

---

### 2. `collector.py`（多源数据采集层）

```python
# collector.py
import requests
import akshare as ak
import pandas as pd
from typing import Dict, List
from config import CORE_ETF_POOL

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
}


def fetch_tencent_realtime_quotes(symbols: List[str]) -> Dict[str, dict]:
    """
    通过腾讯财经批量获取实时行情（含外盘/内盘/成交额/涨跌幅）
    symbols 示例: ['sh510300', 'sz159915', 'sh000001']
    """
    url = f"https://qt.gtimg.cn/q={','.join(symbols)}"
    resp = requests.get(url, headers=HEADERS, timeout=5)
    resp.encoding = "gbk"

    result = {}
    for line in resp.text.strip().split(";"):
        if "=" not in line or "~" not in line:
            continue
        var_name, raw = line.split("=", 1)
        sym = var_name.strip().replace("v_", "")
        fields = raw.strip('"').split("~")
        if len(fields) < 40:
            continue

        # 腾讯财经核心字段索引解析
        price = float(fields[3] or 0)
        pre_close = float(fields[4] or 0)
        volume_lots = float(fields[6] or 0)        # 成交量（手）
        outer_vol = float(fields[7] or 0)          # 外盘（主动买，手）
        inner_vol = float(fields[8] or 0)          # 内盘（主动卖，手）
        pct_chg = float(fields[32] or 0)           # 涨跌幅（%）
        amount_wan = float(fields[37] or 0)        # 成交额（万元）
        quote_time = fields[30]                    # 行情时间戳 YYYYMMDDHHMMSS

        result[sym] = {
            "symbol": sym,
            "name": fields[1],
            "price": price,
            "pre_close": pre_close,
            "pct_chg": pct_chg,
            "outer_vol": outer_vol,
            "inner_vol": inner_vol,
            "amount_yi": amount_wan / 10000.0,     # 转换为亿元
            "quote_time": quote_time,
        }
    return result


def fetch_eastmoney_intraday_trends(secid: str) -> List[dict]:
    """
    获取东方财富单只 ETF 当日分钟级分时数据（用于时点回放）
    secid 格式: 上交所 '1.510300', 深交所 '0.159915'
    """
    url = "https://push2his.eastmoney.com/api/qt/stock/trends2/get"
    params = {
        "fields1": "f1,f2,f3,f4,f5,f6,f7,f8,f11,f12,f13",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58",
        "ndays": "1",
        "iscr": "0",
        "secid": secid,
    }
    resp = requests.get(url, params=params, headers=HEADERS, timeout=5).json()
    trends = (resp.get("data") or {}).get("trends") or []

    parsed = []
    for item in trends:
        # 格式: "2026-12-23 09:31,开,收,高,低,成交量,成交额(元),均价"
        parts = item.split(",")
        parsed.append({
            "time": parts[0][-5:],                 # HH:MM
            "close": float(parts[2]),
            "amount_yi": float(parts[6]) / 1e8,    # 亿元
        })
    return parsed


def fetch_20d_avg_amount_yi(secid: str) -> float:
    """
    获取单只 ETF 近 20 个交易日日均成交额（亿元）
    """
    url = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
    params = {
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f57",  # f51: 日期, f57: 成交额(元)
        "klt": "101",          # 日K
        "fqt": "0",
        "end": "20500101",
        "lmt": "21",           # 取近21天，剔除当日未收盘的1天
        "secid": secid,
    }
    resp = requests.get(url, params=params, headers=HEADERS, timeout=5).json()
    klines = (resp.get("data") or {}).get("klines") or []
    if len(klines) < 2:
        return 0.0
    # 剔除最后一条（如果是盘中，最后一条是今天），取前20条
    hist = klines[:-1][-20:]
    amounts = [float(x.split(",")[1]) / 1e8 for x in hist]
    return sum(amounts) / len(amounts)


def fetch_exchange_etf_shares() -> Dict[str, float]:
    """
    通过 AkShare 采集上交所、深交所官方披露的最新确认 ETF 份额（单位：亿份）
    对应大屏的盘后采集与次日补采任务
    """
    shares_map = {}
    try:
        df_sse = ak.fund_etf_scale_sse()
        for _, row in df_sse.iterrows():
            code = str(row.get("基金代码", "")).strip()
            # 注意不同版本 akshare 列名可能微调（常见为 '基金份额' 或 '总份额'，单位万份）
            val = float(row.get("基金份额", 0) or 0)
            shares_map[code] = val / 10000.0  # 转为亿份
    except Exception as e:
        print(f"[WARN] 上交所份额采集失败: {e}")

    try:
        df_szse = ak.fund_etf_scale_szse()
        for _, row in df_szse.iterrows():
            code = str(row.get("基金代码", "")).strip()
            val = float(row.get("基金份额", 0) or 0)
            shares_map[code] = val / 10000.0  # 转为亿份
    except Exception as e:
        print(f"[WARN] 深交所份额采集失败: {e}")

    return shares_map
```

---

### 3. `calculator.py`（核心指标与回放计算引擎）

```python
# calculator.py
from collections import defaultdict
from typing import Dict, List
from config import CORE_ETF_POOL, INTRADAY_VOLUME_PROGRESS


def judge_national_team_status(net_ratio_pct: float) -> dict:
    """按净额占成交额比划分 5 档状态"""
    if net_ratio_pct >= 12.0:
        return {"level": "明显偏买", "headline": "明显偏买，护盘买盘显著"}
    elif net_ratio_pct > 3.0:
        return {"level": "偏买", "headline": "偏买，关注买盘变化"}
    elif net_ratio_pct >= -3.0:
        return {"level": "买卖接近", "headline": "买卖接近，资金观望"}
    elif net_ratio_pct > -12.0:
        return {"level": "偏卖", "headline": "偏卖，注意抛压变化"}
    else:
        return {"level": "明显偏卖", "headline": "明显偏卖，主动兑现明显"}


def get_progress_ratio(hhmm: str) -> float:
    """根据当前时间 HH:MM 匹配历史成交进度"""
    keys = sorted(INTRADAY_VOLUME_PROGRESS.keys())
    for k in keys:
        if hhmm <= k:
            return INTRADAY_VOLUME_PROGRESS[k]
    return 1.0


def compute_realtime_dashboard(
    quotes: Dict[str, dict],
    shares_map: Dict[str, float],
    pool_20d_avg_yi: float,
    prev_market_total_yi: float,
) -> dict:
    """
    计算大屏所有实时模块指标
    """
    total_buy = 0.0
    total_sell = 0.0
    total_amount = 0.0
    category_amount = defaultdict(float)

    weighted_chg_num = 0.0
    weighted_chg_den = 0.0
    latest_hhmm = "14:45"

    for sym, code, name, cat in CORE_ETF_POOL:
        q = quotes.get(sym)
        if not q:
            continue

        amt = q["amount_yi"]
        outer = q["outer_vol"]
        inner = q["inner_vol"]

        # 1. 内外盘估算买卖额
        if (outer + inner) > 0:
            buy_ratio = outer / (outer + inner)
        else:
            # 降级：无内外盘数据时按涨跌近似拆分
            buy_ratio = 0.55 if q["pct_chg"] > 0 else (0.45 if q["pct_chg"] < 0 else 0.5)

        est_buy = amt * buy_ratio
        est_sell = amt - est_buy

        total_buy += est_buy
        total_sell += est_sell
        total_amount += amt
        category_amount[cat] += amt

        # 2. 规模加权涨跌（份额亿份 * 昨收价 = 规模亿元）
        etf_scale_yi = shares_map.get(code, 100.0) * q["pre_close"]
        weighted_chg_num += etf_scale_yi * q["pct_chg"]
        weighted_chg_den += etf_scale_yi

        if len(q["quote_time"]) >= 12:
            latest_hhmm = f"{q['quote_time'][8:10]}:{q['quote_time'][10:12]}"

    net_amount = total_buy - total_sell
    net_ratio_pct = (net_amount / total_amount * 100.0) if total_amount > 0 else 0.0
    buy_pct = (total_buy / total_amount * 100.0) if total_amount > 0 else 50.0
    sell_pct = 100.0 - buy_pct

    # 3. 20日基线量比
    progress = get_progress_ratio(latest_hhmm)
    expected_now_yi = pool_20d_avg_yi * progress
    baseline_multiple = (total_amount / expected_now_yi) if expected_now_yi > 0 else 1.0
    vs_20d_full_pct = ((total_amount - pool_20d_avg_yi) / pool_20d_avg_yi * 100.0) if pool_20d_avg_yi > 0 else 0.0

    # 4. 规模加权涨跌
    scale_weighted_chg = (weighted_chg_num / weighted_chg_den) if weighted_chg_den > 0 else 0.0

    # 5. 上证指数 & 全市场量能预测
    sh_index = quotes.get("sh000001", {})
    sz_index = quotes.get("sz399001", {})
    bj_index = quotes.get("bj899050", {})
    current_market_yi = (
        sh_index.get("amount_yi", 0)
        + sz_index.get("amount_yi", 0)
        + bj_index.get("amount_yi", 0)
    )
    predicted_market_yi = current_market_yi / progress if progress > 0 else current_market_yi
    market_diff_yi = predicted_market_yi - prev_market_total_yi
    market_diff_pct = (market_diff_yi / prev_market_total_yi * 100.0) if prev_market_total_yi > 0 else 0.0

    # 6. 分类成交占比饼图数据
    pie_breakdown = sorted(
        [
            {
                "category": k,
                "amount_yi": round(v, 2),
                "pct": round(v / total_amount * 100.0, 1) if total_amount > 0 else 0.0,
            }
            for k, v in category_amount.items()
        ],
        key=lambda x: x["amount_yi"],
        reverse=True,
    )

    return {
        "quote_time": latest_hhmm,
        "pool_size": len(CORE_ETF_POOL),
        "summary": {
            "est_buy_yi": round(total_buy, 2),
            "est_sell_yi": round(total_sell, 2),
            "est_net_yi": round(net_amount, 2),
            "total_amount_yi": round(total_amount, 2),
            "buy_pct": round(buy_pct, 2),
            "sell_pct": round(sell_pct, 2),
            "net_ratio_pct": round(net_ratio_pct, 2),
            "judgment": judge_national_team_status(net_ratio_pct),
        },
        "sh_index": {
            "price": sh_index.get("price", 0),
            "pct_chg": sh_index.get("pct_chg", 0),
        },
        "pie_breakdown": pie_breakdown,
        "bottom_kpis": {
            "baseline_multiple": round(baseline_multiple, 2),
            "history_progress_pct": round(progress * 100, 1),
            "pool_20d_avg_yi": round(pool_20d_avg_yi, 1),
            "vs_20d_full_pct": round(vs_20d_full_pct, 1),
            "scale_weighted_chg_pct": round(scale_weighted_chg, 2),
            "market_predicted_yi": round(predicted_market_yi, 0),
            "market_diff_yi": round(market_diff_yi, 0),
            "market_diff_pct": round(market_diff_pct, 1),
        },
    }


def compute_intraday_playback(all_trends: Dict[str, List[dict]], latest_summary: dict) -> List[dict]:
    """
    生成 09:30~最新时点 的分钟级回放曲线（分钟买卖按涨跌推算，最新点用实时内外盘替换）
    """
    minute_agg = defaultdict(lambda: {"amount_yi": 0.0, "buy_yi": 0.0, "sell_yi": 0.0})

    for sym, bars in all_trends.items():
        prev_close = None
        last_dir = 1  # 默认偏买
        for bar in bars:
            t = bar["time"]
            amt = bar["amount_yi"]
            c = bar["close"]

            if prev_close is not None:
                if c > prev_close:
                    last_dir = 1
                elif c < prev_close:
                    last_dir = -1
            prev_close = c

            minute_agg[t]["amount_yi"] += amt
            if last_dir == 1:
                minute_agg[t]["buy_yi"] += amt
            else:
                minute_agg[t]["sell_yi"] += amt

    playback = []
    cum_buy, cum_sell, cum_amt = 0.0, 0.0, 0.0
    sorted_times = sorted(minute_agg.keys())

    for idx, t in enumerate(sorted_times):
        m = minute_agg[t]
        cum_buy += m["buy_yi"]
        cum_sell += m["sell_yi"]
        cum_amt += m["amount_yi"]
        cum_net = cum_buy - cum_sell
        cum_net_pct = (cum_net / cum_amt * 100.0) if cum_amt > 0 else 0.0

        # 最后一个时点直接对齐实时内外盘估算值
        if idx == len(sorted_times) - 1 and latest_summary:
            cum_net = latest_summary["est_net_yi"]
            cum_net_pct = latest_summary["net_ratio_pct"]

        playback.append({
            "time": t,
            "minute_amount_yi": round(m["amount_yi"], 2),
            "cum_net_yi": round(cum_net, 2),
            "cum_net_pct": round(cum_net_pct, 2),
        })
    return playback
```

---

### 4. `server.py`（FastAPI 接口 + 定时调度）

```python
# server.py
from fastapi import FastAPI
from apscheduler.schedulers.background import BackgroundScheduler
from config import CORE_ETF_POOL
from collector import (
    fetch_tencent_realtime_quotes,
    fetch_eastmoney_intraday_trends,
    fetch_20d_avg_amount_yi,
    fetch_exchange_etf_shares,
)
from calculator import compute_realtime_dashboard, compute_intraday_playback

app = FastAPI(title="宽基 ETF 国家队动向追踪 API")

# 内存缓存（生产环境建议替换为 Redis + SQLite/PostgreSQL）
STATE = {
    "shares_map": {},          # 最新确认份额
    "pool_20d_avg_yi": 848.6,  # 20日全天均额基线
    "prev_market_yi": 14434.0, # 昨日全市场成交额
    "dashboard": {},
    "playback": [],
}


def job_sync_shares():
    """定时采集上交所/深交所确认份额"""
    data = fetch_exchange_etf_shares()
    if data:
        STATE["shares_map"].update(data)


def job_sync_20d_baseline():
    """盘前计算 34 只 ETF 的 20 日全天均额基线"""
    total_avg = 0.0
    for sym, code, _, _ in CORE_ETF_POOL:
        secid = f"1.{code}" if sym.startswith("sh") else f"0.{code}"
        total_avg += fetch_20d_avg_amount_yi(secid)
    if total_avg > 0:
        STATE["pool_20d_avg_yi"] = total_avg


def job_refresh_realtime():
    """每 30 秒刷新实时行情与大屏指标"""
    symbols = [x[0] for x in CORE_ETF_POOL] + ["sh000001", "sz399001", "bj899050"]
    quotes = fetch_tencent_realtime_quotes(symbols)
    STATE["dashboard"] = compute_realtime_dashboard(
        quotes=quotes,
        shares_map=STATE["shares_map"],
        pool_20d_avg_yi=STATE["pool_20d_avg_yi"],
        prev_market_total_yi=STATE["prev_market_yi"],
    )


def job_refresh_playback():
    """每 1 分钟更新盘中时点回放曲线"""
    all_trends = {}
    for sym, code, _, _ in CORE_ETF_POOL:
        secid = f"1.{code}" if sym.startswith("sh") else f"0.{code}"
        all_trends[sym] = fetch_eastmoney_intraday_trends(secid)
    STATE["playback"] = compute_intraday_playback(
        all_trends, STATE["dashboard"].get("summary", {})
    )


@app.on_event("startup")
def start_scheduler():
    scheduler = BackgroundScheduler(timezone="Asia/Shanghai")

    # 1. 盘中 30 秒实时行情刷新 (周一至周五 09:30~15:01)
    scheduler.add_job(job_refresh_realtime, "cron", day_of_week="mon-fri", hour="9-15", second="*/30")

    # 2. 盘中 1 分钟回放曲线刷新
    scheduler.add_job(job_refresh_playback, "cron", day_of_week="mon-fri", hour="9-15", minute="*")

    # 3. 交易日份额采集：18:00、21:30、22:30、23:15
    for h, m in [(18, 0), (21, 30), (22, 30), (23, 15)]:
        scheduler.add_job(job_sync_shares, "cron", day_of_week="mon-fri", hour=h, minute=m)

    # 4. 次日份额补采：00:30、06:30、08:30、13:30
    for h, m in [(0, 30), (6, 30), (8, 30), (13, 30)]:
        scheduler.add_job(job_sync_shares, "cron", day_of_week="mon-sat", hour=h, minute=m)

    # 5. 盘前基线更新
    scheduler.add_job(job_sync_20d_baseline, "cron", day_of_week="mon-fri", hour=8, minute=35)

    scheduler.start()
    # 启动时立即拉取一次
    job_sync_shares()
    job_refresh_realtime()


@app.get("/api/dashboard/realtime")
def get_realtime():
    return STATE["dashboard"]


@app.get("/api/dashboard/playback")
def get_playback():
    return {"series": STATE["playback"]}
```

### 启动服务

```bash
uvicorn server:app --host 0.0.0.0 --port 8000 --reload
```

---

## 四、 工程落地与避坑指南

1. **为什么需要“交易日 4 次采集 + 次日 4 次补采”？**
   - 上交所和深交所的 ETF 每日份额并非准点同步更新（深交所通常在 18:00 后披露，上交所经常延迟到 21:00 甚至次日凌晨才稳定出全量数据）。采用多次幂等轮询补采，一旦检测到最新份额日期等于最新交易日即落库并更新页面上的 `最新确认份额` 日期。
2. **腾讯接口单位与午间休市处理**：
   - 腾讯 `qt.gtimg.cn` 中 `fields[37]` 成交额单位是**万元**，需除以 `10000` 转为亿元；上证/深证指数的成交额也是万元。
   - 定时任务应配合 A 股交易日历（如 `ak.tool_trade_date_hist_sina()`）过滤法定节假日，并在 `11:31 ~ 12:59` 午间休市时段跳过抓取，减少无效请求。
3. **东财分时接口并发限流优化**：
   - `job_refresh_playback` 需循环请求 34 次东财分时接口，建议加 `0.1s` 间隔或使用 `ThreadPoolExecutor(max_workers=5)` 控制并发；更优解是**自己落库每分钟的腾讯快照**（30 秒一次聚合为 1 分钟），这样完全不需要每分钟请求 34 次东财接口，且可以顺带保存真实的“每分钟增量外盘/内盘”。
4. **前端大屏组件选型**：
   - 环形图（买卖方向估算结构）、饼图（成交额份额图）、折线+滑块（时点回放）均可用 **ECharts 5** 渲染；前端通过 `setInterval(..., 30000)` 轮询 `/api/dashboard/realtime`，拖动底部时间轴滑块时直接读取 `/api/dashboard/playback` 的对应索引并动态联动上方展示数值。