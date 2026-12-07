/**
 * Shapes the sales-and-order dashboard aggregate.
 * Stage counts match the report header: cancelled is not added to Created.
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
 * @param {{ totals?: object[], byStage?: object[], byType?: object[], byCategory?: object[], daily?: object[], clients?: object[], recent?: object[] }} facet
 * @returns {object}
 */
export const shapeSales = (facet = {}) => {
  const row = facet.totals?.[0] || {};
  const stageCount = (name) => toNumber((facet.byStage || []).find((item) => item._id === name)?.orders);
  return {
    orders: toNumber(row.orders),
    qty: toNumber(row.qty),
    created: stageCount('created'),
    pick: stageCount('pick'),
    scan: stageCount('scan'),
    bill: stageCount('bill'),
    dispatch: stageCount('dispatch'),
    cancelled: stageCount('cancelled'),
    withReturns: toNumber(row.withReturns),
    byType: (facet.byType || []).map((item) => ({
      name: item._id || 'Unknown',
      orders: toNumber(item.orders),
      qty: toNumber(item.qty),
    })),
    byCategory: (facet.byCategory || []).slice(0, TOP).map((item) => ({
      name: item._id || 'Uncategorised',
      orders: toNumber(item.orders),
      qty: toNumber(item.qty),
    })),
    daily: (facet.daily || []).map((item) => ({
      date: item._id,
      orders: toNumber(item.orders),
      qty: toNumber(item.qty),
    })),
    clients: (facet.clients || []).slice(0, TOP).map((item) => ({
      client: item._id?.client || 'Unknown',
      type: item._id?.type || '',
      orders: toNumber(item.orders),
      qty: toNumber(item.qty),
    })),
    recent: (facet.recent || []).map((item) => ({
      orderNumber: item.orderNumber || '—',
      client: item.clientName || '—',
      type: item.clientType || '',
      qty: toNumber(item.qty),
      stage: item.flow || 'order-created',
      date: item.dateKey || '',
    })),
  };
};

/**
 * Zero payload used when the panel fails.
 * @returns {object}
 */
export const emptySalesDashboard = () => shapeSales();
