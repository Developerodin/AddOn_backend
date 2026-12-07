/**
 * Shapes warehouse dashboard aggregates into the payload the page renders.
 * Counts and quantities stay the same as the four warehouse reports.
 */

const TOP = 8;

/**
 * Coerces a stored number.
 * @param {unknown} value
 * @returns {number}
 */
const toNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

/**
 * @param {string} from
 * @param {string} to
 * @returns {{ from: string, to: string, requestedFrom: string, requestedTo: string, shifted: boolean }}
 */
export const windowMeta = (from, to) => ({
  from,
  to,
  requestedFrom: from,
  requestedTo: to,
  shifted: false,
});

/**
 * Live warehouse stock. Blocked is inside total. Damaged is not saleable and stays separate.
 * @param {{ totals?: object[], top?: object[] }} facet
 * @returns {object}
 */
export const shapeStock = (facet = {}) => {
  const row = facet.totals?.[0] || {};
  return {
    styles: toNumber(row.styles),
    total: toNumber(row.total),
    blocked: toNumber(row.blocked),
    available: toNumber(row.available),
    damaged: toNumber(row.damaged),
    withAvailable: toNumber(row.withAvailable),
    withBlocked: toNumber(row.withBlocked),
    zero: toNumber(row.zero),
    top: (facet.top || []).slice(0, TOP).map((item) => ({
      style: String(item.styleCode || '—'),
      product: String(item.product || '—'),
      factory: String(item.factory || '—'),
      brand: String(item.brand || '—'),
      total: toNumber(item.totalQuantity),
      blocked: toNumber(item.blockedQuantity),
      available: toNumber(item.availableQuantity),
    })),
  };
};

/**
 * Inward receive totals, source split, status split, and daily received qty.
 * Gap is factory qty minus received qty, the same subtraction as the report footer.
 * @param {{ totals?: object[], bySource?: object[], byStatus?: object[], daily?: object[] }} facet
 * @returns {object}
 */
export const shapeInward = (facet = {}) => {
  const row = facet.totals?.[0] || {};
  const factoryQty = toNumber(row.factoryQty);
  const receivedQty = toNumber(row.receivedQty);
  return {
    lines: toNumber(row.lines),
    factoryQty,
    receivedQty,
    gap: factoryQty - receivedQty,
    bySource: (facet.bySource || []).map((item) => ({
      name: item._id || 'unknown',
      lines: toNumber(item.lines),
      factoryQty: toNumber(item.factoryQty),
      receivedQty: toNumber(item.receivedQty),
    })),
    byStatus: (facet.byStatus || []).map((item) => {
      const factory = toNumber(item.factoryQty);
      const received = toNumber(item.receivedQty);
      return {
        name: item._id || 'unknown',
        lines: toNumber(item.lines),
        factoryQty: factory,
        receivedQty: received,
        gap: factory - received,
      };
    }),
    daily: (facet.daily || []).map((item) => ({
      date: item._id,
      receivedQty: toNumber(item.receivedQty),
      factoryQty: toNumber(item.factoryQty),
    })),
  };
};

/**
 * Fulfilment buckets, flow stages, client types, and the largest clients.
 * @param {{ buckets?: object[], byStatus?: object[], byType?: object[], clients?: object[] }} facet
 * @returns {object}
 */
export const shapeFulfilment = (facet = {}) => {
  const buckets = { fulfilled: { orders: 0, qty: 0 }, pending: { orders: 0, qty: 0 }, cancelled: { orders: 0, qty: 0 } };
  for (const item of facet.buckets || []) {
    const key = item._id;
    if (!buckets[key]) continue;
    buckets[key] = { orders: toNumber(item.orders), qty: toNumber(item.qty) };
  }
  const orders = buckets.fulfilled.orders + buckets.pending.orders + buckets.cancelled.orders;
  const qty = buckets.fulfilled.qty + buckets.pending.qty + buckets.cancelled.qty;
  return {
    orders,
    qty,
    fulfilled: buckets.fulfilled.orders,
    pending: buckets.pending.orders,
    cancelled: buckets.cancelled.orders,
    fulfilledQty: buckets.fulfilled.qty,
    pendingQty: buckets.pending.qty,
    byStatus: (facet.byStatus || []).map((item) => ({
      name: item._id || 'order-created',
      orders: toNumber(item.orders),
      qty: toNumber(item.qty),
    })),
    byType: (facet.byType || []).map((item) => ({
      name: item._id || 'Unknown',
      orders: toNumber(item.orders),
      qty: toNumber(item.qty),
    })),
    clients: (facet.clients || []).slice(0, TOP).map((item) => ({
      client: item._id?.client || 'Unknown',
      type: item._id?.type || '',
      orders: toNumber(item.orders),
      qty: toNumber(item.qty),
    })),
  };
};

/**
 * Return report totals. RTO is a count of returns, not a quantity.
 * @param {{ totals?: object[], byReason?: object[], byStatus?: object[], recent?: object[] }} facet
 * @returns {object}
 */
export const shapeReturns = (facet = {}) => {
  let count = 0;
  let rto = 0;
  let rtv = 0;
  let invoiceQty = 0;
  let scannedQty = 0;
  let verifiedQty = 0;
  for (const item of facet.totals || []) {
    count += toNumber(item.count);
    invoiceQty += toNumber(item.invoiceQty);
    scannedQty += toNumber(item.scannedQty);
    verifiedQty += toNumber(item.verifiedQty);
    if (item._id === 'rto') rto += toNumber(item.count);
    if (item._id === 'rtv') rtv += toNumber(item.count);
  }
  return {
    count,
    rto,
    rtv,
    invoiceQty,
    scannedQty,
    verifiedQty,
    byReason: (facet.byReason || []).map((item) => ({
      name: item._id || 'other',
      count: toNumber(item.count),
      invoiceQty: toNumber(item.invoiceQty),
    })),
    byStatus: (facet.byStatus || []).map((item) => ({
      name: item._id || 'scanning',
      count: toNumber(item.count),
    })),
    recent: (facet.recent || []).map((item) => ({
      returnNumber: item.returnNumber || '—',
      type: item.type || '',
      status: item.status || '',
      reason: item.reason || '',
      client: item.clientName || '—',
      invoiceQty: toNumber(item.invoiceQty),
      scannedQty: toNumber(item.scannedQty),
    })),
  };
};

/**
 * Zero payload used when a panel fails.
 * @returns {object}
 */
export const emptyWarehouseDashboard = () => ({
  stock: shapeStock(),
  inward: shapeInward(),
  fulfilment: shapeFulfilment(),
  returns: shapeReturns(),
});
