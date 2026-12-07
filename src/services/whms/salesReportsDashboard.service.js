/**
 * Slim sales-and-order dashboard.
 *
 * One payload covers the Sales and order report: warehouse orders in the date
 * window, their pipeline stage, quantity, category, and whether a return is attached.
 * When the window has no orders, it uses the latest 30 days that do.
 */

import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import { getIstNow, toIstDateKey } from '../../utils/istPeriod.util.js';
import { WarehouseOrder } from '../../models/whms/index.js';
import { WarehouseOrderFlowStatus } from '../../models/whms/warehouseOrder.model.js';
import { emptySalesDashboard, shapeSales, windowMeta } from './salesReportsDashboard.shape.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 62;
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

const FLOW = Object.values(WarehouseOrderFlowStatus);
const PICK = [
  WarehouseOrderFlowStatus.PICKING,
  WarehouseOrderFlowStatus.PICKING_DONE,
  WarehouseOrderFlowStatus.BARCODE_IN_PROGRESS,
  WarehouseOrderFlowStatus.PACKING_DONE,
];
const SCAN = [
  WarehouseOrderFlowStatus.SENT_TO_SCANNING,
  WarehouseOrderFlowStatus.SCANNING_IN_PROGRESS,
  WarehouseOrderFlowStatus.SCANNING_DONE,
];
const BILL = [WarehouseOrderFlowStatus.SENT_TO_BILLING, WarehouseOrderFlowStatus.BILLED];
const DISPATCH = [
  WarehouseOrderFlowStatus.READY_TO_DISPATCH,
  WarehouseOrderFlowStatus.READY_FOR_PICKUP,
  WarehouseOrderFlowStatus.PARTIAL_DISPATCHED,
  WarehouseOrderFlowStatus.DISPATCHED,
  WarehouseOrderFlowStatus.DELIVERED,
];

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
 * UTC day bounds. The sales report sends `YYYY-MM-DDT00:00:00.000Z`.
 * @param {string} from
 * @param {string} to
 * @returns {{ start: Date, end: Date }}
 */
const utcBounds = (from, to) => ({
  start: new Date(`${from}T00:00:00.000Z`),
  end: new Date(`${to}T23:59:59.999Z`),
});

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
  if (from > to) throw new ApiError(httpStatus.BAD_REQUEST, 'from must be on or before to');
  if (to > now.todayKey) throw new ApiError(httpStatus.BAD_REQUEST, 'to cannot be after today (IST)');
  if (daySpan(from, to) > MAX_SPAN_DAYS) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Date range cannot exceed ${MAX_SPAN_DAYS} days`);
  }
  return { from, to, todayKey: now.todayKey };
};

/**
 * Uses the requested dates when orders exist. Otherwise the latest 30 order days.
 * @param {{ from: string, to: string }} range
 * @returns {Promise<{ from: string, to: string, requestedFrom: string, requestedTo: string, shifted: boolean, start: Date, end: Date }>}
 */
const resolveOrderWindow = async (range) => {
  const requested = utcBounds(range.from, range.to);
  const inRange = await WarehouseOrder.countDocuments({ date: { $gte: requested.start, $lte: requested.end } });
  if (inRange > 0) return { ...windowMeta(range.from, range.to), start: requested.start, end: requested.end };

  const latest = await WarehouseOrder.findOne({ date: { $type: 'date' } }).sort({ date: -1 }).select('date').lean();
  if (!(latest?.date instanceof Date)) {
    return { ...windowMeta(range.from, range.to), start: requested.start, end: requested.end };
  }
  const today = getIstNow().todayKey;
  let endKey = toIstDateKey(latest.date);
  if (endKey > today) endKey = today;
  let fromKey = shiftIsoDate(endKey, -29);
  if (fromKey > endKey) fromKey = endKey;
  const bounds = utcBounds(fromKey, endKey);
  return {
    from: fromKey,
    to: endKey,
    requestedFrom: range.from,
    requestedTo: range.to,
    shifted: fromKey !== range.from || endKey !== range.to,
    start: bounds.start,
    end: bounds.end,
  };
};

/**
 * Effective flow stage, including the legacy coarse status. Same rules as the report.
 * @returns {object}
 */
const effectiveFlowExpr = () => ({
  $let: {
    vars: {
      direct: { $toLower: { $trim: { input: { $ifNull: ['$flowStatus', ''] } } } },
      coarse: {
        $toLower: {
          $replaceAll: {
            input: { $trim: { input: { $ifNull: ['$status', 'draft'] } } },
            find: ' ',
            replacement: '-',
          },
        },
      },
    },
    in: {
      $cond: [
        { $in: ['$$direct', FLOW] },
        '$$direct',
        {
          $switch: {
            branches: [
              { case: { $eq: ['$$coarse', 'draft'] }, then: WarehouseOrderFlowStatus.ORDER_CREATED },
              { case: { $in: ['$$coarse', ['pending', 'in-progress']] }, then: WarehouseOrderFlowStatus.PICKING },
              { case: { $eq: ['$$coarse', 'packed'] }, then: WarehouseOrderFlowStatus.PACKING_DONE },
              { case: { $eq: ['$$coarse', 'dispatched'] }, then: WarehouseOrderFlowStatus.DISPATCHED },
              { case: { $eq: ['$$coarse', 'cancelled'] }, then: WarehouseOrderFlowStatus.CANCELLED },
            ],
            default: WarehouseOrderFlowStatus.ORDER_CREATED,
          },
        },
      ],
    },
  },
});

/**
 * Category names from line `type`, matching the report. Blank types become Uncategorised.
 * @param {string} field
 * @returns {object}
 */
const lineCategories = (field) => ({
  $map: {
    input: { $ifNull: [field, []] },
    as: 'line',
    in: {
      $let: {
        vars: { name: { $trim: { input: { $ifNull: ['$$line.type', ''] } } } },
        in: { $cond: [{ $eq: ['$$name', ''] }, 'Uncategorised', '$$name'] },
      },
    },
  },
});

/**
 * Orders, stages, categories, and the largest clients for the window.
 * @param {{ start: Date, end: Date }} bounds
 * @returns {Promise<object>}
 */
const loadSales = async (bounds) => {
  const [facet] = await WarehouseOrder.aggregate([
    { $match: { date: { $gte: bounds.start, $lte: bounds.end } } },
    {
      $lookup: {
        from: 'whms_returns',
        localField: '_id',
        foreignField: 'orderId',
        as: 'returnDocs',
      },
    },
    {
      $addFields: {
        flow: effectiveFlowExpr(),
        qty: {
          $add: [{ $sum: '$styleCodeSinglePair.quantity' }, { $sum: '$styleCodeMultiPair.quantity' }],
        },
        hasReturn: { $gt: [{ $size: '$returnDocs' }, 0] },
        categories: {
          $let: {
            vars: {
              names: { $setUnion: [lineCategories('$styleCodeSinglePair'), lineCategories('$styleCodeMultiPair')] },
            },
            in: { $cond: [{ $eq: [{ $size: '$$names' }, 0] }, ['Uncategorised'], '$$names'] },
          },
        },
      },
    },
    {
      $addFields: {
        stage: {
          $switch: {
            branches: [
              { case: { $eq: ['$flow', WarehouseOrderFlowStatus.CANCELLED] }, then: 'cancelled' },
              { case: { $in: ['$flow', PICK] }, then: 'pick' },
              { case: { $in: ['$flow', SCAN] }, then: 'scan' },
              { case: { $in: ['$flow', BILL] }, then: 'bill' },
              { case: { $in: ['$flow', DISPATCH] }, then: 'dispatch' },
            ],
            default: 'created',
          },
        },
        dateKey: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: 'Asia/Kolkata' } },
      },
    },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              qty: { $sum: '$qty' },
              withReturns: { $sum: { $cond: ['$hasReturn', 1, 0] } },
            },
          },
        ],
        byStage: [{ $group: { _id: '$stage', orders: { $sum: 1 } } }],
        byType: [
          { $group: { _id: { $ifNull: ['$clientType', 'Unknown'] }, orders: { $sum: 1 }, qty: { $sum: '$qty' } } },
          { $sort: { qty: -1 } },
        ],
        byCategory: [
          { $unwind: '$categories' },
          { $group: { _id: '$categories', orders: { $sum: 1 }, qty: { $sum: '$qty' } } },
          { $sort: { qty: -1 } },
          { $limit: 8 },
        ],
        daily: [
          { $group: { _id: '$dateKey', orders: { $sum: 1 }, qty: { $sum: '$qty' } } },
          { $sort: { _id: 1 } },
        ],
        clients: [
          {
            $group: {
              _id: {
                client: { $ifNull: ['$clientName', 'Unknown'] },
                type: { $ifNull: ['$clientType', ''] },
              },
              orders: { $sum: 1 },
              qty: { $sum: '$qty' },
            },
          },
          { $sort: { qty: -1 } },
          { $limit: 8 },
        ],
        recent: [
          { $sort: { date: -1 } },
          { $limit: 8 },
          {
            $project: {
              orderNumber: 1,
              clientName: 1,
              clientType: 1,
              qty: 1,
              flow: 1,
              dateKey: 1,
            },
          },
        ],
      },
    },
  ]);
  return shapeSales(facet);
};

/**
 * Sales and order dashboard for a date window.
 * A failed load is not stored.
 * @param {{ from?: string, to?: string }} [query]
 * @returns {Promise<object>}
 */
export const getSalesReportsDashboard = async (query = {}) => {
  const range = resolveRange(query);
  const cacheKey = `${range.from}|${range.to}`;
  const cached = cache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && nowMs - cached.timestamp < CACHE_TTL_MS) {
    return { ...cached.data, cached: true, cacheAgeMs: nowMs - cached.timestamp };
  }

  let data;
  try {
    const orderWindow = await resolveOrderWindow(range);
    const sales = await loadSales(orderWindow);
    const { start, end, ...applied } = orderWindow;
    data = {
      generatedAt: new Date().toISOString(),
      range: { from: range.from, to: range.to, todayKey: range.todayKey, timezone: 'Asia/Kolkata' },
      appliedRange: applied,
      errors: [],
      sales,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load';
    logger.warn(`[sales-reports-dashboard] sales failed: ${message}`);
    data = {
      generatedAt: new Date().toISOString(),
      range: { from: range.from, to: range.to, todayKey: range.todayKey, timezone: 'Asia/Kolkata' },
      appliedRange: windowMeta(range.from, range.to),
      errors: [{ panel: 'sales', message }],
      sales: emptySalesDashboard(),
    };
  }

  if (!data.errors.length) cache.set(cacheKey, { data, timestamp: nowMs });
  return { ...data, cached: false, cacheAgeMs: 0 };
};
