/**
 * Pure reducers for the production reports dashboard.
 * Turns cached report payloads into the small series the UI charts.
 */

import { getIstNow } from '../../utils/istPeriod.util.js';

/** How many ranked rows each section keeps. */
export const TOP_ROWS = 8;
export const TOP_NEEDLES = 10;
export const TOP_VENDORS = 6;

/**
 * Coerces a value to a finite number.
 * @param {unknown} value
 * @returns {number}
 */
export const toNumber = (value) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Knitting buckets shared by the order summary and the needle-wise report.
 * @param {object} buckets
 * @returns {{ orderSummary: object, needle: object }}
 */
export const shapeBuckets = (buckets) => {
  const qty = buckets?.buckets || {};
  const counts = buckets?.articleCountByBucket || {};
  const onMachineByNeedle = Object.entries(buckets?.onMachineByNeedle || {})
    .map(([needle, value]) => ({ needle, qty: toNumber(value) }))
    .filter((row) => row.qty > 0)
    .sort((a, b) => b.qty - a.qty);

  const shown = onMachineByNeedle.slice(0, TOP_NEEDLES);
  const otherQty = onMachineByNeedle.slice(TOP_NEEDLES).reduce((sum, row) => sum + row.qty, 0);
  if (otherQty > 0) shown.push({ needle: 'Other', qty: otherQty });

  return {
    orderSummary: {
      pendingQty: toNumber(buckets?.pendingQty),
      onMachine: toNumber(qty.onMachine),
      unplanned: toNumber(qty.unplanned),
      shortClosed: toNumber(qty.shortClosed),
      closedOnMachine: toNumber(qty.closedOnMachine),
      onHold: toNumber(qty.onHold),
      articleCounts: {
        onMachine: toNumber(counts.onMachine),
        unplanned: toNumber(counts.unplanned),
        shortClosed: toNumber(counts.shortClosed),
        closedOnMachine: toNumber(counts.closedOnMachine),
        onHold: toNumber(counts.onHold),
      },
      unplannedTop: (buckets?.unplannedArticles || []).slice(0, TOP_ROWS).map((row) => ({
        articleNumber: row.articleNumber || '',
        orderNumber: row.orderNumber || '',
        qty: toNumber(row.qty),
      })),
    },
    needle: {
      onMachineQty: toNumber(qty.onMachine),
      needleCount: onMachineByNeedle.length,
      byNeedle: shown,
    },
  };
};

/**
 * Folds cached daily-production months into a date series inside the range.
 * @param {object[]} reports
 * @param {string} from
 * @param {string} to
 * @returns {object}
 */
export const shapeDaily = (reports, from, to) => {
  const seriesMap = new Map();
  const byKind = { floor: 0, m1: 0, defect: 0 };
  const byRow = new Map();
  const warnings = [];

  for (const report of reports) {
    if (report?.warnings?.length) warnings.push(...report.warnings);
    for (const row of report?.rows || []) {
      let rowSum = 0;
      const kind = row.kind === 'm1' || row.kind === 'defect' ? row.kind : 'floor';
      for (const [date, raw] of Object.entries(row.values || {})) {
        if (date < from || date > to || date > report.todayKey) continue;
        const qty = toNumber(raw);
        if (!qty) continue;
        const point = seriesMap.get(date) || { date, floor: 0, m1: 0, defect: 0, total: 0 };
        point[kind] += qty;
        point.total += qty;
        seriesMap.set(date, point);
        byKind[kind] += qty;
        rowSum += qty;
      }
      if (rowSum) byRow.set(row.label, (byRow.get(row.label) || 0) + rowSum);
    }
  }

  const series = [...seriesMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  const today = series.find((point) => point.date === getIstNow().todayKey);

  return {
    series,
    byKind,
    grandTotal: series.reduce((sum, point) => sum + point.total, 0),
    todayTotal: today?.total ?? 0,
    topRows: [...byRow.entries()]
      .map(([label, total]) => ({ label, total }))
      .sort((a, b) => b.total - a.total)
      .slice(0, TOP_ROWS),
    warnings: [...new Set(warnings)].slice(0, 3),
  };
};

/**
 * Folds cached backlog months into a pending trend and today's floor split.
 * @param {object[]} reports
 * @param {string} from
 * @param {string} to
 * @returns {object}
 */
export const shapeBacklog = (reports, from, to) => {
  const series = [];
  let asOf = null;
  let floorColumns = [];

  for (const report of reports) {
    floorColumns = report?.floors || floorColumns;
    for (const row of report?.rows || []) {
      if (row.isFuture || row.date < from || row.date > to) continue;
      series.push({
        date: row.date,
        total: toNumber(row.total),
        upcoming: toNumber(row.upcomingTotal),
      });
      if (row.isToday) asOf = row;
    }
  }

  series.sort((a, b) => a.date.localeCompare(b.date));
  const floors = (floorColumns || [])
    .map((col) => ({
      key: col.key,
      label: col.label,
      pending: toNumber(asOf?.floors?.[col.key]),
      upcoming: toNumber(asOf?.upcoming?.[col.key]),
    }))
    .sort((a, b) => b.pending - a.pending);

  const peak = series.reduce((best, row) => (row.total > (best?.total ?? -1) ? row : best), null);

  return {
    asOfDate: asOf?.date || null,
    total: toNumber(asOf?.total),
    upcomingTotal: toNumber(asOf?.upcomingTotal),
    peak: peak ? { date: peak.date, total: peak.total } : null,
    series,
    floors,
  };
};

/**
 * Empty sections so a failed panel still has a stable shape.
 * @returns {object}
 */
export const emptyDashboardSections = () => ({
  orderTracker: { total: 0, open: 0, openedInRange: 0, byStatus: [], byPriority: [], byFloor: [] },
  orderSummary: {
    pendingQty: 0,
    onMachine: 0,
    unplanned: 0,
    shortClosed: 0,
    closedOnMachine: 0,
    onHold: 0,
    articleCounts: { onMachine: 0, unplanned: 0, shortClosed: 0, closedOnMachine: 0, onHold: 0 },
    unplannedTop: [],
  },
  needle: { onMachineQty: 0, needleCount: 0, byNeedle: [] },
  daily: {
    series: [],
    byKind: { floor: 0, m1: 0, defect: 0 },
    grandTotal: 0,
    todayTotal: 0,
    topRows: [],
    warnings: [],
  },
  backlog: { asOfDate: null, total: 0, upcomingTotal: 0, peak: null, series: [], floors: [] },
  planning: {
    machines: 0,
    byStatus: [],
    assignments: 0,
    withQueue: 0,
    withRunning: 0,
    queuedLines: 0,
    runningLines: 0,
    byNeedle: [],
  },
  core: { warehouseOnHand: 0, inwardPending: 0, inTransit: 0, vendorPending: 0, vendors: [] },
});
