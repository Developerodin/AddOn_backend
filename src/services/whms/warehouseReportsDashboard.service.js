/**
 * Slim warehouse-reports dashboard.
 *
 * One payload covers Warehouse stock, Inward report, Order fulfilment, and Return report.
 * Stock is the live `stocks` snapshot and ignores the date range.
 * The other three use the selected dates. When a panel's window has no rows,
 * that panel alone moves to the latest 30 days that do.
 */

import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import logger from '../../config/logger.js';
import { getIstNow, toIstDateKey } from '../../utils/istPeriod.util.js';
import {
  InwardReceive,
  WarehouseInventory,
  WarehouseOrder,
  WarehouseReturn,
} from '../../models/whms/index.js';
import { WarehouseOrderFlowStatus } from '../../models/whms/warehouseOrder.model.js';
import {
  emptyWarehouseDashboard,
  shapeFulfilment,
  shapeInward,
  shapeReturns,
  shapeStock,
  windowMeta,
} from './warehouseReportsDashboard.shape.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 62;
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

const FLOW = Object.values(WarehouseOrderFlowStatus);
const FULFILLED = [
  WarehouseOrderFlowStatus.DISPATCHED,
  WarehouseOrderFlowStatus.PARTIAL_DISPATCHED,
  WarehouseOrderFlowStatus.READY_FOR_PICKUP,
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
 * Local day bounds, same strings the warehouse reports send (`YYYY-MM-DDTHH:mm:ss.sss`).
 * @param {string} from
 * @param {string} to
 * @returns {{ start: Date, end: Date }}
 */
const localBounds = (from, to) => ({
  start: new Date(`${from}T00:00:00.000`),
  end: new Date(`${to}T23:59:59.999`),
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
    logger.warn(`[warehouse-reports-dashboard] ${name} failed: ${message}`);
    return { name, error: message };
  }
};

/**
 * Uses the requested dates when the collection has rows there.
 * Otherwise uses the latest 30 days that contain that date field.
 * @param {import('mongoose').Model} model
 * @param {string} field
 * @param {{ from: string, to: string }} range
 * @returns {Promise<{ from: string, to: string, requestedFrom: string, requestedTo: string, shifted: boolean, start: Date, end: Date }>}
 */
const resolvePanelWindow = async (model, field, range) => {
  const requested = localBounds(range.from, range.to);
  const inRange = await model.countDocuments({ [field]: { $gte: requested.start, $lte: requested.end } });
  if (inRange > 0) {
    return { ...windowMeta(range.from, range.to), start: requested.start, end: requested.end };
  }

  const latest = await model
    .findOne({ [field]: { $type: 'date' } })
    .sort({ [field]: -1 })
    .select(field)
    .lean();
  const instant = latest?.[field];
  if (!(instant instanceof Date)) {
    return { ...windowMeta(range.from, range.to), start: requested.start, end: requested.end };
  }

  const today = getIstNow().todayKey;
  let endKey = toIstDateKey(instant);
  if (endKey > today) endKey = today;
  let fromKey = shiftIsoDate(endKey, -29);
  if (fromKey > endKey) fromKey = endKey;
  const bounds = localBounds(fromKey, endKey);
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
 * Live stock totals plus the eight largest styles.
 * @returns {Promise<object>}
 */
const loadStock = async () => {
  const [facet] = await WarehouseInventory.aggregate([
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              styles: { $sum: 1 },
              total: { $sum: '$totalQuantity' },
              blocked: { $sum: '$blockedQuantity' },
              available: { $sum: '$availableQuantity' },
              damaged: { $sum: '$damagedQuantity' },
              withAvailable: { $sum: { $cond: [{ $gt: ['$availableQuantity', 0] }, 1, 0] } },
              withBlocked: { $sum: { $cond: [{ $gt: ['$blockedQuantity', 0] }, 1, 0] } },
              zero: { $sum: { $cond: [{ $eq: ['$totalQuantity', 0] }, 1, 0] } },
            },
          },
        ],
        top: [
          { $sort: { totalQuantity: -1 } },
          { $limit: 8 },
          {
            $project: {
              styleCode: 1,
              totalQuantity: 1,
              blockedQuantity: 1,
              availableQuantity: 1,
              product: '$itemData.name',
              factory: '$itemData.factoryCode',
              brand: '$styleCodeData.brand',
            },
          },
        ],
      },
    },
  ]);
  return shapeStock(facet);
};

/**
 * Inward lines whose receivedAt falls in the window.
 * @param {{ start: Date, end: Date }} bounds
 * @returns {Promise<object>}
 */
const loadInward = async (bounds) => {
  const match = { receivedAt: { $gte: bounds.start, $lte: bounds.end } };
  const [facet] = await InwardReceive.aggregate([
    { $match: match },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              lines: { $sum: 1 },
              factoryQty: { $sum: '$QuantityFromFactory' },
              receivedQty: { $sum: '$receivedQuantity' },
            },
          },
        ],
        bySource: [
          {
            $group: {
              _id: { $ifNull: ['$inwardSource', 'unknown'] },
              lines: { $sum: 1 },
              factoryQty: { $sum: '$QuantityFromFactory' },
              receivedQty: { $sum: '$receivedQuantity' },
            },
          },
          { $sort: { receivedQty: -1 } },
        ],
        byStatus: [
          {
            $group: {
              _id: { $ifNull: ['$status', 'unknown'] },
              lines: { $sum: 1 },
              factoryQty: { $sum: '$QuantityFromFactory' },
              receivedQty: { $sum: '$receivedQuantity' },
            },
          },
          { $sort: { lines: -1 } },
        ],
        daily: [
          {
            $group: {
              _id: {
                $dateToString: { format: '%Y-%m-%d', date: '$receivedAt', timezone: 'Asia/Kolkata' },
              },
              receivedQty: { $sum: '$receivedQuantity' },
              factoryQty: { $sum: '$QuantityFromFactory' },
            },
          },
          { $sort: { _id: 1 } },
        ],
      },
    },
  ]);
  return shapeInward(facet);
};

/**
 * Effective flow stage. Matches the fulfilment report, including legacy coarse status.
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
 * Warehouse orders whose order date falls in the window.
 * @param {{ start: Date, end: Date }} bounds
 * @returns {Promise<object>}
 */
const loadFulfilment = async (bounds) => {
  const [facet] = await WarehouseOrder.aggregate([
    { $match: { date: { $gte: bounds.start, $lte: bounds.end } } },
    {
      $addFields: {
        flow: effectiveFlowExpr(),
        qty: {
          $add: [
            { $sum: '$styleCodeSinglePair.quantity' },
            { $sum: '$styleCodeMultiPair.quantity' },
          ],
        },
      },
    },
    {
      $addFields: {
        bucket: {
          $switch: {
            branches: [
              { case: { $eq: ['$flow', WarehouseOrderFlowStatus.CANCELLED] }, then: 'cancelled' },
              { case: { $in: ['$flow', FULFILLED] }, then: 'fulfilled' },
            ],
            default: 'pending',
          },
        },
      },
    },
    {
      $facet: {
        buckets: [{ $group: { _id: '$bucket', orders: { $sum: 1 }, qty: { $sum: '$qty' } } }],
        byStatus: [
          { $group: { _id: '$flow', orders: { $sum: 1 }, qty: { $sum: '$qty' } } },
          { $sort: { orders: -1 } },
        ],
        byType: [
          { $group: { _id: { $ifNull: ['$clientType', 'Unknown'] }, orders: { $sum: 1 }, qty: { $sum: '$qty' } } },
          { $sort: { qty: -1 } },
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
      },
    },
  ]);
  return shapeFulfilment(facet);
};

/**
 * Returns created in the window. A return with no createdAt is left out, same as the report.
 * @param {{ start: Date, end: Date }} bounds
 * @returns {Promise<object>}
 */
const loadReturns = async (bounds) => {
  const [facet] = await WarehouseReturn.aggregate([
    { $match: { createdAt: { $gte: bounds.start, $lte: bounds.end } } },
    {
      $addFields: {
        invoiceQty: { $sum: '$items.invoiceQty' },
        scannedQty: { $sum: '$items.scannedQty' },
        verifiedQty: { $sum: '$items.verifiedQty' },
      },
    },
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: '$type',
              count: { $sum: 1 },
              invoiceQty: { $sum: '$invoiceQty' },
              scannedQty: { $sum: '$scannedQty' },
              verifiedQty: { $sum: '$verifiedQty' },
            },
          },
        ],
        byReason: [
          { $group: { _id: '$reason', count: { $sum: 1 }, invoiceQty: { $sum: '$invoiceQty' } } },
          { $sort: { count: -1 } },
        ],
        byStatus: [
          { $group: { _id: '$status', count: { $sum: 1 } } },
          { $sort: { count: -1 } },
        ],
        recent: [
          { $sort: { createdAt: -1 } },
          { $limit: 8 },
          {
            $project: {
              returnNumber: 1,
              type: 1,
              status: 1,
              reason: 1,
              clientName: 1,
              invoiceQty: 1,
              scannedQty: 1,
            },
          },
        ],
      },
    },
  ]);
  return shapeReturns(facet);
};

/**
 * Loads every panel in parallel.
 * @param {ReturnType<typeof resolveRange>} range
 * @returns {Promise<object>}
 */
const loadDashboard = async (range) => {
  const [inwardWindow, fulfilmentWindow, returnsWindow] = await Promise.all([
    resolvePanelWindow(InwardReceive, 'receivedAt', range),
    resolvePanelWindow(WarehouseOrder, 'date', range),
    resolvePanelWindow(WarehouseReturn, 'createdAt', range),
  ]);

  const [stock, inward, fulfilment, returns] = await Promise.all([
    panel('stock', loadStock),
    panel('inward', () => loadInward(inwardWindow)),
    panel('fulfilment', () => loadFulfilment(fulfilmentWindow)),
    panel('returns', () => loadReturns(returnsWindow)),
  ]);

  const base = emptyWarehouseDashboard();
  const errors = [stock, inward, fulfilment, returns]
    .filter((item) => item.error)
    .map((item) => ({ panel: item.name, message: item.error }));

  if (stock.value) base.stock = stock.value;
  if (inward.value) base.inward = inward.value;
  if (fulfilment.value) base.fulfilment = fulfilment.value;
  if (returns.value) base.returns = returns.value;

  const strip = ({ start, end, ...meta }) => meta;
  return {
    generatedAt: new Date().toISOString(),
    range: { from: range.from, to: range.to, todayKey: range.todayKey, timezone: 'Asia/Kolkata' },
    windows: {
      inward: strip(inwardWindow),
      fulfilment: strip(fulfilmentWindow),
      returns: strip(returnsWindow),
    },
    errors,
    ...base,
  };
};

/**
 * Warehouse reports dashboard for a date window.
 * A payload with a failed panel is not stored.
 * @param {{ from?: string, to?: string }} [query]
 * @returns {Promise<object>}
 */
export const getWarehouseReportsDashboard = async (query = {}) => {
  const range = resolveRange(query);
  const cacheKey = `${range.from}|${range.to}`;
  const cached = cache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && nowMs - cached.timestamp < CACHE_TTL_MS) {
    return { ...cached.data, cached: true, cacheAgeMs: nowMs - cached.timestamp };
  }

  const data = await loadDashboard(range);
  if (!data.errors.length) cache.set(cacheKey, { data, timestamp: nowMs });
  return { ...data, cached: false, cacheAgeMs: 0 };
};
