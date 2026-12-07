/**
 * Slim production-reports dashboard.
 *
 * One payload covers the seven Reports → Production screens. Heavy reports
 * (daily output, backlog, knitting buckets) are reused from their cached
 * loaders and then reduced to totals, series, and a short top-N. Order
 * tracker, machine planning, warehouse, and vendor pending are single
 * aggregations. The full order-summary and core-report row builders are not
 * called — those materialise every order and every factory code.
 */

import httpStatus from 'http-status';
import { ProductionOrder, MachineOrderAssignment } from '../../models/production/index.js';
import Machine from '../../models/machine.model.js';
import WarehouseInventory from '../../models/whms/warehouseInventory.model.js';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import { getIstNow, istMidnightUtc } from '../../utils/istPeriod.util.js';
import { getKnittingPendingBuckets } from './knittingPendingBuckets.service.js';
import { getDailyProductionSummary } from './dailyProductionSummary.service.js';
import { getBacklogReport } from './backlogReport.service.js';
import { loadInwardPendingByFactory, loadVendorPoPending } from './coreReportSources.js';
import {
  cachedRead,
  ProductionCacheResource,
  ProductionCacheTtl,
} from './productionCache.helper.js';
import {
  emptyDashboardSections,
  shapeBacklog,
  shapeBuckets,
  shapeDaily,
  toNumber,
  TOP_NEEDLES,
  TOP_VENDORS,
} from './productionReportsDashboard.shape.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 62;
const CLOSED_ORDER_STATUSES = new Set(['Completed', 'Cancelled']);
const LIVE_QUEUE = ['Pending', 'In Progress'];

/**
 * Adds one calendar day to a YYYY-MM-DD key.
 * @param {string} iso
 * @returns {string}
 */
const nextDayKey = (iso) => {
  const [year, month, day] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
};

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
 * @returns {{ from: string, to: string, fromInstant: Date, toExclusive: Date, todayKey: string, months: Array<{ year: number, month: number }> }}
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

  const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
  const toNext = nextDayKey(to);
  const [toYear, toMonth, toDay] = toNext.split('-').map(Number);

  return {
    from,
    to,
    fromInstant: istMidnightUtc(fromYear, fromMonth, fromDay),
    toExclusive: istMidnightUtc(toYear, toMonth, toDay),
    todayKey: now.todayKey,
    months: monthsInRange(from, to),
  };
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
    logger.warn(`[production-reports-dashboard] ${name} failed: ${message}`);
    return { name, error: message };
  }
};

/**
 * Turns a $group facet into sorted name/value slices.
 * @param {Array<{ _id?: string, count?: number }>} rows
 * @returns {Array<{ name: string, value: number }>}
 */
const countSlices = (rows) =>
  (rows || [])
    .map((row) => ({ name: String(row._id || 'Unknown'), value: toNumber(row.count) }))
    .filter((row) => row.value > 0)
    .sort((a, b) => b.value - a.value);

/**
 * Live order mix plus how many orders were opened inside the range.
 * One collection scan via $facet.
 * @param {{ fromInstant: Date, toExclusive: Date }} range
 * @returns {Promise<object>}
 */
const loadOrderTracker = async (range) => {
  const [facet] = await ProductionOrder.aggregate([
    {
      $facet: {
        byStatus: [{ $group: { _id: { $ifNull: ['$status', 'Unknown'] }, count: { $sum: 1 } } }],
        byPriority: [{ $group: { _id: { $ifNull: ['$priority', 'Unknown'] }, count: { $sum: 1 } } }],
        byFloor: [{ $group: { _id: { $ifNull: ['$currentFloor', 'Unassigned'] }, count: { $sum: 1 } } }],
        opened: [
          { $match: { createdAt: { $gte: range.fromInstant, $lt: range.toExclusive } } },
          { $count: 'count' },
        ],
        total: [{ $count: 'count' }],
      },
    },
  ]);

  const byStatus = countSlices(facet?.byStatus);
  const total = toNumber(facet?.total?.[0]?.count);
  const open = byStatus
    .filter((row) => !CLOSED_ORDER_STATUSES.has(row.name))
    .reduce((sum, row) => sum + row.value, 0);

  return {
    total,
    open,
    openedInRange: toNumber(facet?.opened?.[0]?.count),
    byStatus,
    byPriority: countSlices(facet?.byPriority),
    byFloor: countSlices(facet?.byFloor).slice(0, 12),
  };
};

/**
 * Machine catalog plus live queue lines. One pass over assignments.
 * @returns {Promise<object>}
 */
const loadPlanning = async () => {
  const [statusRows, [queue]] = await Promise.all([
    Machine.aggregate([{ $group: { _id: { $ifNull: ['$status', 'Unknown'] }, count: { $sum: 1 } } }]),
    MachineOrderAssignment.aggregate([
      { $match: { isActive: { $ne: false } } },
      {
        $project: {
          activeNeedle: { $ifNull: ['$activeNeedle', 'Unknown'] },
          items: { $ifNull: ['$productionOrderItems', []] },
        },
      },
      {
        $project: {
          activeNeedle: 1,
          running: {
            $size: {
              $filter: {
                input: '$items',
                as: 'item',
                cond: { $eq: [{ $ifNull: ['$$item.status', 'Pending'] }, 'In Progress'] },
              },
            },
          },
          queued: {
            $size: {
              $filter: {
                input: '$items',
                as: 'item',
                cond: {
                  $and: [
                    { $ne: ['$$item.priority', null] },
                    { $in: [{ $ifNull: ['$$item.status', 'Pending'] }, LIVE_QUEUE] },
                  ],
                },
              },
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          machines: { $sum: 1 },
          withQueue: { $sum: { $cond: [{ $gt: ['$queued', 0] }, 1, 0] } },
          withRunning: { $sum: { $cond: [{ $gt: ['$running', 0] }, 1, 0] } },
          runningLines: { $sum: '$running' },
          queuedLines: { $sum: '$queued' },
          needles: { $push: { needle: '$activeNeedle', queued: '$queued' } },
        },
      },
    ]),
  ]);

  const byStatus = countSlices(statusRows);
  const needleMap = new Map();
  for (const row of queue?.needles || []) {
    if (!row.queued) continue;
    needleMap.set(row.needle, (needleMap.get(row.needle) || 0) + row.queued);
  }
  const byNeedle = [...needleMap.entries()]
    .map(([needle, lines]) => ({ needle, lines }))
    .sort((a, b) => b.lines - a.lines)
    .slice(0, TOP_NEEDLES);

  return {
    machines: byStatus.reduce((sum, row) => sum + row.value, 0),
    byStatus,
    assignments: toNumber(queue?.machines),
    withQueue: toNumber(queue?.withQueue),
    withRunning: toNumber(queue?.withRunning),
    queuedLines: toNumber(queue?.queuedLines),
    runningLines: toNumber(queue?.runningLines),
    byNeedle,
  };
};

/**
 * Warehouse on-hand plus the vendor/inward totals the Core Report footer sums.
 * @returns {Promise<object>}
 */
const loadCore = async () => {
  const [[stock], inwardMap, vendorPo] = await Promise.all([
    WarehouseInventory.aggregate([
      { $group: { _id: null, qty: { $sum: { $ifNull: ['$totalQuantity', 0] } } } },
    ]),
    loadInwardPendingByFactory(),
    loadVendorPoPending(),
  ]);

  let inwardPending = 0;
  for (const qty of inwardMap.values()) inwardPending += toNumber(qty);

  let inTransit = 0;
  for (const qty of vendorPo.inTransitByProduct.values()) inTransit += toNumber(qty);

  const vendorMap = new Map();
  for (const byVendor of vendorPo.pendingByProductVendor.values()) {
    for (const [vendor, qty] of byVendor) {
      vendorMap.set(vendor, (vendorMap.get(vendor) || 0) + toNumber(qty));
    }
  }
  const ranked = [...vendorMap.entries()]
    .map(([vendor, qty]) => ({ vendor, qty }))
    .filter((row) => row.qty > 0)
    .sort((a, b) => b.qty - a.qty);
  const vendors = ranked.slice(0, TOP_VENDORS);
  const other = ranked.slice(TOP_VENDORS).reduce((sum, row) => sum + row.qty, 0);
  if (other > 0) vendors.push({ vendor: 'Other', qty: other });

  return {
    warehouseOnHand: toNumber(stock?.qty),
    inwardPending,
    inTransit,
    vendorPending: ranked.reduce((sum, row) => sum + row.qty, 0),
    vendors,
  };
};

/**
 * Loads every panel in parallel and keeps going when one of them fails.
 * @param {ReturnType<typeof resolveRange>} range
 * @returns {Promise<object>}
 */
const loadDashboard = async (range) => {
  const [tracker, buckets, dailyReports, backlogReports, planning, core] = await Promise.all([
    panel('orderTracker', () => loadOrderTracker(range)),
    panel('knittingBuckets', () => getKnittingPendingBuckets()),
    panel('daily', () =>
      Promise.all(range.months.map((month) => getDailyProductionSummary(month)))
    ),
    panel('backlog', () => Promise.all(range.months.map((month) => getBacklogReport(month)))),
    panel('planning', () => loadPlanning()),
    panel('core', () => loadCore()),
  ]);

  const base = emptyDashboardSections();
  const errors = [tracker, buckets, dailyReports, backlogReports, planning, core]
    .filter((item) => item.error)
    .map((item) => ({ panel: item.name, message: item.error }));

  if (tracker.value) base.orderTracker = tracker.value;
  if (buckets.value) Object.assign(base, shapeBuckets(buckets.value));
  if (dailyReports.value) base.daily = shapeDaily(dailyReports.value, range.from, range.to);
  if (backlogReports.value) base.backlog = shapeBacklog(backlogReports.value, range.from, range.to);
  if (planning.value) base.planning = planning.value;
  if (core.value) base.core = core.value;

  return {
    generatedAt: new Date().toISOString(),
    range: { from: range.from, to: range.to, todayKey: range.todayKey, timezone: 'Asia/Kolkata' },
    errors,
    ...base,
  };
};

/**
 * Production reports dashboard for a date window.
 * Cached on the reports prefix so order and queue writes drop it.
 * A payload with a failed panel is not stored.
 * @param {{ from?: string, to?: string }} [query]
 * @returns {Promise<object>}
 */
export const getProductionReportsDashboard = async (query = {}) => {
  const range = resolveRange(query);
  return cachedRead({
    resource: ProductionCacheResource.REPORTS,
    operation: 'reportsDashboard',
    input: { from: range.from, to: range.to },
    ttlSeconds: ProductionCacheTtl.REPORT,
    loader: () => loadDashboard(range),
    shouldCache: (value) => !value?.errors?.length,
  });
};
