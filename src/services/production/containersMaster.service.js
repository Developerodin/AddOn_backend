import mongoose from 'mongoose';
import httpStatus from 'http-status';
import ContainersMaster from '../../models/production/containersMaster.model.js';
import { Article } from '../../models/production/index.js';
import { VendorProductionFlow } from '../../models/index.js';
import { ContainerStatus } from '../../models/production/enums.js';
import ApiError from '../../utils/ApiError.js';
import {
  buildContainerNamingPatterns,
  formatContainerName,
  resolveContainerNamingPattern,
} from '../../utils/containersMasterNaming.util.js';
import * as articleService from './article.service.js';
import * as vendorProductionFlowReceive from '../vendorManagement/vendorProductionFlowReceive.service.js';
import { toAcceptQty } from '../../utils/containerAcceptCredit.util.js';
import {
  recordContainerAcceptResults,
  recordContainerBagSnapshot,
  recordContainerStageDiff,
  recordResetSnapshots,
} from './containerMovement.service.js';

const BULK_CREATE_MAX = 500;
const BULK_INSERT_BATCH = 100;

/** Article fields to populate when fetching container with articles */
const ARTICLE_POPULATE_SELECT = 'id articleNumber knittingCode plannedQuantity status priority linkingType orderId';

const VENDOR_FLOW_LEAN_SELECT = 'referenceCode plannedQuantity currentFloorKey vendor vendorPurchaseOrder product';

/** Populate for vendor flow on container reads — never embed `floorQuantities` (misread as “in this bag”). */
const vendorProductionFlowPopulateForContainer = {
  path: 'activeItems.vendorProductionFlow',
  select: VENDOR_FLOW_LEAN_SELECT,
  populate: [
    { path: 'vendor', select: 'header.vendorName header.vendorCode' },
    { path: 'vendorPurchaseOrder', select: 'vpoNumber vendorName' },
    { path: 'product', select: 'factoryCode name vendorCode' },
  ],
};

/**
 * Create a container. Barcode is set from _id in model pre-save.
 * @param {Object} body
 * @returns {Promise<ContainersMaster>}
 */
export const createContainersMaster = async (body) => {
  const doc = await ContainersMaster.create(body);
  if (!doc.barcode && doc._id) {
    doc.barcode = doc._id.toString();
    await doc.save();
  }
  await recordContainerStageDiff({
    container: doc,
    beforeItems: [],
    afterItems: doc.activeItems || [],
    floor: doc.activeFloor,
    remarks: 'container created',
  });
  return doc;
};

/**
 * Naming patterns inferred from existing container names (for bulk create UI).
 * @returns {Promise<{ patterns: Array<object>, defaultPatternId: string | null }>}
 */
export const getContainerNamingPatterns = async () => {
  const docs = await ContainersMaster.find({ containerName: { $exists: true, $ne: '' } })
    .select('containerName type tearWeight')
    .lean();

  const patterns = buildContainerNamingPatterns(docs);
  return {
    patterns,
    defaultPatternId: patterns[0]?.id ?? null,
  };
};

/**
 * Bulk-create containers with auto-generated names continuing an existing pattern.
 * @param {{ count: number, type: string, tearWeight: number, status?: string, namePatternId?: string }} body
 * @returns {Promise<{ created: number, startNumber: number, endNumber: number, namePreview: string[], containers: object[] }>}
 */
export const bulkCreateContainersMaster = async (body) => {
  const count = Number(body.count);
  const tearWeight = Number(body.tearWeight);

  if (!Number.isInteger(count) || count < 1 || count > BULK_CREATE_MAX) {
    throw new ApiError(httpStatus.BAD_REQUEST, `count must be an integer between 1 and ${BULK_CREATE_MAX}`);
  }
  if (!Number.isFinite(tearWeight) || tearWeight < 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'tearWeight must be a non-negative number');
  }

  const [{ patterns }, existingCount] = await Promise.all([
    getContainerNamingPatterns(),
    ContainersMaster.countDocuments(),
  ]);

  const naming = resolveContainerNamingPattern(patterns, body.namePatternId, existingCount);
  const status = body.status || ContainerStatus.ACTIVE;
  const type = body.type;

  const toInsert = Array.from({ length: count }, (_, index) => {
    const number = naming.nextNumber + index;
    const _id = new mongoose.Types.ObjectId();
    return {
      _id,
      containerName: formatContainerName(naming.prefix, naming.separator, number),
      barcode: _id.toString(),
      status,
      type,
      tearWeight,
    };
  });

  const created = [];
  for (let offset = 0; offset < toInsert.length; offset += BULK_INSERT_BATCH) {
    const batch = toInsert.slice(offset, offset + BULK_INSERT_BATCH);
    const inserted = await ContainersMaster.insertMany(batch);
    created.push(...inserted);
  }

  const startNumber = naming.nextNumber;
  const endNumber = naming.nextNumber + count - 1;
  const namePreview = [
    formatContainerName(naming.prefix, naming.separator, startNumber),
    count > 1 ? formatContainerName(naming.prefix, naming.separator, endNumber) : null,
  ].filter(Boolean);

  return {
    created: created.length,
    startNumber,
    endNumber,
    namingLabel: naming.label,
    namePreview,
    containers: created.map((doc) => (doc.toJSON ? doc.toJSON() : doc)),
  };
};

/**
 * Query containers with filter (status, search) and pagination.
 * @param {Object} filter
 * @param {Object} options
 * @returns {Promise<QueryResult>}
 */
export const queryContainersMasters = async (filter, options = {}) => {
  const { containerName, status, type, activeArticle, activeFloor, search, ...rest } = filter || {};
  const query = { ...rest };
  if (containerName) query.containerName = { $regex: containerName, $options: 'i' };
  if (status) query.status = status;
  if (type) query.type = type;
  if (activeArticle != null && activeArticle !== '' && mongoose.Types.ObjectId.isValid(activeArticle) && String(activeArticle).length === 24) {
    const oid = new mongoose.Types.ObjectId(activeArticle);
    query.$and = [...(query.$and || []), {
      $or: [{ 'activeItems.article': oid }, { 'activeItems.vendorProductionFlow': oid }],
    }];
  }
  if (activeFloor) query.activeFloor = { $regex: activeFloor, $options: 'i' };
  if (search && String(search).trim()) {
    const term = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(term, 'i');
    const searchOr = [{ barcode: re }, { containerName: re }, { activeFloor: re }];
    if (mongoose.Types.ObjectId.isValid(term) && term.length === 24) {
      const oid = new mongoose.Types.ObjectId(term);
      searchOr.push({ 'activeItems.article': oid }, { 'activeItems.vendorProductionFlow': oid });
    }
    query.$and = [...(query.$and || []), { $or: searchOr }];
  }
  return ContainersMaster.paginate(query, options);
};

/**
 * Get container by id.
 * @param {string} id
 * @returns {Promise<ContainersMaster|null>}
 */
export const getContainersMasterById = async (id) => {
  return ContainersMaster.findById(id)
    .populate('activeItems.article')
    .populate(vendorProductionFlowPopulateForContainer);
};

/**
 * Populate activeItems.article and/or activeItems.vendorProductionFlow with lean data.
 * Handles legacy: when activeItems empty but activeArticle exists, use that.
 * @param {Object} doc - Container document (plain or mongoose doc)
 * @returns {Promise<Object>}
 */
const enrichContainerWithArticles = async (doc) => {
  if (!doc) return null;
  let items = doc.activeItems || [];
  // Legacy: activeItems empty but activeArticle exists
  if (items.length === 0 && doc.activeArticle) {
    const aid = doc.activeArticle?.toString?.() || doc.activeArticle;
    const qty = doc.quantity ?? 0;
    if (aid) items = [{ article: aid, quantity: qty }];
  }
  if (items.length === 0) return doc.toJSON ? doc.toJSON() : doc;

  const getArticleId = (art) => {
    if (!art) return null;
    if (typeof art === 'string') return art;
    return art._id ? art._id.toString() : art.toString?.() || null;
  };
  const getVpfId = (v) => {
    if (!v) return null;
    if (typeof v === 'string') return v;
    return v._id ? v._id.toString() : v.toString?.() || null;
  };
  const articleIds = items.map((i) => getArticleId(i.article)).filter(Boolean);
  const vpfIds = items.map((i) => getVpfId(i.vendorProductionFlow)).filter(Boolean);
  const ids = [...new Set(articleIds)];
  const vpfIdSet = [...new Set(vpfIds)];
  const articles = ids.length
    ? await Article.find({ _id: { $in: ids } })
        .select(ARTICLE_POPULATE_SELECT)
        .populate('orderId', 'orderNumber')
        .lean()
    : [];
  const articleMap = new Map(articles.map((a) => [a._id.toString(), a]));
  const vendorFlows = vpfIdSet.length
    ? await VendorProductionFlow.find({ _id: { $in: vpfIdSet } })
        .select(VENDOR_FLOW_LEAN_SELECT)
        .populate('vendor', 'header.vendorName header.vendorCode')
        .populate('vendorPurchaseOrder', 'vpoNumber vendorName')
        .populate('product', 'factoryCode name vendorCode')
        .lean()
    : [];
  const vendorFlowMap = new Map(vendorFlows.map((f) => [f._id.toString(), f]));
  const plain = doc.toJSON ? doc.toJSON() : { ...doc };
  plain.activeItems = items.map((item) => {
    const raw = item?.toObject ? item.toObject() : { ...item };
    const articleId = getArticleId(raw.article);
    const vpfId = getVpfId(raw.vendorProductionFlow);
    return {
      _id: raw._id || null,
      quantity: raw.quantity ?? 0,
      transferItems: raw.transferItems,
      articleId: articleId || null,
      article: articleId ? articleMap.get(articleId) || null : null,
      vendorProductionFlowId: vpfId,
      vendorProductionFlow: vpfId ? vendorFlowMap.get(vpfId) || null : null,
    };
  });
  return plain;
};

/**
 * Get container by id with articles populated (lean article data + orderNumber).
 * Preserves articleId when referenced article is deleted.
 * @param {string} id
 * @returns {Promise<Object|null>}
 */
export const getContainerWithArticlesById = async (id) => {
  const doc = await ContainersMaster.findById(id);
  if (!doc) return null;
  return enrichContainerWithArticles(doc);
};

/**
 * Get container by barcode (barcode stores the _id string).
 * @param {string} barcode
 * @returns {Promise<ContainersMaster|null>}
 */
export const getContainerByBarcode = async (barcode) => {
  if (!barcode || !String(barcode).trim()) return null;
  const trimmed = String(barcode).trim();
  let doc = await ContainersMaster.findOne({ barcode: trimmed })
    .populate('activeItems.article')
    .populate(vendorProductionFlowPopulateForContainer);
  if (!doc && /^[0-9a-fA-F]{24}$/.test(trimmed)) {
    doc = await ContainersMaster.findById(trimmed)
      .populate('activeItems.article')
      .populate(vendorProductionFlowPopulateForContainer);
  }
  return doc || null;
};

/**
 * Get container by barcode with articles populated (lean article data + orderNumber).
 * Preserves articleId when referenced article is deleted.
 * @param {string} barcode
 * @returns {Promise<Object|null>}
 */
export const getContainerWithArticlesByBarcode = async (barcode) => {
  if (!barcode || !String(barcode).trim()) return null;
  const trimmed = String(barcode).trim();
  let doc = await ContainersMaster.findOne({ barcode: trimmed });
  if (!doc && /^[0-9a-fA-F]{24}$/.test(trimmed)) {
    doc = await ContainersMaster.findById(trimmed);
  }
  if (!doc) return null;
  return enrichContainerWithArticles(doc);
};

/**
 * All containers whose activeFloor matches this floor (case-insensitive, full string),
 * each with activeItems enriched with article documents and quantities.
 * @param {string} activeFloor - Floor linking string (same as container.activeFloor)
 * @param {{ status?: string, contentDomain?: 'vendor' | 'production' }} [opts]
 * @returns {Promise<Object[]>}
 */
export const getContainersWithArticlesByFloor = async (activeFloor, opts = {}) => {
  const floor = String(activeFloor || '').trim();
  if (!floor) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'activeFloor is required');
  }
  const escaped = floor.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const query = {
    activeFloor: { $regex: `^${escaped}$`, $options: 'i' },
  };
  if (opts.status) query.status = opts.status;
  if (opts.contentDomain === 'vendor') {
    query['activeItems.vendorProductionFlow'] = { $exists: true, $ne: null };
  } else if (opts.contentDomain === 'production') {
    query['activeItems.article'] = { $exists: true, $ne: null };
  }
  const docs = await ContainersMaster.find(query).sort({ updatedAt: -1 });
  return Promise.all(docs.map((d) => enrichContainerWithArticles(d)));
};

/**
 * Update container by barcode (activeFloor, activeItems).
 * activeItems: [{ article: ObjectId, quantity: number }]. Use addItem to append one item.
 * @param {string} barcode
 * @param {{ activeFloor?: string, activeItems?: Array<{article: string, quantity: number}>, addItem?: {article: string, quantity: number} }} body
 * @returns {Promise<ContainersMaster>}
 */
function normalizeActiveItemRow(i) {
  if (!i || typeof i.quantity !== 'number' || i.quantity < 0.0001) return null;
  const hasV = !!i.vendorProductionFlow;
  const hasA = !!i.article;
  if (hasA === hasV) return null;
  const row = {
    quantity: Number(i.quantity),
  };
  if (hasA) row.article = i.article;
  if (hasV) row.vendorProductionFlow = i.vendorProductionFlow;
  if (Array.isArray(i.transferItems) && i.transferItems.length > 0) {
    row.transferItems = i.transferItems.map((t) => ({
      transferred: Math.max(0, Number(t.transferred || 0)),
      styleCode: String(t.styleCode || ''),
      brand: String(t.brand || ''),
    }));
  }
  return row;
}

/**
 * Normalize an activeItems ref (article or vendorProductionFlow) to a stable string key.
 * @param {unknown} ref
 * @returns {string|null}
 */
function activeItemRefKey(ref) {
  if (!ref) return null;
  if (typeof ref === 'string') return ref.trim() || null;
  if (ref._id) return ref._id.toString();
  return ref.toString?.() || null;
}

/**
 * Resolve article Mongo id from an activeItems row (populated doc, ObjectId, or string).
 * @param {{ article?: unknown }} item
 * @returns {string|null}
 */
function resolveActiveItemArticleId(item) {
  const ref = item?.article;
  if (ref == null) return null;
  if (typeof ref === 'object') {
    if (ref._id) return ref._id.toString();
    const idField = ref.id != null ? String(ref.id).trim() : '';
    if (idField && /^[0-9a-fA-F]{24}$/.test(idField)) return idField;
  }
  const key = activeItemRefKey(ref);
  return key && /^[0-9a-fA-F]{24}$/.test(key) ? key : null;
}

/**
 * Copy an activeItems row without `{ ...subdoc }` — object spread drops populated refs on Mongoose subdocuments.
 * @param {{ article?: unknown, vendorProductionFlow?: unknown, quantity?: unknown, transferItems?: unknown[] }} row
 * @returns {{ article?: unknown, vendorProductionFlow?: unknown, quantity: number, transferItems?: unknown[] }}
 */
function cloneActiveItemRow(row) {
  const quantity = Number(row?.quantity ?? 0);
  const cloned = { quantity };
  if (row?.article != null) cloned.article = row.article;
  if (row?.vendorProductionFlow != null) cloned.vendorProductionFlow = row.vendorProductionFlow;
  if (Array.isArray(row?.transferItems) && row.transferItems.length > 0) {
    cloned.transferItems = row.transferItems;
  }
  return cloned;
}

/**
 * Merge duplicate activeItems rows (same article or vendorProductionFlow) by summing quantity.
 * @param {Array<{ article?: unknown, vendorProductionFlow?: unknown, quantity: number, transferItems?: unknown[] }>} rows
 * @returns {Array<{ article?: unknown, vendorProductionFlow?: unknown, quantity: number, transferItems?: unknown[] }>}
 */
function dedupeActiveItems(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const byKey = new Map();
  for (const row of rows) {
    const quantity = Number(row?.quantity ?? 0);
    if (!row || !Number.isFinite(quantity) || quantity < 0.0001) continue;
    const articleKey = row.article ? `article:${activeItemRefKey(row.article)}` : null;
    const vpfKey = row.vendorProductionFlow ? `vpf:${activeItemRefKey(row.vendorProductionFlow)}` : null;
    const key = articleKey || vpfKey;
    if (!key) continue;
    const existing = byKey.get(key);
    if (existing) {
      existing.quantity = Number(existing.quantity || 0) + quantity;
      if (!existing.transferItems?.length && Array.isArray(row.transferItems) && row.transferItems.length > 0) {
        existing.transferItems = row.transferItems;
      }
    } else {
      byKey.set(key, cloneActiveItemRow(row));
    }
  }
  return Array.from(byKey.values());
}

export const updateContainersMasterByBarcode = async (barcode, body, user = null) => {
  const doc = await getContainerByBarcode(barcode);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  const beforeItems = (doc.activeItems || []).map((row) => cloneActiveItemRow(row));
  if (body.hasOwnProperty('activeFloor')) doc.activeFloor = body.activeFloor || '';
  if (body.hasOwnProperty('activeItems') && Array.isArray(body.activeItems)) {
    doc.activeItems = dedupeActiveItems(body.activeItems.map(normalizeActiveItemRow).filter(Boolean));
  }
  if (body.addItem && typeof body.addItem.quantity === 'number' && body.addItem.quantity >= 0.0001) {
    const add = normalizeActiveItemRow({ ...body.addItem, quantity: body.addItem.quantity });
    if (add) {
      if (!doc.activeItems) doc.activeItems = [];
      doc.activeItems.push(add);
      doc.activeItems = dedupeActiveItems(doc.activeItems);
    }
  }
  await doc.save();
  await recordContainerStageDiff({
    container: doc,
    beforeItems,
    afterItems: doc.activeItems || [],
    floor: doc.activeFloor,
    user,
    remarks: 'stage by barcode',
  });
  return getContainerByBarcode(barcode);
};

/**
 * Accept container on receiving floor - updates each article's or vendor flow's floor received from container data.
 * @param {string} barcode - Container barcode
 * @param {{ vendorReceive?: { vendorProductionFlow?: string, quantity?: number, transferItems?: Array<{ transferred: number, styleCode?: string, brand?: string }> } }} [body] - Optional overrides for vendor flows (dispatch / final checking / branding): enter qty or style lines at accept time instead of only staged values.
 * @returns {Promise<{ container: ContainersMaster, articles: Article[], vendorProductionFlows?: import('mongoose').Document[] }>}
 */
export const acceptContainerByBarcode = async (barcode, body = {}, user = null) => {
  const doc = await getContainerByBarcode(barcode);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  let rawItems = doc.activeItems || [];
  // Legacy containers may still use top-level activeArticle + quantity instead of activeItems[].
  if (rawItems.length === 0 && doc.activeArticle) {
    const aid = doc.activeArticle?.toString?.() || doc.activeArticle;
    const legacyQty = Number(doc.quantity ?? 0);
    if (aid && Number.isFinite(legacyQty) && legacyQty >= 0.0001) {
      rawItems = [{ article: aid, quantity: legacyQty }];
    }
  }
  const items = dedupeActiveItems(rawItems);
  const floor = doc.activeFloor;
  if (!floor || items.length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Container has no active items or floor to accept');
  }

  // Snapshot bag qty before credit/clear so reuse cannot erase article+order+container history.
  const acceptBatchId = await recordContainerBagSnapshot({
    container: doc,
    items,
    event: 'accept_snapshot',
    user,
    remarks: `accept ${floor}`,
  });

  /** Dispatch → WHMS: same pattern as FC → dispatch (transfer staged this floor; scan completes handoff + inward). */
  if (vendorProductionFlowReceive.isVendorWarehouseInwardActiveFloor(floor)) {
    const hasArticle = items.some((i) => i.article && Number(i.quantity || 0) > 0);
    if (hasArticle) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        'Warehouse inward container accept supports vendor production flows only'
      );
    }
    const { flows } = await vendorProductionFlowReceive.applyVendorWarehouseInwardAcceptFromContainer(doc);
    await recordContainerAcceptResults({
      container: doc,
      batchId: acceptBatchId,
      user,
      lines: items.map((item) => ({
        vendorProductionFlowId: activeItemRefKey(item.vendorProductionFlow),
        qtyOnBag: toAcceptQty(item.quantity),
        qtyCredited: toAcceptQty(item.quantity),
      })),
    });
    doc.activeItems = [];
    doc.activeFloor = '';
    await doc.save();
    return {
      container: doc,
      articles: [],
      vendorProductionFlows: flows,
    };
  }

  const vendorReceive =
    body && typeof body === 'object' && body.vendorReceive && typeof body.vendorReceive === 'object'
      ? body.vendorReceive
      : null;

  const vrFlowId =
    vendorReceive &&
    vendorReceive.vendorProductionFlow != null &&
    String(vendorReceive.vendorProductionFlow).trim() !== ''
      ? String(vendorReceive.vendorProductionFlow).trim()
      : null;

  const vendorRows = items.filter((i) => i.vendorProductionFlow && Number(i.quantity || 0) > 0);
  if (
    vendorReceive &&
    (vendorReceive.quantity != null ||
      (Array.isArray(vendorReceive.transferItems) && vendorReceive.transferItems.length > 0))
  ) {
    if (vendorRows.length > 1 && !vrFlowId) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        'vendorReceive.vendorProductionFlow is required when the container has more than one vendor production flow item'
      );
    }
  }

  const updatedArticles = [];
  const updatedVendorFlows = [];
  let vendorOverrideMatched = false;

  // Plan every factory line before any receive write.
  // Credit the current bag, capped by previous-floor transferred minus dest received.
  // Do not treat a reused container id as already booked. Extra bag qty is not received
  // and does not block the rest of the container. Retry of an already-caught-up line is skipped.
  const applyQtyByArticle = new Map();
  const alreadyAcceptedArticleIds = new Set();
  /** @type {Array<{ articleNumber: string, onBag: number, credited: number, prevFloorKey: string|null }>} */
  const acceptAdjustments = [];
  for (const item of items) {
    const articleId = resolveActiveItemArticleId(item);
    const bagQty = toAcceptQty(item.quantity);
    if (!articleId || !(bagQty > 0)) continue;
    const plan = await articleService.planContainerAcceptLine(articleId, floor, bagQty, doc._id);
    const credited = Math.max(0, toAcceptQty(plan.quantityToApply));
    if (credited + 0.001 < bagQty) {
      acceptAdjustments.push({
        articleNumber: plan.articleNumber,
        onBag: bagQty,
        credited,
        prevFloorKey: plan.prevFloorKey,
      });
    }
    if (credited <= 0.001) {
      const destAlreadyCaughtUp = plan.maxReceivable <= 0.001 && toAcceptQty(plan.destReceived) > 0;
      if (destAlreadyCaughtUp) {
        alreadyAcceptedArticleIds.add(articleId);
        continue;
      }
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        `Cannot accept ${plan.articleNumber}: bag has ${bagQty} but ${floor} can receive ${plan.maxReceivable}. Container was not cleared.`
      );
    }
    applyQtyByArticle.set(articleId, credited);
  }

  for (const item of items) {
    let quantity = item.quantity || 0;
    if (quantity <= 0) continue;
    const articleId = resolveActiveItemArticleId(item);
    const vpf = item.vendorProductionFlow;
    if (articleId) {
      if (alreadyAcceptedArticleIds.has(articleId)) continue;
      quantity = applyQtyByArticle.get(articleId) ?? quantity;
      if (quantity <= 0) continue;
      const updated = await articleService.updateArticleFloorReceivedData(articleId, {
        floor,
        quantity,
        receivedData: {
          receivedStatusFromPreviousFloor: 'Completed',
          receivedInContainerId: doc._id,
          receivedTimestamp: new Date(),
        },
      });
      updatedArticles.push(updated);
      continue;
    }
    if (vpf) {
      const flowId = typeof vpf === 'object' ? vpf._id : vpf;
      let transferItems =
        Array.isArray(item.transferItems) && item.transferItems.length > 0 ? item.transferItems : undefined;

      if (
        vendorReceive &&
        (vendorReceive.quantity != null ||
          (Array.isArray(vendorReceive.transferItems) && vendorReceive.transferItems.length > 0))
      ) {
        const idMatches = !vrFlowId || String(flowId) === vrFlowId;
        if (idMatches) {
          vendorOverrideMatched = true;
          if (Array.isArray(vendorReceive.transferItems) && vendorReceive.transferItems.length > 0) {
            transferItems = vendorReceive.transferItems.map((t) => {
              const row = {
                transferred: Math.max(0, Number(t.transferred || 0)),
                styleCode: String(t.styleCode || ''),
                brand: String(t.brand || ''),
              };
              const bt = String(t.brandingType ?? '').trim();
              if (bt === 'Heat Transfer' || bt === 'Embroidery') row.brandingType = bt;
              return row;
            });
            quantity = transferItems.reduce((s, t) => s + t.transferred, 0);
          } else if (vendorReceive.quantity != null) {
            const q = Number(vendorReceive.quantity);
            if (!Number.isFinite(q) || q < 0.0001) {
              throw new ApiError(httpStatus.BAD_REQUEST, 'vendorReceive.quantity must be a positive number');
            }
            quantity = q;
            transferItems = undefined;
          }
        }
      }

      if (quantity <= 0) continue;

      const { flow } = await vendorProductionFlowReceive.updateVendorProductionFlowFloorReceivedData(flowId.toString(), {
        floor,
        quantity,
        containerTransferItems: transferItems,
        receivedData: {
          receivedStatusFromPreviousFloor: 'Completed',
          receivedInContainerId: doc._id,
          receivedTimestamp: new Date(),
        },
      });
      updatedVendorFlows.push(flow);
      continue;
    }
  }

  if (
    vendorReceive &&
    vrFlowId &&
    (vendorReceive.quantity != null ||
      (Array.isArray(vendorReceive.transferItems) && vendorReceive.transferItems.length > 0)) &&
    !vendorOverrideMatched
  ) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      'vendorReceive.vendorProductionFlow does not match any vendor item on this container'
    );
  }

  const factoryLines = items.some((row) => resolveActiveItemArticleId(row));
  if (updatedArticles.length === 0 && updatedVendorFlows.length === 0 && !factoryLines) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      'Container accept did not update any articles or vendor flows. Check activeItems refs and quantities.'
    );
  }

  await recordContainerAcceptResults({
    container: doc,
    batchId: acceptBatchId,
    user,
    lines: items.map((item) => {
      const articleId = resolveActiveItemArticleId(item);
      const bagQty = toAcceptQty(item.quantity);
      if (articleId) {
        const skipped = alreadyAcceptedArticleIds.has(articleId);
        return {
          articleId,
          qtyOnBag: bagQty,
          qtyCredited: skipped ? 0 : toAcceptQty(applyQtyByArticle.get(articleId) ?? 0),
          skipped,
        };
      }
      return {
        vendorProductionFlowId: activeItemRefKey(item.vendorProductionFlow),
        qtyOnBag: bagQty,
        qtyCredited: bagQty,
      };
    }),
  });

  doc.activeItems = [];
  doc.activeFloor = '';
  await doc.save();
  return {
    container: doc,
    articles: updatedArticles,
    vendorProductionFlows: updatedVendorFlows,
    acceptAdjustments,
  };
};

/**
 * Clear activeItems, activeFloor, and legacy activeArticle for container by barcode.
 * @param {string} barcode
 * @returns {Promise<ContainersMaster>}
 */
export const clearActiveByBarcode = async (barcode, user = null) => {
  if (!barcode || !String(barcode).trim()) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  const trimmed = String(barcode).trim();
  const query = /^[0-9a-fA-F]{24}$/.test(trimmed)
    ? { $or: [{ barcode: trimmed }, { _id: trimmed }] }
    : { barcode: trimmed };
  const existing = await ContainersMaster.findOne(query);
  if (!existing) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  await recordContainerBagSnapshot({
    container: existing,
    items: existing.activeItems || [],
    event: 'cleared',
    user,
    remarks: 'clear-active',
  });
  const doc = await ContainersMaster.findOneAndUpdate(
    query,
    { $set: { activeItems: [], activeFloor: '' }, $unset: { activeArticle: '', quantity: '' } },
    { new: true }
  ).populate('activeItems.article');
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  return doc;
};

/**
 * Reset activeItems, activeFloor, and legacy activeArticle for all containers.
 * @returns {Promise<{ modifiedCount: number }>}
 */
export const resetAllActive = async (user = null) => {
  await recordResetSnapshots(user);
  const result = await ContainersMaster.updateMany(
    {},
    { $set: { activeItems: [], activeFloor: '' }, $unset: { activeArticle: '', quantity: '' } }
  );
  return { modifiedCount: result.modifiedCount };
};

/**
 * Update container by id.
 * @param {string} id
 * @param {Object} updateBody
 * @returns {Promise<ContainersMaster>}
 */
export const updateContainersMasterById = async (id, updateBody, user = null) => {
  const doc = await ContainersMaster.findById(id);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found');
  const beforeItems = (doc.activeItems || []).map((row) => cloneActiveItemRow(row));
  Object.assign(doc, updateBody);
  await doc.save();
  await recordContainerStageDiff({
    container: doc,
    beforeItems,
    afterItems: doc.activeItems || [],
    floor: doc.activeFloor,
    user,
    remarks: 'stage by id',
  });
  return doc;
};

/**
 * Delete container by id.
 * @param {string} id
 * @returns {Promise<ContainersMaster>}
 */
export const deleteContainersMasterById = async (id) => {
  const doc = await ContainersMaster.findById(id);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found');
  await doc.deleteOne();
  return doc;
};
