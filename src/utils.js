'use strict';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function round(n, d = 2) {
  const p = Math.pow(10, d);
  return Math.round((Number(n) || 0) * p) / p;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dateStrOf(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 日期字符串按自然月偏移（如 shiftMonth('2026-12-23', -1) => '2026-11-23'） */
function shiftMonth(dateStr, delta) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const targetMonth = new Date(Date.UTC(y, m - 1 + delta, 1));
  const ty = targetMonth.getUTCFullYear();
  const tm = targetMonth.getUTCMonth();
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${pad2(tm + 1)}-${pad2(Math.min(d, lastDay))}`;
}

/** 返回以北京时间表示的 Date */
function nowShanghai() {
  const now = new Date();
  return new Date(now.getTime() + (now.getTimezoneOffset() + 480) * 60000);
}

function formatDateTime(d) {
  return `${dateStrOf(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function hhmmOf(d) {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toMin(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

function prevTradeDate(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  do {
    d.setDate(d.getDate() - 1);
  } while (d.getDay() === 0 || d.getDay() === 6);
  return dateStrOf(d);
}

module.exports = {
  pad2,
  round,
  clamp,
  sleep,
  dateStrOf,
  shiftMonth,
  nowShanghai,
  formatDateTime,
  hhmmOf,
  toMin,
  prevTradeDate,
};
