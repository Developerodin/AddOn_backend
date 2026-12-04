import VendorM2Log from '../../models/vendorManagement/vendorM2Log.model.js';
import VendorM3Log from '../../models/vendorManagement/vendorM3Log.model.js';
import VendorM4Log from '../../models/vendorManagement/vendorM4Log.model.js';
import VendorQuantityEventLog from '../../models/vendorManagement/vendorQuantityEventLog.model.js';
import { M2LogType, M3LogType, M4LogType } from '../../models/production/enums.js';
import { IST_TIMEZONE, resolveIstMonthPeriod } from '../../utils/istPeriod.util.js';
import {
  VENDOR_DEFECT_CATEGORY,
  VENDOR_FLOOR_LABELS,
  VENDOR_ROW_KIND_DEFECT,
  VENDOR_ROW_KIND_FLOOR,
  VENDOR_ROW_KIND_M1,
  getVisibleVendorRows,
} from './vendorDailyProductionSummaryRows.js';
import { foldVendorQuantityEvents, toVendorEventNumber } from './vendorQuantityEventMath.js';
import {
  cachedRead,
  ProductionCacheResource,
  ProductionCacheTtl,
} from './productionCache.helper.js';

/**
 * Vendor Daily Production Summary.
 *
 * Same matrix as the factory report: one row per floor rule, one column per IST day,
 * every vendor PO summed. M2/M3/M4 come from the existing vendor defect ledgers.
 * M1, VM4, branding, re-boarding, and dispatch come from vendor_quantity_event_logs,
 * which is written on save from the day that logging shipped. Earlier days stay 0.
 */

const CACHE_TTL_MS = 60 * 1000;
const cache = new Map();

/** Defect ledgers that already store positive ENTRY deltas. VM4 is not one of these. */
const DEFECT_LEDGERS = [
  { category: VENDOR_DEFECT_CATEGORY.M2, model: VendorM2Log, entryType: M2LogType.ENTRY },
  { category: VENDOR_DEFECT_CATEGORY.M3, model: VendorM3Log, entryType: M3LogType.ENTRY },
  { category: VENDOR_DEFECT_CATEGORY.M4, model: VendorM4Log, entryType: M4LogType.ENTRY },
];

/**
 * `$dateToString` expression bucketing a timestamp into an IST calendar date.
 * @param {string} field
 * @returns {object}
 */
const istDateExpr = (field) => ({
  $dateToString: { format: '%Y-%m-%d', date: field, timezone: IST_TIMEZONE },
});

/**
 * Aggregates one vendor defect ledger's ENTRY rows into sourceFloor → date → qty.
 * @param {import('mongoose').Model} model
 * @param {string} entryType
 * @param {{ monthStart: Date, monthEndExclusive: Date }} period
 * @returns {Promise<Map<string, Map<string, number>>>}
 */
const buildDefectSeries = async (model, entryType, period) => {
  const groups = await model.aggregate([
    {
      $match: {
        type: entryType,
        quantity: { $gt: 0 },
        timestamp: { $gte: period.monthStart, $lt: period.monthEndExclusive },
        sourceFloor: { $nin: [null, ''] },
      },
    },
    {
      $group: {
        _id: { date: istDateExpr('$timestamp'), sourceFloor: '$sourceFloor' },
        qty: { $sum: '$quantity' },
      },
    },
  ]);

  const series = new Map();
  for (const group of groups) {
    const qty = toVendorEventNumber(group.qty);
    const { date, sourceFloor } = group._id;
    if (!date || !sourceFloor || !qty) continue;
    let byDate = series.get(sourceFloor);
    if (!byDate) {
      byDate = new Map();
      series.set(sourceFloor, byDate);
    }
    byDate.set(date, (byDate.get(date) || 0) + qty);
  }
  return series;
};

/**
 * Aggregates signed M1, VM4, and outbound-transfer events for the month.
 * @param {{ monthStart: Date, monthEndExclusive: Date }} period
 * @returns {Promise<{ m1Series: Map, vm4Series: Map, transferSeries: Map, countedEvents: number, backwardQty: number }>}
 */
const buildEventSeries = async (period) => {
  const groups = await VendorQuantityEventLog.aggregate([
    {
      $match: {
        timestamp: { $gte: period.monthStart, $lt: period.monthEndExclusive },
        kind: { $in: ['m1', 'vm4', 'floor'] },
      },
    },
    {
      $group: {
        _id: {
          date: istDateExpr('$timestamp'),
          kind: '$kind',
          sourceFloor: '$sourceFloor',
          toFloor: '$toFloor',
        },
        qty: { $sum: '$quantity' },
      },
    },
  ]);
  return foldVendorQuantityEvents(groups);
};

/**
 * Series map for one row definition.
 * @param {object} row
 * @param {{ transferSeries: Map, m1Series: Map, vm4Series: Map, defectSeries: Map }} sources
 * @returns {Map<string, number>|undefined}
 */
const resolveRowSeries = (row, sources) => {
  if (row.kind === VENDOR_ROW_KIND_FLOOR) return sources.transferSeries.get(row.floor);
  if (row.kind === VENDOR_ROW_KIND_M1) return sources.m1Series.get(row.sourceFloor);
  if (row.kind === VENDOR_ROW_KIND_DEFECT && row.category === VENDOR_DEFECT_CATEGORY.VM4) {
    return sources.vm4Series.get(row.sourceFloor);
  }
  if (row.kind === VENDOR_ROW_KIND_DEFECT) {
    return sources.defectSeries.get(row.category)?.get(row.sourceFloor);
  }
  return undefined;
};

/**
 * Builds rows, column totals, and the grand total. Future dates are null.
 * @param {Array<object>} rowDefs
 * @param {{ dateKeys: string[], todayKey: string }} period
 * @param {object} sources
 * @returns {{ rows: Array<object>, columnTotals: Record<string, number|null>, grandTotal: number }}
 */
const buildRows = (rowDefs, period, sources) => {
  const columnTotals = {};
  for (const dateKey of period.dateKeys) {
    columnTotals[dateKey] = dateKey > period.todayKey ? null : 0;
  }

  let grandTotal = 0;
  const rows = rowDefs.map((row) => {
    const series = resolveRowSeries(row, sources);
    const values = {};
    let total = 0;

    for (const dateKey of period.dateKeys) {
      if (dateKey > period.todayKey) {
        values[dateKey] = null;
        continue;
      }
      const qty = Math.round(toVendorEventNumber(series?.get(dateKey)));
      values[dateKey] = qty;
      total += qty;
      columnTotals[dateKey] += qty;
    }

    grandTotal += total;
    return {
      key: row.key,
      label: row.label,
      kind: row.kind,
      floor: row.floor ? VENDOR_FLOOR_LABELS[row.floor] || row.floor : null,
      category: row.category ?? null,
      sourceFloor: row.sourceFloor ? VENDOR_FLOOR_LABELS[row.sourceFloor] || row.sourceFloor : null,
      values,
      total,
    };
  });

  return { rows, columnTotals, grandTotal };
};

/**
 * Warnings for months that predate quantity-event logging, and for the hidden re-boarding row.
 * @param {{ countedEvents: number, backwardQty: number, rows: Array<object>, includeExtraRows: boolean }} params
 * @returns {string[]}
 */
const buildWarnings = ({ countedEvents, backwardQty, rows, includeExtraRows }) => {
  const warnings = [];

  if (countedEvents === 0) {
    warnings.push(
      'No vendor quantity logs exist for this month, so Secondary Checking, VM4, Branding, Re-Boarding, Final Checking, and Ready For Dispatch read zero. Those quantities are logged from the day this report shipped; earlier days cannot be reconstructed. M2, M3, and M4 still come from their own ledgers.'
    );
  }

  const defectTotalByFloor = new Map();
  for (const row of rows) {
    if (row.kind !== VENDOR_ROW_KIND_DEFECT || !row.sourceFloor || row.category === 'VM4') continue;
    defectTotalByFloor.set(
      row.sourceFloor,
      (defectTotalByFloor.get(row.sourceFloor) || 0) + row.total
    );
  }

  const m1GapFloors = rows
    .filter(
      (row) =>
        row.kind === VENDOR_ROW_KIND_M1 &&
        row.total === 0 &&
        (defectTotalByFloor.get(row.sourceFloor) || 0) > 0
    )
    .map((row) => row.label);

  if (m1GapFloors.length > 0) {
    warnings.push(
      `${m1GapFloors.join(', ')} booked M2/M3/M4 this month but no M1, so ${m1GapFloors.length > 1 ? 'those rows read' : 'that row reads'} zero. M1 is logged from now on; earlier good-quality output cannot be reconstructed.`
    );
  }

  if (backwardQty !== 0) {
    warnings.push(
      `Excluded ${Math.round(backwardQty).toLocaleString('en-IN')} pairs on backward vendor transfers, which are not forward production.`
    );
  }

  if (!includeExtraRows) {
    warnings.push('The Re-Boarding row is hidden. Turn on Show Re-Boarding to include it.');
  }

  return warnings;
};

/**
 * Vendor daily production matrix for an IST month.
 * @param {{ year?: number|string, month?: number|string, includeExtraRows?: boolean }} [query]
 * @returns {Promise<object>}
 */
export const getVendorDailyProductionSummary = async (query = {}) =>
  cachedRead({
    resource: ProductionCacheResource.REPORTS,
    operation: 'getVendorDailyProductionSummary',
    input: { query },
    ttlSeconds: ProductionCacheTtl.REPORT,
    loader: () => loadVendorDailyProductionSummary(query),
    shouldCache: (value) => value?.cached !== true,
  });

/**
 * Uncached source for {@link getVendorDailyProductionSummary}.
 * @param {{ year?: number|string, month?: number|string, includeExtraRows?: boolean }} [query]
 * @returns {Promise<object>}
 */
const loadVendorDailyProductionSummary = async (query = {}) => {
  const period = resolveIstMonthPeriod(query);
  const includeExtraRows = query.includeExtraRows === true || query.includeExtraRows === 'true';
  const cacheKey = `vendor-daily-production-summary-v1:${period.year}:${period.month}:${includeExtraRows}`;
  const cached = cache.get(cacheKey);
  const nowMs = Date.now();
  if (cached && nowMs - cached.timestamp < CACHE_TTL_MS) {
    return { ...cached.data, cached: true, cacheAgeMs: nowMs - cached.timestamp };
  }

  const [eventResult, ...defectResults] = await Promise.all([
    buildEventSeries(period),
    ...DEFECT_LEDGERS.map(({ model, entryType }) => buildDefectSeries(model, entryType, period)),
  ]);

  const defectSeries = new Map(
    DEFECT_LEDGERS.map(({ category }, index) => [category, defectResults[index]])
  );
  const { rows, columnTotals, grandTotal } = buildRows(getVisibleVendorRows(includeExtraRows), period, {
    transferSeries: eventResult.transferSeries,
    m1Series: eventResult.m1Series,
    vm4Series: eventResult.vm4Series,
    defectSeries,
  });

  const result = {
    year: period.year,
    month: period.month,
    timezone: IST_TIMEZONE,
    dates: period.dateKeys,
    todayKey: period.todayKey,
    includeExtraRows,
    rows,
    columnTotals,
    grandTotal,
    warnings: buildWarnings({
      countedEvents: eventResult.countedEvents,
      backwardQty: eventResult.backwardQty,
      rows,
      includeExtraRows,
    }),
  };

  cache.set(cacheKey, { data: result, timestamp: nowMs });
  return { ...result, cached: false, cacheAgeMs: 0 };
};
