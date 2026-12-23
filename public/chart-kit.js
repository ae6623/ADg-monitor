/*
 * chart-kit.js —— 图表通用组件（ECharts 5）
 *
 * 统一封装项目里的图表规范，避免"忘加"：
 *   1. ChartKit.timeZoom(opts)                 底部时间带（dataZoom：滚轮/拖动缩放 + 滑块）
 *   2. ChartKit.attachExtremes(chart, series)  折线图「顶底数值」标注（仅最高/最低两点，随缩放自动重算）
 *   3. ChartKit.monthFormatter(dates)          X 轴按月去重显示标签
 *
 * 约定：所有折线图都必须同时使用 attachExtremes；所有时间序列图都必须使用 timeZoom（或显式传 slider:false 说明原因）。
 */
window.ChartKit = (function () {
  'use strict';

  const COLORS = {
    max: '#ff6b61', // 最高（红）
    min: '#35d3a6', // 最低（绿）
  };

  function clampPct(v, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, n));
  }

  /**
   * 底部时间带组件：inside（滚轮/拖动平移缩放）+ slider（手柄拖拽）
   * @param {Object} opts
   *   xAxisIndex   number | number[]，默认 0
   *   left/right   与 grid 对齐的左右留白（px），默认 46 / 20
   *   bottom       距离容器底部（px），默认 12
   *   height       滑块高度，默认 22
   *   start / end  初始缩放百分比（0-100），默认 0 / 100
   *   minValueSpan 最小保留类目数，默认 12
   *   inside       是否启用内置缩放（滚轮/拖拽），默认 true
   *   slider       是否显示底部滑块，默认 true
   */
  function timeZoom(opts) {
    const o = opts || {};
    const xAxisIndex = o.xAxisIndex != null ? o.xAxisIndex : 0;
    const start = clampPct(o.start, 0);
    const end = clampPct(o.end, 100);
    const left = o.left != null ? o.left : 46;
    const right = o.right != null ? o.right : 20;
    const bottom = o.bottom != null ? o.bottom : 12;
    const height = o.height != null ? o.height : 22;
    const minValueSpan = o.minValueSpan != null ? o.minValueSpan : 12;
    const list = [];

    if (o.inside !== false) {
      list.push({
        type: 'inside',
        xAxisIndex,
        start,
        end,
        minValueSpan,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
      });
    }
    if (o.slider !== false) {
      list.push({
        type: 'slider',
        xAxisIndex,
        start,
        end,
        height,
        bottom,
        left,
        right,
        showDetail: false,
        brushSelect: false,
        minValueSpan,
        borderColor: 'rgba(100,155,235,0.22)',
        backgroundColor: 'rgba(8,20,38,0.72)',
        fillerColor: 'rgba(74,157,255,0.16)',
        dataBackground: {
          lineStyle: { color: 'rgba(110,160,230,0.35)', width: 1 },
          areaStyle: { color: 'rgba(70,130,220,0.12)' },
        },
        selectedDataBackground: {
          lineStyle: { color: '#6db5ff', width: 1 },
          areaStyle: { color: 'rgba(74,157,255,0.24)' },
        },
        handleStyle: {
          color: '#0b1e38',
          borderColor: '#6db5ff',
          borderWidth: 2,
          shadowBlur: 8,
          shadowColor: 'rgba(90,169,255,0.55)',
        },
        moveHandleSize: 0,
        emphasis: {
          handleStyle: { borderColor: '#a9d5ff' },
        },
      });
    }
    return list;
  }

  /** 计算可见窗口内所有折线序列的全局最高/最低点 */
  function computeMarks(series, opts) {
    const dates = opts.dates || [];
    const format = typeof opts.format === 'function' ? opts.format : function (v) { return String(v); };
    const start = clampPct(opts.start, 0);
    const end = clampPct(opts.end, 100);
    const skipZero = Boolean(opts.skipZero);
    const marks = series.map(function () { return null; });
    let max = null;
    let min = null;

    series.forEach(function (s, si) {
      if (!s) return;
      // 只标注折线（柱状/饼图等不算「折线图」）
      if (s.type && s.type !== 'line') return;
      const data = s.data || [];
      const len = data.length;
      if (!len) return;
      const from = Math.max(0, Math.floor(((len - 1) * start) / 100));
      const to = Math.min(len - 1, Math.ceil(((len - 1) * end) / 100));
      for (let di = from; di <= to; di++) {
        const raw = data[di];
        const v = raw && typeof raw === 'object' ? raw.value : raw;
        if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) continue;
        const n = Number(v);
        if (skipZero && n === 0) continue;
        if (!max || n > max.value) max = { si: si, di: di, value: n };
        if (!min || n < min.value) min = { si: si, di: di, value: n };
      }
    });

    if (!max || !min) return marks;

    const pointAt = function (pt, kind) {
      const isMax = kind === 'max';
      const color = isMax
        ? opts.maxColor || COLORS.max
        : opts.minColor || COLORS.min;
      const xValue = dates[pt.di] !== undefined ? dates[pt.di] : pt.di;
      return {
        name: isMax ? '最高' : '最低',
        coord: [xValue, pt.value],
        value: pt.value,
        symbol: 'circle',
        symbolSize: 7,
        itemStyle: {
          color: color,
          borderColor: 'rgba(255,255,255,0.8)',
          borderWidth: 1,
          shadowBlur: 8,
          shadowColor: color,
        },
        label: {
          show: true,
          position: isMax ? 'top' : 'bottom',
          distance: 7,
          formatter: (isMax ? '最高 ' : '最低 ') + format(pt.value),
          color: color,
          fontSize: 11,
          fontWeight: 600,
          fontFamily: 'DIN Alternate, Bahnschrift, PingFang SC, sans-serif',
          backgroundColor: 'rgba(6,17,35,0.84)',
          borderColor: color,
          borderWidth: 1,
          borderRadius: 4,
          padding: [2, 5],
        },
      };
    };

    const add = function (pt, kind) {
      if (!marks[pt.si]) {
        marks[pt.si] = { silent: true, animation: false, data: [] };
      }
      marks[pt.si].data.push(pointAt(pt, kind));
    };

    add(max, 'max');
    // 最高与最低是同一个点时只标一次，避免文字重叠
    if (!(min.si === max.si && min.di === max.di)) add(min, 'min');
    return marks;
  }

  /** 把 marks 写回 series（总是清掉旧标注，保证重绘干净） */
  function applyMarks(series, marks) {
    return series.map(function (s, i) {
      const id = s.id || 'ck-series-' + i;
      s.id = id;
      s.markPoint = marks[i] || { silent: true, data: [] };
      return { id: id, markPoint: s.markPoint };
    });
  }

  /**
   * 给折线图加「顶底数值」标注（仅最高/最低点），并在时间带缩放后自动按可见范围重算
   * @param {Object} chart   echarts 实例
   * @param {Array}  series  series 数组（会补充 markPoint）
   * @param {Object} opts
   *   dates      X 轴类目数组（必须）
   *   start/end  初始缩放百分比（与 timeZoom 保持一致），默认 0 / 100
   *   format     数值格式化函数 (value) => string
   *   maxColor / minColor  标记颜色，默认红/绿
   *   skipZero   是否忽略 0 值（分时图用，避免无成交分钟拉低）
   * @returns {Array} 原 series 数组
   */
  function attachExtremes(chart, series, opts) {
    const o = opts || {};
    const dates = o.dates || [];
    const baseOpts = {
      dates: dates,
      start: clampPct(o.start, 0),
      end: clampPct(o.end, 100),
      format: o.format,
      maxColor: o.maxColor,
      minColor: o.minColor,
      skipZero: o.skipZero,
    };

    const marks = computeMarks(series, baseOpts);
    series.forEach(function (s, i) {
      if (!s) return;
      s.id = s.id || 'ck-series-' + i;
      s.markPoint = marks[i] || { silent: true, data: [] };
    });

    if (chart) {
      chart.__chartKitExtremes = { series: series, opts: baseOpts };
      if (!chart.__chartKitZoomBound && typeof chart.on === 'function') {
        chart.__chartKitZoomBound = true;
        chart.on('datazoom', function () {
          const meta = chart.__chartKitExtremes;
          if (!meta) return;
          let dz = null;
          try {
            const opt = chart.getOption();
            dz = opt && opt.dataZoom && opt.dataZoom[0];
          } catch (e) {
            dz = null;
          }
          if (!dz) return;
          const zoomOpts = Object.assign({}, meta.opts, {
            start: typeof dz.start === 'number' ? dz.start : meta.opts.start,
            end: typeof dz.end === 'number' ? dz.end : meta.opts.end,
          });
          const next = computeMarks(meta.series, zoomOpts);
          chart.setOption({ series: applyMarks(meta.series, next) }, false);
        });
      }
    }
    return series;
  }

  /**
   * X 轴类目按月去重显示标签（避免 260 个交易日标签密集重复）
   * 用「每月第一个交易日」集合判断，不依赖 index，缩放后也不会重复显示同月标签
   */
  function monthFormatter(dates) {
    const list = dates || [];
    const firstDays = new Set();
    for (let i = 0; i < list.length; i++) {
      const cur = String(list[i]).slice(0, 7);
      const prev = i > 0 ? String(list[i - 1]).slice(0, 7) : '';
      if (i === 0 || cur !== prev) firstDays.add(String(list[i]));
    }
    return function (value) {
      const key = String(value);
      return firstDays.has(key) ? key.slice(0, 7) : '';
    };
  }

  return {
    version: '1.0.0',
    COLORS: COLORS,
    timeZoom: timeZoom,
    attachExtremes: attachExtremes,
    monthFormatter: monthFormatter,
    _computeMarks: computeMarks,
  };
})();
