import Product from '../../models/product.model.js';
import { Article } from '../../models/production/index.js';
import {
  cachedRead,
  ProductionCacheResource,
  ProductionCacheTtl,
} from './productionCache.helper.js';
import { attrValue, escapeRegexLiteral, factoryKey, refId, toNumber } from './coreReportHelpers.js';
import { baseProductFilter, CORE_REPORT_PRODUCT_SELECT, loadBrandsByProduct, styleIdsMatchingSearch } from './coreReportSources.js';
import {
  floorHoldingList,
  getArticlePositionSnapshot,
  hydrateArticlePositionSnapshot,
  snapshotProductDoc,
} from './articlePositionSnapshot.service.js';

const ALLOWED_SORT_FIELDS = new Set(['factoryCode', 'vendorCode', 'name', 'createdAt']);

/**
 * Active catalog items with a factory code, plus the same search as the Core Report.
 * @param {{ search?: string }} filter
 * @returns {Promise<Record<string, unknown>>}
 */
const buildProductFilter = async (filter = {}) => {
  const query = { ...baseProductFilter() };
  const search = typeof filter.search === 'string' ? filter.search.trim() : '';
  if (!search) return query;
  const regex = new RegExp(escapeRegexLiteral(search), 'i');
  const searchOr = [
    { name: regex },
    { factoryCode: regex },
    { vendorCode: regex },
    { internalCode: regex },
  ];
  const styleIds = await styleIdsMatchingSearch(regex);
  if (styleIds.length) searchOr.push({ styleCodes: { $in: styleIds } });
  return { $and: [query, { $or: searchOr }] };
};

/**
 * Snapshot rows that match the report search. No search returns the full catalog.
 * @param {object[]} products
 * @param {{ search?: string }} filter
 * @returns {Promise<object[]>}
 */
const scopeSnapshotProducts = async (products, filter = {}) => {
  const search = typeof filter.search === 'string' ? filter.search.trim() : '';
  if (!search) return products;
  const regex = new RegExp(escapeRegexLiteral(search), 'i');
  const styleIds = new Set((await styleIdsMatchingSearch(regex)).map((id) => refId(id)));
  return products.filter((product) => {
    if (
      regex.test(product.name) ||
      regex.test(product.factoryCode) ||
      regex.test(product.vendorCode) ||
      regex.test(product.internalCode)
    ) {
      return true;
    }
    return (product.styleCodes || []).some((id) => styleIds.has(id));
  });
};

/**
 * @param {Record<string, unknown>} product
 * @returns {string}
 */
const vendorOrInternal = (product) =>
  String(product.vendorCode ?? '').trim() || String(product.internalCode ?? '').trim();

/**
 * @param {string} productId
 * @param {Map<string, Map<string, number>>} pendingByProductVendor
 * @param {string[]} vendorColumns
 * @returns {Record<string, number>}
 */
const vendorPendingForProduct = (productId, pendingByProductVendor, vendorColumns) => {
  const byVendor = pendingByProductVendor.get(productId);
  /** @type {Record<string, number>} */
  const out = {};
  for (const vendor of vendorColumns) out[vendor] = toNumber(byVendor?.get(vendor));
  return out;
};

/**
 * @param {string[]} productIds
 * @param {Map<string, Map<string, number>>} pendingByProductVendor
 * @returns {string[]}
 */
const vendorColumnsForProducts = (productIds, pendingByProductVendor) => {
  const names = new Set();
  for (const productId of productIds) {
    const byVendor = pendingByProductVendor.get(productId);
    if (!byVendor) continue;
    for (const [vendor, qty] of byVendor) {
      if (qty > 0) names.add(vendor);
    }
  }
  return [...names].sort((left, right) => left.localeCompare(right, undefined, { sensitivity: 'base' }));
};

/**
 * One article-position row. Order lines are omitted unless the report page asks for them.
 * @param {Record<string, unknown>} product
 * @param {object} maps
 * @param {boolean} withOrders
 * @returns {object}
 */
const toPositionRow = (product, maps, withOrders) => {
  const productId = refId(product._id);
  const factory = String(product.factoryCode ?? '').trim();
  const key = factoryKey(factory);
  const warehouseStock = toNumber(maps.warehouseByProduct.get(productId));
  const qcPending = toNumber(maps.qcByFactory.get(key));
  const productionStock = toNumber(maps.productionByFactory.get(key));
  const inTransit = toNumber(maps.inTransitByProduct.get(productId));
  const vendorPending = vendorPendingForProduct(productId, maps.pendingByProductVendor, maps.vendorColumns);
  const vendorPendingTotal = maps.vendorColumns.reduce((sum, vendor) => sum + vendorPending[vendor], 0);
  const pipeline = warehouseStock + qcPending + productionStock + inTransit + vendorPendingTotal;
  const orders = maps.ordersByFactory.get(key) ?? { count: 0, plannedQty: 0, lines: [] };
  return {
    productId,
    brand: maps.brandsByProduct.get(productId) || '',
    vendorCode: vendorOrInternal(product),
    factoryCode: factory,
    color: attrValue(product.attributes, ['Color', 'colour']),
    type: attrValue(product.attributes, ['Type']),
    design: String(product.name ?? '').trim(),
    warehouseStock,
    qcPending,
    productionStock,
    inTransit,
    vendorPending,
    vendorPendingTotal,
    orderCount: orders.count,
    orderPlannedQty: orders.plannedQty,
    orders: withOrders ? orders.lines : [],
    pipeline,
  };
};

/**
 * Sums numeric row fields. Factory-keyed floors stay stamped on every product that shares the code.
 * @param {object} acc
 * @param {object} row
 * @param {string[]} vendorColumns
 * @returns {object}
 */
const addPositionMetrics = (acc, row, vendorColumns) => {
  acc.warehouseStock += row.warehouseStock;
  acc.qcPending += row.qcPending;
  acc.productionStock += row.productionStock;
  acc.inTransit += row.inTransit;
  acc.vendorPendingTotal += row.vendorPendingTotal;
  acc.orderCount += row.orderCount;
  acc.orderPlannedQty += row.orderPlannedQty;
  acc.pipeline += row.pipeline;
  for (const vendor of vendorColumns) {
    acc.vendorPending[vendor] = (acc.vendorPending[vendor] ?? 0) + toNumber(row.vendorPending[vendor]);
  }
  return acc;
};

/**
 * Zeroed totals for the page footer and the grand total.
 * @param {string[]} vendorColumns
 * @returns {object}
 */
const emptyMetrics = (vendorColumns) => ({
  warehouseStock: 0,
  qcPending: 0,
  productionStock: 0,
  inTransit: 0,
  vendorPending: Object.fromEntries(vendorColumns.map((vendor) => [vendor, 0])),
  vendorPendingTotal: 0,
  orderCount: 0,
  orderPlannedQty: 0,
  pipeline: 0,
});

/**
 * Paginated article position report.
 * @param {{ search?: string }} filter
 * @param {{ page?: number, limit?: number, sortBy?: string }} options
 */
export const getArticlePositionReport = async (filter = {}, options = {}) =>
  cachedRead({
    resource: ProductionCacheResource.REPORTS,
    operation: 'getArticlePositionReport:v2',
    input: { filter, options },
    ttlSeconds: ProductionCacheTtl.REPORT,
    loader: () => loadArticlePositionReport(filter, options),
  });

/**
 * Uncached page. Stock, floors, and orders come from the shared snapshot.
 * @param {Object} filter
 * @param {Object} options
 */
const loadArticlePositionReport = async (filter = {}, options = {}) => {
  const limit = Math.min(parseInt(String(options.limit), 10) || 25, 10000);
  const page = parseInt(String(options.page), 10) || 1;
  const rawSort =
    typeof options.sortBy === 'string' && options.sortBy.trim()
      ? options.sortBy.trim().split(',')[0]
      : 'factoryCode:asc';
  const [sortField, sortDir] = rawSort.split(':');
  const safeSortBy = `${ALLOWED_SORT_FIELDS.has(sortField) ? sortField : 'factoryCode'}:${
    sortDir === 'desc' ? 'desc' : 'asc'
  }`;

  const [snapshot, productFilter] = await Promise.all([
    getArticlePositionSnapshot(),
    buildProductFilter(filter),
  ]);
  const paged = await Product.paginate(productFilter, {
    page,
    limit,
    sortBy: safeSortBy,
    select: CORE_REPORT_PRODUCT_SELECT,
    lean: true,
  });

  const pageProducts = paged.results || [];
  const scoped = await scopeSnapshotProducts(snapshot.products, filter);
  const hydrated = hydrateArticlePositionSnapshot(snapshot);
  const allProductIds = scoped.map((product) => product.id);
  const [vendorColumns, brandsByProduct] = await Promise.all([
    Promise.resolve(vendorColumnsForProducts(allProductIds, hydrated.pendingByProductVendor)),
    loadBrandsByProduct(pageProducts),
  ]);
  const maps = { ...hydrated, brandsByProduct, vendorColumns };

  const results = pageProducts.map((product) => toPositionRow(product, maps, true));
  const pageTotals = results.reduce(
    (acc, row) => addPositionMetrics(acc, row, vendorColumns),
    emptyMetrics(vendorColumns)
  );

  const totals = emptyMetrics(vendorColumns);
  const footerMaps = { ...maps, brandsByProduct: new Map() };
  for (const product of scoped) {
    addPositionMetrics(totals, toPositionRow(snapshotProductDoc(product), footerMaps, false), vendorColumns);
  }

  const searchTerm = typeof filter.search === 'string' ? filter.search.trim() : '';
  return {
    results,
    page: paged.page,
    limit: paged.limit,
    totalPages: paged.totalPages,
    total: paged.totalResults,
    catalogTotal: searchTerm ? snapshot.products.length : paged.totalResults,
    vendorColumns,
    totals,
    pageTotals,
  };
};

/**
 * Grades each floor actually stores. Knitting only carries M4.
 * Checking floors carry M1 through M4, which is what M2, M3, and M4 management list.
 */
const QUALITY_FLOORS = [
  { floor: 'knitting', label: 'Knitting', grades: ['m4'] },
  { floor: 'checking', label: 'Checking', grades: ['m1', 'm2', 'm3', 'm4'] },
  { floor: 'secondaryChecking', label: 'Secondary checking', grades: ['m1', 'm2', 'm3', 'm4'] },
  { floor: 'finalChecking', label: 'Final checking', grades: ['m1', 'm2', 'm3', 'm4'] },
];

/**
 * M1–M4 on hand for one factory code, summed across its production articles.
 * Same floor quantities the M2, M3, and M4 lists read. Not part of the pipeline.
 * @param {string} factoryCode
 * @returns {Promise<object|null>}
 */
const loadQualityForFactory = async (factoryCode) => {
  const key = factoryKey(factoryCode);
  if (!key) return null;
  const gradePaths = [
    'floorQuantities.knitting.m4Quantity',
    'floorQuantities.checking.m1Quantity',
    'floorQuantities.checking.m2Quantity',
    'floorQuantities.checking.m3Quantity',
    'floorQuantities.checking.m4Quantity',
    'floorQuantities.secondaryChecking.m1Quantity',
    'floorQuantities.secondaryChecking.m2Quantity',
    'floorQuantities.secondaryChecking.m3Quantity',
    'floorQuantities.secondaryChecking.m4Quantity',
    'floorQuantities.finalChecking.m1Quantity',
    'floorQuantities.finalChecking.m2Quantity',
    'floorQuantities.finalChecking.m3Quantity',
    'floorQuantities.finalChecking.m4Quantity',
    'm3Tracking.outwardTotal',
    'm4Tracking.outwardTotal',
  ];
  const docs = await Article.aggregate([
    {
      $match: {
        $expr: {
          $eq: [{ $toLower: { $trim: { input: { $ifNull: ['$articleNumber', ''] } } } }, key],
        },
      },
    },
    { $project: Object.fromEntries(gradePaths.map((path) => [path.replace(/\./g, '_'), `$${path}`])) },
  ]);

  const floors = QUALITY_FLOORS.map((floor) => ({
    floor: floor.floor,
    label: floor.label,
    m1: floor.grades.includes('m1') ? 0 : null,
    m2: floor.grades.includes('m2') ? 0 : null,
    m3: floor.grades.includes('m3') ? 0 : null,
    m4: floor.grades.includes('m4') ? 0 : null,
  }));
  let m3Outward = 0;
  let m4Outward = 0;
  for (const doc of docs) {
    for (const row of floors) {
      for (const grade of ['m1', 'm2', 'm3', 'm4']) {
        if (row[grade] == null) continue;
        const path = `floorQuantities_${row.floor}_${grade}Quantity`;
        row[grade] += toNumber(doc[path]);
      }
    }
    m3Outward += toNumber(doc.m3Tracking_outwardTotal);
    m4Outward += toNumber(doc.m4Tracking_outwardTotal);
  }
  const onHand = (grade) => floors.reduce((sum, row) => sum + toNumber(row[grade]), 0);
  const m3OnHand = onHand('m3');
  const m4OnHand = onHand('m4');
  return {
    articles: docs.length,
    floors,
    m2OnHand: onHand('m2'),
    m3OnHand,
    m3Outward,
    m3Available: Math.max(0, m3OnHand - m3Outward),
    m4OnHand,
    m4Outward,
    m4Available: Math.max(0, m4OnHand - m4Outward),
  };
};

/**
 * Footer totals, top pipelines, vendors, floor holding, and one selected factory.
 * @param {{ factoryCode?: string }} query
 * @returns {Promise<object>}
 */
const loadArticleReportsDashboard = async (query = {}) => {
  const snapshot = await getArticlePositionSnapshot();
  const hydrated = hydrateArticlePositionSnapshot(snapshot);
  const products = snapshot.products;
  const vendorColumns = vendorColumnsForProducts(
    products.map((product) => product.id),
    hydrated.pendingByProductVendor
  );
  const maps = { ...hydrated, brandsByProduct: new Map(), vendorColumns };
  const rows = products.map((product) => toPositionRow(snapshotProductDoc(product), maps, false));
  const totals = rows.reduce((acc, row) => addPositionMetrics(acc, row, vendorColumns), emptyMetrics(vendorColumns));
  const topRows = [...rows]
    .sort((left, right) => right.pipeline - left.pipeline || right.warehouseStock - left.warehouseStock)
    .slice(0, 8);

  const requested = typeof query.factoryCode === 'string' ? query.factoryCode.trim() : '';
  const selectedKey = factoryKey(requested);
  const selectedRow = selectedKey
    ? rows
        .filter((row) => factoryKey(row.factoryCode) === selectedKey)
        .sort((left, right) => right.pipeline - left.pipeline)[0]
    : null;

  const brandIds = new Set(topRows.map((row) => row.productId));
  if (selectedRow) brandIds.add(selectedRow.productId);
  const brandsByProduct = await loadBrandsByProduct(
    products.filter((product) => brandIds.has(product.id)).map((product) => snapshotProductDoc(product))
  );

  const vendors = Object.entries(totals.vendorPending)
    .map(([name, qty]) => ({ name, qty: toNumber(qty) }))
    .filter((row) => row.qty > 0)
    .sort((left, right) => right.qty - left.qty)
    .slice(0, 8);

  const selectedFloors = selectedRow
    ? hydrated.floorsByFactory.get(factoryKey(selectedRow.factoryCode)) || {}
    : null;
  const quality = selectedRow ? await loadQualityForFactory(selectedRow.factoryCode) : null;
  const selectedFloorRows = selectedRow ? floorHoldingList(selectedFloors) : [];
  if (selectedRow) {
    selectedFloorRows.push({
      floor: 'vendor',
      label: 'Vendor PO',
      group: 'vendor',
      qty: selectedRow.vendorPendingTotal,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    articles: products.length,
    factoryCode: requested,
    totals: {
      warehouseStock: totals.warehouseStock,
      qcPending: totals.qcPending,
      productionStock: totals.productionStock,
      inTransit: totals.inTransit,
      vendorPendingTotal: totals.vendorPendingTotal,
      orderCount: totals.orderCount,
      orderPlannedQty: totals.orderPlannedQty,
      pipeline: totals.pipeline,
    },
    floors: snapshot.floorHolding,
    top: topRows.map((row) => ({
      factoryCode: row.factoryCode || '—',
      design: row.design || '—',
      brand: brandsByProduct.get(row.productId) || '',
      warehouseStock: row.warehouseStock,
      qcPending: row.qcPending,
      productionStock: row.productionStock,
      inTransit: row.inTransit,
      vendorPending: row.vendorPendingTotal,
      pipeline: row.pipeline,
    })),
    vendors,
    selected: selectedRow
      ? {
          factoryCode: selectedRow.factoryCode,
          design: selectedRow.design || '—',
          brand: brandsByProduct.get(selectedRow.productId) || '',
          warehouseStock: selectedRow.warehouseStock,
          qcPending: selectedRow.qcPending,
          productionStock: selectedRow.productionStock,
          inTransit: selectedRow.inTransit,
          vendorPending: selectedRow.vendorPendingTotal,
          orderCount: selectedRow.orderCount,
          orderPlannedQty: selectedRow.orderPlannedQty,
          pipeline: selectedRow.pipeline,
          floors: selectedFloorRows,
          quality,
        }
      : null,
  };
};

/**
 * Article reports dashboard. The heavy snapshot is cached on its own key.
 * @param {{ factoryCode?: string }} [query]
 * @returns {Promise<object>}
 */
export const getArticleReportsDashboard = async (query = {}) => {
  const factoryCode = typeof query.factoryCode === 'string' ? query.factoryCode.trim() : '';
  return cachedRead({
    resource: ProductionCacheResource.REPORTS,
    operation: 'getArticleReportsDashboard:v3',
    input: { factoryCode },
    ttlSeconds: ProductionCacheTtl.REPORT,
    loader: () => loadArticleReportsDashboard({ factoryCode }),
  });
};
