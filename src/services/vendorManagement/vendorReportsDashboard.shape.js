/**
 * Reducers for the vendor reports dashboard.
 * Daily rows come from the cached vendor daily production summary.
 * Invoice totals come from the same lot rows as Vendor Report.
 */

import { getIstNow } from '../../utils/istPeriod.util.js';

/** Ranked vendors on the chart and the pending table. */
export const TOP_VENDORS = 6;
export const TOP_PENDING = 8;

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
 * Display label. Defect rows share M2/M3 names, so the floor stays on the label.
 * @param {object} row
 * @returns {string}
 */
const dailyRowLabel = (row) => {
  if (row.kind === 'defect' && row.sourceFloor) return `${row.sourceFloor} · ${row.label}`;
  return row.label || row.key;
};

/**
 * Folds vendor daily-production months into the days inside the range.
 * Re-Boarding stays out, matching the report default.
 * @param {object[]} reports
 * @param {string} from
 * @param {string} to
 * @returns {object}
 */
export const shapeVendorDaily = (reports, from, to) => {
  const seriesMap = new Map();
  const byKind = { floor: 0, m1: 0, defect: 0 };
  const byKey = new Map();
  const warnings = [];
  let dispatchTotal = 0;

  for (const report of reports || []) {
    for (const warning of report?.warnings || []) {
      if (String(warning).startsWith('The Re-Boarding row is hidden')) continue;
      warnings.push(warning);
    }
    for (const row of report?.rows || []) {
      const kind = row.kind === 'm1' || row.kind === 'defect' ? row.kind : 'floor';
      const label = dailyRowLabel(row);
      let rowSum = 0;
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
      const existing = byKey.get(row.key) || { key: row.key, label, total: 0, order: byKey.size };
      existing.total += rowSum;
      byKey.set(row.key, existing);
      if (row.key === 'dispatch') dispatchTotal += rowSum;
    }
  }

  const series = [...seriesMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  const today = series.find((point) => point.date === getIstNow().todayKey);

  return {
    series,
    byKind,
    grandTotal: series.reduce((sum, point) => sum + point.total, 0),
    todayTotal: today?.total ?? 0,
    dispatchTotal,
    rows: [...byKey.values()]
      .sort((a, b) => a.order - b.order)
      .map(({ key, label, total }) => ({ key, label, total })),
    warnings: [...new Set(warnings)].slice(0, 3),
  };
};

/**
 * Sums Vendor Report rows. PO value is counted once per PO, not once per invoice line.
 * @param {object[]} rows
 * @returns {object}
 */
export const shapeInvoice = (rows) => {
  const poValueByKey = new Map();
  const byVendor = new Map();
  const vendorNames = new Set();
  const totals = {
    lots: 0,
    invoiceQty: 0,
    stnQty: 0,
    boxes: 0,
    m1: 0,
    m2: 0,
    m3: 0,
    vm4: 0,
    m4: 0,
    shortExc: 0,
    pendingInward: 0,
  };
  const pendingRows = [];

  (rows || []).forEach((row, index) => {
    const invoiceQty = toNumber(row.invoiceQty);
    const stnQty = toNumber(row.stnQty);
    const pending = toNumber(row.pendingInward);
    const value = toNumber(row.invoiceValue);
    const vendor = String(row.vendorName || 'Unknown');
    const poNumber = String(row.poNumber || '');
    const valueKey = poNumber || `lot:${row.invoiceNo || index}`;

    totals.lots += 1;
    totals.invoiceQty += invoiceQty;
    totals.stnQty += stnQty;
    totals.boxes += toNumber(row.noOfBox);
    totals.m1 += toNumber(row.m1);
    totals.m2 += toNumber(row.m2);
    totals.m3 += toNumber(row.m3);
    totals.vm4 += toNumber(row.vm4);
    totals.m4 += toNumber(row.m4);
    totals.shortExc += toNumber(row.shortExc);
    totals.pendingInward += pending;
    vendorNames.add(vendor);

    if (!poValueByKey.has(valueKey)) poValueByKey.set(valueKey, value);

    const bucket = byVendor.get(vendor) || {
      vendor,
      lots: 0,
      invoiceQty: 0,
      stnQty: 0,
      pendingInward: 0,
      poValue: 0,
      pos: new Set(),
    };
    bucket.lots += 1;
    bucket.invoiceQty += invoiceQty;
    bucket.stnQty += stnQty;
    bucket.pendingInward += pending;
    if (!bucket.pos.has(valueKey)) {
      bucket.pos.add(valueKey);
      bucket.poValue += value;
    }
    byVendor.set(vendor, bucket);

    pendingRows.push({
      vendor,
      poNumber,
      invoiceNo: String(row.invoiceNo || ''),
      invoiceQty,
      stnQty,
      pendingInward: pending,
    });
  });

  const ranked = [...byVendor.values()]
    .map(({ pos, ...rest }) => rest)
    .sort((a, b) => b.invoiceQty - a.invoiceQty);

  const quality = [
    { name: 'M1', value: totals.m1 },
    { name: 'M2', value: totals.m2 },
    { name: 'M3', value: totals.m3 },
    { name: 'VM4', value: totals.vm4 },
    { name: 'M4', value: totals.m4 },
  ].filter((slice) => slice.value > 0);

  return {
    lots: totals.lots,
    purchaseOrders: poValueByKey.size,
    vendors: vendorNames.size,
    poValue: [...poValueByKey.values()].reduce((sum, value) => sum + value, 0),
    invoiceQty: totals.invoiceQty,
    stnQty: totals.stnQty,
    boxes: totals.boxes,
    m1: totals.m1,
    m2: totals.m2,
    m3: totals.m3,
    vm4: totals.vm4,
    m4: totals.m4,
    shortExc: totals.shortExc,
    pendingInward: totals.pendingInward,
    quality,
    vendorsTop: ranked.slice(0, 8),
    vendorChart: ranked.slice(0, TOP_VENDORS).map((row) => ({
      vendor: row.vendor.length > 18 ? `${row.vendor.slice(0, 17)}…` : row.vendor,
      invoiceQty: row.invoiceQty,
      stnQty: row.stnQty,
      pendingInward: row.pendingInward,
    })),
    pendingTop: pendingRows
      .sort((a, b) => b.pendingInward - a.pendingInward)
      .slice(0, TOP_PENDING),
  };
};

/**
 * Empty sections so a failed panel still has a stable shape.
 * @returns {object}
 */
export const emptyVendorDashboard = () => ({
  daily: {
    series: [],
    byKind: { floor: 0, m1: 0, defect: 0 },
    grandTotal: 0,
    todayTotal: 0,
    dispatchTotal: 0,
    rows: [],
    warnings: [],
  },
  invoice: {
    lots: 0,
    purchaseOrders: 0,
    vendors: 0,
    poValue: 0,
    invoiceQty: 0,
    stnQty: 0,
    boxes: 0,
    m1: 0,
    m2: 0,
    m3: 0,
    vm4: 0,
    m4: 0,
    shortExc: 0,
    pendingInward: 0,
    quality: [],
    vendorsTop: [],
    vendorChart: [],
    pendingTop: [],
  },
});
