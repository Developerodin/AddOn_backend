/**
 * Slim vendor-reports dashboard.
 *
 * One payload covers Vendor daily production summary and Vendor Report.
 * Daily numbers are the cached month matrix, reduced to the selected days.
 * Invoice numbers walk the same lot rows as Vendor Report, then keep totals
 * and a short top-N. The full invoice page is not returned.
 */

import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import { getIstNow } from '../../utils/istPeriod.util.js';
import { getVendorDailyProductionSummary } from '../production/vendorDailyProductionSummary.service.js';
import { collectVendorInvoiceRows } from './vendorInvoiceReport.service.js';
import { emptyVendorDashboard, shapeInvoice, shapeVendorDaily } from './vendorReportsDashboard.shape.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 62;
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

/**
 * Inclusive day count between two YYYY-MM-DD keys.
 * @param {string} from
 * @param {string} to
 * @returns {number}
 */
const daySpan = (from, to) => {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000) + 1;
};

/**
 * Year/month pairs touched by an inclusive date range.
 * @param {string} from
 * @param {string} to
 * @returns {Array<{ year: number, month: number }>}
 */
const monthsInRange = (from, to) => {
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const endYear = Number(to.slice(0, 4));
  const endMonth = Number(to.slice(5, 7));
  const months = [];
  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push({ year, month });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return months;
};

/**
 * Resolves the dashboard window. Defaults to the current IST month through today.
 * @param {{ from?: string, to?: string }} query
 * @returns {{ from: string, to: string, todayKey: string, months: Array<{ year: number, month: number }> }}
 */
const resolveRange = (query = {}) => {
  const now = getIstNow();
  const monthStart = `${now.year}-${String(now.month).padStart(2, '0')}-01`;
  const from = query.from ? String(query.from) : monthStart;
  const to = query.to ? String(query.to) : now.todayKey;

  if (!DATE_RE.test(from) || !DATE_RE.test(to)) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'from and to must be YYYY-MM-DD');
  }
  if (from > to) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'from must be on or before to');
  }
  if (to > now.todayKey) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'to cannot be after today (IST)');
  }
  if (daySpan(from, to) > MAX_SPAN_DAYS) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Date range cannot exceed ${MAX_SPAN_DAYS} days`);
  }

  return { from, to, todayKey: now.todayKey, months: monthsInRange(from, to) };
};

/**
 * Runs one panel and records a short error instead of failing the dashboard.
 * @template T
 * @param {string} name
 * @param {() => Promise<T>} load
 * @returns {Promise<{ name: string, value?: T, error?: string }>}
 */
const panel = async (name, load) => {
  try {
    return { name, value: await load() };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load';
    logger.warn(`[vendor-reports-dashboard] ${name} failed: ${message}`);
    return { name, error: message };
  }
};

/**
 * Loads both reports and keeps going when one of them fails.
 * @param {ReturnType<typeof resolveRange>} range
 * @returns {Promise<object>}
 */
const loadDashboard = async (range) => {
  const [dailyReports, invoiceRows] = await Promise.all([
    panel('daily', () =>
      Promise.all(range.months.map((month) => getVendorDailyProductionSummary(month)))
    ),
    panel('invoice', () => collectVendorInvoiceRows({ from: range.from, to: range.to })),
  ]);

  const base = emptyVendorDashboard();
  const errors = [dailyReports, invoiceRows]
    .filter((item) => item.error)
    .map((item) => ({ panel: item.name, message: item.error }));

  if (dailyReports.value) base.daily = shapeVendorDaily(dailyReports.value, range.from, range.to);
  if (invoiceRows.value) base.invoice = shapeInvoice(invoiceRows.value);

  return {
    generatedAt: new Date().toISOString(),
    range: { from: range.from, to: range.to, todayKey: range.todayKey, timezone: 'Asia/Kolkata' },
    errors,
    ...base,
  };
};

/**
 * Vendor reports dashboard for a date window.
 * A payload with a failed panel is not stored.
 * @param {{ from?: string, to?: string }} [query]
 * @returns {Promise<object>}
 */
export const getVendorReportsDashboard = async (query = {}) => {
  const range = resolveRange(query);
  const cacheKey = `${range.from}|${range.to}`;
  const cached = cache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && nowMs - cached.timestamp < CACHE_TTL_MS) {
    return { ...cached.data, cached: true, cacheAgeMs: nowMs - cached.timestamp };
  }

  const data = await loadDashboard(range);
  if (!data.errors.length) {
    cache.set(cacheKey, { data, timestamp: nowMs });
  }
  return { ...data, cached: false, cacheAgeMs: 0 };
};
