/**
 * Reducers for the yarn reports dashboard.
 * Inventory and yarn demand stay live. PO, transactions, and the stock
 * report are reduced to the selected dates.
 */

/** Ranked rows kept for charts and tables. */
export const TOP_ROWS = 8;
export const TOP_SUPPLIERS = 6;

const ISSUE_TYPES = new Set(['yarn_issued', 'yarn_issued_linking', 'yarn_issued_sampling']);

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
 * Rounds kilograms to 3 decimals, matching the yarn reports.
 * @param {number} value
 * @returns {number}
 */
const round3 = (value) => Math.round(toNumber(value) * 1000) / 1000;

/**
 * Grams to kilograms.
 * @param {number} grams
 * @returns {number}
 */
const kgFromGrams = (grams) => round3(toNumber(grams) / 1000);

/**
 * Live inventory buckets from GET /yarn-inventories/summary.
 * @param {object} summary
 * @returns {object}
 */
export const shapeInventory = (summary) => {
  const totals = summary?.totals || {};
  return {
    skuCount: toNumber(summary?.skuCount),
    longTermKg: round3(totals.longTermKg),
    shortTermKg: round3(totals.shortTermKg),
    unallocatedKg: round3(totals.unallocatedKg),
    blockedKg: round3(totals.blockedKg),
    onHandKg: round3(totals.grandNetKgAllBuckets),
    shortTermCones: toNumber(summary?.cones?.shortTerm),
    blockedCones: toNumber(summary?.cones?.blocked),
  };
};

/**
 * Yarn Demand: outstanding knitting issue, plus short-term stock on the same yarns.
 * @param {object} summary
 * @returns {object}
 */
export const shapeDemand = (summary) => {
  const yarns = (summary?.byYarn || []).map((row) => {
    const outstandingGrams = toNumber(row.totalOutstandingGrams);
    const shortTermGrams = toNumber(row.shortTermNetGrams);
    return {
      yarnName: row.yarnName || 'Unknown',
      outstandingKg: kgFromGrams(outstandingGrams),
      requiredKg: kgFromGrams(row.totalRequiredGrams),
      issuedKg: kgFromGrams(row.totalIssuedGrams),
      shortTermKg: kgFromGrams(shortTermGrams),
      shortOnSt: outstandingGrams > shortTermGrams + 1,
    };
  });

  const outstandingKg = round3(yarns.reduce((sum, row) => sum + row.outstandingKg, 0));
  const requiredKg = round3(yarns.reduce((sum, row) => sum + row.requiredKg, 0));
  const issuedKg = round3(yarns.reduce((sum, row) => sum + row.issuedKg, 0));

  return {
    pendingLines: toNumber(summary?.pendingLineCount),
    yarnCount: yarns.length,
    outstandingKg,
    requiredKg,
    issuedKg,
    shortOnSt: yarns.filter((row) => row.shortOnSt).length,
    yarns: yarns.slice(0, TOP_ROWS),
  };
};

/**
 * PO Analytics cards, status mix, and the top suppliers and yarns.
 * @param {object} analytics
 * @returns {object}
 */
export const shapePo = (analytics) => {
  const cards = analytics?.cards || {};
  const suppliers = [...(analytics?.bySupplier || [])]
    .sort((a, b) => toNumber(b.orderedKg) - toNumber(a.orderedKg));
  const statuses = [...(analytics?.byStatus || [])]
    .map((row) => ({ name: String(row.status || 'unknown'), value: toNumber(row.count) }))
    .filter((row) => row.value > 0)
    .sort((a, b) => b.value - a.value);

  return {
    poCount: toNumber(cards.poCount),
    orderedKg: round3(cards.orderedKg),
    receivedKg: round3(cards.receivedAcceptedKg),
    outstandingKg: round3(cards.outstandingKg),
    rejectedKg: round3(cards.rejectedKg),
    qcPending: toNumber(cards.qcPendingPoCount),
    byStatus: statuses,
    suppliers: suppliers.slice(0, TOP_ROWS).map((row) => ({
      supplier: row.supplierName || 'Unknown',
      poCount: toNumber(row.poCount),
      orderedKg: round3(row.orderedKg),
      receivedKg: round3(row.receivedAcceptedKg),
      outstandingKg: round3(row.outstandingKg),
    })),
    supplierChart: suppliers.slice(0, TOP_SUPPLIERS).map((row) => ({
      supplier: String(row.supplierName || 'Unknown').slice(0, 18),
      orderedKg: round3(row.orderedKg),
      receivedKg: round3(row.receivedAcceptedKg),
    })),
    yarns: (analytics?.byYarn || []).slice(0, TOP_ROWS).map((row) => ({
      yarnName: row.yarnName || 'Unknown',
      orderedKg: round3(row.orderedKg),
    })),
  };
};

/**
 * Yarn Analytics transaction totals. Issue kg matches the stock report's issue types.
 * @param {object} analytics
 * @returns {object}
 */
export const shapeTransactions = (analytics) => {
  const byType = [...(analytics?.byType || [])]
    .map((row) => ({
      transactionType: String(row.transactionType || 'unknown'),
      kg: round3(row.kg),
      count: toNumber(row.count),
    }))
    .filter((row) => row.kg !== 0 || row.count > 0)
    .sort((a, b) => b.kg - a.kg);

  const issuedKg = round3(
    byType.filter((row) => ISSUE_TYPES.has(row.transactionType)).reduce((sum, row) => sum + row.kg, 0)
  );

  return { issuedKg, byType };
};

/**
 * Yarn Stock Report totals. Opening and closing are once per yarn catalog.
 * Purchase, issue, and return are summed across the report rows.
 * @param {object} report
 * @param {{ usedFrom: string, usedTo: string, requestedFrom: string, requestedTo: string }} window
 * @returns {object}
 */
export const shapeStock = (report, window) => {
  const summary = report?.meta?.summary || {};
  let purKg = 0;
  let purRetKg = 0;
  let issuedKg = 0;
  let returnedKg = 0;
  const byYarn = new Map();

  for (const row of report?.results || []) {
    purKg += toNumber(row.pur);
    purRetKg += toNumber(row.purRet);
    issuedKg += toNumber(row.yarnIssueToKnitting);
    returnedKg += toNumber(row.yarnReturnedFromKnitting);

    const name = row.yarnName || 'Unknown';
    const existing = byYarn.get(name) || { yarnName: name, balanceKg: toNumber(row.balance), purKg: 0, issuedKg: 0 };
    existing.purKg += toNumber(row.pur);
    existing.issuedKg += toNumber(row.yarnIssueToKnitting);
    byYarn.set(name, existing);
  }

  return {
    from: window.usedFrom,
    to: window.usedTo,
    requestedTo: window.requestedTo,
    clamped: window.usedFrom !== window.requestedFrom || window.usedTo !== window.requestedTo,
    openingKg: round3(summary.uniqueYarnOpeningKgSum),
    closingKg: round3(summary.uniqueYarnClosingKgSum),
    purKg: round3(purKg),
    purRetKg: round3(purRetKg),
    issuedKg: round3(issuedKg),
    returnedKg: round3(returnedKg),
    rowCount: toNumber(summary.reportRowCount),
    yarns: [...byYarn.values()]
      .map((row) => ({
        yarnName: row.yarnName,
        balanceKg: round3(row.balanceKg),
        purKg: round3(row.purKg),
        issuedKg: round3(row.issuedKg),
      }))
      .sort((a, b) => b.balanceKg - a.balanceKg)
      .slice(0, TOP_ROWS),
  };
};

/**
 * Empty sections so a failed panel still has a stable shape.
 * @returns {object}
 */
export const emptyYarnDashboard = () => ({
  inventory: {
    skuCount: 0,
    longTermKg: 0,
    shortTermKg: 0,
    unallocatedKg: 0,
    blockedKg: 0,
    onHandKg: 0,
    shortTermCones: 0,
    blockedCones: 0,
  },
  demand: {
    pendingLines: 0,
    yarnCount: 0,
    outstandingKg: 0,
    requiredKg: 0,
    issuedKg: 0,
    shortOnSt: 0,
    yarns: [],
  },
  po: {
    poCount: 0,
    orderedKg: 0,
    receivedKg: 0,
    outstandingKg: 0,
    rejectedKg: 0,
    qcPending: 0,
    byStatus: [],
    suppliers: [],
    supplierChart: [],
    yarns: [],
  },
  transactions: { issuedKg: 0, byType: [] },
  stock: {
    from: '',
    to: '',
    requestedTo: '',
    clamped: false,
    openingKg: 0,
    closingKg: 0,
    purKg: 0,
    purRetKg: 0,
    issuedKg: 0,
    returnedKg: 0,
    rowCount: 0,
    yarns: [],
  },
});
