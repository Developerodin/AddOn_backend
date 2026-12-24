import { randomUUID } from 'node:crypto';
import httpStatus from 'http-status';
import ContainerMovement from '../../models/production/containerMovement.model.js';
import Article from '../../models/production/article.model.js';
import ProductionOrder from '../../models/production/productionOrder.model.js';
import ContainersMaster from '../../models/production/containersMaster.model.js';
import User from '../../models/user.model.js';
import ApiError from '../../utils/ApiError.js';
import {
  diffContainerItems,
  movementRefId,
  snapshotContainerItems,
  toMovementQty,
} from '../../utils/containerMovement.util.js';

/**
 * Resolve a user id for ledger rows.
 * @param {unknown} user
 * @returns {string}
 */
export function movementUserId(user) {
  if (!user) return 'system';
  if (typeof user === 'string' && user.trim()) return user.trim();
  return user.id || user._id?.toString() || 'system';
}

/**
 * Build container identity fields from a ContainersMaster doc.
 * @param {import('mongoose').Document|object} container
 * @returns {{ containerId: unknown, containerName: string, barcode: string, floor: string }}
 */
function containerIdentity(container) {
  return {
    containerId: container._id,
    containerName: container.containerName || '',
    barcode: container.barcode || (container._id ? String(container._id) : ''),
    floor: container.activeFloor || '',
  };
}

/**
 * Attach articleNumber / orderNumber so recovery does not depend on later joins.
 * @param {Array<object>} rows
 * @returns {Promise<Array<object>>}
 */
async function enrichMovementRows(rows) {
  const articleIds = [...new Set(rows.map((row) => row.articleId).filter(Boolean))];
  if (articleIds.length === 0) return rows;

  const articles = await Article.find({ _id: { $in: articleIds } })
    .select('_id articleNumber orderId')
    .lean();
  const articleById = new Map(articles.map((article) => [String(article._id), article]));
  const orderIds = [...new Set(articles.map((article) => article.orderId).filter(Boolean))];
  const orders = orderIds.length
    ? await ProductionOrder.find({ _id: { $in: orderIds } }).select('_id orderNumber').lean()
    : [];
  const orderById = new Map(orders.map((order) => [String(order._id), order]));

  return rows.map((row) => {
    if (!row.articleId) return row;
    const article = articleById.get(String(row.articleId));
    if (!article) return row;
    const order = article.orderId ? orderById.get(String(article.orderId)) : null;
    return {
      ...row,
      articleNumber: article.articleNumber || '',
      orderId: article.orderId ? String(article.orderId) : null,
      orderNumber: order?.orderNumber || '',
    };
  });
}

/**
 * Insert ledger rows. Throws so accept/clear cannot wipe a bag with no history.
 * @param {Array<object>} rows
 * @returns {Promise<Array<object>>}
 */
export async function insertMovements(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const enriched = await enrichMovementRows(rows);
  return ContainerMovement.insertMany(enriched, { ordered: true });
}

/**
 * Best-effort ledger write after a successful stage. Bag still holds qty if this fails.
 * @param {Array<object>} rows
 * @returns {Promise<void>}
 */
export async function insertMovementsBestEffort(rows) {
  try {
    await insertMovements(rows);
  } catch (err) {
    console.error('container movement ledger write failed:', err?.message || err);
  }
}

/**
 * Record qty changes after a container stage/update.
 * Ledger failures are logged and swallowed so a saved bag is not reported as a failed PATCH.
 * @param {object} params
 * @param {object} params.container
 * @param {Array<object>} params.beforeItems
 * @param {Array<object>} params.afterItems
 * @param {string} [params.floor]
 * @param {unknown} [params.user]
 * @param {string} [params.remarks]
 * @returns {Promise<void>}
 */
export async function recordContainerStageDiff({
  container,
  beforeItems,
  afterItems,
  floor,
  user,
  remarks = '',
}) {
  try {
    const changes = diffContainerItems(beforeItems, afterItems);
    if (changes.length === 0) return;
    const batchId = randomUUID();
    const identity = containerIdentity(container);
    const userId = movementUserId(user);
    const timestamp = new Date();
    await insertMovementsBestEffort(
      changes.map((change) => ({
        ...identity,
        floor: floor || identity.floor,
        event: change.event,
        batchId,
        articleId: change.articleId,
        vendorProductionFlowId: change.vendorProductionFlowId,
        qtyOnBag: change.qtyOnBag,
        qtyDelta: change.qtyDelta,
        qtyCredited: 0,
        userId,
        remarks,
        timestamp,
      }))
    );
  } catch (err) {
    // Bag is already saved. A ledger snapshot bug must not 500 the stage PATCH
    // or the floor UI will roll the transfer back and leave a ghost bag.
    console.error('container stage ledger failed:', err?.message || err);
  }
}

/**
 * Persist the bag contents before dest credit/clear. Must succeed or accept/clear aborts.
 * @param {object} params
 * @param {object} params.container
 * @param {Array<object>} params.items
 * @param {'accept_snapshot'|'cleared'|'reset'} params.event
 * @param {unknown} [params.user]
 * @param {string} [params.remarks]
 * @param {string} [params.batchId]
 * @returns {Promise<string>} batchId
 */
export async function recordContainerBagSnapshot({
  container,
  items,
  event,
  user,
  remarks = '',
  batchId = randomUUID(),
}) {
  const snapshot = snapshotContainerItems(items);
  if (snapshot.length === 0) return batchId;
  const identity = containerIdentity(container);
  const userId = movementUserId(user);
  const timestamp = new Date();
  await insertMovements(
    snapshot.map((row) => ({
      ...identity,
      event,
      batchId,
      articleId: row.articleId,
      vendorProductionFlowId: row.vendorProductionFlowId,
      qtyOnBag: row.qtyOnBag,
      qtyCredited: 0,
      qtyDelta: event === 'accept_snapshot' ? 0 : -row.qtyOnBag,
      userId,
      remarks,
      timestamp,
    }))
  );
  return batchId;
}

/**
 * Record dest credit outcome per bag line after accept planning/writes.
 * @param {object} params
 * @param {object} params.container
 * @param {string} params.batchId
 * @param {Array<{ articleId?: string|null, vendorProductionFlowId?: string|null, qtyOnBag: number, qtyCredited: number, skipped?: boolean }>} params.lines
 * @param {unknown} [params.user]
 * @returns {Promise<void>}
 */
export async function recordContainerAcceptResults({ container, batchId, lines, user }) {
  if (!Array.isArray(lines) || lines.length === 0) return;
  const identity = containerIdentity(container);
  const userId = movementUserId(user);
  const timestamp = new Date();
  try {
    await insertMovements(
      lines.map((line) => ({
        ...identity,
        event: line.skipped ? 'accept_skipped' : 'accepted',
        batchId,
        articleId: line.articleId || null,
        vendorProductionFlowId: line.vendorProductionFlowId || null,
        qtyOnBag: toMovementQty(line.qtyOnBag),
        qtyCredited: toMovementQty(line.qtyCredited),
        qtyDelta: 0,
        userId,
        remarks:
          toMovementQty(line.qtyCredited) + 1e-9 < toMovementQty(line.qtyOnBag)
            ? `credited ${toMovementQty(line.qtyCredited)} of bag ${toMovementQty(line.qtyOnBag)}`
            : '',
        timestamp,
      }))
    );
  } catch (err) {
    console.error('container accept result ledger write failed:', err?.message || err);
  }
}

/**
 * Snapshot every non-empty container, then caller may wipe bags.
 * @param {unknown} [user]
 * @returns {Promise<number>} containers snapshotted
 */
export async function recordResetSnapshots(user) {
  const docs = await ContainersMaster.find({
    $or: [{ 'activeItems.0': { $exists: true } }, { activeFloor: { $nin: [null, ''] } }],
  })
    .select('_id containerName barcode activeFloor activeItems')
    .lean();
  const nonempty = docs.filter((doc) => snapshotContainerItems(doc.activeItems || []).length > 0);
  await nonempty.reduce(
    (prev, doc) =>
      prev.then(() =>
        recordContainerBagSnapshot({
          container: doc,
          items: doc.activeItems || [],
          event: 'reset',
          user,
          remarks: 'reset-active',
        })
      ),
    Promise.resolve()
  );
  return nonempty.length;
}

const MONGO_ID = /^[0-9a-fA-F]{24}$/;

/**
 * Convert a movement doc/plain object to a serializable row.
 * @param {object} row
 * @returns {object}
 */
function toPlainMovement(row) {
  if (!row) return row;
  if (typeof row.toJSON === 'function') return row.toJSON();
  if (typeof row.toObject === 'function') return row.toObject();
  return { ...row };
}

/**
 * Attach userName / userEmail so the UI can show who staged or accepted a bag.
 * @param {Array<object>} rows
 * @returns {Promise<Array<object>>}
 */
async function attachMovementUsers(rows) {
  const plainRows = (rows || []).map(toPlainMovement);
  const ids = [
    ...new Set(
      plainRows
        .map((row) => String(row?.userId || '').trim())
        .filter((id) => MONGO_ID.test(id))
    ),
  ];
  const users = ids.length
    ? await User.find({ _id: { $in: ids } }).select('_id name email').lean()
    : [];
  const userById = new Map(users.map((user) => [String(user._id), user]));

  return plainRows.map((row) => {
    const userId = String(row.userId || '').trim();
    const user = userById.get(userId);
    let userName = '—';
    if (user?.name) userName = user.name;
    else if (userId === 'system') userName = 'System';
    else if (userId) userName = userId;
    return {
      ...row,
      userName,
      userEmail: user?.email || '',
    };
  });
}

/**
 * Query movement history for recovery.
 * @param {object} filter
 * @param {object} [options]
 * @returns {Promise<object>}
 */
export async function queryContainerMovements(filter = {}, options = {}) {
  const query = {};
  if (filter.containerId) query.containerId = filter.containerId;
  if (filter.barcode) query.barcode = String(filter.barcode).trim();
  if (filter.containerName) query.containerName = String(filter.containerName).trim();
  if (filter.articleId) query.articleId = String(filter.articleId).trim();
  if (filter.articleNumber) query.articleNumber = String(filter.articleNumber).trim();
  if (filter.orderNumber) query.orderNumber = String(filter.orderNumber).trim();
  if (filter.event) query.event = filter.event;
  if (filter.from || filter.to) {
    query.timestamp = {};
    if (filter.from) query.timestamp.$gte = new Date(filter.from);
    if (filter.to) query.timestamp.$lte = new Date(filter.to);
  }
  const page = await ContainerMovement.paginate(query, {
    sortBy: options.sortBy || 'timestamp:desc',
    limit: options.limit || 100,
    page: options.page || 1,
  });
  return {
    ...page,
    results: await attachMovementUsers(page.results),
  };
}

/**
 * Recover one article+order: ledger rows plus any live bag still holding that article.
 * @param {{ articleNumber: string, orderNumber: string }} params
 * @returns {Promise<object>}
 */
export async function recoverArticleContainerHistory({ articleNumber, orderNumber }) {
  const order = await ProductionOrder.findOne({ orderNumber: String(orderNumber).trim() }).select('_id orderNumber');
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, `Order not found: ${orderNumber}`);
  const article = await Article.findOne({
    orderId: order._id,
    articleNumber: String(articleNumber).trim(),
  }).select('_id articleNumber orderId');
  if (!article) {
    throw new ApiError(httpStatus.NOT_FOUND, `Article not found: ${articleNumber} on ${orderNumber}`);
  }

  const articleId = String(article._id);
  const movements = await ContainerMovement.find({ articleId })
    .sort({ timestamp: 1 })
    .lean();
  const liveContainers = await ContainersMaster.find({ 'activeItems.article': article._id })
    .select('_id containerName barcode activeFloor activeItems')
    .lean();

  return {
    articleId,
    articleNumber: article.articleNumber,
    orderNumber: order.orderNumber,
    liveBags: liveContainers.map((container) => ({
      containerId: String(container._id),
      containerName: container.containerName,
      barcode: container.barcode,
      floor: container.activeFloor || '',
      qtyOnBag: (container.activeItems || [])
        .filter((item) => movementRefId(item.article) === articleId)
        .reduce((sum, item) => sum + toMovementQty(item.quantity), 0),
    })),
    movements,
  };
}
