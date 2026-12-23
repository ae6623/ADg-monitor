/* 宽基 ETF · A队动向实时追踪 —— 前端逻辑 */
(function () {
  'use strict';

  const CAT_COLORS = {
    '中证A500': '#9b8cf5',
    '沪深300': '#ff9a62',
    '科创50': '#38c8e0',
    '创业板': '#41d6a8',
    '中证1000': '#4d9fff',
    '中证500': '#f5b955',
    '上证50': '#ea7fae',
    '深证100': '#63d2d8',
    '其他': '#7b8ba3',
  };

  const state = {
    data: null,
    selectedIndex: null,
    follow: true,
    charts: {
      donut: null,
      pie: null,
      pb: null,
      hist: null,
      kpi: null,
      panoVol: null,
      panoMcap: null,
      panoMarginMain: null,
      panoMarginFlow: null,
      panoMarginRatio: null,
      panoBreadth: null,
      panoLev: null,
    },
    timer: null,
    view: {
      mode: 'live', // live | history（顶部「穿梭机」日期回看）
      date: null, // 历史回看日期；live 时为 null
      latestDate: null,
      minDate: null,
      seq: 0,
      loading: false,
    },
    history: {
      items: [],
      range: '6m',
      loadedAt: 0,
      loading: false,
      retries: 0,
    },
    kpi: {
      data: null,
      active: 'baseline',
      range: '6m',
      zoom: null,
      loadedAt: 0,
      loading: false,
      retries: 0,
    },
    statsAt: 0,
    panorama: {
      data: null,
      loading: false,
      loadedAt: 0,
      seq: 0,
      retries: 0,
      refreshPolls: 0,
      tab: 'layer',
      breadthBucket: 'amount',
      vol: {
        period: 'day',
        range: 'all',
        compare: 'current',
        sub: 'mcap',
      },
    },
  };

  const $ = (id) => document.getElementById(id);

  function fmt(n, d = 2) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
    return Number(n).toFixed(d);
  }

  function fmtInt(n) {
    if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
    return Math.round(Number(n)).toLocaleString('en-US');
  }

  function signed(n, d = 2) {
    const v = Number(n) || 0;
    return `${v > 0 ? '+' : ''}${v.toFixed(d)}`;
  }

  function signClass(n) {
    const v = Number(n) || 0;
    if (v > 0) return 'pos';
    if (v < 0) return 'neg';
    return '';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function hexA(hex, a) {
    let h = String(hex || '#5aa9ff').replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h, 16);
    if (!Number.isFinite(n)) return `rgba(90,169,255,${a})`;
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function dateStr(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function monthsAgo(dateString, months) {
    const d = new Date(`${dateString}T00:00:00`);
    d.setMonth(d.getMonth() - months);
    return dateStr(d);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ==================== 骨架屏 ====================

  const SKEL_GROUPS = { dashboard: [], history: [], kpi: [] };

  function installSkeletons() {
    const line = (w, h = 12, mt = 0) =>
      `<span class="sk" style="width:${w};height:${h}px;${mt ? `margin-top:${mt}px;` : ''}"></span>`;
    const add = (group, selector, html) => {
      document.querySelectorAll(selector).forEach((host) => {
        if (host.querySelector(':scope > .skel-layer')) return;
        host.classList.add('skel-host', 'is-loading');
        const layer = document.createElement('div');
        layer.className = 'skel-layer';
        layer.setAttribute('aria-hidden', 'true');
        layer.innerHTML = html;
        host.appendChild(layer);
        SKEL_GROUPS[group].push(host);
      });
    };

    // 顶部三张 KPI 卡
    add(
      'dashboard',
      '.kpi-card',
      `<div class="sk-row"><span class="sk sk-circle" style="width:44px;height:44px;flex:0 0 44px"></span>` +
        `<div class="sk-col" style="flex:1">${line('64px', 11)}${line('118px', 26, 9)}</div></div>`
    );
    // 买卖方向结构图
    add(
      'dashboard',
      '.donut-panel',
      `${line('128px', 14)}<div class="sk-row" style="margin-top:18px;gap:16px;align-items:center">` +
        `<span class="sk sk-circle" style="width:150px;height:150px;flex:0 0 150px"></span>` +
        `<div class="sk-col" style="flex:1">${line('68%', 11)}${line('46%', 22, 10)}${line('88%', 10, 18)}${line('76%', 10, 9)}${line('82%', 10, 9)}</div></div>`
    );
    // 成交额份额图
    add(
      'dashboard',
      '.pie-panel',
      `${line('156px', 14)}<div class="sk-row" style="margin-top:18px;gap:16px;align-items:center">` +
        `<span class="sk sk-circle" style="width:168px;height:168px;flex:0 0 168px"></span>` +
        `<div class="sk-col" style="flex:1">${line('80%', 10)}${line('72%', 10, 13)}${line('76%', 10, 13)}${line('64%', 10, 13)}${line('70%', 10, 13)}</div></div>`
    );
    // 右侧今日判断
    add(
      'dashboard',
      '.verdict-panel',
      `${line('58%', 12)}${line('64%', 30, 24)}${line('94%', 12, 18)}${line('78%', 12, 9)}` +
        `${line('62%', 26, 20)}${line('100%', 7, 22)}${line('100%', 30, 26)}<div class="sk-row" style="margin-top:auto">${line('100%', 10)}</div>`
    );
    // 时点回放
    add(
      'dashboard',
      '.playback-panel',
      `${line('190px', 14)}<div class="sk-row" style="margin-top:16px;gap:18px;align-items:flex-start">` +
        `<div class="sk-col" style="flex:1">${line('100%', 150)}${line('100%', 4, 16)}</div>` +
        `<div class="sk-col" style="width:132px;flex:0 0 132px">${line('80px', 28)}${line('64px', 12, 16)}${line('92px', 10, 9)}</div></div>`
    );
    // 底部 5 张 KPI 卡
    const bSkel = `${line('56%', 12)}${line('66%', 28, 12)}${line('84%', 10, 12)}${line('100%', 5, 16)}`;
    add('dashboard', '.bcard', bSkel);
    // 底部 KPI 折线面板
    add(
      'kpi',
      '.kpi-chart-panel',
      `<div class="sk-row" style="justify-content:space-between">${line('190px', 14)}${line('150px', 28)}</div>${line('100%', 286, 16)}`
    );
    // 每日主动买卖与净买入
    add(
      'history',
      '.history-panel',
      `<div class="sk-row" style="justify-content:space-between">${line('250px', 14)}${line('150px', 28)}</div>` +
        `<div class="sk-row" style="margin-top:14px;gap:10px">${line('150px', 28)}${line('128px', 28)}${line('128px', 28)}${line('172px', 28)}</div>` +
        `${line('100%', 368, 14)}`
    );
  }

  function setGroupLoading(group, on) {
    for (const el of SKEL_GROUPS[group] || []) el.classList.toggle('is-loading', on);
  }

  // ==================== 页面动效 & 提示 ====================

  let enterTimer = null;
  function playEnter() {
    const app = $('app');
    if (!app) return;
    app.classList.remove('is-entering');
    void app.offsetWidth;
    app.classList.add('is-entering');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => app.classList.remove('is-entering'), 1100);
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('tmToast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    el.classList.remove('is-show');
    void el.offsetWidth;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('is-show');
      el.hidden = true;
    }, 3200);
  }

  // ==================== 时间穿梭机（日期回看） ====================

  function formatDateCn(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return '选择日期';
    const [y, m, d] = dateStr.split('-');
    return `${y}年${Number(m)}月${Number(d)}日`;
  }

  function syncPickerValue() {
    const picker = $('datePicker');
    if (!picker) return;
    const latest = state.view.latestDate || (state.data && state.data.quote_date) || '';
    if (state.view.minDate) picker.min = state.view.minDate;
    if (latest) picker.max = latest;
    if (document.activeElement !== picker) {
      picker.value = state.view.mode === 'history' && state.view.date ? state.view.date : latest;
    }
    const dateText = $('dateText');
    if (dateText) dateText.textContent = formatDateCn(picker.value);
  }

  function updateTimeMachineUI(payload) {
    if (payload.date_range) {
      state.view.minDate = payload.date_range.min || state.view.minDate;
      state.view.latestDate = payload.date_range.max || state.view.latestDate;
    }
    const isHist = state.view.mode === 'history';
    document.body.classList.toggle('is-history', isHist);
    const banner = $('tmBanner');
    const liveBtn = $('liveBtn');
    if (liveBtn) liveBtn.hidden = !isHist;
    const panoRefreshBtn = $('panoRefresh');
    if (panoRefreshBtn) panoRefreshBtn.hidden = isHist;
    if (banner) {
      banner.hidden = !isHist;
      if (isHist) {
        const eff = payload.effective_date || payload.quote_date || state.view.date;
        $('tmBannerText').textContent = `穿梭机 · 正在回看 ${eff} 收盘`;
        const sub = $('tmBannerSub');
        if (sub) {
          sub.textContent =
            payload.date_adjusted && payload.requested_date && payload.requested_date !== eff
              ? `所选 ${payload.requested_date} 非交易日，已对齐至上一交易日 · 页面展示该日及之前数据`
              : '页面展示该日及之前的数据 · 仅作历史复盘';
        }
      }
    }
    syncPickerValue();
  }

  function applyDateToUrl(date) {
    try {
      const u = new URL(window.location.href);
      if (date) u.searchParams.set('date', date);
      else u.searchParams.delete('date');
      window.history.replaceState(null, '', u.toString());
    } catch {
      /* ignore */
    }
  }

  function initialDateFromUrl() {
    try {
      const d = new URL(window.location.href).searchParams.get('date');
      return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
    } catch {
      return null;
    }
  }

  /** 切换视图：date 为空 = 实时；否则历史回看该日及之前 */
  async function loadView(date, { initial = false } = {}) {
    const seq = ++state.view.seq;
    state.view.loading = true;
    state.view.date = date || null;
    state.selectedIndex = null;
    state.follow = true;
    applyDateToUrl(state.view.date);

    setGroupLoading('dashboard', true);
    setGroupLoading('history', true);
    setGroupLoading('kpi', true);

    const gate = sleep(initial ? 560 : 460);
    const dashUrl = date ? `/api/dashboard?date=${encodeURIComponent(date)}` : '/api/dashboard';
    const dashPromise = (async () => {
      const res = await fetch(dashUrl, { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload || payload.ok === false) {
        throw new Error((payload && payload.error) || `HTTP ${res.status}`);
      }
      return payload;
    })();

    const histPromise = loadHistoryFor(state.view.date, seq, { preserve: false, gate });
    const kpiPromise = loadKpiHistoryFor(state.view.date, seq, { preserveZoom: false, gate });

    try {
      const [payload] = await Promise.all([dashPromise, gate]);
      if (seq !== state.view.seq) return;
      state.data = payload;
      state.view.mode = payload.mode === 'history' ? 'history' : 'live';
      if (state.view.mode === 'history') {
        state.view.date = payload.effective_date || payload.quote_date || state.view.date;
        applyDateToUrl(state.view.date);
      } else {
        state.view.date = null;
      }
      updateTimeMachineUI(payload);
      render();
      setGroupLoading('dashboard', false);
      playEnter();
      $('liveDot') && $('liveDot').classList.remove('is-err');
      if (state.view.mode === 'live') {
        if (state.panorama.data && state.panorama.data.mode !== 'history') renderPanorama();
        maybeLoadPanorama(false);
      } else {
        if (state.panorama.data && state.panorama.data.mode === 'history') renderPanorama();
        else renderPanoramaLoading(`正在加载 ${state.view.date} 历史全景数据…`);
        loadPanorama(false);
      }
    } catch (e) {
      console.warn('[view] 切换失败:', e.message);
      if (seq !== state.view.seq) return;
      state.view.seq++; // 使并行的历史/KPI 请求失效
      state.view.loading = false;
      setGroupLoading('dashboard', false);
      setGroupLoading('history', false);
      setGroupLoading('kpi', false);
      showToast(`切换失败：${e.message}`);
      if (state.data) {
        state.view.mode = state.data.mode === 'history' ? 'history' : 'live';
        state.view.date = state.data.mode === 'history' ? state.data.effective_date || null : null;
        state.view.latestDate = state.view.latestDate || state.data.quote_date || null;
        document.body.classList.toggle('is-history', state.view.mode === 'history');
        applyDateToUrl(state.view.date);
        updateTimeMachineUI(state.data);
        syncPickerValue();
      } else {
        setTimeout(() => loadView(date, { initial: true }), 4000);
      }
      return;
    } finally {
      if (seq === state.view.seq) state.view.loading = false;
    }
    Promise.allSettled([histPromise, kpiPromise]).then(() => {});
  }

  async function applyView(date) {
    const latest = state.view.latestDate;
    let target = date || null;
    if (target && latest && target >= latest) target = null;
    if (target === state.view.date && state.data) {
      syncPickerValue();
      return;
    }
    await loadView(target);
  }

  // ==================== 数据拉取 ====================

  /** 实时模式轮询刷新（历史回看时不刷新主面板） */
  async function loadData() {
    if (state.view.mode !== 'live' || state.view.loading) return;
    const seq = state.view.seq;
    try {
      const res = await fetch('/api/dashboard', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.summary) {
        // 服务刚启动、首次行情尚未就绪：2.5 秒后快速重试
        setTimeout(loadData, 2500);
        return;
      }
      if (seq !== state.view.seq || state.view.mode !== 'live') return;
      state.data = data;
      $('liveDot') && $('liveDot').classList.remove('is-err');
      if (data.date_range) {
        state.view.minDate = data.date_range.min || state.view.minDate;
        state.view.latestDate = data.date_range.max || state.view.latestDate;
        syncPickerValue();
      }
      render();
      // 历史日度数据每 5 分钟刷新一次（跨日/收盘后会补齐当日）
      if (Date.now() - state.history.loadedAt > 5 * 60 * 1000 && !state.history.loading) {
        loadHistoryFor(null, state.view.seq, { preserve: true });
      }
      if (Date.now() - state.kpi.loadedAt > 5 * 60 * 1000 && !state.kpi.loading) {
        loadKpiHistoryFor(null, state.view.seq, { preserveZoom: true });
      }
      maybeLoadPanorama(false);
    } catch (e) {
      $('liveDot') && $('liveDot').classList.add('is-err');
      console.warn('[dashboard] 拉取失败:', e.message);
    }
  }

  // ==================== 主渲染 ====================

  function render() {
    const d = state.data;
    if (!d) return;
    const s = d.summary;
    const k = d.bottom_kpis;
    const isHist = d.mode === 'history';
    document.body.classList.toggle('is-history', isHist);
    const pbDesc = $('pbDesc');
    if (pbDesc) {
      pbDesc.textContent = isHist
        ? '历史分时回放 · 拖动查看该日盘中变化 · 分钟买卖按涨跌推算，仅保留近 5 个交易日'
        : '曲线为分钟成交额 · 拖动回放 09:30 起的盘中变化 · 分钟买卖按涨跌推算，最新时点对齐实时内外盘估算';
    }

    // 顶部信息
    const collectLabel = $('collectLabel');
    if (collectLabel) collectLabel.textContent = isHist ? '历史快照' : '最近采集';
    $('collectedAt').textContent = isHist ? `${d.quote_date} 15:00` : d.generated_at || '--';
    $('dataDate').textContent = d.quote_date || '--';
    $('quoteTime').textContent = d.quote_date ? `${d.quote_date} ${d.quote_time || ''}` : '--';
    $('sharesDate').textContent = d.shares_date || '--';
    $('footTime').textContent = d.quote_time || '--';
    $('poolSize') && ($('poolSize').textContent = d.pool_size);
    const focusBtn = $('openPoolBtn');
    if (focusBtn) focusBtn.innerHTML = `重点池 <b>${d.pool_size}</b> 只`;

    // 三大 KPI
    $('estBuyBig').textContent = fmt(s.est_buy_yi, 2);
    $('estSellBig').textContent = fmt(s.est_sell_yi, 2);
    $('estNetBig').textContent = signed(s.est_net_yi, 2);
    $('estNetBig').style.color = s.est_net_yi >= 0 ? '#ff9d86' : '#4fe0b8';

    // 结构图数据
    $('donutTotal').textContent = `${fmt(s.total_amount_yi, 2)} 亿`;
    $('donutTotalBig').textContent = `${fmt(s.total_amount_yi, 2)} 亿`;
    $('donutBuyPct').textContent = `${fmt(s.buy_pct, 2)}%`;
    $('donutSellPct').textContent = `${fmt(s.sell_pct, 2)}%`;
    $('donutBuyAmt').textContent = `${fmt(s.est_buy_yi, 2)} 亿`;
    $('donutSellAmt').textContent = `${fmt(s.est_sell_yi, 2)} 亿`;
    $('pieTotal').textContent = fmt(s.total_amount_yi, 2);

    renderVerdict(d);
    renderBottomKpis(d);
    renderPieLegend(d.pie_breakdown || []);
    renderCharts(d);
    renderPlayback(d);
    if (!$('poolModal').hidden) renderPoolTable(d.details || []);
  }

  function renderVerdict(d) {
    const s = d.summary;
    const panel = document.querySelector('.verdict-panel');
    panel.classList.remove('tone-bull', 'tone-bear', 'tone-flat');
    if (s.net_ratio_pct > 3) panel.classList.add('tone-bull');
    else if (s.net_ratio_pct < -3) panel.classList.add('tone-bear');
    else panel.classList.add('tone-flat');

    $('verdictTitle').textContent = s.judgment.headline;
    const netWord = s.est_net_yi >= 0 ? '净买入' : '净卖出';
    $('verdictDesc').innerHTML =
      `当日核心宽基 ETF 成交 <b>${fmt(s.total_amount_yi, 2)} 亿</b>，${netWord} <b>${fmt(Math.abs(s.est_net_yi), 2)} 亿</b>；` +
      `上证指数 <b style="color:${d.sh_index.pct_chg >= 0 ? '#ff8577' : '#4fe0b8'}">${signed(d.sh_index.pct_chg, 2)}%</b>。`;

    $('netBig').textContent = `${signed(s.est_net_yi, 2)} 亿`;
    $('netBig').classList.toggle('is-neg', s.est_net_yi < 0);
    $('netRatioTag').textContent = `占成交额 ${signed(s.net_ratio_pct, 2)}%`;

    // 5 档位置：按分档阈值分段线性映射到 0 ~ 100（每档占 20%）
    let pos;
    const r = s.net_ratio_pct;
    if (r <= -24) pos = 0;
    else if (r <= -12) pos = 20 * ((r + 24) / 12);
    else if (r <= -3) pos = 20 + 20 * ((r + 12) / 9);
    else if (r <= 3) pos = 40 + 20 * ((r + 3) / 6);
    else if (r <= 12) pos = 60 + 20 * ((r - 3) / 9);
    else if (r <= 24) pos = 80 + 20 * ((r - 12) / 12);
    else pos = 100;
    $('gaugePin').style.left = `${Math.max(0, Math.min(100, pos))}%`;

    $('vBuy').textContent = `${fmt(s.est_buy_yi, 2)} 亿`;
    $('vSell').textContent = `${fmt(s.est_sell_yi, 2)} 亿`;
    $('splitBuy').style.width = `${s.buy_pct}%`;
    $('splitSell').style.width = `${s.sell_pct}%`;
    $('splitBuy').textContent = `${fmt(s.buy_pct, 2)}%`;
    $('splitSell').textContent = `${fmt(s.sell_pct, 2)}%`;
  }

  function renderBottomKpis(d) {
    const k = d.bottom_kpis;
    const s = d.summary;

    $('kBaseline').textContent = fmt(k.baseline_multiple, 2);
    $('kProgress').textContent = `${Math.round(k.history_progress_pct)}%`;
    $('kProgressBar').style.width = `${Math.min(100, k.history_progress_pct)}%`;

    $('kPoolAmt').textContent = fmt(s.total_amount_yi, 1);
    $('kPoolAvg').textContent = `${fmt(k.pool_20d_avg_yi, 1)} 亿`;
    const poolDelta = $('kPoolDelta');
    poolDelta.textContent = `较全天均额 ${signed(k.vs_20d_full_pct, 1)}%`;
    poolDelta.className = `bcard-delta ${signClass(k.vs_20d_full_pct)}`;

    const weighted = $('kWeighted');
    weighted.textContent = signed(k.scale_weighted_chg_pct, 2);
    weighted.className = signClass(k.scale_weighted_chg_pct);

    const netEl = $('kNet');
    netEl.textContent = signed(s.est_net_yi, 1);
    netEl.className = signClass(s.est_net_yi);
    $('kBuy').textContent = `${fmt(s.est_buy_yi, 1)} 亿`;
    $('kSell').textContent = `${fmt(s.est_sell_yi, 1)} 亿`;

    $('kMarket').textContent = fmtInt(k.market_predicted_yi);
    const marketDelta = $('kMarketDelta');
    const word = k.market_diff_yi >= 0 ? '放量' : '缩量';
    marketDelta.textContent = `${signed(k.market_diff_pct, 1)}%，${word} ${fmtInt(Math.abs(k.market_diff_yi))} 亿`;
    marketDelta.className = `bcard-delta ${signClass(k.market_diff_pct)}`;
    const ratio = k.prev_market_yi > 0 ? k.market_predicted_yi / k.prev_market_yi : 1;
    $('kMarketBar').style.width = `${Math.min(100, Math.max(4, ratio * 78))}%`;
  }

  // ==================== 图表 ====================

  function initCharts() {
    if (typeof echarts === 'undefined') return;
    state.charts.donut = echarts.init($('donutChart'));
    state.charts.pie = echarts.init($('pieChart'));
    state.charts.pb = echarts.init($('pbChart'));
    if ($('histChart')) state.charts.hist = echarts.init($('histChart'));
    if ($('kpiChart')) state.charts.kpi = echarts.init($('kpiChart'));
    if ($('panoVolChart')) state.charts.panoVol = echarts.init($('panoVolChart'));
    if ($('panoMcapChart')) state.charts.panoMcap = echarts.init($('panoMcapChart'));
    if ($('panoMarginMainChart')) state.charts.panoMarginMain = echarts.init($('panoMarginMainChart'));
    if ($('panoMarginFlowChart')) state.charts.panoMarginFlow = echarts.init($('panoMarginFlowChart'));
    if ($('panoMarginRatioChart')) state.charts.panoMarginRatio = echarts.init($('panoMarginRatioChart'));
    if ($('panoBreadthChart')) state.charts.panoBreadth = echarts.init($('panoBreadthChart'));
    if ($('panoLevChart')) state.charts.panoLev = echarts.init($('panoLevChart'));
    // 两融三张子图共享时间带缩放/联动
    if (state.charts.panoMarginMain && state.charts.panoMarginFlow && state.charts.panoMarginRatio) {
      echarts.connect([state.charts.panoMarginMain, state.charts.panoMarginFlow, state.charts.panoMarginRatio]);
    }
    // 记住底部 KPI 图的时间带缩放，刷新/切换指标后保持当前窗口
    if (state.charts.kpi) {
      state.charts.kpi.on('datazoom', () => {
        const opt = state.charts.kpi.getOption();
        const dz = opt && opt.dataZoom && opt.dataZoom[0];
        if (dz && typeof dz.start === 'number' && typeof dz.end === 'number') {
          state.kpi.zoom = { start: dz.start, end: dz.end };
        }
      });
    }
    window.addEventListener('resize', () => {
      Object.values(state.charts).forEach((c) => c && c.resize());
    });
  }

  function renderCharts(d) {
    if (typeof echarts === 'undefined') return;
    const s = d.summary;

    // 环形图：买卖方向估算结构
    if (state.charts.donut) {
      state.charts.donut.setOption({
        tooltip: {
          trigger: 'item',
          backgroundColor: 'rgba(8,20,38,0.94)',
          borderColor: 'rgba(100,160,255,0.35)',
          textStyle: { color: '#dcecff', fontSize: 12 },
          formatter: (p) => `${p.name}<br/>${p.value.toFixed(2)} 亿（${p.percent.toFixed(2)}%）`,
        },
        series: [
          {
            type: 'pie',
            radius: ['66%', '88%'],
            center: ['50%', '50%'],
            startAngle: 90,
            avoidLabelOverlap: false,
            label: { show: false },
            labelLine: { show: false },
            emphasis: { scale: false },
            data: [
              { value: s.est_buy_yi, name: '估算买入', itemStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: '#ffa06f' }, { offset: 1, color: '#ff5a61' }]) } },
              { value: s.est_sell_yi, name: '估算卖出', itemStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: '#63e7c0' }, { offset: 1, color: '#1db58d' }]) } },
            ],
          },
        ],
      });
    }

    // 饼图：成交额份额
    if (state.charts.pie) {
      const pieData = (d.pie_breakdown || []).map((it) => ({
        name: it.category,
        value: it.amount_yi,
        pct: it.pct,
        itemStyle: { color: CAT_COLORS[it.category] || '#7b8ba3' },
      }));
      state.charts.pie.setOption({
        tooltip: {
          trigger: 'item',
          backgroundColor: 'rgba(8,20,38,0.94)',
          borderColor: 'rgba(100,160,255,0.35)',
          textStyle: { color: '#dcecff', fontSize: 12 },
          formatter: (p) => `${p.name}<br/>${Number(p.value).toFixed(2)} 亿（${p.percent.toFixed(1)}%）`,
        },
        series: [
          {
            type: 'pie',
            radius: ['0%', '86%'],
            center: ['50%', '50%'],
            startAngle: 90,
            minAngle: 2,
            itemStyle: { borderColor: '#0c1f3a', borderWidth: 1.5 },
            label: {
              show: true,
              position: 'inside',
              formatter: (p) => (p.percent >= 7 ? `${p.name}\n${p.percent.toFixed(1)}%` : ''),
              color: '#ffffff',
              fontSize: 10,
              lineHeight: 14,
              fontWeight: 600,
              textShadowColor: 'rgba(0,0,0,0.45)',
              textShadowBlur: 3,
            },
            labelLine: { show: false },
            emphasis: { scale: false },
            data: pieData,
          },
        ],
      });
    }
  }

  function renderPieLegend(items) {
    const box = $('pieLegend');
    box.innerHTML = items
      .map((it) => {
        const color = CAT_COLORS[it.category] || '#7b8ba3';
        return (
          `<div class="pl-row">` +
          `<span class="pl-dot" style="background:${color}"></span>` +
          `<span class="pl-name">${escapeHtml(it.category)}</span>` +
          `<span class="pl-amt">${fmt(it.amount_yi, 1)} 亿</span>` +
          `<span class="pl-pct">${fmt(it.pct, 1)}%</span>` +
          `</div>`
        );
      })
      .join('');
  }

  // ==================== 时点回放 ====================

  function renderPlayback(d) {
    const list = d.playback || [];
    const slider = $('pbSlider');
    const sideTime = $('pbIndexPts');
    const empty = $('pbEmpty');

    if (!list.length) {
      $('pbBigTime').textContent = '--';
      $('pbIndexPct').textContent = '--';
      if (sideTime) sideTime.textContent = '--';
      $('pbHeadTime').textContent = '--';
      $('pbMinuteAmt').textContent = '--';
      $('pbNet').textContent = '--';
      const pbPct = $('pbPct');
      if (pbPct) pbPct.textContent = '--';
      if (slider) {
        slider.disabled = true;
        slider.max = '0';
        slider.value = '0';
      }
      if (empty) {
        empty.hidden = false;
        const txt = $('pbEmptyText');
        if (txt) {
          txt.textContent =
            d.playback_note ||
            (d.mode === 'history' ? '该日期暂无分时回放（仅保留近 5 个交易日）' : '正在等待分时数据…');
        }
      }
      const sliderRow = document.querySelector('.pb-slider-row');
      if (sliderRow) sliderRow.style.visibility = 'hidden';
      const followBtn = $('followBtn');
      if (followBtn) followBtn.style.visibility = 'hidden';
      if (state.charts.pb) state.charts.pb.clear();
      return;
    }
    if (empty) empty.hidden = true;
    if (slider) slider.disabled = false;
    const sliderRow = document.querySelector('.pb-slider-row');
    if (sliderRow) sliderRow.style.visibility = '';
    const followBtnVisible = $('followBtn');
    if (followBtnVisible) followBtnVisible.style.visibility = '';

    if (state.follow || state.selectedIndex === null || state.selectedIndex > list.length - 1) {
      state.selectedIndex = list.length - 1;
      state.follow = true;
    }
    slider.max = String(list.length - 1);
    slider.value = String(state.selectedIndex);

    // 指数信息（始终展示最新）
    const idx = d.sh_index || {};
    const hasIdx = Number(idx.price) > 0;
    const pctEl = $('pbIndexPct');
    pctEl.textContent = hasIdx ? `${signed(idx.pct_chg, 2)}%` : '--';
    pctEl.className = hasIdx ? (idx.pct_chg >= 0 ? 'pos' : 'neg') : '';
    sideTime.textContent = hasIdx
      ? `${Number(idx.price || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · ${d.quote_time || '--'}`
      : '--';

    updatePlaybackSelection();
    renderPlaybackChart(d);
  }

  function updatePlaybackSelection() {
    const d = state.data;
    const list = (d && d.playback) || [];
    if (!list.length) return;
    const i = Math.max(0, Math.min(list.length - 1, state.selectedIndex ?? list.length - 1));
    const p = list[i];

    $('pbHeadTime').textContent = p.time;
    $('pbMinuteAmt').textContent = `${fmt(p.minute_amount_yi, 2)} 亿`;
    const netEl = $('pbNet');
    netEl.textContent = `${signed(p.cum_net_yi, 2)} 亿`;
    netEl.className = p.cum_net_yi >= 0 ? 'pos' : 'neg';
    const pctEl = $('pbPct');
    pctEl.textContent = `${signed(p.cum_net_pct, 2)}%`;
    $('pbBigTime').textContent = p.time;

    const btn = $('followBtn');
    if (state.follow) {
      btn.textContent = '已跟随最新';
      btn.classList.add('is-live');
    } else {
      btn.textContent = '回到最新';
      btn.classList.remove('is-live');
    }

    if (state.charts.pb) {
      state.charts.pb.setOption({
        series: [
          {
            markLine: {
              silent: true,
              symbol: 'none',
              animation: false,
              lineStyle: { color: 'rgba(255,255,255,0.55)', width: 1, type: 'solid' },
              label: { show: false },
              data: [{ xAxis: p.time }],
            },
          },
        ],
      });
    }
  }

  function renderPlaybackChart(d) {
    if (!state.charts.pb) return;
    const list = d.playback || [];
    if (!list.length) {
      state.charts.pb.clear();
      return;
    }
    const times = list.map((x) => x.time);
    const values = list.map((x) => x.minute_amount_yi);
    const highlight = new Set(['09:30', '10:00', '11:00', '13:00', '14:00', '14:45']);

    const pbSeries = [
      {
        name: '分钟成交额',
        type: 'line',
        data: values,
        showSymbol: false,
        smooth: false,
        lineStyle: { color: '#7cc4ff', width: 1.5, shadowColor: 'rgba(90,169,255,0.6)', shadowBlur: 8 },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(90,169,255,0.36)' },
            { offset: 0.7, color: 'rgba(90,169,255,0.08)' },
            { offset: 1, color: 'rgba(90,169,255,0.0)' },
          ]),
        },
        markLine: {
          silent: true,
          symbol: 'none',
          animation: false,
          lineStyle: { color: 'rgba(255,255,255,0.5)', width: 1, type: 'solid' },
          label: { show: false },
          data: [{ xAxis: times[Math.max(0, Math.min(times.length - 1, state.selectedIndex ?? times.length - 1))] }],
        },
      },
    ];
    ChartKit.attachExtremes(state.charts.pb, pbSeries, {
      dates: times,
      format: (v) => `${fmt(v, 2)} 亿`,
      skipZero: true,
    });

    state.charts.pb.setOption(
      {
        animationDuration: 500,
        grid: { left: 22, right: 10, top: 32, bottom: 22 },
        tooltip: {
          trigger: 'axis',
          backgroundColor: 'rgba(8,20,38,0.94)',
          borderColor: 'rgba(100,160,255,0.35)',
          textStyle: { color: '#dcecff', fontSize: 12 },
          axisPointer: { type: 'line', lineStyle: { color: 'rgba(140,190,255,0.45)' } },
          formatter: (params) => {
            const idx = params[0].dataIndex;
            const p = list[idx];
            return (
              `${p.time}<br/>分钟成交额：${fmt(p.minute_amount_yi, 2)} 亿<br/>` +
              `累计净额：${signed(p.cum_net_yi, 2)} 亿（${signed(p.cum_net_pct, 2)}%）<br/>` +
              `累计成交：${fmt(p.cum_amount_yi, 2)} 亿`
            );
          },
        },
        xAxis: {
          type: 'category',
          data: times,
          boundaryGap: false,
          axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
          axisTick: { show: false },
          axisLabel: {
            color: '#7c95b6',
            fontSize: 10.5,
            interval: (index, value) => highlight.has(value),
            formatter: (value) => value,
            margin: 9,
          },
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: 'rgba(110,150,210,0.09)' } },
          axisLabel: { show: false },
        },
        series: pbSeries,
      },
      true
    );
  }

  // ==================== 重点池明细弹窗 ====================

  function renderPoolTable(details) {
    const tbody = $('poolTbody');
    const sorted = details.slice().sort((a, b) => b.amount_yi - a.amount_yi);
    tbody.innerHTML = sorted
      .map((r) => {
        const chgCls = r.pct_chg >= 0 ? 'pos' : 'neg';
        const chgColor = r.pct_chg >= 0 ? '#ff8c7c' : '#45d8ae';
        const netColor = r.est_net_yi >= 0 ? '#ff8c7c' : '#45d8ae';
        return (
          `<tr>` +
          `<td class="name-cell">${escapeHtml(r.name)}<span class="code-cell">${escapeHtml(r.code)}</span></td>` +
          `<td><span class="cat-tag">${escapeHtml(r.category)}</span></td>` +
          `<td class="num">${fmt(r.price, 3)}</td>` +
          `<td class="num" style="color:${chgColor}">${signed(r.pct_chg, 2)}%</td>` +
          `<td class="num">${fmt(r.amount_yi, 2)}</td>` +
          `<td class="num">${fmt(r.buy_ratio_pct, 1)}%</td>` +
          `<td class="num" style="color:${netColor}">${signed(r.est_net_yi, 2)}</td>` +
          `<td class="num">${fmt(r.scale_yi, 1)}</td>` +
          `</tr>`
        );
      })
      .join('');
  }

  function openPoolModal() {
    if (!state.data) return;
    renderPoolTable(state.data.details || []);
    $('poolModal').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closePoolModal() {
    $('poolModal').hidden = true;
    document.body.style.overflow = '';
  }

  // ==================== 每日主动买卖与净买入（日度） ====================

  async function loadHistoryFor(date, seq, { preserve = false, gate = null } = {}) {
    if (!preserve) setGroupLoading('history', true);
    try {
      const url = date ? `/api/history?to=${encodeURIComponent(date)}` : '/api/history';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !Array.isArray(data.items) || !data.items.length) throw new Error('empty');
      if (gate) await gate;
      if (seq !== state.view.seq) return;
      state.history.items = data.items;
      state.history.loadedAt = Date.now();
      state.history.retries = 0;
      $('historyPanel').hidden = false;
      if (state.charts.hist) state.charts.hist.resize();
      renderHistory(preserve);
    } catch (e) {
      console.warn('[history] 拉取失败:', e.message);
      if (seq === state.view.seq && !state.history.items.length) {
        $('historyPanel').hidden = true;
        state.history.retries += 1;
        if (state.history.retries <= 5) {
          setTimeout(
            () => loadHistoryFor(state.view.date, state.view.seq, { preserve }),
            state.history.retries * 4000
          );
        }
      }
    } finally {
      if (seq === state.view.seq) setGroupLoading('history', false);
    }
  }

  function filterHistoryByRange(items, range) {
    if (range === 'all' || !items.length) return items.slice();
    const months = { '3m': 3, '6m': 6, '1y': 12 }[range];
    if (!months) return items.slice();
    const lastDate = items[items.length - 1].date;
    const cutoff = monthsAgo(lastDate, months);
    const subset = items.filter((it) => it.date >= cutoff);
    return subset.length >= 10 ? subset : items.slice();
  }

  function renderHistory(preserveZoom) {
    const items = state.history.items;
    if (!items.length) return;
    const subset = filterHistoryByRange(items, state.history.range);

    // 范围按钮状态
    document.querySelectorAll('#histRanges button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.range === state.history.range);
    });

    // 区间汇总芯片
    let totalBuy = 0;
    let totalSell = 0;
    let totalNet = 0;
    let upDays = 0;
    let downDays = 0;
    for (const it of subset) {
      totalBuy += it.buy_yi;
      totalSell += it.sell_yi;
      totalNet += it.net_yi;
      if (it.net_yi > 0) upDays++;
      else if (it.net_yi < 0) downDays++;
    }
    const summaryEl = $('histSummary');
    if (summaryEl) {
      summaryEl.innerHTML =
        `<span class="hist-chip">区间净买入 <b class="${signClass(totalNet)}">${signed(totalNet, 1)} 亿</b></span>` +
        `<span class="hist-chip">买入合计 <b>${fmt(totalBuy, 1)} 亿</b></span>` +
        `<span class="hist-chip">卖出合计 <b>${fmt(totalSell, 1)} 亿</b></span>` +
        `<span class="hist-chip">净买入 / 净卖出日 <b>${upDays}</b><span class="sub">/</span><b>${downDays}</b><span class="sub">天</span></span>` +
        `<span class="hist-chip">区间交易日 <b>${subset.length}</b><span class="sub">天</span></span>`;
    }

    const chart = state.charts.hist;
    if (!chart || typeof echarts === 'undefined') return;

    let prevStart = 0;
    let prevEnd = 100;
    if (preserveZoom) {
      const opt = chart.getOption();
      const dz = opt && opt.dataZoom && opt.dataZoom[0];
      if (dz && typeof dz.start === 'number' && typeof dz.end === 'number') {
        prevStart = dz.start;
        prevEnd = dz.end;
      }
    }

    const dates = subset.map((it) => it.date);
    const buyData = subset.map((it) => it.buy_yi);
    const sellData = subset.map((it) => it.sell_yi);
    const netData = subset.map((it) => it.net_yi);

    const netBound = Math.max(
      100,
      Math.ceil((Math.max(...netData.map((v) => Math.abs(v)), 0) * 1.25) / 100) * 100
    );
    const flowMin = Math.max(0, Math.floor((Math.min(...buyData, ...sellData) * 0.88) / 100) * 100);
    const flowInterval = Math.max(
      50,
      Math.ceil(((Math.max(...buyData, ...sellData) * 1.05 - flowMin) / 4) / 50) * 50
    );
    const flowMax = flowMin + flowInterval * 4;

    const gradPos = new echarts.graphic.LinearGradient(0, 0, 0, 1, [
      { offset: 0, color: '#ff8b62' },
      { offset: 1, color: '#ff5a61' },
    ]);
    const gradNeg = new echarts.graphic.LinearGradient(0, 1, 0, 0, [
      { offset: 0, color: '#1fbf93' },
      { offset: 1, color: '#56e4b9' },
    ]);

    const series = [
      {
        name: '估算买入',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: buyData,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#ff9a62', width: 1.8, shadowColor: 'rgba(255,154,98,0.35)', shadowBlur: 6 },
        itemStyle: { color: '#ff9a62' },
        emphasis: { disabled: true },
        z: 4,
      },
      {
        name: '估算卖出',
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: sellData,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#45d8ae', width: 1.8, shadowColor: 'rgba(69,216,174,0.35)', shadowBlur: 6 },
        itemStyle: { color: '#45d8ae' },
        emphasis: { disabled: true },
        z: 3,
      },
      {
        name: '净买入',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: netData,
        barMaxWidth: 9,
        itemStyle: {
          borderRadius: 1.5,
          color: (params) => (params.value >= 0 ? gradPos : gradNeg),
        },
        emphasis: { itemStyle: { opacity: 0.85 } },
        z: 2,
      },
    ];
    // 折线图顶底数值（买入/卖出两条线取可见区间全局最高/最低）
    ChartKit.attachExtremes(chart, series, {
      dates,
      start: prevStart,
      end: prevEnd,
      format: (v) => `${fmt(v, 1)} 亿`,
    });

    chart.setOption(
      {
        animationDuration: 500,
        textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
        axisPointer: {
          link: [{ xAxisIndex: 'all' }],
          lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 },
          label: { show: false },
        },
        legend: {
          top: 5,
          left: 4,
          itemWidth: 16,
          itemHeight: 8,
          itemGap: 20,
          icon: 'roundRect',
          textStyle: { color: '#a6bddc', fontSize: 12 },
          data: [
            { name: '估算买入', icon: 'roundRect', itemStyle: { color: '#ff9a62' } },
            { name: '估算卖出', icon: 'roundRect', itemStyle: { color: '#45d8ae' } },
            { name: '净买入', icon: 'roundRect', itemStyle: { color: '#ff6b61' } },
          ],
        },
        tooltip: {
          trigger: 'axis',
          backgroundColor: 'rgba(7,19,38,0.96)',
          borderColor: 'rgba(100,160,255,0.35)',
          padding: [10, 14],
          textStyle: { color: '#dcecff', fontSize: 12 },
          axisPointer: {
            type: 'line',
            lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 },
            label: { show: false },
          },
          formatter: (params) => {
            if (!params || !params.length) return '';
            const it = subset[params[0].dataIndex];
            if (!it) return '';
            const ratio = it.amount_yi > 0 ? (it.net_yi / it.amount_yi) * 100 : 0;
            const netColor = it.net_yi >= 0 ? '#ff8d7c' : '#4fe0b8';
            const dot = (c) =>
              `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${c};margin-right:6px"></span>`;
            return (
              `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${it.date}</div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px">` +
              `<span style="color:#9db6d6">${dot('#ff9a62')}估算买入</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(it.buy_yi, 2)} 亿</b></div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px">` +
              `<span style="color:#9db6d6">${dot('#45d8ae')}估算卖出</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(it.sell_yi, 2)} 亿</b></div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px">` +
              `<span style="color:#9db6d6">${dot(netColor)}净买入</span><b style="color:${netColor};font-family:DIN Alternate,Bahnschrift,sans-serif">${signed(it.net_yi, 2)} 亿（${signed(ratio, 1)}%）</b></div>` +
              `<div style="margin-top:5px;padding-top:5px;border-top:1px solid rgba(100,150,220,0.18);color:#8ea7c7;font-size:11.5px">当日成交额 ${fmt(it.amount_yi, 2)} 亿</div>`
            );
          },
        },
        // 上：买卖额折线；下：净买入柱状；共享时间轴与缩放
        grid: [
          { left: 46, right: 20, top: 70, height: '33%' },
          { left: 46, right: 20, top: '59%', bottom: 80 },
        ],
        xAxis: [
          {
            type: 'category',
            gridIndex: 0,
            data: dates,
            boundaryGap: true,
            axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
            axisTick: { show: false },
            axisLabel: { show: false },
          },
          {
            type: 'category',
            gridIndex: 1,
            data: dates,
            boundaryGap: true,
            axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
            axisTick: { show: false },
            axisLabel: {
              color: '#7c95b6',
              fontSize: 11,
              margin: 12,
              interval: 0,
              hideOverlap: true,
              // 同一月份只显示一次，避免密集交易日下出现重复月份标签
              formatter: ChartKit.monthFormatter(dates),
            },
          },
        ],
        yAxis: [
          {
            type: 'value',
            gridIndex: 0,
            name: '买卖额(亿)',
            nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
            min: flowMin,
            max: flowMax,
            interval: flowInterval,
            axisLabel: { color: '#6f88a9', fontSize: 10.5 },
            splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
          },
          {
            type: 'value',
            gridIndex: 1,
            name: '净买入(亿)',
            nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
            min: -netBound,
            max: netBound,
            interval: netBound / 2,
            axisLabel: {
              color: '#6f88a9',
              fontSize: 10.5,
              formatter: (v) => (v === 0 ? '0' : String(v)),
            },
            splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
          },
        ],
        dataZoom: ChartKit.timeZoom({
          xAxisIndex: [0, 1],
          left: 46,
          right: 20,
          bottom: 12,
          height: 22,
          minValueSpan: 12,
          start: prevStart,
          end: prevEnd,
        }),
        series,
      },
      true
    );
  }

  // ==================== 底部 KPI 卡片历史折线 ====================

  async function loadKpiHistoryFor(date, seq, { preserveZoom = false, gate = null } = {}) {
    if (!preserveZoom) setGroupLoading('kpi', true);
    try {
      const url = date ? `/api/kpi-history?date=${encodeURIComponent(date)}` : '/api/kpi-history';
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.ok || !data.indicators) throw new Error('empty');
      if (gate) await gate;
      if (seq !== state.view.seq) return;
      state.kpi.data = data.indicators;
      state.kpi.loadedAt = Date.now();
      state.kpi.retries = 0;
      if (!preserveZoom) state.kpi.zoom = null;
      renderKpiChart();
    } catch (e) {
      console.warn('[kpi-history] 拉取失败:', e.message);
      if (seq === state.view.seq && !state.kpi.data) {
        state.kpi.retries += 1;
        if (state.kpi.retries <= 5) {
          setTimeout(
            () => loadKpiHistoryFor(state.view.date, state.view.seq, { preserveZoom }),
            state.kpi.retries * 4000
          );
        }
      }
    } finally {
      if (seq === state.view.seq) setGroupLoading('kpi', false);
    }
  }

  let statsLoading = false;
  async function loadStats() {
    if (statsLoading) return;
    statsLoading = true;
    state.statsAt = Date.now();
    try {
      const res = await fetch('/api/stats', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && typeof data.visits === 'number') {
        $('visitTotal').textContent = data.visits.toLocaleString('en-US');
      }
    } catch (e) {
      console.warn('[stats] 拉取失败:', e.message);
    } finally {
      statsLoading = false;
    }
  }

  function rangeStartIndex(dates, range) {
    if (!dates || !dates.length || range === 'all') return 0;
    const months = { '3m': 3, '6m': 6, '1y': 12 }[range];
    if (!months) return 0;
    const cutoff = monthsAgo(dates[dates.length - 1], months);
    const idx = dates.findIndex((d) => d >= cutoff);
    if (idx < 0) return 0;
    if (dates.length - idx < 10) return Math.max(0, dates.length - Math.min(60, dates.length));
    return idx;
  }

  function kpiValueText(ind, v) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
    const n = Number(v);
    const dec = ind.decimals ?? 1;
    if (ind.unit === '%') return `${signed(n, dec)}%`;
    if (ind.unit === '×') return `${n.toFixed(dec)}×`;
    const txt = dec === 0 ? fmtInt(n) : fmt(n, dec);
    return ind.unit ? `${txt} ${ind.unit}` : txt;
  }

  function selectKpi(key) {
    if (!key) return;
    state.kpi.active = key;
    if (!state.kpi.data) {
      document.querySelectorAll('.bcard[data-kpi]').forEach((el) => {
        el.classList.toggle('is-active', el.dataset.kpi === key);
      });
      state.kpi.loadedAt = 0;
      loadKpiHistoryFor(state.view.mode === 'history' ? state.view.date : null, state.view.seq);
      return;
    }
    renderKpiChart();
  }

  function renderKpiChart() {
    const inds = state.kpi.data;
    if (!inds) return;
    const ind = inds[state.kpi.active] || inds.baseline;
    if (!ind) return;

    document.querySelectorAll('.bcard[data-kpi]').forEach((el) => {
      const on = el.dataset.kpi === ind.key;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    document.querySelectorAll('#kpiRanges button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.range === state.kpi.range);
    });

    $('kpiChartTitle').textContent = ind.title || '';
    $('kpiChartSub').textContent = ind.subtitle || '';
    const dotColor = ind.color || (ind.colors && ind.colors[0]) || '#5aa9ff';
    const dot = $('kpiChartDot');
    dot.style.background = dotColor;
    dot.style.boxShadow = `0 0 10px ${hexA(dotColor, 0.6)}`;
    $('kpiChartFoot').textContent = ind.note || '';

    const chart = state.charts.kpi;
    if (!chart || typeof echarts === 'undefined') return;
    const datesAll = ind.dates || [];
    if (!datesAll.length) return;
    // 全量数据 + dataZoom：范围按钮决定初始窗口，时间带可继续缩放
    const dates = datesAll;
    const zoomState = state.kpi.zoom;
    let zStart;
    let zEnd;
    if (zoomState) {
      zStart = zoomState.start;
      zEnd = zoomState.end;
    } else {
      const startIdx = rangeStartIndex(datesAll, state.kpi.range);
      zStart = datesAll.length > 1 ? (startIdx / (datesAll.length - 1)) * 100 : 0;
      zEnd = 100;
    }
    const rawSeries = ind.series || [];
    const colors = ind.colors && ind.colors.length ? ind.colors : [ind.color || '#5aa9ff'];
    const axisTxt = (v) => {
      if (ind.unit === '%') return `${v}%`;
      if (ind.unit === '×') return `${v}×`;
      if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}万`;
      return Number.isInteger(v) ? String(v) : fmt(v, 0);
    };

    const series = rawSeries.map((sr, i) => {
      const color = colors[i % colors.length];
      return {
        name: sr.name,
        type: 'line',
        data: sr.data || [],
        symbol: 'none',
        smooth: false,
        connectNulls: true,
        lineStyle: { color, width: 2, shadowColor: hexA(color, 0.35), shadowBlur: 6 },
        itemStyle: { color },
        areaStyle:
          rawSeries.length === 1
            ? {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: hexA(color, 0.26) },
                  { offset: 0.85, color: hexA(color, 0.02) },
                ]),
              }
            : undefined,
        emphasis: { disabled: true },
        markLine:
          i === 0 && ind.ref !== undefined && ind.ref !== null
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: { color: 'rgba(150,190,240,0.35)', type: 'dashed', width: 1 },
                label: {
                  show: Boolean(ind.refLabel),
                  formatter: ind.refLabel || '',
                  position: 'insideEndTop',
                  color: '#8298b8',
                  fontSize: 10,
                },
                data: [{ yAxis: ind.ref }],
              }
            : undefined,
      };
    });

    // 折线图顶底数值（仅最高/最低点，随缩放自动重算）
    ChartKit.attachExtremes(chart, series, {
      dates,
      start: zStart,
      end: zEnd,
      format: (v) => kpiValueText(ind, v),
    });

    chart.setOption(
      {
        animationDuration: 400,
        textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
        tooltip: {
          trigger: 'axis',
          backgroundColor: 'rgba(7,19,38,0.96)',
          borderColor: 'rgba(100,160,255,0.35)',
          padding: [10, 14],
          textStyle: { color: '#dcecff', fontSize: 12 },
          axisPointer: {
            type: 'line',
            lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 },
            label: { show: false },
          },
          formatter: (params) => {
            if (!params || !params.length) return '';
            const idx = params[0].dataIndex;
            const dotHtml = (c) =>
              `<span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${c};margin-right:6px"></span>`;
            const rows = params
              .map(
                (p) =>
                  `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px">` +
                  `<span style="color:#9db6d6">${dotHtml(p.color)}${escapeHtml(p.seriesName)}</span>` +
                  `<b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${escapeHtml(kpiValueText(ind, p.value))}</b></div>`
              )
              .join('');
            return (
              `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${dates[idx]}</div>` + rows
            );
          },
        },
        grid: { left: 52, right: 22, top: 42, bottom: 82 },
        xAxis: {
          type: 'category',
          data: dates,
          boundaryGap: false,
          axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
          axisTick: { show: false },
          axisLabel: {
            color: '#7c95b6',
            fontSize: 11,
            margin: 12,
            interval: 0,
            hideOverlap: true,
            formatter: ChartKit.monthFormatter(dates),
          },
        },
        // 底部时间带（与「每日主动买卖」图共用同一组件，避免遗漏）
        dataZoom: ChartKit.timeZoom({
          xAxisIndex: 0,
          left: 52,
          right: 22,
          bottom: 10,
          height: 22,
          minValueSpan: 12,
          start: zStart,
          end: zEnd,
        }),
        yAxis: {
          type: 'value',
          scale: true,
          // 上下留白，避免「最低」标注贴住 X 轴标签
          boundaryGap: ['12%', '14%'],
          splitNumber: 4,
          name: ind.unit === '亿' ? '亿元' : '',
          nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
          axisLine: { show: false },
          axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: axisTxt },
          splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
        },
        series,
      },
      true
    );
  }

  // ==================== 市场全景（量能 · 两融 · 水位分布 · 杠杆结构） ====================

  function tempWord(v) {
    const n = Number(v) || 0;
    if (n < 20) return '冰点';
    if (n < 40) return '偏冷';
    if (n <= 65) return '中性';
    if (n < 80) return '偏热';
    return '过热';
  }

  function tempColor(v) {
    const n = Number(v) || 0;
    if (n < 20) return '#5aa9ff';
    if (n < 40) return '#74c4ff';
    if (n <= 65) return '#f5b955';
    if (n < 80) return '#ff9a62';
    return '#ff6b61';
  }

  function panoKpiCard(label, valueHtml, subHtml) {
    return (
      `<div class="pk-card"><div class="pk-label">${label}</div>` +
      `<div class="pk-value">${valueHtml}</div>` +
      (subHtml ? `<div class="pk-sub">${subHtml}</div>` : '') +
      `</div>`
    );
  }

  function chartZoom(chart) {
    try {
      const opt = chart.getOption();
      const dz = opt && opt.dataZoom && opt.dataZoom[0];
      if (dz && typeof dz.start === 'number' && typeof dz.end === 'number') {
        return { start: dz.start, end: dz.end };
      }
    } catch {
      /* ignore */
    }
    return { start: 0, end: 100 };
  }

  function renderPanoramaLoading(msg) {
    const text = msg || '正在加载市场全景数据…';
    const ov = $('panoOverview');
    if (ov) ov.innerHTML = `<div class="pano-empty" style="grid-column:1/-1">${escapeHtml(text)}</div>`;
    for (const id of ['panoVolKpis', 'panoMarginKpis', 'panoDistRows', 'panoBreadthSummary', 'panoBreadthLayers', 'panoLevTable', 'panoVolLevel']) {
      const el = $(id);
      if (el) el.innerHTML = '';
    }
    const upd = $('panoUpdated');
    if (upd) upd.textContent = text;
  }

  async function loadPanorama(force = false) {
    const histDate = state.view.mode === 'history' ? state.view.date : null;
    const seq = ++state.panorama.seq;
    state.panorama.loading = true;
    if (state.panorama.retryTimer) {
      clearTimeout(state.panorama.retryTimer);
      state.panorama.retryTimer = null;
    }
    const btn = $('panoRefresh');
    if (btn) {
      btn.disabled = true;
      if (force && !histDate) btn.textContent = '刷新中…';
    }
    const params = new URLSearchParams();
    if (histDate) params.set('date', histDate);
    if (force && !histDate) params.set('refresh', '1');
    const qs = params.toString();
    const url = `/api/panorama${qs ? `?${qs}` : ''}`;
    const stillCurrent = () => {
      if (seq !== state.panorama.seq) return false;
      const curHist = state.view.mode === 'history' ? state.view.date : null;
      return curHist === histDate;
    };
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!stillCurrent()) return;
      if (data && data.loading) {
        if (!state.panorama.data || state.panorama.data.mode !== (histDate ? 'history' : 'live')) {
          renderPanoramaLoading(
            histDate ? `正在加载 ${histDate} 历史全景数据…` : '正在加载市场全景数据…'
          );
        }
        state.panorama.loading = false;
        state.panorama.retries += 1;
        if (state.panorama.retries <= 30) {
          state.panorama.retryTimer = setTimeout(
            () => loadPanorama(false),
            Math.min(10000, 2500 + state.panorama.retries * 500)
          );
        }
        return;
      }
      if (!data || !data.ok || !data.volume) {
        throw new Error((data && data.error) || '全景数据未就绪');
      }
      state.panorama.data = data;
      state.panorama.loadedAt = Date.now();
      state.panorama.retries = 0;
      state.panorama.loading = false;
      renderPanorama();
      if (data.refreshing && !histDate) {
        state.panorama.refreshPolls += 1;
        if (state.panorama.refreshPolls <= 12) {
          state.panorama.retryTimer = setTimeout(() => loadPanorama(false), 3000);
        }
      } else {
        state.panorama.refreshPolls = 0;
      }
    } catch (e) {
      console.warn('[panorama] 拉取失败:', e.message);
      if (!stillCurrent()) return;
      state.panorama.loading = false;
      state.panorama.retries += 1;
      if (!state.panorama.data) {
        renderPanoramaLoading(
          histDate
            ? `历史全景加载失败：${e.message}，稍后自动重试`
            : `市场全景加载失败：${e.message}，稍后自动重试`
        );
      }
      if (state.panorama.retries <= 6) {
        state.panorama.retryTimer = setTimeout(
          () => loadPanorama(false),
          Math.min(15000, 4000 * state.panorama.retries)
        );
      }
    } finally {
      if (seq === state.panorama.seq) {
        const b = $('panoRefresh');
        if (b) {
          b.disabled = false;
          b.textContent = '刷新数据';
        }
      }
    }
  }

  function maybeLoadPanorama(force = false) {
    if (state.view.mode === 'history') {
      loadPanorama(false);
      return;
    }
    if (
      state.panorama.data &&
      state.panorama.data.mode !== 'history' &&
      !force &&
      Date.now() - state.panorama.loadedAt < 60000
    ) {
      return;
    }
    loadPanorama(force);
  }

  function renderPanorama() {
    const data = state.panorama.data;
    if (!data || !data.volume || !data.margin) return;
    const upd = $('panoUpdated');
    if (upd) {
      if (data.mode === 'history') {
        upd.textContent =
          `历史回看 ${data.market_date || '--'} · 量能/两融/水位序列截至该日 · ` +
          `涨跌分布/杠杆结构/两融个股明细为最新截面${data.snapshot_date ? `（${data.snapshot_date}）` : ''}`;
      } else {
        upd.textContent =
          `行情截至 ${data.market_date || '--'} · 两融 ${data.margin_date || '--'}（T-1）· 更新于 ${data.updated_at || '--'}`;
      }
    }
    for (const k of ['panoVol', 'panoMcap', 'panoMarginMain', 'panoMarginFlow', 'panoMarginRatio', 'panoBreadth', 'panoLev']) {
      if (state.charts[k]) state.charts[k].resize();
    }
    renderPanoramaOverview(data);
    renderPanoramaVolume(data);
    renderPanoramaMargin(data);
    renderPanoramaDistribution(data);
    renderPanoramaBreadth(data);
    renderPanoramaLeverage(data);
  }

  function renderPanoramaOverview(data) {
    const box = $('panoOverview');
    if (!box) return;
    const v = data.volume.kpis;
    const totalUd = (Number(v.up_count) || 0) + (Number(v.down_count) || 0);
    const upPct = totalUd > 0 ? ((Number(v.up_count) || 0) / totalUd) * 100 : 50;
    const item = (label, valueHtml, subHtml, extraHtml) =>
      `<div class="ov-item"><div class="ov-label">${label}</div><div class="ov-value">${valueHtml}</div>` +
      (extraHtml || '') +
      (subHtml ? `<div class="ov-sub">${subHtml}</div>` : '') +
      `</div>`;
    box.innerHTML =
      item(
        '总成交',
        `${fmt(v.total_amount_wan_yi, 2)}<em>万亿</em>`,
        `较昨日 <span class="${signClass(v.dod_pct)}">${signed(v.dod_pct, 1)}%</span> · 较上周 <span class="${signClass(v.wow_pct)}">${signed(v.wow_pct, 1)}%</span>`
      ) +
      item('总市值', `${fmt(v.total_mcap_wan_yi, 2)}<em>万亿</em>`, `流通市值 ${fmt(v.float_mcap_wan_yi, 2)} 万亿`) +
      item('换手率', `${fmt(v.turnover_pct, 2)}<em>%</em>`, `分位 ${fmt(v.turnover_percentile, 1)}%`) +
      item('均额 MA5 / MA20', `${fmt(v.ma5_wan_yi, 2)}<small>/ ${fmt(v.ma20_wan_yi, 2)}</small>`, '单位：万亿') +
      item('量价分位', `${fmt(v.amount_percentile, 1)}<em>%</em>`, '近 283 交易日成交额分位') +
      item(
        '涨 / 跌家数',
        `${fmtInt(v.up_count)}<small>/ ${fmtInt(v.down_count)}</small>`,
        `赚钱效应 ${fmt(v.breadth_score, 1)}%`,
        `<div class="ov-bar"><span class="up" style="width:${upPct.toFixed(1)}%"></span><span class="down" style="width:${(100 - upPct).toFixed(1)}%"></span></div>`
      ) +
      item(
        '主力净流入',
        `<span class="${signClass(v.main_net_inflow_yi)}">${signed(v.main_net_inflow_yi, 1)}</span><em>亿</em>`,
        `5日 <span class="${signClass(v.main_5d_yi)}">${signed(v.main_5d_yi, 1)}</span> · 20日 <span class="${signClass(v.main_20d_yi)}">${signed(v.main_20d_yi, 1)}</span>`
      ) +
      item(
        '资金温度',
        `<span style="color:${tempColor(v.capital_temp)}">${fmt(v.capital_temp, 1)}</span><small>${tempWord(v.capital_temp)}</small>`,
        `20日主力净流入占比 ${fmt(v.capital_ratio_pct, 2)}%`
      ) +
      item(
        '市场温度',
        `<span style="color:${tempColor(v.market_temp)}">${fmt(v.market_temp, 1)}</span><small>${tempWord(v.market_temp)}</small>`,
        '成交35% · 换手20% · 赚钱25% · 资金20%'
      );
  }

  function percentileValue(sorted, p) {
    if (!sorted.length) return 0;
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
  }

  function percentileRank(values, value) {
    const clean = values.filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v)));
    if (!clean.length) return 50;
    let cnt = 0;
    for (const v of clean) if (Number(v) <= Number(value)) cnt++;
    return Math.round((cnt / clean.length) * 1000) / 10;
  }

  function weekKeyOf(dateStr) {
    const d = new Date(`${dateStr}T00:00:00Z`);
    const offset = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - offset);
    return d.toISOString().slice(0, 10);
  }

  function applyRollingMa(rows) {
    let sum5 = 0;
    let sum20 = 0;
    return rows.map((r, i) => {
      const v = Number(r.total_amount_yi) || 0;
      sum5 += v;
      if (i >= 5) sum5 -= Number(rows[i - 5].total_amount_yi) || 0;
      sum20 += v;
      if (i >= 20) sum20 -= Number(rows[i - 20].total_amount_yi) || 0;
      return {
        ...r,
        ma5: i >= 4 ? Math.round((sum5 / 5) * 100) / 100 : null,
        ma20: i >= 19 ? Math.round((sum20 / 20) * 100) / 100 : null,
      };
    });
  }

  function aggregateVolumeRows(series, period, range) {
    const rangeN = { '3m': 63, '6m': 126, '1y': 250, all: series.length }[range] || series.length;
    const base = series.slice(-Math.max(1, rangeN)).map((r) => ({ ...r }));
    if (period === 'day') return base;
    const groups = new Map();
    for (const r of base) {
      const key = period === 'month' ? String(r.date).slice(0, 7) : weekKeyOf(r.date);
      if (!groups.has(key)) {
        groups.set(key, {
          date: r.date,
          total_amount_yi: 0,
          main_net_inflow_yi: 0,
          turnoverSum: 0,
          turnoverN: 0,
          total_mcap_wan_yi: r.total_mcap_wan_yi,
          float_mcap_wan_yi: r.float_mcap_wan_yi,
        });
      }
      const g = groups.get(key);
      g.date = r.date;
      g.total_amount_yi += Number(r.total_amount_yi) || 0;
      if (r.main_net_inflow_yi !== null && r.main_net_inflow_yi !== undefined) {
        g.main_net_inflow_yi += Number(r.main_net_inflow_yi) || 0;
      }
      if (r.turnover_pct !== null && r.turnover_pct !== undefined) {
        g.turnoverSum += Number(r.turnover_pct) || 0;
        g.turnoverN += 1;
      }
      if (r.total_mcap_wan_yi !== null && r.total_mcap_wan_yi !== undefined) g.total_mcap_wan_yi = r.total_mcap_wan_yi;
      if (r.float_mcap_wan_yi !== null && r.float_mcap_wan_yi !== undefined) g.float_mcap_wan_yi = r.float_mcap_wan_yi;
    }
    const rows = Array.from(groups.values()).map((g) => ({
      date: g.date,
      total_amount_yi: Math.round(g.total_amount_yi * 10) / 10,
      main_net_inflow_yi: g.main_net_inflow_yi !== 0 ? Math.round(g.main_net_inflow_yi * 10) / 10 : 0,
      turnover_pct: g.turnoverN ? Math.round((g.turnoverSum / g.turnoverN) * 100) / 100 : null,
      total_mcap_wan_yi: g.total_mcap_wan_yi,
      float_mcap_wan_yi: g.float_mcap_wan_yi,
    }));
    return applyRollingMa(rows);
  }

  function computeVolumeEvents(rows) {
    if (rows.length < 2) return [];
    const events = [];
    const push = (i, type, extra) => {
      const row = rows[i];
      if (row) events.push({ date: row.date, type, value: row.total_amount_yi, ...(extra || {}) });
    };
    let maxIdx = 0;
    let minIdx = 0;
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].total_amount_yi > rows[maxIdx].total_amount_yi) maxIdx = i;
      if (rows[i].total_amount_yi < rows[minIdx].total_amount_yi) minIdx = i;
    }
    push(maxIdx, '天量');
    if (minIdx !== maxIdx) push(minIdx, '地量');
    let upStreak = 0;
    let downStreak = 0;
    for (let i = 1; i < rows.length; i++) {
      const cur = rows[i];
      const prv = rows[i - 1];
      if (prv.ma5 != null && prv.ma20 != null && cur.ma5 != null && cur.ma20 != null) {
        if (prv.ma5 <= prv.ma20 && cur.ma5 > cur.ma20) push(i, '均额上穿');
        else if (prv.ma5 >= prv.ma20 && cur.ma5 < cur.ma20) push(i, '均额下穿');
      }
      if (cur.ma20 && cur.ma20 > 0) {
        const ratio = cur.total_amount_yi / cur.ma20;
        if (ratio >= 1.25) push(i, '放量', { note: `${ratio.toFixed(2)}×MA20` });
        else if (ratio <= 0.75) push(i, '缩量', { note: `${ratio.toFixed(2)}×MA20` });
      }
      if (cur.total_amount_yi > prv.total_amount_yi) {
        upStreak++;
        if (downStreak >= 3) push(i - 1, `${downStreak}连缩`);
        downStreak = 0;
      } else if (cur.total_amount_yi < prv.total_amount_yi) {
        downStreak++;
        if (upStreak >= 3) push(i - 1, `${upStreak}连放`);
        upStreak = 0;
      } else {
        if (upStreak >= 3) push(i - 1, `${upStreak}连放`);
        if (downStreak >= 3) push(i - 1, `${downStreak}连缩`);
        upStreak = 0;
        downStreak = 0;
      }
    }
    if (upStreak >= 3) push(rows.length - 1, `${upStreak}连放`);
    if (downStreak >= 3) push(rows.length - 1, `${downStreak}连缩`);
    return events;
  }

  function renderVolumeLevel(rows, stats) {
    const box = $('panoVolLevel');
    if (!box) return;
    if (!rows.length) {
      box.innerHTML = '';
      return;
    }
    const p = Math.max(0, Math.min(100, Number(stats.percentile) || 0));
    const grade = Math.max(1, Math.min(100, Math.round(p)));
    const curWan = stats.latestYi / 1e4;
    const minYi = stats.min;
    const maxYi = stats.max;
    const fmtYiSmart = (v) => (v >= 1e4 ? `${fmt(v / 1e4, 2)} 万亿` : `${fmt(v, 0)} 亿`);
    box.innerHTML =
      `<div class="vl-head">` +
      `<span class="vl-label">量能水位 <b>P${grade}</b></span>` +
      `<span class="vl-cur">当前 <b>${fmt(curWan, 2)} 万亿</b> · 窗口分位 <b>${fmt(p, 1)}%</b> · 窗口均值 <b>${fmt(stats.meanYi / 1e4, 2)} 万亿</b></span>` +
      `</div>` +
      `<div class="vl-track-wrap">` +
      `<div class="vl-track"><i class="vl-fill" style="width:${p}%"></i></div>` +
      `<span class="vl-bubble" style="left:${Math.min(94, Math.max(6, p))}%">${fmt(curWan, 2)}万亿</span>` +
      `<span class="vl-dot" style="left:${p}%" title="窗口分位 ${fmt(p, 1)}%"></span>` +
      `</div>` +
      `<div class="vl-ends"><span>谷 ${fmtYiSmart(minYi)}</span><span>窗口均值 ${fmt(stats.meanYi / 1e4, 2)} 万亿</span><span>峰 ${fmtYiSmart(maxYi)}</span></div>`;
  }

  function renderPanoramaVolume(data, resetZoom = false) {
    const vol = data.volume;
    const k = vol.kpis;
    const vcfg = state.panorama.vol;
    const kbox = $('panoVolKpis');
    if (kbox) {
      kbox.innerHTML =
        panoKpiCard(
          '总成交额',
          `${fmt(k.total_amount_wan_yi, 2)}<em>万亿</em>`,
          `较昨日 <span class="${signClass(k.dod_pct)}">${signed(k.dod_pct, 1)}%</span> · 较上周 <span class="${signClass(k.wow_pct)}">${signed(k.wow_pct, 1)}%</span>`
        ) +
        panoKpiCard('总市值', `${fmt(k.total_mcap_wan_yi, 2)}<em>万亿</em>`, `流通市值 ${fmt(k.float_mcap_wan_yi, 2)} 万亿`) +
        panoKpiCard('换手率', `${fmt(k.turnover_pct, 2)}<em>%</em>`, `历史分位 ${fmt(k.turnover_percentile, 1)}%`) +
        panoKpiCard(
          '均额 MA5 / MA20',
          `${fmt(k.ma5_wan_yi, 2)}<em>/ ${fmt(k.ma20_wan_yi, 2)} 万亿</em>`,
          `量价分位 ${fmt(k.amount_percentile, 1)}%`
        ) +
        panoKpiCard('涨 / 跌家数', `${fmtInt(k.up_count)}<em>/ ${fmtInt(k.down_count)}</em>`, `赚钱效应 ${fmt(k.breadth_score, 1)}%`) +
        panoKpiCard(
          '主力净流入',
          `<span class="${signClass(k.main_net_inflow_yi)}">${signed(k.main_net_inflow_yi, 1)}</span><em>亿</em>`,
          `5日 <span class="${signClass(k.main_5d_yi)}">${signed(k.main_5d_yi, 1)}</span> · 20日 <span class="${signClass(k.main_20d_yi)}">${signed(k.main_20d_yi, 1)}</span>`
        ) +
        panoKpiCard(
          '资金温度',
          `<span style="color:${tempColor(k.capital_temp)}">${fmt(k.capital_temp, 1)}</span><em>${tempWord(k.capital_temp)}</em>`,
          `20日主力净流入占比 ${fmt(k.capital_ratio_pct, 2)}%`
        ) +
        panoKpiCard(
          '市场温度',
          `<span style="color:${tempColor(k.market_temp)}">${fmt(k.market_temp, 1)}</span><em>${tempWord(k.market_temp)}</em>`,
          `成交分位 ${fmt(k.amount_percentile, 1)} · 换手分位 ${fmt(k.turnover_percentile, 1)}`
        );
    }

    const allSeries = vol.series || [];
    const rows = aggregateVolumeRows(allSeries, vcfg.period, vcfg.range);
    const dates = rows.map((r) => r.date);
    const amountsYi = rows.map((r) => Number(r.total_amount_yi) || 0);
    const sorted = amountsYi.slice().sort((a, b) => a - b);
    const latestYi = amountsYi.length ? amountsYi[amountsYi.length - 1] : 0;
    const stats = {
      latestYi,
      min: sorted.length ? sorted[0] : 0,
      max: sorted.length ? sorted[sorted.length - 1] : 0,
      meanYi: amountsYi.length ? amountsYi.reduce((s, v) => s + v, 0) / amountsYi.length : 0,
      p10: percentileValue(sorted, 10),
      p20: percentileValue(sorted, 20),
      p50: percentileValue(sorted, 50),
      p80: percentileValue(sorted, 80),
      p90: percentileValue(sorted, 90),
      percentile: percentileRank(amountsYi, latestYi),
    };
    renderVolumeLevel(rows, stats);

    const legend = $('panoVolLegend');
    if (legend) {
      legend.innerHTML =
        `<span class="pl-item"><i class="pl-band" style="background:rgba(245,185,85,.38);border:1px solid rgba(245,185,85,.65)"></i>成交额</span>` +
        `<span class="pl-item"><i class="pl-line" style="background:#ff9a62"></i>MA5</span>` +
        `<span class="pl-item"><i class="pl-line" style="background:#5aa9ff"></i>MA20</span>` +
        `<span class="pl-item"><i class="pl-band" style="background:rgba(140,180,235,.07);border:1px solid rgba(140,180,235,.22)"></i>P10–P90</span>` +
        `<span class="pl-item"><i class="pl-band" style="background:rgba(140,180,235,.16);border:1px solid rgba(140,180,235,.36)"></i>P20–P80</span>` +
        `<span class="pl-item"><i class="pl-line" style="background:#f5b955"></i>窗口均值</span>` +
        `<span class="pl-item"><i class="pl-dot-hollow" style="border-color:#ff6b61"></i>事件</span>`;
    }
    if (typeof echarts === 'undefined') return;

    const toWan = (v) =>
      v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round((Number(v) / 1e4) * 100) / 100;
    const amounts = rows.map((r) => toWan(r.total_amount_yi));
    const ma5 = rows.map((r) => (r.ma5 === null || r.ma5 === undefined ? null : toWan(r.ma5)));
    const ma20 = rows.map((r) => (r.ma20 === null || r.ma20 === undefined ? null : toWan(r.ma20)));
    const p10W = toWan(stats.p10);
    const p20W = toWan(stats.p20);
    const p50W = toWan(stats.p50);
    const p80W = toWan(stats.p80);
    const p90W = toWan(stats.p90);
    const meanW = toWan(stats.meanYi);
    const compareMean = vcfg.compare === 'mean';
    const events = computeVolumeEvents(rows);
    const rowByDate = new Map(rows.map((r) => [r.date, r]));
    const eventsByDate = new Map();
    for (const e of events) {
      if (!eventsByDate.has(e.date)) eventsByDate.set(e.date, []);
      eventsByDate.get(e.date).push(e);
    }
    const evtColor = (t) => {
      if (t === '天量') return '#ff6b61';
      if (t === '地量') return '#35d3a6';
      if (t === '均额上穿') return '#ff8f6b';
      if (t === '均额下穿') return '#5aa9ff';
      if (/连放$/.test(t)) return '#ff9a62';
      if (/连缩$/.test(t)) return '#38c8e0';
      if (t === '放量') return '#ffb057';
      if (t === '缩量') return '#4fe0b8';
      return '#9db6d6';
    };
    const evtLabel = (color) => ({
      show: true,
      position: 'top',
      distance: 5,
      formatter: (p) => (p.data && p.data.evtType ? p.data.evtType : ''),
      color,
      fontSize: 10,
      fontWeight: 600,
      backgroundColor: 'rgba(6,17,35,0.84)',
      borderColor: color,
      borderWidth: 1,
      borderRadius: 3,
      padding: [1, 4],
    });
    const eventData = events.map((e) => {
      const color = evtColor(e.type);
      return {
        value: [e.date, toWan(e.value)],
        evtType: e.type,
        evtNote: e.note || '',
        itemStyle: { color: '#0a1b33', borderColor: color, borderWidth: 1.6 },
        label: evtLabel(color),
      };
    });

    const volChart = state.charts.panoVol;
    if (volChart) {
      const z = resetZoom ? { start: 0, end: 100 } : chartZoom(volChart);
      const barGradGold = new echarts.graphic.LinearGradient(0, 0, 0, 1, [
        { offset: 0, color: 'rgba(245,185,85,0.95)' },
        { offset: 1, color: 'rgba(245,185,85,0.22)' },
      ]);
      const barData = amounts.map((v) => {
        if (!compareMean) return v;
        const above = v !== null && meanW !== null && v >= meanW;
        return {
          value: v,
          itemStyle: {
            color: above
              ? new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: 'rgba(255,138,108,0.95)' },
                  { offset: 1, color: 'rgba(255,138,108,0.2)' },
                ])
              : new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: 'rgba(90,169,255,0.92)' },
                  { offset: 1, color: 'rgba(90,169,255,0.18)' },
                ]),
          },
        };
      });
      const markLineData = [
        {
          yAxis: p90W,
          lineStyle: { color: 'rgba(140,180,235,0.32)', type: 'dotted', width: 1 },
          label: { formatter: `P90 ${fmt(p90W, 2)}`, position: 'insideEndTop', color: '#7f97b8', fontSize: 10 },
        },
        {
          yAxis: p10W,
          lineStyle: { color: 'rgba(140,180,235,0.32)', type: 'dotted', width: 1 },
          label: { formatter: `P10 ${fmt(p10W, 2)}`, position: 'insideEndBottom', color: '#7f97b8', fontSize: 10 },
        },
        {
          yAxis: p80W,
          lineStyle: { color: 'rgba(160,195,240,0.42)', type: 'dashed', width: 1 },
          label: { formatter: `P80 ${fmt(p80W, 2)}`, position: 'insideEndTop', color: '#8ea7c7', fontSize: 10 },
        },
        {
          yAxis: p50W,
          lineStyle: { color: 'rgba(160,195,240,0.28)', type: 'dashed', width: 1 },
          label: { formatter: `P50 ${fmt(p50W, 2)}`, position: 'insideEndTop', color: '#7f97b8', fontSize: 10 },
        },
        {
          yAxis: p20W,
          lineStyle: { color: 'rgba(160,195,240,0.42)', type: 'dashed', width: 1 },
          label: { formatter: `P20 ${fmt(p20W, 2)}`, position: 'insideEndBottom', color: '#8ea7c7', fontSize: 10 },
        },
        {
          yAxis: meanW,
          lineStyle: { color: 'rgba(245,185,85,0.7)', type: 'solid', width: 1.1 },
          label: { formatter: `均值 ${fmt(meanW, 2)}`, position: 'insideEndTop', color: '#f5b955', fontSize: 10 },
        },
      ].filter((x) => x.yAxis !== null && Number.isFinite(Number(x.yAxis)));

      const barS = {
        id: 'panoVolBar',
        name: '成交额',
        type: 'bar',
        data: barData,
        barMaxWidth: 9,
        itemStyle: { color: barGradGold, borderRadius: [1.5, 1.5, 0, 0] },
        emphasis: { itemStyle: { opacity: 0.9 } },
        z: 2,
        markArea: {
          silent: true,
          data: [
            [
              { yAxis: p10W, itemStyle: { color: 'rgba(140,180,235,0.06)' } },
              { yAxis: p90W },
            ],
            [
              { yAxis: p20W, itemStyle: { color: 'rgba(140,180,235,0.13)' } },
              { yAxis: p80W },
            ],
          ],
        },
        markLine: { silent: true, symbol: 'none', data: markLineData },
      };
      const ma5S = {
        id: 'panoVolMa5',
        name: 'MA5',
        type: 'line',
        data: ma5,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#ff9a62', width: 1.6 },
        itemStyle: { color: '#ff9a62' },
        emphasis: { disabled: true },
        z: 5,
      };
      const ma20S = {
        id: 'panoVolMa20',
        name: 'MA20',
        type: 'line',
        data: ma20,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#5aa9ff', width: 1.8 },
        itemStyle: { color: '#5aa9ff' },
        emphasis: { disabled: true },
        z: 4,
      };
      const evtS = {
        id: 'panoVolEvents',
        name: '事件',
        type: 'scatter',
        data: eventData,
        symbol: 'emptyCircle',
        symbolSize: 8,
        z: 8,
        label: evtLabel('#cfe2ff'),
        labelLayout: { hideOverlap: true },
        emphasis: { scale: 1.4 },
      };
      const lineSeries = [ma5S, ma20S];
      ChartKit.attachExtremes(volChart, lineSeries, {
        dates,
        start: z.start,
        end: z.end,
        format: (v) => `${fmt(v, 2)} 万亿`,
      });
      volChart.setOption(
        {
          animationDuration: 500,
          textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
          tooltip: {
            trigger: 'axis',
            backgroundColor: 'rgba(7,19,38,0.96)',
            borderColor: 'rgba(100,160,255,0.35)',
            padding: [10, 14],
            textStyle: { color: '#dcecff', fontSize: 12 },
            axisPointer: { type: 'line', lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 }, label: { show: false } },
            formatter: (params) => {
              if (!params || !params.length) return '';
              const date = params[0].axisValue;
              const row = rowByDate.get(date);
              if (!row) return '';
              const evs = eventsByDate.get(date) || [];
              const evHtml = evs.length
                ? `<div style="margin-top:5px;padding-top:5px;border-top:1px solid rgba(100,150,220,0.18);color:#b9d5ff;font-size:11.5px">事件：${evs
                    .map((e) => `${escapeHtml(e.type)}${e.note ? `（${escapeHtml(e.note)}）` : ''}`)
                    .join('、')}</div>`
                : '';
              const net = row.main_net_inflow_yi;
              const netColor = (Number(net) || 0) >= 0 ? '#ff8d7c' : '#4fe0b8';
              const periodLabel = vcfg.period === 'week' ? '周成交额' : vcfg.period === 'month' ? '月成交额' : '总成交额';
              const ratioText =
                row.ma20 && row.ma20 > 0 && row.total_amount_yi != null
                  ? `（=${fmt(row.total_amount_yi / row.ma20, 2)}×MA20）`
                  : '';
              return (
                `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${date}</div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">${periodLabel}</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(row.total_amount_yi / 1e4, 2)} 万亿 ${ratioText}</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">MA5 / MA20</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${row.ma5 != null ? fmt(row.ma5 / 1e4, 2) : '--'} / ${row.ma20 != null ? fmt(row.ma20 / 1e4, 2) : '--'} 万亿</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">主力净流入</span><b style="color:${netColor};font-family:DIN Alternate,Bahnschrift,sans-serif">${net != null ? `${signed(net, 1)} 亿` : '--'}</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">窗口分位</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(percentileRank(amountsYi, Number(row.total_amount_yi) || 0), 1)}%</b></div>` +
                evHtml
              );
            },
          },
          grid: { left: 62, right: 78, top: 30, bottom: 62 },
          xAxis: {
            type: 'category',
            data: dates,
            boundaryGap: true,
            axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
            axisTick: { show: false },
            axisLabel: {
              color: '#7c95b6',
              fontSize: 11,
              margin: 12,
              interval: 0,
              hideOverlap: true,
              formatter: ChartKit.monthFormatter(dates),
            },
          },
          yAxis: {
            type: 'value',
            name: '万亿',
            nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
            scale: true,
            boundaryGap: ['10%', '12%'],
            splitNumber: 4,
            axisLine: { show: false },
            axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: (v) => fmt(v, 1) },
            splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
          },
          dataZoom: ChartKit.timeZoom({
            xAxisIndex: 0,
            left: 62,
            right: 78,
            bottom: 8,
            height: 20,
            minValueSpan: vcfg.period === 'day' ? 15 : 8,
            start: z.start,
            end: z.end,
          }),
          series: [barS, ma5S, ma20S, evtS],
        },
        true
      );
    }

    const subBox = $('panoMcapChart');
    const subLabel = $('panoSubChartLabel');
    const mcapChart = state.charts.panoMcap;
    const subMode = vcfg.sub;
    if (subLabel) {
      if (subMode === 'none') {
        subLabel.style.display = 'none';
      } else {
        subLabel.style.display = '';
        subLabel.textContent =
          subMode === 'mcap'
            ? '副图 · 总市值（万亿元）'
            : subMode === 'float'
              ? '副图 · 流通市值（万亿元）'
              : '副图 · 换手率（%）';
      }
    }
    if (subBox) subBox.style.display = subMode === 'none' ? 'none' : '';
    if (mcapChart && subMode !== 'none') {
      const field = subMode === 'mcap' ? 'total_mcap_wan_yi' : subMode === 'float' ? 'float_mcap_wan_yi' : 'turnover_pct';
      const name = subMode === 'mcap' ? '总市值' : subMode === 'float' ? '流通市值' : '换手率';
      const unit = subMode === 'turnover' ? '%' : '万亿';
      const color = subMode === 'turnover' ? '#f5b955' : subMode === 'float' ? '#5aa9ff' : '#38c8e0';
      const vals = rows.map((r) => (r[field] === null || r[field] === undefined ? null : Number(r[field])));
      const valid = vals.filter((v) => v !== null && Number.isFinite(v));
      const avg = valid.length ? valid.reduce((s, v) => s + v, 0) / valid.length : null;
      const maxV = valid.length ? Math.max(...valid) : null;
      const minV = valid.length ? Math.min(...valid) : null;
      const z = resetZoom ? { start: 0, end: 100 } : chartZoom(mcapChart);
      const lineS = {
        id: 'panoSubLine',
        name,
        type: 'line',
        data: vals,
        symbol: 'none',
        smooth: false,
        lineStyle: { color, width: 1.8 },
        itemStyle: { color },
        areaStyle:
          subMode === 'turnover'
            ? undefined
            : {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: subMode === 'mcap' ? 'rgba(56,200,224,0.22)' : 'rgba(90,169,255,0.2)' },
                  { offset: 1, color: subMode === 'mcap' ? 'rgba(56,200,224,0)' : 'rgba(90,169,255,0)' },
                ]),
              },
        z: 4,
        markLine: {
          silent: true,
          symbol: 'none',
          data: [
            avg !== null && {
              yAxis: avg,
              lineStyle: { color: 'rgba(245,185,85,0.6)', type: 'dashed', width: 1 },
              label: { formatter: `均值 ${fmt(avg, 2)}`, position: 'insideEndTop', color: '#f5b955', fontSize: 10 },
            },
            maxV !== null && {
              yAxis: maxV,
              lineStyle: { color: 'rgba(255,107,97,0.35)', type: 'dotted', width: 1 },
              label: { formatter: `高 ${fmt(maxV, 2)}`, position: 'insideEndTop', color: '#ff8d7c', fontSize: 10 },
            },
            minV !== null && {
              yAxis: minV,
              lineStyle: { color: 'rgba(53,211,166,0.35)', type: 'dotted', width: 1 },
              label: { formatter: `低 ${fmt(minV, 2)}`, position: 'insideEndBottom', color: '#4fe0b8', fontSize: 10 },
            },
          ].filter(Boolean),
        },
      };
      ChartKit.attachExtremes(mcapChart, [lineS], {
        dates,
        start: z.start,
        end: z.end,
        format: (v) => `${fmt(v, 2)} ${unit}`,
      });
      mcapChart.setOption(
        {
          animationDuration: 500,
          textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
          tooltip: {
            trigger: 'axis',
            backgroundColor: 'rgba(7,19,38,0.96)',
            borderColor: 'rgba(100,160,255,0.35)',
            padding: [10, 14],
            textStyle: { color: '#dcecff', fontSize: 12 },
            axisPointer: { type: 'line', lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 }, label: { show: false } },
            formatter: (params) => {
              if (!params || !params.length) return '';
              const idx = params[0].dataIndex;
              const r = rows[idx];
              if (!r) return '';
              const v = r[field];
              return (
                `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${r.date}</div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">${name}</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${v != null ? `${fmt(v, 2)} ${unit}` : '--'}</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">成交额</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(r.total_amount_yi / 1e4, 2)} 万亿</b></div>`
              );
            },
          },
          grid: { left: 62, right: 78, top: 30, bottom: 62 },
          xAxis: {
            type: 'category',
            data: dates,
            boundaryGap: true,
            axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
            axisTick: { show: false },
            axisLabel: {
              color: '#7c95b6',
              fontSize: 11,
              margin: 12,
              interval: 0,
              hideOverlap: true,
              formatter: ChartKit.monthFormatter(dates),
            },
          },
          yAxis: {
            type: 'value',
            name: unit === '%' ? '%' : '万亿',
            nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
            scale: true,
            boundaryGap: ['12%', '14%'],
            splitNumber: 3,
            axisLine: { show: false },
            axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: (v) => fmt(v, subMode === 'turnover' ? 2 : 1) },
            splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
          },
          dataZoom: ChartKit.timeZoom({
            xAxisIndex: 0,
            left: 62,
            right: 78,
            bottom: 8,
            height: 20,
            minValueSpan: vcfg.period === 'day' ? 15 : 8,
            start: z.start,
            end: z.end,
          }),
          series: [lineS],
        },
        true
      );
    }
    if (volChart) requestAnimationFrame(() => volChart.resize());
    if (mcapChart && subMode !== 'none') requestAnimationFrame(() => mcapChart.resize());
  }

  function renderPanoramaMargin(data) {
    const m = data.margin;
    const k = m.kpis;
    const kbox = $('panoMarginKpis');
    if (kbox) {
      kbox.innerHTML =
        panoKpiCard(
          '融资余额',
          `${fmt(k.rz_balance_wan_yi, 2)}<em>万亿</em>`,
          `较峰值 <span class="${signClass(k.rz_vs_peak_pct)}">${signed(k.rz_vs_peak_pct, 1)}%</span> · 20日 <span class="${signClass(k.rz_20d_pct)}">${signed(k.rz_20d_pct, 1)}%</span>`
        ) +
        panoKpiCard(
          '融券余额',
          `${fmt(k.rq_balance_yi, 1)}<em>亿</em>`,
          `占两融 ${fmt(k.rq_share_pct, 2)}% · 20日 <span class="${signClass(k.rq_20d_pct)}">${signed(k.rq_20d_pct, 1)}%</span>`
        ) +
        panoKpiCard(
          '融资买入占比',
          `${fmt(k.rz_buy_share_pct, 2)}<em>%</em>`,
          `融资净买入 <span class="${signClass(k.rz_net_buy_yi)}">${signed(k.rz_net_buy_yi, 1)}</span> 亿 · 余额5日 <span class="${signClass(k.rz_5d_pct)}">${signed(k.rz_5d_pct, 2)}%</span>`
        ) +
        panoKpiCard(
          '两融占流通市值',
          `${fmt(k.margin_to_float_pct, 2)}<em>%</em>`,
          `两融标的 ${fmtInt(data.meta && data.meta.margin_stocks)} 只（ETF ${fmtInt(data.meta && data.meta.margin_etfs)} 只）`
        ) +
        panoKpiCard(
          '风险区个股',
          `${fmtInt(k.risk_zone_count)}<em>只</em>`,
          `融资 ${fmt(k.risk_zone_rz_yi, 1)} 亿 · 占融资 ${fmt(k.risk_zone_share_pct, 1)}%`
        ) +
        panoKpiCard('ETF 两融', `${fmt(k.etf_margin_yi, 2)}<em>亿</em>`, `占两融 ${fmt(k.etf_margin_share_pct, 2)}%`);
    }
    const note = $('panoMarginNote');
    if (note) {
      note.textContent =
        `风险区口径：个股融资余额 ÷ 流通市值 ≥ 8%；ETF 两融为两融标的中的 ETF 口径；快速加/去杠杆按融资余额 5 日变化 ±3% 阈值划分，单日急跌按单日 ≤ -1.5% 标注；图中最新值胶囊展示最新余额与近 20 日变化，事件标签展示 N连增 / N连减 / 单日急跌；两融数据 T-1 日披露 · ${m.margin_date || '--'}（行情截面 ${data.market_date || '--'}）。`;
    }
    if (typeof echarts === 'undefined') return;

    const series = m.series || [];
    const dates = series.map((r) => r.date);
    const toWan = (v) => (v === null || v === undefined ? null : Math.round((Number(v) / 1e4) * 100) / 100);
    const rzWan = series.map((r) => toWan(r.rz_balance_yi));
    const rqYi = series.map((r) => (r.rq_balance_yi === null || r.rq_balance_yi === undefined ? null : Number(r.rq_balance_yi)));
    const netBuy = series.map((r) => (r.rz_net_buy_yi === null || r.rz_net_buy_yi === undefined ? null : Number(r.rz_net_buy_yi)));
    const netBuy5d = series.map((r) => (r.rz_net_buy_5d_yi === null || r.rz_net_buy_5d_yi === undefined ? null : Number(r.rz_net_buy_5d_yi)));
    const rz5d = series.map((r) => (r.rz_5d_pct === null || r.rz_5d_pct === undefined ? null : Number(r.rz_5d_pct)));
    const ratioToFloat = series.map((r) =>
      r.margin_to_float_pct === null || r.margin_to_float_pct === undefined ? null : Number(r.margin_to_float_pct)
    );
    const rzVals = rzWan.filter((v) => v !== null && Number.isFinite(v));
    const peak = rzVals.length ? Math.max(...rzVals) : 0;
    const rowByDate = new Map(series.map((r) => [r.date, r]));
    const marginEventsByDate = new Map();
    for (const e of m.events || []) {
      if (!marginEventsByDate.has(e.date)) marginEventsByDate.set(e.date, []);
      marginEventsByDate.get(e.date).push(e);
    }

    const gradPos = new echarts.graphic.LinearGradient(0, 0, 0, 1, [
      { offset: 0, color: '#ff8b62' },
      { offset: 1, color: '#ff5a61' },
    ]);
    const gradNeg = new echarts.graphic.LinearGradient(0, 1, 0, 0, [
      { offset: 0, color: '#1fbf93' },
      { offset: 1, color: '#56e4b9' },
    ]);

    // 子图 1：融资余额（万亿，左轴）+ 融券余额（亿，右轴）+ 峰值/色带/事件
    const mainChart = state.charts.panoMarginMain;
    if (mainChart) {
      const z = chartZoom(mainChart);
      const rzS = {
        id: 'panoMarginRz',
        name: '融资余额',
        type: 'line',
        data: rzWan,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#f5b955', width: 2, shadowColor: 'rgba(245,185,85,0.35)', shadowBlur: 6 },
        itemStyle: { color: '#f5b955' },
        emphasis: { disabled: true },
        z: 4,
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: 'rgba(255,107,97,0.45)', type: 'dashed', width: 1 },
          label: {
            show: true,
            position: 'insideEndTop',
            formatter: `峰值 ${fmt(peak, 2)}万亿`,
            color: '#ff9a8a',
            fontSize: 10,
            backgroundColor: 'rgba(6,17,35,0.72)',
            padding: [1, 4],
            borderRadius: 3,
          },
          data: [{ yAxis: peak }],
        },
        markArea: {
          silent: true,
          data: (m.bands || []).map((b) => {
            const down = b.type === '快速去杠杆';
            return [
              {
                xAxis: b.start,
                name: b.type,
                itemStyle: {
                  color: down ? 'rgba(255,107,97,0.10)' : 'rgba(53,211,166,0.10)',
                },
                label: {
                  show: true,
                  position: 'inside',
                  formatter: b.type,
                  color: down ? '#ffb3a8' : '#8ff0d8',
                  fontSize: 10,
                  fontWeight: 600,
                  backgroundColor: down ? 'rgba(90,25,30,0.72)' : 'rgba(16,65,55,0.72)',
                  borderColor: down ? 'rgba(255,107,97,0.55)' : 'rgba(53,211,166,0.55)',
                  borderWidth: 1,
                  borderRadius: 3,
                  padding: [1, 5],
                },
              },
              { xAxis: b.end },
            ];
          }),
        },
      };
      const rqS = {
        id: 'panoMarginRq',
        name: '融券余额',
        type: 'line',
        yAxisIndex: 1,
        data: rqYi,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#8ea7c7', width: 1.5 },
        itemStyle: { color: '#8ea7c7' },
        emphasis: { disabled: true },
        z: 3,
      };
      const marginEvtColor = (t) => (/连减$/.test(t) ? '#38c8e0' : /连增$/.test(t) ? '#ff9a62' : '#ff6b61');
      const marginEvtLabel = (color) => ({
        show: true,
        position: 'top',
        distance: 5,
        formatter: (p) => (p.data && p.data.evtType ? p.data.evtType : ''),
        color,
        fontSize: 10,
        fontWeight: 600,
        backgroundColor: 'rgba(6,17,35,0.84)',
        borderColor: color,
        borderWidth: 1,
        borderRadius: 3,
        padding: [1, 5],
      });
      const evtS = {
        id: 'panoMarginEvents',
        name: '事件',
        type: 'scatter',
        data: (m.events || []).map((e) => {
          const color = marginEvtColor(e.type);
          return {
            value: [e.date, toWan(e.value)],
            evtType: e.type,
            evtNote: e.note || '',
            itemStyle: { color, borderColor: '#0a1b33', borderWidth: 1 },
            label: marginEvtLabel(color),
          };
        }),
        symbol: 'circle',
        symbolSize: 7,
        z: 8,
        label: marginEvtLabel('#cfe2ff'),
        labelLayout: { hideOverlap: true },
        emphasis: { scale: 1.4 },
      };
      const lastDate = dates.length ? dates[dates.length - 1] : null;
      const lastRzWan = rzWan.length ? rzWan[rzWan.length - 1] : null;
      const lastRqYi = rqYi.length ? rqYi[rqYi.length - 1] : null;
      const latestRzS =
        lastDate && lastRzWan !== null
          ? {
              id: 'panoMarginRzLast',
              name: '最新融资',
              type: 'scatter',
              data: [{ value: [lastDate, lastRzWan], itemStyle: { color: '#f5b955', borderColor: '#fff3d6', borderWidth: 1.6 } }],
              symbol: 'circle',
              symbolSize: 8,
              z: 10,
              silent: true,
              label: {
                show: true,
                position: 'top',
                distance: 9,
                formatter: `融资 ${fmt(lastRzWan, 2)}万亿 ${signed(k.rz_20d_pct, 0)}%`,
                color: '#1a1205',
                fontSize: 10.5,
                fontWeight: 700,
                backgroundColor: 'rgba(245,185,85,0.95)',
                borderColor: '#ffe4ae',
                borderWidth: 1,
                borderRadius: 10,
                padding: [3, 8],
              },
            }
          : null;
      const latestRqS =
        lastDate && lastRqYi !== null
          ? {
              id: 'panoMarginRqLast',
              name: '最新融券',
              type: 'scatter',
              yAxisIndex: 1,
              data: [{ value: [lastDate, lastRqYi], itemStyle: { color: '#8ea7c7', borderColor: '#dfe9f7', borderWidth: 1.6 } }],
              symbol: 'circle',
              symbolSize: 7,
              z: 10,
              silent: true,
              label: {
                show: true,
                position: 'bottom',
                distance: 9,
                formatter: `融券 ${fmt(lastRqYi, 1)}亿 ${signed(k.rq_20d_pct, 0)}%`,
                color: '#08172e',
                fontSize: 10.5,
                fontWeight: 700,
                backgroundColor: 'rgba(142,167,199,0.95)',
                borderColor: '#c6d5ea',
                borderWidth: 1,
                borderRadius: 10,
                padding: [3, 8],
              },
            }
          : null;
      ChartKit.attachExtremes(mainChart, [rzS], {
        dates,
        start: z.start,
        end: z.end,
        format: (v) => `${fmt(v, 2)} 万亿`,
      });
      mainChart.setOption(
        {
          animationDuration: 500,
          textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
          tooltip: {
            trigger: 'axis',
            backgroundColor: 'rgba(7,19,38,0.96)',
            borderColor: 'rgba(100,160,255,0.35)',
            padding: [10, 14],
            textStyle: { color: '#dcecff', fontSize: 12 },
            axisPointer: { type: 'line', lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 }, label: { show: false } },
            formatter: (params) => {
              if (!params || !params.length) return '';
              const date = params[0].axisValue;
              const row = rowByDate.get(date);
              if (!row) return '';
              const evs = marginEventsByDate.get(date) || [];
              const evHtml = evs.length
                ? `<div style="margin-top:5px;padding-top:5px;border-top:1px solid rgba(100,150,220,0.18);color:#b9d5ff;font-size:11.5px">事件：${evs
                    .map((e) => `${escapeHtml(e.type)}${e.note ? `（${escapeHtml(e.note)}）` : ''}`)
                    .join('、')}</div>`
                : '';
              const band = (m.bands || []).find((b) => date >= b.start && date <= b.end);
              const bandHtml = band
                ? `<div style="margin-top:4px;color:${band.type === '快速去杠杆' ? '#ff9a8a' : '#7ee8cd'};font-size:11.5px">区间：${escapeHtml(band.type)}</div>`
                : '';
              return (
                `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${date}</div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融资余额</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(row.rz_balance_yi / 1e4, 2)} 万亿</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融券余额</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(row.rq_balance_yi, 1)} 亿</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融资净买入</span><b style="color:${row.rz_net_buy_yi >= 0 ? '#ff8d7c' : '#4fe0b8'};font-family:DIN Alternate,Bahnschrift,sans-serif">${signed(row.rz_net_buy_yi, 1)} 亿</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">余额5日变化</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${row.rz_5d_pct != null ? `${signed(row.rz_5d_pct, 2)}%` : '--'}</b></div>` +
                bandHtml +
                evHtml
              );
            },
          },
          grid: { left: 60, right: 78, top: 34, bottom: 40 },
          xAxis: {
            type: 'category',
            data: dates,
            boundaryGap: true,
            axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
            axisTick: { show: false },
            axisLabel: {
              color: '#7c95b6',
              fontSize: 11,
              margin: 10,
              interval: 0,
              hideOverlap: true,
              formatter: ChartKit.monthFormatter(dates),
            },
          },
          yAxis: [
            {
              type: 'value',
              name: '融资余额(万亿)',
              nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
              scale: true,
              boundaryGap: ['14%', '16%'],
              splitNumber: 4,
              axisLine: { show: false },
              axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: (v) => fmt(v, 1) },
              splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
            },
            {
              type: 'value',
              name: '融券余额(亿)',
              nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
              scale: true,
              splitNumber: 4,
              axisLine: { show: false },
              axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: (v) => fmt(v, 0) },
              splitLine: { show: false },
            },
          ],
          dataZoom: ChartKit.timeZoom({
            xAxisIndex: 0,
            left: 60,
            right: 78,
            slider: false,
            minValueSpan: 15,
            start: z.start,
            end: z.end,
          }),
          series: [rzS, rqS, latestRzS, latestRqS, evtS].filter(Boolean),
        },
        true
      );
    }

    // 子图 2：融资净买入柱 + 5日累计 + 5日变化率
    const flowChart = state.charts.panoMarginFlow;
    if (flowChart) {
      const z = chartZoom(flowChart);
      const netS = {
        id: 'panoMarginNet',
        name: '融资净买入',
        type: 'bar',
        data: netBuy,
        barMaxWidth: 8,
        itemStyle: { borderRadius: 1.5, color: (p) => (p.value >= 0 ? gradPos : gradNeg) },
        emphasis: { itemStyle: { opacity: 0.85 } },
        z: 2,
      };
      const net5S = {
        id: 'panoMarginNet5',
        name: '5日累计',
        type: 'line',
        data: netBuy5d,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#5aa9ff', width: 1.8 },
        itemStyle: { color: '#5aa9ff' },
        emphasis: { disabled: true },
        z: 4,
      };
      const rz5S = {
        id: 'panoMarginRz5',
        name: '余额5日变化率',
        type: 'line',
        yAxisIndex: 1,
        data: rz5d,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#f5b955', width: 1.5, type: 'dashed' },
        itemStyle: { color: '#f5b955' },
        emphasis: { disabled: true },
        z: 3,
      };
      ChartKit.attachExtremes(flowChart, [net5S], {
        dates,
        start: z.start,
        end: z.end,
        format: (v) => `${fmt(v, 1)} 亿`,
      });
      flowChart.setOption(
        {
          animationDuration: 500,
          textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
          legend: {
            top: 2,
            left: 4,
            itemWidth: 14,
            itemHeight: 8,
            itemGap: 16,
            icon: 'roundRect',
            textStyle: { color: '#a6bddc', fontSize: 11.5 },
            data: [
              { name: '融资净买入', itemStyle: { color: '#ff6b61' } },
              { name: '5日累计', itemStyle: { color: '#5aa9ff' } },
              { name: '余额5日变化率', itemStyle: { color: '#f5b955' } },
            ],
          },
          tooltip: {
            trigger: 'axis',
            backgroundColor: 'rgba(7,19,38,0.96)',
            borderColor: 'rgba(100,160,255,0.35)',
            padding: [10, 14],
            textStyle: { color: '#dcecff', fontSize: 12 },
            axisPointer: { type: 'line', lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 }, label: { show: false } },
            formatter: (params) => {
              if (!params || !params.length) return '';
              const date = params[0].axisValue;
              const row = rowByDate.get(date);
              if (!row) return '';
              return (
                `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${date}</div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融资净买入</span><b style="color:${row.rz_net_buy_yi >= 0 ? '#ff8d7c' : '#4fe0b8'};font-family:DIN Alternate,Bahnschrift,sans-serif">${signed(row.rz_net_buy_yi, 1)} 亿</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">5日累计净买入</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${row.rz_net_buy_5d_yi != null ? `${signed(row.rz_net_buy_5d_yi, 1)} 亿` : '--'}</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融资余额5日变化率</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${row.rz_5d_pct != null ? `${signed(row.rz_5d_pct, 2)}%` : '--'}</b></div>`
              );
            },
          },
          grid: { left: 60, right: 60, top: 50, bottom: 34 },
          xAxis: {
            type: 'category',
            data: dates,
            boundaryGap: true,
            axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
            axisTick: { show: false },
            axisLabel: {
              color: '#7c95b6',
              fontSize: 11,
              margin: 10,
              interval: 0,
              hideOverlap: true,
              formatter: ChartKit.monthFormatter(dates),
            },
          },
          yAxis: [
            {
              type: 'value',
              splitNumber: 4,
              axisLine: { show: false },
              axisLabel: { color: '#6f88a9', fontSize: 10.5 },
              splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
            },
            {
              type: 'value',
              splitNumber: 4,
              axisLine: { show: false },
              axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: (v) => `${fmt(v, 1)}%` },
              splitLine: { show: false },
            },
          ],
          dataZoom: ChartKit.timeZoom({
            xAxisIndex: 0,
            left: 60,
            right: 60,
            slider: false,
            minValueSpan: 15,
            start: z.start,
            end: z.end,
          }),
          series: [netS, net5S, rz5S],
        },
        true
      );
    }

    // 子图 3：两融占流通市值（%）
    const ratioChart = state.charts.panoMarginRatio;
    if (ratioChart) {
      const z = chartZoom(ratioChart);
      const ratioS = {
        id: 'panoMarginToFloat',
        name: '两融占流通市值',
        type: 'line',
        data: ratioToFloat,
        symbol: 'none',
        smooth: false,
        lineStyle: { color: '#38c8e0', width: 1.8 },
        itemStyle: { color: '#38c8e0' },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(56,200,224,0.22)' },
            { offset: 1, color: 'rgba(56,200,224,0)' },
          ]),
        },
        z: 3,
      };
      ChartKit.attachExtremes(ratioChart, [ratioS], {
        dates,
        start: z.start,
        end: z.end,
        format: (v) => `${fmt(v, 2)}%`,
      });
      ratioChart.setOption(
        {
          animationDuration: 500,
          textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
          tooltip: {
            trigger: 'axis',
            backgroundColor: 'rgba(7,19,38,0.96)',
            borderColor: 'rgba(100,160,255,0.35)',
            padding: [10, 14],
            textStyle: { color: '#dcecff', fontSize: 12 },
            axisPointer: { type: 'line', lineStyle: { color: 'rgba(140,190,255,0.45)', width: 1 }, label: { show: false } },
            formatter: (params) => {
              if (!params || !params.length) return '';
              const date = params[0].axisValue;
              const row = rowByDate.get(date);
              if (!row) return '';
              return (
                `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${date}</div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">两融占流通市值</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${row.margin_to_float_pct != null ? `${fmt(row.margin_to_float_pct, 2)}%` : '--'}</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">两融余额</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt((row.rz_balance_yi + row.rq_balance_yi) / 1e4, 2)} 万亿</b></div>`
              );
            },
          },
          grid: { left: 60, right: 60, top: 18, bottom: 66 },
          xAxis: {
            type: 'category',
            data: dates,
            boundaryGap: true,
            axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
            axisTick: { show: false },
            axisLabel: {
              color: '#7c95b6',
              fontSize: 11,
              margin: 12,
              interval: 0,
              hideOverlap: true,
              formatter: ChartKit.monthFormatter(dates),
            },
          },
          yAxis: {
            type: 'value',
            name: '%',
            nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
            scale: true,
            boundaryGap: ['14%', '16%'],
            splitNumber: 3,
            axisLine: { show: false },
            axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: (v) => fmt(v, 2) },
            splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
          },
          dataZoom: ChartKit.timeZoom({
            xAxisIndex: 0,
            left: 60,
            right: 60,
            bottom: 8,
            height: 20,
            minValueSpan: 15,
            start: z.start,
            end: z.end,
          }),
          series: [ratioS],
        },
        true
      );
    }
  }

  function renderPanoramaDistribution(data) {
    const box = $('panoDistRows');
    const rows = data.distribution || [];
    if (!box) return;
    if (!rows.length) {
      box.innerHTML = '<div class="pano-empty">暂无水位分布数据</div>';
      return;
    }
    const ticks = [0, 20, 40, 60, 80, 100];
    const clampP = (v) => Math.max(0, Math.min(100, Number(v) || 0));
    const cell = (label, html, cls) =>
      `<span class="dist-cell${cls ? ` ${cls}` : ''}"><span class="ds-k">${label}</span>${html}</span>`;
    box.innerHTML = rows
      .map((r) => {
        const dec = r.decimals != null ? r.decimals : 1;
        const cur = Number(r.current).toFixed(dec);
        const ticksHtml = ticks
          .map((t) => `<span class="dist-tick" style="left:${t}%"><span>${t}</span></span>`)
          .join('');
        const wp = clampP(r.window_p);
        const yp = clampP(r.year_1_p);
        const pctCell = (label, v) =>
          cell(label, `${signed(v, 1)}%`, `pct ${signClass(v)}`);
        return (
          `<div class="dist-row">` +
          `<div class="dist-metric"><span class="dist-name">${escapeHtml(r.metric)}</span>` +
          `<span class="dist-cur">${cur}<em>${escapeHtml(r.unit || '')}</em></span></div>` +
          `<div class="dist-ruler">` +
          `<span class="dist-track"></span>${ticksHtml}` +
          `<span class="dist-stem year" style="left:${yp}%"></span>` +
          `<span class="dist-stem win" style="left:${wp}%"></span>` +
          `<span class="dist-dot year" style="left:${yp}%" title="近250日分位 ${fmt(r.year_1_p, 1)}"></span>` +
          `<span class="dist-dot win" style="left:${wp}%" title="窗口分位 ${fmt(r.window_p, 1)}"></span>` +
          `</div>` +
          `<span class="dist-stats">` +
          cell('当前', `${cur}${escapeHtml(r.unit || '')}`) +
          cell('中位', `${Number(r.median).toFixed(dec)}${escapeHtml(r.unit || '')}`) +
          cell('峰值', `${Number(r.peak).toFixed(dec)}${escapeHtml(r.unit || '')}`) +
          cell('谷值', `${Number(r.trough).toFixed(dec)}${escapeHtml(r.unit || '')}`) +
          pctCell('相对中位', r.vs_median_pct) +
          pctCell('相对峰值', r.vs_peak_pct) +
          pctCell('相对谷值', r.vs_trough_pct) +
          `</span>` +
          `</div>`
        );
      })
      .join('');
  }

  function medianToBinX(v) {
    const x = Number(v);
    if (!Number.isFinite(x)) return null;
    if (x <= -10) return 0;
    if (x <= -8) return 0.5 + (x + 10) / 2;
    if (x <= -6) return 1.5 + (x + 8) / 2;
    if (x <= -4) return 2.5 + (x + 6) / 2;
    if (x <= -2) return 3.5 + (x + 4) / 2;
    if (x < 0) return 4.5 + (x + 2) / 2;
    if (x === 0) return 6;
    if (x < 2) return 6.5 + x / 2;
    if (x < 4) return 7.5 + (x - 2) / 2;
    if (x < 6) return 8.5 + (x - 4) / 2;
    if (x < 8) return 9.5 + (x - 6) / 2;
    if (x < 10) return 10.5 + (x - 8) / 2;
    return 12;
  }

  function renderPanoramaBreadth(data) {
    const bd = data && data.breadth_distribution;
    if (!bd || !bd.summary) return;
    const s = bd.summary;
    const sumBox = $('panoBreadthSummary');
    if (sumBox) {
      const stat = (label, valHtml, sub, cls) =>
        `<div class="br-stat"><span>${label}</span><b${cls ? ` class="${cls}"` : ''}>${valHtml}</b>${sub ? `<i>${sub}</i>` : ''}</div>`;
      const med = Number(s.median_pct != null ? s.median_pct : s.median_chg_pct) || 0;
      sumBox.innerHTML =
        `<div class="br-sum-title">全市场 <b>${fmtInt(s.total)}</b> 只` +
        `<span class="br-sentiment ${escapeHtml(s.sentiment_tone || 'flat')}">${escapeHtml(s.sentiment_label || '--')}</span></div>` +
        `<div class="br-sum-stats">` +
        stat('上涨', fmtInt(s.up_count), `${fmt(s.up_pct, 1)}%`, 'up') +
        stat('平盘', fmtInt(s.flat_count), `${fmt(s.flat_pct, 1)}%`) +
        stat('下跌', fmtInt(s.down_count), `${fmt(s.down_pct, 1)}%`, 'down') +
        stat('涨跌中位数', `${signed(med, 2)}%`, '', signClass(med)) +
        stat('涨停 / 跌停', `${fmtInt(s.limit_up_count)}<small> / ${fmtInt(s.limit_down_count)}</small>`, '按板块规则精准判定') +
        stat('成交额 / 总市值', `${fmt(s.amount_wan_yi, 2)}<small> / ${fmt(s.total_mcap_wan_yi, 2)} 万亿</small>`, '全A快照口径') +
        `</div>`;
    }

    const chart = state.charts.panoBreadth;
    const dist = bd.distribution || [];
    if (chart && typeof echarts !== 'undefined' && dist.length) {
      const sideColor = (side) => {
        if (side === 'up') {
          return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: '#ff8d7c' },
            { offset: 1, color: '#d24a53' },
          ]);
        }
        if (side === 'down') {
          return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: '#5ff0c4' },
            { offset: 1, color: '#1f9f7d' },
          ]);
        }
        return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
          { offset: 0, color: '#b7c9e2' },
          { offset: 1, color: '#7f97b8' },
        ]);
      };
      const labels = dist.map((d) => d.label);
      const med = Number(s.median_pct != null ? s.median_pct : s.median_chg_pct);
      const medX = medianToBinX(med);
      const breadthBox = $('panoBreadthChart');
      const breadthWidth = breadthBox ? breadthBox.clientWidth : window.innerWidth;
      const rotate = breadthWidth < 760 ? 34 : 0;
      const medSeries =
        medX === null
          ? null
          : {
              id: 'panoBreadthMedian',
              type: 'scatter',
              xAxisIndex: 1,
              yAxisIndex: 0,
              data: [[medX, 0]],
              symbol: 'none',
              silent: true,
              tooltip: { show: false },
              z: 9,
              markLine: {
                silent: true,
                symbol: 'none',
                animation: false,
                lineStyle: { color: '#f5b955', width: 1.6, type: 'dashed' },
                label: {
                  show: true,
                  position: 'insideEndTop',
                  formatter: `中位 ${signed(med, 2)}%`,
                  color: '#f5b955',
                  fontSize: 10.5,
                  fontWeight: 600,
                  backgroundColor: 'rgba(6,17,35,0.88)',
                  borderColor: 'rgba(245,185,85,0.5)',
                  borderWidth: 1,
                  borderRadius: 3,
                  padding: [1, 5],
                },
                data: [{ xAxis: medX }],
              },
            };
      chart.setOption(
        {
          animationDuration: 500,
          textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
          tooltip: {
            trigger: 'axis',
            axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(90,169,255,0.08)' } },
            backgroundColor: 'rgba(7,19,38,0.96)',
            borderColor: 'rgba(100,160,255,0.35)',
            padding: [10, 14],
            textStyle: { color: '#dcecff', fontSize: 12 },
            formatter: (ps) => {
              const p = Array.isArray(ps) ? ps[0] : ps;
              if (!p) return '';
              const d = dist[p.dataIndex];
              if (!d) return '';
              const tone = d.side === 'up' ? '#ff8d7c' : d.side === 'down' ? '#4fe0b8' : '#b7c9e2';
              return (
                `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:5px">${escapeHtml(d.label)} <span style="color:#7f97b8;font-weight:400">${escapeHtml(d.sub || '')}</span></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">家数</span><b style="color:${tone};font-family:DIN Alternate,Bahnschrift,sans-serif">${fmtInt(d.count)} 只</b></div>` +
                `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">全市场占比</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(d.share_pct, 2)}%</b></div>`
              );
            },
          },
          grid: { left: 50, right: 18, top: 34, bottom: rotate ? 64 : 40 },
          xAxis: [
            {
              type: 'category',
              data: labels,
              boundaryGap: true,
              axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
              axisTick: { show: false },
              axisLabel: {
                color: '#8aa3c4',
                fontSize: 10.5,
                margin: 10,
                interval: 0,
                rotate,
              },
            },
            {
              type: 'value',
              min: -0.5,
              max: 12.5,
              show: false,
            },
          ],
          yAxis: {
            type: 'value',
            name: '家数',
            nameTextStyle: { color: '#6f88a9', fontSize: 11, padding: [0, 0, 2, 0] },
            min: 0,
            max: (v) => Math.max(1, Math.ceil((v.max || 1) * 1.15)),
            splitNumber: 4,
            axisLine: { show: false },
            axisLabel: { color: '#6f88a9', fontSize: 10.5, formatter: (v) => fmtInt(v) },
            splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
          },
          series: [
            {
              id: 'panoBreadthBars',
              name: '家数',
              type: 'bar',
              barMaxWidth: 34,
              data: dist.map((d) => ({
                value: d.count,
                itemStyle: { color: sideColor(d.side), borderRadius: [4, 4, 0, 0] },
              })),
              label: {
                show: true,
                position: 'top',
                distance: 4,
                color: '#cfe0f7',
                fontFamily: 'DIN Alternate, Bahnschrift, sans-serif',
                fontSize: 10.5,
                formatter: (p) => (p.value > 0 ? fmtInt(p.value) : ''),
              },
              emphasis: { itemStyle: { opacity: 0.88 } },
              z: 3,
            },
            medSeries,
          ].filter(Boolean),
        },
        true
      );
    }

    const layers = $('panoBreadthLayers');
    const mode = state.panorama.breadthBucket === 'mcap' ? 'mcap' : 'amount';
    const rows = mode === 'mcap' ? bd.buckets_mcap || [] : bd.buckets_amount || [];
    const title = $('panoBreadthLayerTitle');
    if (title) title.textContent = mode === 'mcap' ? '11 档（按总市值）' : '11 档（按成交额）';
    if (layers) {
      layers.innerHTML = rows
        .map((r) => {
          const total = (Number(r.up) || 0) + (Number(r.flat) || 0) + (Number(r.down) || 0);
          const w = (n) => (total > 0 ? ((Number(n) || 0) / total) * 100 : 0);
          const seg = (cls, n, pct, label) => {
            const width = w(n);
            if (width <= 0) return '';
            const tiny = width < 12 ? ' is-tiny' : '';
            const tip = `${label} ${fmtInt(n)} 只 · ${fmt(pct, 1)}%`;
            return (
              `<span class="br-seg ${cls}${tiny}" style="width:${width.toFixed(2)}%" title="${escapeHtml(tip)}">` +
              `<span>${label} ${fmt(pct, 1)}%</span></span>`
            );
          };
          const med = Number(r.median_chg != null ? r.median_chg : r.median_pct) || 0;
          const medCls = r.count > 0 ? (med > 0 ? 'pos' : med < 0 ? 'neg' : 'muted') : 'muted';
          const barHtml =
            total > 0
              ? `<div class="br-layer-bar">` +
                seg('up', r.up, r.up_pct, '涨') +
                seg('flat', r.flat, r.flat_pct, '平') +
                seg('down', r.down, r.down_pct, '跌') +
                `</div>`
              : `<div class="br-layer-bar br-layer-empty">无个股</div>`;
          return (
            `<div class="br-layer-row">` +
            `<div class="br-layer-label"><b>${escapeHtml(r.label)}</b>` +
            `<span title="${fmtInt(r.count)}只 · 权重 ${fmt(r.weight_pct, 1)}% · 只数占比 ${fmt(r.share_pct, 1)}%">${fmtInt(r.count)}只 · 权重 ${fmt(r.weight_pct, 1)}%</span></div>` +
            barHtml +
            `<div class="br-layer-med ${medCls}">${r.count > 0 ? `${signed(med, 2)}%` : '--'}</div>` +
            `</div>`
          );
        })
        .join('');
    }

    const note = $('panoBreadthNote');
    if (note) {
      const emSource =
        bd.distribution_source === 'eastmoney'
          ? '东方财富 push2ex 涨跌分布接口 getTopicZDFenBu（23 档实时聚合为 13 档；中位数由分档线性估算）'
          : '全A快照分档计算（东财涨跌分布接口不可用时的兜底口径）';
      note.textContent =
        `涨跌分布：${emSource} · 样本 ${fmtInt(s.total)} 只 · 截面 ${bd.as_of || '--'}。` +
        `涨跌停：按板块规则（主板 10%、ST 5%、创业板/科创板 20%、北交所 30%）由全A快照 ${fmtInt(bd.layer_total)} 只精准判定（与“≥10% / ≤-10%”柱口径不同）。`;
    }
    const layersNote = $('panoLayersNote');
    if (layersNote) {
      layersNote.textContent =
        `分层结构：全A快照 ${fmtInt(bd.layer_total)} 只，成交额/总市值权重按档内合计 ÷ 全市场合计，涨跌幅中位数取档内个股中位数；分布与分层样本口径不同，互不凑数。`;
    }
  }

  function renderPanoramaLeverage(data) {
    const lev = data && data.leverage_structure;
    if (!lev || !lev.buckets) return;
    const isIndustry = state.panorama.tab === 'industry';
    const rowsAll = isIndustry ? lev.industries || [] : lev.buckets;
    const firstCol = isIndustry ? '行业' : '市值分层';
    const sub = $('panoLevSub');
    if (sub) {
      sub.textContent = isIndustry
        ? 'LEVERAGE STRUCTURE · 两融标的按一级行业分布'
        : 'LEVERAGE STRUCTURE · 两融标的按总市值分层';
    }
    const thead = $('panoLevThead');
    if (thead) {
      thead.innerHTML =
        `<tr><th>${firstCol}</th><th class="num">只数</th><th class="num">融资余额(亿)</th>` +
        `<th class="num">融券余额(亿)</th><th class="num">融资余额占比</th><th class="num">渗透率</th></tr>`;
    }
    const tbody = $('panoLevTable');
    if (tbody) {
      tbody.innerHTML = rowsAll.length
        ? rowsAll
            .map(
              (b) =>
                `<tr><td class="bucket-cell">${escapeHtml(b.bucket)}</td>` +
                `<td class="num">${fmtInt(b.count)}</td>` +
                `<td class="num">${fmt(b.rz_bal_yi, 1)}</td>` +
                `<td class="num">${fmt(b.rq_bal_yi, 1)}</td>` +
                `<td class="num">${fmt(b.rz_share_pct, 1)}%</td>` +
                `<td class="num">${fmt(b.penetration_pct, 2)}%</td></tr>`
            )
            .join('')
        : `<tr><td colspan="6" class="lev-empty-cell">行业映射暂不可用，请稍后刷新或查看市值分层分布</td></tr>`;
    }
    const sum = $('panoLevSummary');
    if (sum) {
      const s = lev.summary || {};
      const meta =
        `两融标的 ${escapeHtml(data.margin_date || '--')}（T-1 披露）· 个股 ${fmtInt(s.total_stocks)} 只 · ` +
        `融资余额合计 ${fmt(s.total_rz_wan_yi, 2)} 万亿 · 沪深北全市场口径（已剔除 ETF）`;
      if (isIndustry) {
        sum.innerHTML = rowsAll.length
          ? `融资余额集中于行业 <b>${escapeHtml(s.largest_industry || '--')}</b>；` +
            `渗透率最高行业（融资余额 ÷ 总市值）：<b>${escapeHtml(s.highest_industry_penetration || '--')}</b>。<br>` +
            `${meta} · 行业覆盖 ${fmtInt(s.industry_matched)} 只 / ${fmtInt(s.total_industries)} 个一级行业（东财 EM2016）`
          : `行业映射暂不可用（东财 F10 行业接口未返回），当前可切换查看市值分层分布。<br>${meta}`;
      } else {
        sum.innerHTML =
          `融资余额集中于 <b>${escapeHtml(s.largest_bucket || '--')}</b>；` +
          `渗透率最高（融资余额 ÷ 总市值）：<b>${escapeHtml(s.highest_penetration || '--')}</b>。<br>${meta}`;
      }
    }
    const chart = state.charts.panoLev;
    if (!chart || typeof echarts === 'undefined') return;
    const chartRows = (isIndustry ? rowsAll.slice(0, 12) : rowsAll).slice().reverse();
    if (!chartRows.length) {
      chart.clear();
      chart.setOption({
        title: {
          text: '行业映射暂不可用',
          left: 'center',
          top: 'middle',
          textStyle: { color: '#8ea7c7', fontSize: 13, fontWeight: 400 },
        },
      });
      return;
    }
    chart.setOption(
      {
        animationDuration: 500,
        textStyle: { fontFamily: 'PingFang SC, Microsoft YaHei, sans-serif' },
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(90,169,255,0.08)' } },
          backgroundColor: 'rgba(7,19,38,0.96)',
          borderColor: 'rgba(100,160,255,0.35)',
          padding: [10, 14],
          textStyle: { color: '#dcecff', fontSize: 12 },
          formatter: (ps) => {
            const p = Array.isArray(ps) ? ps[0] : ps;
            if (!p) return '';
            const b = chartRows[p.dataIndex];
            if (!b) return '';
            return (
              `<div style="font-size:12.5px;font-weight:600;color:#eef6ff;margin-bottom:6px">${escapeHtml(b.bucket)}</div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">两融标的</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmtInt(b.count)} 只</b></div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融资余额</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(b.rz_bal_yi, 1)} 亿</b></div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融券余额</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(b.rq_bal_yi, 1)} 亿</b></div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">融资余额占比</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(b.rz_share_pct, 1)}%</b></div>` +
              `<div style="display:flex;justify-content:space-between;gap:24px;line-height:20px"><span style="color:#9db6d6">渗透率</span><b style="font-family:DIN Alternate,Bahnschrift,sans-serif">${fmt(b.penetration_pct, 2)}%</b></div>`
            );
          },
        },
        grid: { left: isIndustry ? 112 : 96, right: 76, top: 14, bottom: 22 },
        xAxis: {
          type: 'value',
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: '#6f88a9', fontSize: 10.5 },
          splitLine: { lineStyle: { color: 'rgba(110,150,210,0.10)' } },
        },
        yAxis: {
          type: 'category',
          data: chartRows.map((b) => b.bucket),
          axisLine: { lineStyle: { color: 'rgba(110,150,210,0.22)' } },
          axisTick: { show: false },
          axisLabel: {
            color: '#b6c9e4',
            fontSize: 12,
            width: isIndustry ? 98 : 84,
            overflow: 'truncate',
          },
        },
        series: [
          {
            name: '融资余额',
            type: 'bar',
            barWidth: isIndustry ? 12 : 16,
            data: chartRows.map((b) => b.rz_bal_yi),
            itemStyle: {
              borderRadius: [0, 4, 4, 0],
              color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
                { offset: 0, color: 'rgba(90,169,255,0.35)' },
                { offset: 1, color: '#5aa9ff' },
              ]),
            },
            label: {
              show: true,
              position: 'right',
              color: '#cfe0f7',
              fontFamily: 'DIN Alternate, Bahnschrift, sans-serif',
              fontSize: 11,
              formatter: (p) => `${fmt(p.value, 1)}亿`,
            },
            emphasis: {
              itemStyle: {
                color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
                  { offset: 0, color: 'rgba(116,196,255,0.45)' },
                  { offset: 1, color: '#74c4ff' },
                ]),
              },
            },
          },
        ],
      },
      true
    );
  }

  function setPanoramaTab(tab) {
    state.panorama.tab = tab === 'industry' ? 'industry' : 'layer';
    document.querySelectorAll('#panoLevTabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === state.panorama.tab);
    });
    if (state.panorama.data) renderPanoramaLeverage(state.panorama.data);
    if (state.charts.panoLev) {
      requestAnimationFrame(() => state.charts.panoLev.resize());
    }
  }

  // ==================== 事件绑定与启动 ====================

  function bindEvents() {
    const picker = $('datePicker');
    if (picker) {
      const wrap = $('tmDateWrap');
      if (wrap) {
        wrap.addEventListener('click', (e) => {
          e.preventDefault();
          try {
            if (typeof picker.showPicker === 'function') picker.showPicker();
            else picker.focus();
          } catch {
            picker.focus();
          }
        });
      }
      picker.addEventListener('change', () => {
        const v = picker.value;
        if (!v) {
          syncPickerValue();
          return;
        }
        applyView(v);
      });
    }
    const liveBtn = $('liveBtn');
    if (liveBtn) {
      liveBtn.addEventListener('click', () => applyView(null));
    }

    const slider = $('pbSlider');
    slider.addEventListener('input', () => {
      state.selectedIndex = Number(slider.value);
      const list = (state.data && state.data.playback) || [];
      state.follow = state.selectedIndex >= list.length - 1;
      updatePlaybackSelection();
    });

    $('followBtn').addEventListener('click', () => {
      const list = (state.data && state.data.playback) || [];
      if (!list.length) return;
      state.selectedIndex = list.length - 1;
      state.follow = true;
      $('pbSlider').value = String(state.selectedIndex);
      updatePlaybackSelection();
    });

    const ranges = $('histRanges');
    if (ranges) {
      ranges.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-range]');
        if (!btn) return;
        // 再次点击当前范围 = 重置时间带缩放（恢复该范围全区间）
        state.history.range = btn.dataset.range;
        renderHistory(false);
      });
    }

    document.querySelectorAll('.bcard[data-kpi]').forEach((el) => {
      el.addEventListener('click', () => selectKpi(el.dataset.kpi));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectKpi(el.dataset.kpi);
        }
      });
    });

    const kpiRanges = $('kpiRanges');
    if (kpiRanges) {
      kpiRanges.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-range]');
        if (!btn) return;
        // 再次点击当前范围 = 重置时间带缩放（恢复该范围全区间）
        if (btn.dataset.range === state.kpi.range && !state.kpi.zoom) return;
        state.kpi.range = btn.dataset.range;
        state.kpi.zoom = null;
        renderKpiChart();
      });
    }

    $('openPoolBtn').addEventListener('click', openPoolModal);
    $('closePoolBtn').addEventListener('click', closePoolModal);
    const panoRefresh = $('panoRefresh');
    if (panoRefresh) {
      panoRefresh.addEventListener('click', () => {
        state.panorama.retries = 0;
        state.panorama.refreshPolls = 0;
        loadPanorama(state.view.mode === 'live');
      });
    }
    const panoTabs = $('panoLevTabs');
    if (panoTabs) {
      panoTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-tab]');
        if (!btn) return;
        setPanoramaTab(btn.dataset.tab);
      });
    }
    const volDefault = { period: 'day', range: 'all', compare: 'current', sub: 'mcap' };
    const syncVolSelects = () => {
      const cfg = state.panorama.vol;
      if ($('panoVolPeriod')) $('panoVolPeriod').value = cfg.period;
      if ($('panoVolRange')) $('panoVolRange').value = cfg.range;
      if ($('panoVolCompare')) $('panoVolCompare').value = cfg.compare;
      if ($('panoVolSub')) $('panoVolSub').value = cfg.sub;
    };
    const bindVolSelect = (id, key, resetOnChange) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', () => {
        state.panorama.vol[key] = el.value;
        const data = state.panorama.data;
        if (data && data.volume) renderPanoramaVolume(data, resetOnChange);
      });
    };
    bindVolSelect('panoVolPeriod', 'period', true);
    bindVolSelect('panoVolRange', 'range', true);
    bindVolSelect('panoVolCompare', 'compare', false);
    bindVolSelect('panoVolSub', 'sub', false);
    const volReset = $('panoVolReset');
    if (volReset) {
      volReset.addEventListener('click', () => {
        state.panorama.vol = { ...volDefault };
        syncVolSelects();
        const data = state.panorama.data;
        if (data && data.volume) renderPanoramaVolume(data, true);
      });
    }
    const breadthTabs = $('panoBreadthTabs');
    if (breadthTabs) {
      breadthTabs.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-bucket]');
        if (!btn) return;
        const bucket = btn.dataset.bucket === 'mcap' ? 'mcap' : 'amount';
        state.panorama.breadthBucket = bucket;
        breadthTabs.querySelectorAll('button[data-bucket]').forEach((b) => {
          b.classList.toggle('active', b.dataset.bucket === bucket);
        });
        if (state.panorama.data) renderPanoramaBreadth(state.panorama.data);
      });
    }
    $('poolModal').addEventListener('click', (e) => {
      if (e.target === $('poolModal')) closePoolModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('poolModal').hidden) closePoolModal();
    });
  }

  function start() {
    installSkeletons();
    initCharts();
    bindEvents();
    loadView(initialDateFromUrl(), { initial: true });
    loadStats();
    state.timer = setInterval(() => {
      if (document.hidden) return;
      if (state.view.mode === 'live' && !state.view.loading) loadData();
      if (Date.now() - state.statsAt > 30000) loadStats();
    }, 30000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.view.mode === 'live' && !state.view.loading) {
        loadData();
        maybeLoadPanorama(false);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
