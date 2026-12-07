import mongoose from 'mongoose';
import { Article, ProductionOrder } from '../../models/production/index.js';
import { ALL_FLOOR_KEYS, getFloorNameFromKey } from '../../utils/floorLabelMap.js';

/** Case-insensitive prefix indexes on orderNumber / articleNumber use this collation. */
const SEARCH_COLLATION = { locale: 'en', strength: 2 };

/** Safety cap so a very broad prefix cannot build an unbounded $in. Ids only, not documents. */
const SEARCH_ID_CAP = 5000;

/** Supervisor list never needs more than the page-size control (max 100). */
const LIST_LIMIT_CAP = 100;

const LIST_ORDER_SELECT = 'orderNumber priority status currentFloor orderNote createdAt updatedAt articles';
const LIST_ARTICLE_SELECT = 'articleNumber plannedQuantity';

/** Numeric floor buckets only. Skips transferredData so the tracker page stays small. */
const TRACKER_ARTICLE_SELECT = [
  'articleNumber',
  'plannedQuantity',
  ...ALL_FLOOR_KEYS.flatMap((key) => [
    `floorQuantities.${key}.remaining`,
    `floorQuantities.${key}.received`,
    `floorQuantities.${key}.transferred`,
  ]),
].join(' ');

/**
 * Escapes user text for a literal Mongo regex.
 * @param {string} raw
 * @returns {string}
 */
export const escapeRegexLiteral = (raw) => String(raw).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Collects order ids for a pattern via the orderNumber and articleNumber indexes.
 * Also keeps article ids so orders are found through the `articles` array when `orderId` is stale.
 * @param {RegExp} pattern
 * @param {boolean} useCollation - Prefix queries pass true so the collation index is used
 * @returns {Promise<object|null>}
 */
const collectIdClause = async (pattern, useCollation) => {
  const orderQuery = ProductionOrder.find({ orderNumber: pattern }).select('_id').limit(SEARCH_ID_CAP);
  const noteQuery = ProductionOrder.find({ orderNote: pattern }).select('_id').limit(SEARCH_ID_CAP);
  const articleQuery = Article.find({ articleNumber: pattern }).select('_id orderId').limit(SEARCH_ID_CAP);
  if (useCollation) {
    orderQuery.collation(SEARCH_COLLATION);
    noteQuery.collation(SEARCH_COLLATION);
    articleQuery.collation(SEARCH_COLLATION);
  }
  const [orders, notes, articles] = await Promise.all([
    orderQuery.lean(),
    noteQuery.lean(),
    articleQuery.lean(),
  ]);

  const orderIds = [];
  for (const order of orders) {
    if (order._id) orderIds.push(order._id);
  }
  for (const order of notes) {
    if (order._id) orderIds.push(order._id);
  }
  const articleIds = [];
  for (const article of articles) {
    if (article._id) articleIds.push(article._id);
    if (article.orderId) orderIds.push(article.orderId);
  }

  const or = [];
  if (orderIds.length > 0) or.push({ _id: { $in: orderIds } });
  if (articleIds.length > 0) or.push({ articles: { $in: articleIds } });
  if (or.length === 0) return null;
  return or.length === 1 ? or[0] : { $or: or };
};

/**
 * Folds two id clauses into one. A prefix hit must not hide a contains hit.
 * @param {object|null} left
 * @param {object|null} right
 * @returns {object|null}
 */
const mergeIdClauses = (left, right) => {
  if (!left) return right;
  if (!right) return left;
  const parts = [];
  const push = (clause) => {
    if (clause.$or) parts.push(...clause.$or);
    else parts.push(clause);
  };
  push(left);
  push(right);
  const orderIds = [];
  const articleIds = [];
  for (const part of parts) {
    if (part._id?.$in) orderIds.push(...part._id.$in);
    if (part.articles?.$in) articleIds.push(...part.articles.$in);
  }
  const or = [];
  if (orderIds.length > 0) or.push({ _id: { $in: orderIds } });
  if (articleIds.length > 0) or.push({ articles: { $in: articleIds } });
  if (or.length === 0) return null;
  return or.length === 1 ? or[0] : { $or: or };
};

/**
 * Order-number spellings to try besides the raw text.
 * "150" and "ORD-150" both resolve to ORD-000150.
 * @param {string} trimmed
 * @returns {string[]}
 */
const orderNumberAliases = (trimmed) => {
  const aliases = [];
  const digits = trimmed.match(/^(?:ord-?)?(\d{1,6})$/i);
  if (!digits) return aliases;
  const canonical = `ORD-${digits[1].padStart(6, '0')}`;
  if (canonical.toLowerCase() !== trimmed.toLowerCase()) aliases.push(canonical);
  return aliases;
};

/**
 * Turns the supervisor search box into an indexed order filter.
 * Prefix match uses collation indexes. Contains match is merged in, so a prefix
 * hit on a different order does not hide the order the user typed.
 * @param {string} searchTerm
 * @returns {Promise<object|null>} null when blank; `{ _id: { $in: [] } }` when nothing matches
 */
export const buildSupervisorSearchClause = async (searchTerm) => {
  const trimmed = String(searchTerm || '').trim();
  if (!trimmed) return null;

  const terms = [trimmed, ...orderNumberAliases(trimmed)];
  let clause = null;
  for (const term of terms) {
    const escaped = escapeRegexLiteral(term);
    const prefixClause = await collectIdClause(new RegExp(`^${escaped}`), true);
    const containsClause = term.length >= 2
      ? await collectIdClause(new RegExp(escaped, 'i'), false)
      : null;
    clause = mergeIdClauses(clause, mergeIdClauses(prefixClause, containsClause));
  }

  const idOr = [];
  if (/^[a-fA-F0-9]{24}$/.test(trimmed)) {
    idOr.push({ _id: new mongoose.Types.ObjectId(trimmed) });
  }
  if (!clause && idOr.length === 0) return { _id: { $in: [] } };
  if (!clause) return idOr[0];
  if (idOr.length === 0) return clause;
  const existingOr = clause.$or ? clause.$or : [clause];
  return { $or: [...idOr, ...existingOr] };
};

/**
 * Paginated supervisor order list: lean, projected articles, no machine/logs/history.
 * `filter` must already include any search clause.
 * @param {object} filter
 * @param {object} options
 * @returns {Promise<object>}
 */
export const querySupervisorOrderList = async (filter, options = {}) => {
  const requested = parseInt(options.limit, 10);
  const limit = Math.min(Math.max(Number.isFinite(requested) && requested > 0 ? requested : 10, 1), LIST_LIMIT_CAP);
  const page = parseInt(options.page, 10);

  return ProductionOrder.paginate(filter, {
    sortBy: options.sortBy || 'createdAt:desc',
    limit,
    page: Number.isFinite(page) && page > 0 ? page : 1,
    select: LIST_ORDER_SELECT,
    lean: true,
    populate: {
      path: 'articles',
      select: LIST_ARTICLE_SELECT,
    },
  });
};

/**
 * One number for a floor after the articles are already summed.
 * Remaining is the qty still on that floor. If nothing is left, received
 * (then transferred) is shown so a floor that already moved qty stays visible.
 * @param {{ remaining: number, received: number, transferred: number }} bucket
 * @returns {number}
 */
const floorDisplayQty = (bucket) => {
  if (bucket.remaining > 0) return bucket.remaining;
  if (bucket.received > 0) return bucket.received;
  return bucket.transferred;
};

/**
 * Sums every floor across all articles. Every floor is returned, including zeros.
 * @param {Array<{ floorQuantities?: object, plannedQuantity?: number }>} articles
 * @returns {{ floorSummary: Array<{ floor: string, floorKey: string, qty: number }>, warehouseQty: number, completedQty: number, totalQty: number, tillDispatchQty: number }}
 */
const rollupArticleFloors = (articles) => {
  const buckets = {};
  let warehouseQty = 0;
  let completedQty = 0;
  let totalQty = 0;
  let tillDispatchQty = 0;
  for (const key of ALL_FLOOR_KEYS) {
    buckets[key] = { remaining: 0, received: 0, transferred: 0 };
  }
  for (const article of articles || []) {
    const quantities = article.floorQuantities || {};
    totalQty += Number(article.plannedQuantity) || 0;
    warehouseQty += Number(quantities.warehouse?.received) || 0;
    completedQty += Number(quantities.dispatch?.transferred) || 0;
    for (const key of ALL_FLOOR_KEYS) {
      const floor = quantities[key] || {};
      const bucket = buckets[key];
      const remaining = Number(floor.remaining) || 0;
      bucket.remaining += remaining;
      bucket.received += Number(floor.received) || 0;
      bucket.transferred += Number(floor.transferred) || 0;
      if (key !== 'warehouse') tillDispatchQty += remaining;
    }
  }
  const floorSummary = ALL_FLOOR_KEYS.map((key) => ({
    floor: getFloorNameFromKey(key) || key,
    floorKey: key,
    qty: floorDisplayQty(buckets[key]),
  }));
  return { floorSummary, warehouseQty, completedQty, totalQty, tillDispatchQty };
};

/**
 * Tracker list: same page as the supervisor list, plus a combined floor qty rollup.
 * @param {object} filter
 * @param {object} options
 * @returns {Promise<object>}
 */
export const queryTrackerOrderList = async (filter, options = {}) => {
  const requested = parseInt(options.limit, 10);
  const limit = Math.min(Math.max(Number.isFinite(requested) && requested > 0 ? requested : 10, 1), LIST_LIMIT_CAP);
  const page = parseInt(options.page, 10);

  const pageResult = await ProductionOrder.paginate(filter, {
    sortBy: options.sortBy || 'createdAt:desc',
    limit,
    page: Number.isFinite(page) && page > 0 ? page : 1,
    select: LIST_ORDER_SELECT,
    lean: true,
    populate: {
      path: 'articles',
      select: TRACKER_ARTICLE_SELECT,
    },
  });

  pageResult.results = (pageResult.results || []).map((order) => {
    const rollup = rollupArticleFloors(order.articles);
    const articles = (order.articles || []).map((article) => ({
      _id: article._id,
      articleNumber: article.articleNumber,
      plannedQuantity: article.plannedQuantity,
    }));
    return { ...order, ...rollup, articles };
  });

  return pageResult;
};
