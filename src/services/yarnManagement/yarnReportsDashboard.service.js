/**
 * Slim yarn-reports dashboard.
 *
 * One payload covers Yarn Demand, Live Inventory, Yarn Stock Report,
 * PO Analytics, and Yarn Analytics. Live inventory and demand ignore the
 * date range. The other three use it. The stock report is the cached
 * row builder, then reduced to totals. Full shade rows are not returned.
 */

import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import { getIstNow, toIstDateKey } from '../../utils/istPeriod.util.js';
import { YarnPurchaseOrder, YarnTransaction } from '../../models/index.js';
import { getYarnIssuePendingSummary } from '../production/yarnIssuePendingSummary.service.js';
import { getYarnInventoriesSummary } from './yarnInventory.service.js';
import { getYarnReportByDateRange } from './yarnReport.service.js';
import {
  getPoAnalytics,
  getTransactionAnalytics,
  parseLocalDateForReport,
} from './yarnReportAnalytics.service.js';
import { getYarnReportSnapshotBounds } from './yarnSnapshotBounds.service.js';
import {
  emptyYarnDashboard,
  shapeDemand,
  shapeInventory,
  shapePo,
  shapeStock,
  shapeTransactions,
} from './yarnReportsDashboard.shape.js';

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
 * Shifts a YYYY-MM-DD key by calendar days.
 * @param {string} iso
 * @param {number} days
 * @returns {string}
 */
const shiftIsoDate = (iso, days) => {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/**
 * Resolves the dashboard window. Defaults to the current IST month through today.
 * @param {{ from?: string, to?: string }} query
 * @returns {{ from: string, to: string, todayKey: string }}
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

  return { from, to, todayKey: now.todayKey };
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
    logger.warn(`[yarn-reports-dashboard] ${name} failed: ${message}`);
    return { name, error: message };
  }
};

/**
 * Stock report window. Closing cannot pass the latest snapshot.
 * When the requested start is after every snapshot, fall back to the last 30 snapshot days.
 * @param {string} from
 * @param {string} to
 * @returns {Promise<{ usedFrom: string, usedTo: string, requestedFrom: string, requestedTo: string }>}
 */
const resolveStockWindow = async (from, to) => {
  const bounds = await getYarnReportSnapshotBounds();
  const latest = bounds.latestSnapshotDate;
  const endMax = bounds.datePicker?.endMax || latest;
  if (!latest || !endMax) {
    throw new Error('No yarn closing snapshots exist yet.');
  }

  let usedFrom = from;
  let usedTo = to > endMax ? endMax : to;
  const openingKey = shiftIsoDate(usedFrom, -1);
  if (usedTo < usedFrom || openingKey > latest) {
    usedTo = endMax;
    usedFrom = shiftIsoDate(usedTo, -29);
    const startMin = bounds.datePicker?.startMin;
    if (startMin && usedFrom < startMin) usedFrom = startMin;
    if (usedFrom > usedTo) usedFrom = usedTo;
  }

  return { usedFrom, usedTo, requestedFrom: from, requestedTo: to };
};

/**
 * Local day bounds, same parser PO Analytics and Yarn Analytics use.
 * @param {string} from
 * @param {string} to
 * @returns {{ start: Date, end: Date }}
 */
const localBounds = (from, to) => {
  const start = parseLocalDateForReport(from);
  const end = parseLocalDateForReport(to);
  start.setHours(0, 0, 0, 0);
  end.setHours(23, 59, 59, 999);
  return { start, end };
};

/**
 * How many non-draft POs were created, and how many transactions were posted, in the window.
 * @param {string} from
 * @param {string} to
 * @returns {Promise<{ poCount: number, txCount: number }>}
 */
const countActivity = async (from, to) => {
  const { start, end } = localBounds(from, to);
  const [poCount, txCount] = await Promise.all([
    YarnPurchaseOrder.countDocuments({
      createDate: { $gte: start, $lte: end },
      currentStatus: { $ne: 'draft' },
    }),
    YarnTransaction.countDocuments({ transactionDate: { $gte: start, $lte: end } }),
  ]);
  return { poCount, txCount };
};

/**
 * Latest IST day that has a yarn PO or a yarn transaction, not after today.
 * @returns {Promise<string|null>}
 */
const latestActivityKey = async () => {
  const [po, tx] = await Promise.all([
    YarnPurchaseOrder.findOne({ currentStatus: { $ne: 'draft' } })
      .sort({ createDate: -1 })
      .select('createDate')
      .lean(),
    YarnTransaction.findOne().sort({ transactionDate: -1 }).select('transactionDate').lean(),
  ]);
  const instants = [po?.createDate, tx?.transactionDate].filter((value) => value instanceof Date);
  if (!instants.length) return null;
  const latest = instants.reduce((left, right) => (left > right ? left : right));
  const key = toIstDateKey(latest);
  const today = getIstNow().todayKey;
  return key > today ? today : key;
};

/**
 * PO Analytics and Yarn Analytics follow the selected dates.
 * When that window has no POs and no transactions, use the latest 30 days that do.
 * @param {{ from: string, to: string }} range
 * @returns {Promise<{ from: string, to: string, requestedFrom: string, requestedTo: string, shifted: boolean }>}
 */
const resolveActivityWindow = async (range) => {
  const requested = {
    from: range.from,
    to: range.to,
    requestedFrom: range.from,
    requestedTo: range.to,
    shifted: false,
  };
  const activity = await countActivity(range.from, range.to);
  if (activity.poCount > 0 || activity.txCount > 0) return requested;

  const end = await latestActivityKey();
  if (!end) return requested;
  let from = shiftIsoDate(end, -29);
  if (from > end) from = end;
  return {
    from,
    to: end,
    requestedFrom: range.from,
    requestedTo: range.to,
    shifted: from !== range.from || end !== range.to,
  };
};

/**
 * Loads every panel in parallel and keeps going when one of them fails.
 * @param {ReturnType<typeof resolveRange>} range
 * @param {{ from: string, to: string }} activity
 * @returns {Promise<object>}
 */
const loadDashboard = async (range, activity) => {
  const [inventory, demand, po, transactions, stock] = await Promise.all([
    panel('inventory', () => getYarnInventoriesSummary()),
    panel('demand', () => getYarnIssuePendingSummary()),
    panel('po', () =>
      getPoAnalytics({
        startDate: activity.from,
        endDate: activity.to,
        dateMode: 'created',
        includeDraft: false,
      })
    ),
    panel('transactions', () =>
      getTransactionAnalytics({ startDate: activity.from, endDate: activity.to })
    ),
    panel('stock', async () => {
      const window = await resolveStockWindow(activity.from, activity.to);
      const report = await getYarnReportByDateRange({
        startDate: window.usedFrom,
        endDate: window.usedTo,
      });
      return shapeStock(report, window);
    }),
  ]);

  const base = emptyYarnDashboard();
  const errors = [inventory, demand, po, transactions, stock]
    .filter((item) => item.error)
    .map((item) => ({ panel: item.name, message: item.error }));

  if (inventory.value) base.inventory = shapeInventory(inventory.value);
  if (demand.value) base.demand = shapeDemand(demand.value);
  if (po.value) base.po = shapePo(po.value);
  if (transactions.value) base.transactions = shapeTransactions(transactions.value);
  if (stock.value) base.stock = stock.value;

  return {
    generatedAt: new Date().toISOString(),
    range: { from: range.from, to: range.to, todayKey: range.todayKey, timezone: 'Asia/Kolkata' },
    appliedRange: activity,
    errors,
    ...base,
  };
};

/**
 * Yarn reports dashboard for a date window.
 * A payload with a failed panel is not stored.
 * @param {{ from?: string, to?: string }} [query]
 * @returns {Promise<object>}
 */
export const getYarnReportsDashboard = async (query = {}) => {
  const range = resolveRange(query);
  const cacheKey = `${range.from}|${range.to}`;
  const cached = cache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && nowMs - cached.timestamp < CACHE_TTL_MS) {
    return { ...cached.data, cached: true, cacheAgeMs: nowMs - cached.timestamp };
  }

  const activity = await resolveActivityWindow(range);
  const data = await loadDashboard(range, activity);
  if (!data.errors.length) {
    cache.set(cacheKey, { data, timestamp: nowMs });
  }
  return { ...data, cached: false, cacheAgeMs: 0 };
};
