# A股市场量能与融资融券全景分析 —— 数据源、算法规范与完整代码文档

本文档完整拆解市场全景大屏的四大核心模块：**市场量能（含总市值副图与自动事件标注）**、**融资融券（含净买入与融券结构）**、**市场水位分布（5 大指标统一分位尺）**以及**杠杆结构（市值分层与渗透率）**，提供免费稳定的公开数据源、核心算法公式与可直接落地的 Python 后端代码。

---

## 一、 数据源全景映射（免费、稳定、沪深京全覆盖）

| 模块 | 核心数据字段 | 推荐数据源（主力 / 备用） | 更新机制 |
| :--- | :--- | :--- | :--- |
| **1. 市场量能 & 总市值** | 沪深京三市每日总成交额、总市值、流通市值、换手率 | **主力**：`akshare` 汇总上证/深证/北证指数日线（成交额）+ 交易所官方每日市场概况（`stock_sse_summary` / `stock_szse_summary` / `stock_bse_summary`）<br>**备用**：东方财富全 A 股日线/快照聚合 | 交易日盘后 **15:30** 采集落库 |
| **1. 涨跌家数 & 主力净流入** | 实时/盘后涨跌家数、主力资金净流入（5日/20日累计） | 东方财富大盘资金流向接口 `push2his.eastmoney.com/api/qt/stock/fflow/daykline/get`（`ak.stock_market_fund_flow`）+ 实时行情快照 `ak.stock_zh_a_spot_em` | 盘中实时 / 盘后 **15:15** 定稿 |
| **2. 融资融券（全市场汇总）** | 融资余额、融券余额、融资买入额、融资偿还额、两融余额 | **主力**：东方财富两融汇总（`ak.stock_margin_account_info`）或 沪深京交易所汇总（`ak.stock_margin_sse` + `ak.stock_margin_szse`） | **T-1 滞后**，次日 **08:30 / 09:00** 定时采集 |
| **2. ETF 两融 & 4. 杠杆结构** | 全市场 3,800+ 只两融标的（个股 + ETF）每日融资余额、融券余额、融资买入额 | 上交所 `ak.stock_margin_detail_sse(date)` + 深交所 `ak.stock_margin_detail_szse(date)` + 全 A 股最新总市值/流通市值快照 | **T-1 滞后**，次日 **09:00** 采集并与个股市值表 Join |
| **3. 市场水位分布** | 融资余额、融券余额、总市值、成交额、换手率的历史序列 | 本地数据库（SQLite / DuckDB / PostgreSQL）沉淀的近 2 年（约 500 个交易日）日频宽表 | 每日增量追加后实时计算 |

---

## 二、 核心指标与事件检测算法规范

### 1. 统一分位计算（窗口分位 & 近一年分位）

对于任意指标序列 $X = \{x_1, x_2, \dots, x_N\}$，当前值 $x_{\text{now}}$ 的百分位（$P \in [0, 100]$）定义为：

$$P(x_{\text{now}}) = \frac{\text{count}(x_i \le x_{\text{now}})}{N} \times 100$$

- **窗口分位（实心点）**：基于当前图表选定窗口（如 283 期）计算。
- **一年分位（空心点）**：固定取近 250 个交易日滚动窗口计算。
- **偏离度计算**：
  $$\text{较中位/峰值/谷值偏离} = \frac{x_{\text{now}} - x_{\text{ref}}}{x_{\text{ref}}} \times 100\%$$

### 2. 市场量能自动事件标注规则

设第 $t$ 日成交额为 $V_t$，5 日均额为 $MA5_t$，20 日均额为 $MA20_t$：
- **天量 / 地量**：当前窗口内的最大值 $\arg\max V_t$ 标为「天量」，最小值 $\arg\min V_t$ 标为「地量」。
- **均额上穿 / 均额下穿**：
  - 上穿（金叉）：$MA5_{t-1} \le MA20_{t-1}$ 且 $MA5_t > MA20_t$。
  - 下穿（死叉）：$MA5_{t-1} \ge MA20_{t-1}$ 且 $MA5_t < MA20_t$。
- **放量 / 缩量**：
  - 单日放量：$V_t / MA20_t \ge 1.25$（或 $V_t \ge P80$ 且环比增长 $> 15\%$）。
  - 单日缩量：$V_t / MA20_t \le 0.75$（或 $V_t \le P20$）。
- **$N$ 连放 / $N$ 连缩**：连续 $N \ge 3$ 个交易日满足 $V_t > V_{t-1}$（连放）或 $V_t < V_{t-1}$（连缩），在序列终点打标。
- **地量反转**：出现地量（或连续缩量至 $P10$ 以下）后，次日放量 $> 20\%$ 且大盘收阳。
- **资金温度与市场温度**：
  - **资金温度**：近 20 日主力净流入占成交额比重的历史分位（0~100%）。
  - **市场温度**：成交额分位、换手率分位、涨跌家数比（赚钱效应）、主力资金分位的加权合成（0~100，40~65 为中性）。

### 3. 融资融券核心衍生指标与事件标注

- **两融 $\div$ 流通市值**：
  $$\text{两融占流通比} = \frac{\text{融资余额} + \text{融券余额}}{\text{全市场流通市值}} \times 100\%$$
- **融资买入占比**：
  $$\text{融资买入占比} = \frac{\text{当日融资买入额}}{\text{全市场总成交额}} \times 100\%$$
- **融资净买入**：$\text{当日融资买入额} - \text{当日融资偿还额} \approx \text{融资余额}_t - \text{融资余额}_{t-1}$。
- **风险区标的识别**：筛选个股中满足以下任一条件的标的归入「风险区」：
  1. 个股 $\text{融资余额} \div \text{流通市值} \ge 8\%$（高杠杆集中度）；
  2. 或个股融资余额处于近 1 年 $P90$ 以上且近期股价处于下行通道。
- **自动事件标注**：
  - **快速加杠杆 / 快速去杠杆**：连续 5 日融资余额累计增幅 $\ge +3\%$（加杠杆）或降幅 $\le -3\%$（去杠杆），渲染红/绿背景色带。
  - **单日急跌**：单日融资余额环比下降 $\le -1.5\%$。
  - **$N$ 连增 / $N$ 连减**：融资余额连续 $N \ge 3$ 日净增加或净减少。

### 4. 杠杆结构（市值分层与渗透率）

将两融标的个股（剔除 ETF）按最新总市值划分为 6 个区间：
`0-50亿`、`50-100亿`、`100-300亿`、`300-1000亿`、`1000-3000亿`、`≥3000亿`。
对每个分层 $k$ 统计：
- 只数 $N_k$
- 分层融资余额 $M_k = \sum_{i \in k} \text{融资余额}_i$
- 分层融券余额 $S_k = \sum_{i \in k} \text{融券余额}_i$
- **杠杆渗透率（融资 $\div$ 总市值）**：
  $$\text{渗透率}_k = \frac{M_k}{\sum_{i \in k} \text{总市值}_i} \times 100\%$$

---

## 三、 完整 Python 模块化代码实现

### 项目结构

```text
market_panorama_backend/
├── config.py        # 市值分层、事件检测阈值配置
├── collector.py     # AkShare / 东财数据采集器（量能、资金流、两融汇总与明细）
├── calculator.py    # 四大模块指标与事件标注计算引擎
└── server.py        # FastAPI 接口服务 + APScheduler 定时调度
```

### 安装依赖

```bash
pip install akshare pandas numpy requests fastapi uvicorn apscheduler
```

---

### 1. `config.py`（配置与分层定义）

```python
# config.py

# 杠杆结构 - 总市值分层（单位：亿元）
MARKET_CAP_BUCKETS = [
    ("0-50亿", 0, 50),
    ("50-100亿", 50, 100),
    ("100-300亿", 100, 300),
    ("300-1000亿", 300, 1000),
    ("1000-3000亿", 1000, 3000),
    ("≥3000亿", 3000, float("inf")),
]

# 风险区判定阈值：个股融资余额 / 流通市值 >= 8%
RISK_ZONE_MARGIN_RATIO_PCT = 8.0

# 量能与两融事件检测阈值
EVENT_THRESHOLDS = {
    "vol_surge_ratio": 1.25,       # 放量：成交额 >= 1.25 * MA20
    "vol_shrink_ratio": 0.75,      # 缩量：成交额 <= 0.75 * MA20
    "consecutive_days": 3,         # 连续放量/缩量/连增/连减最小天数
    "fast_leverage_5d_pct": 3.0,   # 5日融资余额变化 >= 3% 触发快速加/去杠杆
    "single_day_drop_pct": -1.5,   # 单日融资余额骤降 <= -1.5%
}
```

---

### 2. `collector.py`（多源数据采集层）

```python
# collector.py
import akshare as ak
import pandas as pd
from datetime import datetime


def fetch_market_volume_and_fund_flow() -> pd.DataFrame:
    """
    获取全市场（沪深）历史每日成交额与主力资金净流入
    返回列: date, total_amount_yi, main_net_inflow_yi
    """
    # 1. 上证 + 深证指数历史成交额
    sh = ak.stock_zh_index_daily_em(symbol="sh000001")[["date", "amount"]].rename(columns={"amount": "sh_amt"})
    sz = ak.stock_zh_index_daily_em(symbol="sz399001")[["date", "amount"]].rename(columns={"amount": "sz_amt"})
    df_vol = pd.merge(sh, sz, on="date", how="inner")
    df_vol["total_amount_yi"] = (df_vol["sh_amt"] + df_vol["sz_amt"]) / 1e8

    # 2. 大盘主力资金净流入（东方财富）
    try:
        df_flow = ak.stock_market_fund_flow()
        df_flow = df_flow.rename(columns={"日期": "date", "主力净流入-净额": "main_net_inflow"})
        df_flow["date"] = pd.to_datetime(df_flow["date"]).dt.strftime("%Y-%m-%d")
        df_flow["main_net_inflow_yi"] = pd.to_numeric(df_flow["main_net_inflow"], errors="coerce") / 1e8
        df_vol = pd.merge(df_vol, df_flow[["date", "main_net_inflow_yi"]], on="date", how="left")
    except Exception as e:
        print(f"[WARN] 主力资金流采集失败: {e}")
        df_vol["main_net_inflow_yi"] = 0.0

    return df_vol.sort_values("date").reset_index(drop=True)


def fetch_market_breadth_and_caps() -> dict:
    """
    获取全 A 股实时/收盘快照，用于统计：
    1. 涨跌家数 (up_count / down_count)
    2. 全市场总市值、流通市值、换手率
    3. 个股市值字典（供杠杆结构分层 Join 使用）
    """
    df = ak.stock_zh_a_spot_em()
    df["涨跌幅"] = pd.to_numeric(df["涨跌幅"], errors="coerce").fillna(0)
    df["总市值"] = pd.to_numeric(df["总市值"], errors="coerce").fillna(0) / 1e8       # 亿元
    df["流通市值"] = pd.to_numeric(df["流通市值"], errors="coerce").fillna(0) / 1e8   # 亿元
    df["成交额"] = pd.to_numeric(df["成交额"], errors="coerce").fillna(0) / 1e8       # 亿元

    total_mcap_wan_yi = df["总市值"].sum() / 10000.0
    float_mcap_wan_yi = df["流通市值"].sum() / 10000.0
    total_amt_yi = df["成交额"].sum()
    turnover_pct = (total_amt_yi / (float_mcap_wan_yi * 10000.0) * 100.0) if float_mcap_wan_yi > 0 else 0.0

    stock_cap_map = df.set_index("代码")[["名称", "总市值", "流通市值", "成交额"]].to_dict("index")

    return {
        "up_count": int((df["涨跌幅"] > 0).sum()),
        "down_count": int((df["涨跌幅"] < 0).sum()),
        "total_mcap_wan_yi": round(total_mcap_wan_yi, 2),
        "float_mcap_wan_yi": round(float_mcap_wan_yi, 2),
        "turnover_pct": round(turnover_pct, 2),
        "stock_cap_map": stock_cap_map,
    }


def fetch_margin_market_summary() -> pd.DataFrame:
    """
    获取全市场两融历史汇总数据（东方财富接口，含融资余额、融券余额、融资买入额等）
    """
    df = ak.stock_margin_account_info()
    # 标准化列名（不同版本 akshare 列名可能略有差异，按实际返回核对）
    df = df.rename(columns={
        "日期": "date",
        "融资余额": "rz_balance_yi",      # 亿元
        "融券余额": "rq_balance_yi",      # 亿元
        "融资买入额": "rz_buy_yi",        # 亿元
    })
    df["date"] = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")
    for col in ["rz_balance_yi", "rq_balance_yi", "rz_buy_yi"]:
        if col in df.columns:
            df[col] = pd.to_numeric(df[col], errors="coerce").fillna(0.0)
    df = df.sort_values("date").reset_index(drop=True)
    # 估算融资净买入 = 当日融资余额 - 前一日融资余额
    df["rz_net_buy_yi"] = df["rz_balance_yi"].diff().fillna(0.0)
    return df


def fetch_margin_detail_by_date(trade_date_yyyymmdd: str) -> pd.DataFrame:
    """
    获取指定交易日（T-1）沪深两市全部两融标的明细（含个股与 ETF）
    trade_date_yyyymmdd 示例: "20261222"
    """
    frames = []
    # 上交所明细
    try:
        sse = ak.stock_margin_detail_sse(date=trade_date_yyyymmdd)
        sse = sse.rename(columns={"标的证券代码": "code", "标的证券简称": "name", "融资余额": "rz_bal", "融券余量金额": "rq_bal"})
        frames.append(sse[["code", "name", "rz_bal", "rq_bal"]])
    except Exception as e:
        print(f"[WARN] 上交所两融明细采集失败 ({trade_date_yyyymmdd}): {e}")

    # 深交所明细
    try:
        szse = ak.stock_margin_detail_szse(date=trade_date_yyyymmdd)
        szse = szse.rename(columns={"证券代码": "code", "证券简称": "name", "融资余额": "rz_bal", "融券余额": "rq_bal"})
        frames.append(szse[["code", "name", "rz_bal", "rq_bal"]])
    except Exception as e:
        print(f"[WARN] 深交所两融明细采集失败 ({trade_date_yyyymmdd}): {e}")

    if not frames:
        return pd.DataFrame(columns=["code", "name", "rz_bal_yi", "rq_bal_yi", "is_etf"])

    df = pd.concat(frames, ignore_index=True)
    df["code"] = df["code"].astype(str).str.zfill(6)
    df["rz_bal_yi"] = pd.to_numeric(df["rz_bal"], errors="coerce").fillna(0.0) / 1e8
    df["rq_bal_yi"] = pd.to_numeric(df["rq_bal"], errors="coerce").fillna(0.0) / 1e8
    # 简单区分 ETF（沪市 51/56/58 开头，深市 159 开头）
    df["is_etf"] = df["code"].str.startswith(("51", "56", "58", "159"))
    return df
```

---

### 3. `calculator.py`（四大模块核心计算引擎）

```python
# calculator.py
import numpy as np
import pandas as pd
from typing import Dict, List
from config import MARKET_CAP_BUCKETS, RISK_ZONE_MARGIN_RATIO_PCT, EVENT_THRESHOLDS


def calc_percentile(series: pd.Series, value: float) -> float:
    """计算 value 在 series 中的百分位 (0~100)"""
    clean = series.dropna()
    if len(clean) == 0:
        return 50.0
    return round(float((clean <= value).mean() * 100.0), 1)


def build_volume_module(df_vol: pd.DataFrame, breadth: dict, window: int = 283) -> dict:
    """
    模块 1：市场量能 KPI + 均线 + 分位带 + 自动事件标注
    """
    df = df_vol.tail(window).copy().reset_index(drop=True)
    df["ma5"] = df["total_amount_yi"].rolling(5).mean()
    df["ma20"] = df["total_amount_yi"].rolling(20).mean()

    latest = df.iloc[-1]
    prev = df.iloc[-2] if len(df) > 1 else latest
    week_ago = df.iloc[-6] if len(df) > 5 else latest

    p20, p50, p80 = np.percentile(df["total_amount_yi"], [20, 50, 80])
    vol_min, vol_max = df["total_amount_yi"].min(), df["total_amount_yi"].max()
    vol_p = calc_percentile(df["total_amount_yi"], latest["total_amount_yi"])

    # 自动事件检测
    events = []
    max_idx = df["total_amount_yi"].idxmax()
    min_idx = df["total_amount_yi"].idxmin()
    events.append({"date": df.loc[max_idx, "date"], "type": "天量", "value": round(vol_max / 1e4, 2)})
    events.append({"date": df.loc[min_idx, "date"], "type": "地量", "value": round(vol_min, 1)})

    up_streak, down_streak = 0, 0
    for i in range(1, len(df)):
        cur_v, prev_v = df.loc[i, "total_amount_yi"], df.loc[i - 1, "total_amount_yi"]
        cur_ma5, prev_ma5 = df.loc[i, "ma5"], df.loc[i - 1, "ma5"]
        cur_ma20, prev_ma20 = df.loc[i, "ma20"], df.loc[i - 1, "ma20"]
        d = df.loc[i, "date"]

        # 均额上穿/下穿
        if pd.notna(prev_ma20) and pd.notna(cur_ma20):
            if prev_ma5 <= prev_ma20 and cur_ma5 > cur_ma20:
                events.append({"date": d, "type": "均额上穿"})
            elif prev_ma5 >= prev_ma20 and cur_ma5 < cur_ma20:
                events.append({"date": d, "type": "均额下穿"})

        # 连放 / 连缩统计
        if cur_v > prev_v:
            up_streak += 1
            if down_streak >= EVENT_THRESHOLDS["consecutive_days"]:
                events.append({"date": df.loc[i - 1, "date"], "type": f"{down_streak}连缩"})
            down_streak = 0
        else:
            down_streak += 1
            if up_streak >= EVENT_THRESHOLDS["consecutive_days"]:
                events.append({"date": df.loc[i - 1, "date"], "type": f"{up_streak}连放"})
            up_streak = 0

    return {
        "kpis": {
            "total_amount_wan_yi": round(latest["total_amount_yi"] / 1e4, 2),
            "dod_pct": round((latest["total_amount_yi"] / prev["total_amount_yi"] - 1) * 100, 1),
            "wow_pct": round((latest["total_amount_yi"] / week_ago["total_amount_yi"] - 1) * 100, 1),
            "total_mcap_wan_yi": breadth["total_mcap_wan_yi"],
            "turnover_pct": breadth["turnover_pct"],
            "ma5_wan_yi": round(latest["ma5"] / 1e4, 2) if pd.notna(latest["ma5"]) else 0,
            "ma20_wan_yi": round(latest["ma20"] / 1e4, 2) if pd.notna(latest["ma20"]) else 0,
            "amount_percentile": vol_p,
            "up_count": breadth["up_count"],
            "down_count": breadth["down_count"],
            "main_net_inflow_yi": round(latest["main_net_inflow_yi"], 1),
            "main_5d_yi": round(df["main_net_inflow_yi"].tail(5).sum(), 1),
            "main_20d_yi": round(df["main_net_inflow_yi"].tail(20).sum(), 1),
        },
        "bands": {"p20": round(p20, 1), "p50": round(p50, 1), "p80": round(p80, 1), "min": round(vol_min, 1), "max": round(vol_max, 1)},
        "events": events,
        "series": df[["date", "total_amount_yi", "ma5", "ma20"]].fillna(0).to_dict("records"),
    }


def build_margin_module(df_margin: pd.DataFrame, df_detail: pd.DataFrame, breadth: dict) -> dict:
    """
    模块 2：融资融券 KPI + 风险区 + ETF两融 + 杠杆异动事件
    """
    df = df_margin.tail(500).copy().reset_index(drop=True)
    latest = df.iloc[-1]
    rz_peak = df["rz_balance_yi"].max()
    rz_20d_ago = df.iloc[-21]["rz_balance_yi"] if len(df) > 20 else latest["rz_balance_yi"]

    # ETF 两融汇总
    etf_df = df_detail[df_detail["is_etf"]] if not df_detail.empty else pd.DataFrame()
    etf_margin_yi = (etf_df["rz_bal_yi"].sum() + etf_df["rq_bal_yi"].sum()) if not etf_df.empty else 0.0
    total_margin_yi = latest["rz_balance_yi"] + latest["rq_balance_yi"]

    # 风险区筛选（个股融资余额 / 流通市值 >= 8%）
    stock_cap_map = breadth.get("stock_cap_map", {})
    risk_count, risk_rz_yi = 0, 0.0
    if not df_detail.empty:
        for _, row in df_detail[~df_detail["is_etf"]].iterrows():
            cap_info = stock_cap_map.get(row["code"])
            if cap_info and cap_info["流通市值"] > 0:
                ratio = row["rz_bal_yi"] / cap_info["流通市值"] * 100.0
                if ratio >= RISK_ZONE_MARGIN_RATIO_PCT:
                    risk_count += 1
                    risk_rz_yi += row["rz_bal_yi"]

    # 杠杆异动事件（5日快速加/去杠杆、单日急跌）
    df["rz_5d_pct"] = df["rz_balance_yi"].pct_change(5) * 100.0
    df["rz_1d_pct"] = df["rz_balance_yi"].pct_change(1) * 100.0
    margin_events = []
    for _, r in df.iterrows():
        if pd.notna(r["rz_5d_pct"]):
            if r["rz_5d_pct"] >= EVENT_THRESHOLDS["fast_leverage_5d_pct"]:
                margin_events.append({"date": r["date"], "type": "快速加杠杆"})
            elif r["rz_5d_pct"] <= -EVENT_THRESHOLDS["fast_leverage_5d_pct"]:
                margin_events.append({"date": r["date"], "type": "快速去杠杆"})
        if pd.notna(r["rz_1d_pct"]) and r["rz_1d_pct"] <= EVENT_THRESHOLDS["single_day_drop_pct"]:
            margin_events.append({"date": r["date"], "type": "单日急跌"})

    return {
        "kpis": {
            "rz_balance_wan_yi": round(latest["rz_balance_yi"] / 1e4, 2),
            "rz_vs_peak_pct": round((latest["rz_balance_yi"] / rz_peak - 1) * 100, 1),
            "rz_20d_pct": round((latest["rz_balance_yi"] / rz_20d_ago - 1) * 100, 1),
            "rq_balance_yi": round(latest["rq_balance_yi"], 1),
            "rq_share_pct": round(latest["rq_balance_yi"] / total_margin_yi * 100, 2) if total_margin_yi > 0 else 0,
            "margin_to_float_pct": round(total_margin_yi / (breadth["float_mcap_wan_yi"] * 1e4) * 100, 2) if breadth["float_mcap_wan_yi"] > 0 else 0,
            "risk_zone_count": risk_count,
            "risk_zone_rz_yi": round(risk_rz_yi, 1),
            "risk_zone_share_pct": round(risk_rz_yi / latest["rz_balance_yi"] * 100, 1) if latest["rz_balance_yi"] > 0 else 0,
            "etf_margin_yi": round(etf_margin_yi, 2),
            "etf_margin_share_pct": round(etf_margin_yi / total_margin_yi * 100, 2) if total_margin_yi > 0 else 0,
        },
        "events": margin_events,
        "series": df[["date", "rz_balance_yi", "rq_balance_yi", "rz_net_buy_yi"]].to_dict("records"),
    }


def build_percentile_distribution(metrics_df: pd.DataFrame) -> List[dict]:
    """
    模块 3：市场水位分布（5 大指标统一 0~100 分位尺）
    metrics_df 需包含列: rz_balance, rq_balance, total_mcap, total_amount, turnover
    """
    mapping = [
        ("融资余额", "rz_balance"),
        ("融券余额", "rq_balance"),
        ("总市值", "total_mcap"),
        ("成交额", "total_amount"),
        ("换手率", "turnover"),
    ]
    rows = []
    df_1y = metrics_df.tail(250)
    for label, col in mapping:
        if col not in metrics_df.columns:
            continue
        s_win = metrics_df[col].dropna()
        s_1y = df_1y[col].dropna()
        if len(s_win) == 0:
            continue

        cur = float(s_win.iloc[-1])
        med = float(s_win.median())
        peak = float(s_win.max())
        trough = float(s_win.min())

        rows.append({
            "metric": label,
            "current": round(cur, 2),
            "window_p": calc_percentile(s_win, cur),
            "year_1_p": calc_percentile(s_1y, cur),
            "median": round(med, 2),
            "vs_median_pct": round((cur / med - 1) * 100, 1) if med > 0 else 0,
            "peak": round(peak, 2),
            "vs_peak_pct": round((cur / peak - 1) * 100, 1) if peak > 0 else 0,
            "trough": round(trough, 2),
            "vs_trough_pct": round((cur / trough - 1) * 100, 1) if trough > 0 else 0,
        })
    return rows


def build_leverage_structure(df_detail: pd.DataFrame, stock_cap_map: Dict[str, dict]) -> dict:
    """
    模块 4：杠杆结构（按总市值 6 分层统计只数、融资/融券余额与渗透率）
    """
    stocks = df_detail[~df_detail["is_etf"]].copy()
    bucket_stats = {
        name: {"bucket": name, "count": 0, "rz_bal_yi": 0.0, "rq_bal_yi": 0.0, "total_mcap_yi": 0.0}
        for name, _, _ in MARKET_CAP_BUCKETS
    }

    for _, row in stocks.iterrows():
        cap_info = stock_cap_map.get(row["code"])
        if not cap_info:
            continue
        mcap = cap_info["总市值"]
        for name, low, high in MARKET_CAP_BUCKETS:
            if low <= mcap < high:
                b = bucket_stats[name]
                b["count"] += 1
                b["rz_bal_yi"] += row["rz_bal_yi"]
                b["rq_bal_yi"] += row["rq_bal_yi"]
                b["total_mcap_yi"] += mcap
                break

    result = []
    total_rz = sum(b["rz_bal_yi"] for b in bucket_stats.values())
    for name, _, _ in MARKET_CAP_BUCKETS:
        b = bucket_stats[name]
        penetration = (b["rz_bal_yi"] / b["total_mcap_yi"] * 100.0) if b["total_mcap_yi"] > 0 else 0.0
        share = (b["rz_bal_yi"] / total_rz * 100.0) if total_rz > 0 else 0.0
        result.append({
            "bucket": name,
            "count": b["count"],
            "rz_bal_yi": round(b["rz_bal_yi"], 1),
            "rq_bal_yi": round(b["rq_bal_yi"], 1),
            "rz_share_pct": round(share, 1),
            "penetration_pct": round(penetration, 2),
        })

    max_layer = max(result, key=lambda x: x["rz_bal_yi"]) if result else {}
    max_pen = max(result, key=lambda x: x["penetration_pct"]) if result else {}

    return {
        "buckets": result,
        "summary": {
            "total_stocks": sum(x["count"] for x in result),
            "total_rz_wan_yi": round(total_rz / 1e4, 2),
            "largest_bucket": f"{max_layer.get('bucket', '')} · {max_layer.get('rz_share_pct', 0)}%",
            "highest_penetration": f"{max_pen.get('bucket', '')} · {max_pen.get('penetration_pct', 0)}%",
        },
    }
```

---

### 4. `server.py`（FastAPI 接口 + 定时调度）

```python
# server.py
from datetime import datetime, timedelta
from fastapi import FastAPI
from apscheduler.schedulers.background import BackgroundScheduler
from collector import (
    fetch_market_volume_and_fund_flow,
    fetch_market_breadth_and_caps,
    fetch_margin_market_summary,
    fetch_margin_detail_by_date,
)
from calculator import (
    build_volume_module,
    build_margin_module,
    build_leverage_structure,
)

app = FastAPI(title="A股市场量能与两融全景 API")

CACHE = {
    "volume": {},
    "margin": {},
    "leverage_structure": {},
    "updated_at": "",
}


def job_sync_all():
    """定时全量更新市场量能、两融汇总与分层杠杆结构"""
    df_vol = fetch_market_volume_and_fund_flow()
    breadth = fetch_market_breadth_and_caps()
    df_margin = fetch_margin_market_summary()

    # 两融明细为 T-1 滞后，取最新一个有数据的两融交易日
    latest_margin_date = df_margin["date"].iloc[-1].replace("-", "") if not df_margin.empty else (datetime.now() - timedelta(days=1)).strftime("%Y%m%d")
    df_detail = fetch_margin_detail_by_date(latest_margin_date)

    CACHE["volume"] = build_volume_module(df_vol, breadth)
    CACHE["margin"] = build_margin_module(df_margin, df_detail, breadth)
    CACHE["leverage_structure"] = build_leverage_structure(df_detail, breadth["stock_cap_map"])
    CACHE["updated_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")


@app.on_event("startup")
def init_scheduler():
    scheduler = BackgroundScheduler(timezone="Asia/Shanghai")
    # 每日 09:05 采集 T-1 两融明细与汇总
    scheduler.add_job(job_sync_all, "cron", day_of_week="mon-fri", hour=9, minute=5)
    # 每日 15:30 采集当日收盘量能、市值与主力资金
    scheduler.add_job(job_sync_all, "cron", day_of_week="mon-fri", hour=15, minute=30)
    scheduler.start()


@app.get("/api/market/overview")
def get_market_overview():
    return CACHE
```

---

## 四、 工程落地与避坑指南

1. **两融数据的 T-1 滞后对齐**：
   - 沪深京交易所的融资融券数据永远在**次一交易日早上 08:30~09:00** 才会完整披露。因此在前端展示与后端计算「两融 $\div$ 流通市值」和「杠杆结构」时，需明确标注 `行情截面 T 日 / 两融明细 T-1 日`（或统一按 T-1 日截面严格对齐）。
2. **北交所（BSE）数据补全**：
   - 上述 `fetch_market_volume_and_fund_flow` 示例中合并了上证与深证指数成交额；若需严格对齐截图中的「沪深京三市」，只需额外加上北证 50 / 北交所全市场每日成交额（如 `ak.stock_zh_index_daily_em(symbol="bj899050")` 或交易所概况汇总）。
3. **历史宽表持久化（强烈建议）**：
   - 「市场水位分布」需要近 2 年（500 期）的 `总市值`、`换手率`、`成交额`、`融资余额`、`融券余额` 序列。公开免费接口往往只提供当日全市场总市值快照，**务必在本地用 SQLite / DuckDB 建一张 `daily_market_metrics` 宽表**，每日 15:30 增量写入一行，避免每次启动重新拉取历史全量数据。
4. **前端图表渲染建议**：
   - **市场量能 & 融资融券主图**：使用 **ECharts 5** 的 `markArea`（渲染 P20-P80 灰带、快速加/去杠杆红绿背景带）与 `markPoint`（渲染天量/地量/均额上穿/N连放胶囊标签）。
   - **市场水位分布**：使用 ECharts `custom` 系列或散点+误差线，将 5 个指标统一映射到 `0~100` 的 X 轴上，实心点表示窗口分位，空心点表示近 250 期一年分位。