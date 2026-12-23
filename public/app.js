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
    charts: { donut: null, pie: null, pb: null, hist: null, kpi: null },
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
      if (!document.hidden && state.view.mode === 'live' && !state.view.loading) loadData();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
