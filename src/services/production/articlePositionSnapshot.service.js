import Product from '../../models/product.model.js';
import { Article, ProductionOrder } from '../../models/production/index.js';
import { OrderStatus } from '../../models/production/enums.js';
import {
  cachedRead,
  ProductionCacheResource,
  ProductionCacheTtl,
} from './productionCache.helper.js';
import { factoryKey, refId, styleIdsFromProduct, toNumber } from './coreReportHelpers.js';
import { baseProductFilter, loadVendorPoPending, loadWarehouseStockByProduct } from './coreReportSources.js';

const CLOSED_ORDER_STATUSES = [OrderStatus.COMPLETED, OrderStatus.CANCELLED, OrderStatus.SHORT_CLOSE];
const SNAPSHOT_PRODUCT_SELECT = '_id factoryCode name vendorCode internalCode styleCodes';

/** Floors that make up QC pending. Order matches the article-position formula. */
export const QC_FLOORS = ['checking', 'secondaryChecking', 'finalChecking'];

/** Floors that make up production stock. QC floors are not in this list. */
export const PRODUCTION_FLOORS = ['knitting', 'linking', 'washing', 'boarding', 'silicon', 'branding', 'reBoarding'];

/**
 * Shop-floor order: knitting through final checking, then dispatch and the warehouse floor.
 * QC and production KPI buckets stay separate so the report footer does not change.
 */
export const ARTICLE_FLOORS = [
  { floor: 'knitting', label: 'Knitting', group: 'production' },
  { floor: 'linking', label: 'Linking', group: 'production' },
  { floor: 'checking', label: 'Checking', group: 'qc' },
  { floor: 'washing', label: 'Washing', group: 'production' },
  { floor: 'boarding', label: 'Boarding', group: 'production' },
  { floor: 'silicon', label: 'Silicon', group: 'production' },
  { floor: 'secondaryChecking', label: 'Secondary checking', group: 'qc' },
  { floor: 'branding', label: 'Branding', group: 'production' },
  { floor: 'reBoarding', label: 'Re-boarding', group: 'production' },
  { floor: 'finalChecking', label: 'Final checking', group: 'qc' },
  { floor: 'dispatch', label: 'Dispatch', group: 'dispatch' },
  { floor: 'warehouse', label: 'Warehouse floor', group: 'warehouse' },
];

/**
 * Sums floor remaining paths inside an aggregation expression.
 * @param {string[]} floors
 * @returns {Record<string, unknown>}
 */
const remainingSum = (floors) => ({
  $add: floors.map((floor) => ({ $ifNull: [`$floorQuantities.${floor}.remaining`, 0] })),
});

/**
 * One `$ifNull` for a single floor remaining.
 * @param {string} floor
 * @returns {Record<string, unknown>}
 */
const floorRemaining = (floor) => ({ $ifNull: [`$floorQuantities.${floor}.remaining`, 0] });

/**
 * Turns a floor-qty record into the dashboard list. Missing floors are zero.
 * Null is treated as empty. A default parameter does not replace null.
 * @param {Record<string, number> | null | undefined} qtyByFloor
 * @returns {Array<{ floor: string, label: string, group: string, qty: number }>}
 */
export const floorHoldingList = (qtyByFloor) => {
  const qty = qtyByFloor || {};
  return ARTICLE_FLOORS.map((floor) => ({
    floor: floor.floor,
    label: floor.label,
    group: floor.group,
    qty: toNumber(qty[floor.floor]),
  }));
};

/**
 * QC, production, and each floor remaining, keyed by factory code.
 * One article scan. Global holding is summed once per article number.
 * @returns {Promise<{ floorsByFactory: Record<string, { qc: number, production: number, floors: Record<string, number> }>, floorHolding: Array<{ floor: string, label: string, group: string, qty: number }> }>}
 */
const loadFloorRemainingByFactory = async () => {
  const floorProjects = Object.fromEntries(ARTICLE_FLOORS.map((floor) => [floor.floor, floorRemaining(floor.floor)]));
  const floorSums = Object.fromEntries(ARTICLE_FLOORS.map((floor) => [floor.floor, { $sum: `$${floor.floor}` }]));
  const rows = await Article.aggregate([
    {
      $project: {
        articleNumber: 1,
        qc: remainingSum(QC_FLOORS),
        production: remainingSum(PRODUCTION_FLOORS),
        ...floorProjects,
      },
    },
    {
      $group: {
        _id: { $toLower: { $trim: { input: { $ifNull: ['$articleNumber', ''] } } } },
        qc: { $sum: '$qc' },
        production: { $sum: '$production' },
        ...floorSums,
      },
    },
  ]);

  /** @type {Record<string, { qc: number, production: number, floors: Record<string, number> }>} */
  const floorsByFactory = {};
  /** @type {Record<string, number>} */
  const holding = Object.fromEntries(ARTICLE_FLOORS.map((floor) => [floor.floor, 0]));
  for (const row of rows) {
    const key = factoryKey(row._id);
    if (!key) continue;
    /** @type {Record<string, number>} */
    const floors = {};
    for (const floor of ARTICLE_FLOORS) {
      const qty = toNumber(row[floor.floor]);
      floors[floor.floor] = qty;
      holding[floor.floor] += qty;
    }
    floorsByFactory[key] = {
      qc: toNumber(row.qc),
      production: toNumber(row.production),
      floors,
    };
  }
  return { floorsByFactory, floorHolding: floorHoldingList(holding) };
};

/**
 * Open production orders rolled up by factory code, including drawer lines.
 * The dashboard response drops the lines; the report still reads them from here.
 * @returns {Promise<Record<string, { count: number, plannedQty: number, lines: object[] }>>}
 */
const loadOpenOrdersByFactory = async () => {
  const orders = await ProductionOrder.find({ status: { $nin: CLOSED_ORDER_STATUSES } })
    .select('orderNumber status articles')
    .lean();
  /** @type {Map<string, { orderId: string, orderNumber: string, status: string }>} */
  const orderByArticle = new Map();
  /** @type {import('mongoose').Types.ObjectId[]} */
  const articleIds = [];
  for (const order of orders) {
    const orderId = refId(order._id);
    for (const articleId of order.articles ?? []) {
      const id = refId(articleId);
      if (!id) continue;
      articleIds.push(articleId);
      orderByArticle.set(id, {
        orderId,
        orderNumber: String(order.orderNumber ?? '').trim() || orderId,
        status: String(order.status ?? ''),
      });
    }
  }

  const articles = articleIds.length
    ? await Article.find({ _id: { $in: articleIds } }).select('articleNumber plannedQuantity').lean()
    : [];

  /** @type {Map<string, Map<string, { orderId: string, orderNumber: string, status: string, plannedQty: number }>>} */
  const byFactory = new Map();
  for (const article of articles) {
    const key = factoryKey(article.articleNumber);
    const order = orderByArticle.get(refId(article._id));
    if (!key || !order?.orderId) continue;
    if (!byFactory.has(key)) byFactory.set(key, new Map());
    const lines = byFactory.get(key);
    const planned = toNumber(article.plannedQuantity);
    const existing = lines.get(order.orderId);
    if (existing) {
      existing.plannedQty += planned;
      continue;
    }
    lines.set(order.orderId, {
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      status: order.status,
      plannedQty: planned,
    });
  }

  /** @type {Record<string, { count: number, plannedQty: number, lines: object[] }>} */
  const out = {};
  for (const [key, lines] of byFactory) {
    const list = [...lines.values()].sort((left, right) => left.orderNumber.localeCompare(right.orderNumber));
    out[key] = {
      count: list.length,
      plannedQty: list.reduce((sum, line) => sum + line.plannedQty, 0),
      lines: list,
    };
  }
  return out;
};

/**
 * Plain-object copy of a product-id number map so Redis can store the snapshot.
 * @param {Map<string, number>} map
 * @returns {Record<string, number>}
 */
const numberMapToObject = (map) => Object.fromEntries(map);

/**
 * Loads catalog, stock, vendor PO, floors, and open orders once.
 * Page and limit are not part of this payload.
 * @returns {Promise<object>}
 */
const loadArticlePositionSnapshot = async () => {
  const docs = await Product.find(baseProductFilter()).select(SNAPSHOT_PRODUCT_SELECT).lean();
  const products = docs.map((product) => ({
    id: refId(product._id),
    factoryCode: String(product.factoryCode ?? ''),
    name: String(product.name ?? ''),
    vendorCode: String(product.vendorCode ?? ''),
    internalCode: String(product.internalCode ?? ''),
    styleCodes: styleIdsFromProduct(product),
  }));
  const stockProducts = products.map((product) => ({
    _id: product.id,
    factoryCode: product.factoryCode,
    styleCodes: product.styleCodes,
  }));

  const [warehouseByProduct, vendorPo, floors, ordersByFactory] = await Promise.all([
    loadWarehouseStockByProduct(stockProducts),
    loadVendorPoPending(),
    loadFloorRemainingByFactory(),
    loadOpenOrdersByFactory(),
  ]);

  /** @type {Record<string, Record<string, number>>} */
  const pendingByProductVendor = {};
  for (const [productId, byVendor] of vendorPo.pendingByProductVendor) {
    pendingByProductVendor[productId] = Object.fromEntries(byVendor);
  }

  return {
    products,
    warehouseByProduct: numberMapToObject(warehouseByProduct),
    inTransitByProduct: numberMapToObject(vendorPo.inTransitByProduct),
    pendingByProductVendor,
    floorsByFactory: floors.floorsByFactory,
    floorHolding: floors.floorHolding,
    ordersByFactory,
  };
};

/**
 * Shared article-position snapshot. Cached without page, limit, or search.
 * @returns {Promise<object>}
 */
export const getArticlePositionSnapshot = async () =>
  cachedRead({
    resource: ProductionCacheResource.REPORTS,
    operation: 'getArticlePositionSnapshot:v2',
    input: {},
    ttlSeconds: ProductionCacheTtl.REPORT,
    loader: loadArticlePositionSnapshot,
  });

/**
 * Rebuilds the Maps the row builder expects. Cheap next to the Mongo work.
 * Order lines stay on the order map for the report drawer. Dashboard rows pass withOrders false.
 * @param {object} snapshot
 * @returns {object}
 */
export const hydrateArticlePositionSnapshot = (snapshot) => {
  /** @type {Map<string, number>} */
  const qcByFactory = new Map();
  /** @type {Map<string, number>} */
  const productionByFactory = new Map();
  /** @type {Map<string, Record<string, number>>} */
  const floorsByFactory = new Map();
  for (const [key, row] of Object.entries(snapshot.floorsByFactory || {})) {
    qcByFactory.set(key, toNumber(row.qc));
    productionByFactory.set(key, toNumber(row.production));
    floorsByFactory.set(key, row.floors || {});
  }

  /** @type {Map<string, Map<string, number>>} */
  const pendingByProductVendor = new Map();
  for (const [productId, byVendor] of Object.entries(snapshot.pendingByProductVendor || {})) {
    pendingByProductVendor.set(productId, new Map(Object.entries(byVendor)));
  }

  return {
    qcByFactory,
    productionByFactory,
    floorsByFactory,
    warehouseByProduct: new Map(Object.entries(snapshot.warehouseByProduct || {})),
    inTransitByProduct: new Map(Object.entries(snapshot.inTransitByProduct || {})),
    pendingByProductVendor,
    ordersByFactory: new Map(Object.entries(snapshot.ordersByFactory || {})),
  };
};

/**
 * Snapshot product as the shape `toPositionRow` and brand loading already accept.
 * @param {object} product
 * @returns {object}
 */
export const snapshotProductDoc = (product) => ({
  _id: product.id,
  factoryCode: product.factoryCode,
  name: product.name,
  vendorCode: product.vendorCode,
  internalCode: product.internalCode,
  styleCodes: product.styleCodes,
});
