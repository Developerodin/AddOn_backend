import httpStatus from 'http-status';
import { Article, ContainersMaster } from '../../models/production/index.js';
import ApiError from '../../utils/ApiError.js';
import { updateArticleProgress, qualityInspection } from './article.service.js';
import { updateContainersMasterByBarcode } from './containersMaster.service.js';
import { invalidateProductionData } from './productionCache.helper.js';

const MONGO_ID = /^[0-9a-fA-F]{24}$/;

/**
 * Load a container by barcode or Mongo id without populating bag rows.
 * @param {string} barcode
 * @returns {Promise<import('mongoose').Document|null>}
 */
async function findContainerDoc(barcode) {
  const trimmed = String(barcode || '').trim();
  if (!trimmed) return null;
  let doc = await ContainersMaster.findOne({ barcode: trimmed });
  if (!doc && MONGO_ID.test(trimmed)) {
    doc = await ContainersMaster.findById(trimmed);
  }
  return doc;
}

/**
 * Convert populated or ObjectId bag refs to plain ids for restore writes.
 * @param {unknown} ref
 * @returns {string|null}
 */
function refId(ref) {
  if (ref == null) return null;
  if (typeof ref === 'string') return MONGO_ID.test(ref.trim()) ? ref.trim() : null;
  if (typeof ref === 'object') {
    if (ref._id && ref._id !== ref) return refId(ref._id);
    const asString = typeof ref.toString === 'function' ? String(ref.toString()) : '';
    return MONGO_ID.test(asString) ? asString : null;
  }
  return null;
}

/**
 * Snapshot bag rows as plain ids + qty so a failed stage can put the container back.
 * @param {Array<object>} items
 * @returns {Array<object>}
 */
export function snapshotContainerItems(items) {
  return (items || [])
    .map((row) => {
      const article = refId(row?.article);
      const vendorProductionFlow = refId(row?.vendorProductionFlow);
      const quantity = Number(row?.quantity ?? 0);
      if ((!article && !vendorProductionFlow) || !(quantity > 0)) return null;
      const snap = { quantity };
      if (article) snap.article = article;
      if (vendorProductionFlow) snap.vendorProductionFlow = vendorProductionFlow;
      if (Array.isArray(row?.transferItems) && row.transferItems.length > 0) {
        snap.transferItems = row.transferItems;
      }
      return snap;
    })
    .filter(Boolean);
}

/**
 * Capture container floor + bag before any transfer/stage write.
 * @param {string} barcode
 * @returns {Promise<{ containerId: string, barcode: string, activeFloor: string, activeItems: Array<object>, activeArticle: string|null, quantity: number|null }>}
 */
export async function snapshotContainer(barcode) {
  const doc = await findContainerDoc(barcode);
  if (!doc) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  }
  return {
    containerId: String(doc._id),
    barcode: doc.barcode || String(doc._id),
    activeFloor: doc.activeFloor || '',
    activeItems: snapshotContainerItems(doc.activeItems),
    activeArticle: doc.activeArticle ? String(doc.activeArticle) : null,
    quantity: doc.quantity == null ? null : Number(doc.quantity),
  };
}

/**
 * Capture a lean article document so a failed stage can replace it exactly.
 * @param {string} articleId
 * @returns {Promise<object>}
 */
export async function snapshotArticle(articleId) {
  const doc = await Article.findById(articleId).lean();
  if (!doc) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Article not found');
  }
  return doc;
}

/**
 * Put a container back to a previously captured bag/floor snapshot.
 * @param {{ containerId: string, activeFloor: string, activeItems: Array<object>, activeArticle: string|null, quantity: number|null }} snap
 * @returns {Promise<void>}
 */
export async function restoreContainer(snap) {
  const update = {
    $set: {
      activeFloor: snap.activeFloor || '',
      activeItems: snap.activeItems || [],
    },
  };
  if (snap.activeArticle) {
    update.$set.activeArticle = snap.activeArticle;
  } else {
    update.$unset = { ...(update.$unset || {}), activeArticle: '' };
  }
  if (snap.quantity == null) {
    update.$unset = { ...(update.$unset || {}), quantity: '' };
  } else {
    update.$set.quantity = snap.quantity;
  }
  await ContainersMaster.updateOne({ _id: snap.containerId }, update);
}

/**
 * Replace an article with a previously captured lean snapshot.
 * @param {object} snap
 * @returns {Promise<void>}
 */
export async function restoreArticle(snap) {
  if (!snap?._id) return;
  const { _id, ...rest } = snap;
  await Article.replaceOne({ _id }, { _id, ...rest });
}

/**
 * Reject staging onto a bag that is already assigned to a different floor.
 * @param {{ activeFloor: string, activeItems: Array<object> }} containerSnap
 * @param {string} nextFloor
 * @param {boolean} restageOnly
 * @returns {void}
 */
function assertContainerCanStage(containerSnap, nextFloor, restageOnly) {
  const hasItems = (containerSnap.activeItems || []).length > 0;
  if (!hasItems) return;
  const current = String(containerSnap.activeFloor || '').trim().toLowerCase();
  const target = String(nextFloor || '').trim().toLowerCase();
  if (current && target && current !== target && !restageOnly) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      `Container is assigned to ${containerSnap.activeFloor}. Use an empty container.`
    );
  }
}

/**
 * True when the bag already holds the requested article qty on the target floor.
 * @param {{ activeFloor: string, activeItems: Array<object> }} containerSnap
 * @param {string} nextFloor
 * @param {Array<{ article?: string, quantity?: number }>} activeItems
 * @returns {boolean}
 */
function isAlreadyStaged(containerSnap, nextFloor, activeItems) {
  const current = String(containerSnap.activeFloor || '').trim().toLowerCase();
  const target = String(nextFloor || '').trim().toLowerCase();
  if (!target || current !== target) return false;
  const wanted = new Map(
    (activeItems || [])
      .map((row) => [refId(row.article), Number(row.quantity || 0)])
      .filter(([id, qty]) => id && qty > 0)
  );
  if (wanted.size === 0) return false;
  for (const [articleId, qty] of wanted.entries()) {
    const hit = (containerSnap.activeItems || []).find((row) => refId(row.article) === articleId);
    if (!hit || Number(hit.quantity || 0) !== qty) return false;
  }
  return true;
}

/**
 * Restore article + container snapshots after a failed transfer/stage.
 * @param {object[]} articleSnaps
 * @param {object|null} containerSnap
 * @returns {Promise<void>}
 */
async function compensate(articleSnaps, containerSnap) {
  const errors = [];
  if (containerSnap) {
    try {
      await restoreContainer(containerSnap);
    } catch (err) {
      errors.push(`container restore failed: ${err?.message || err}`);
    }
  }
  for (const snap of [...articleSnaps].reverse()) {
    try {
      await restoreArticle(snap);
    } catch (err) {
      errors.push(`article restore failed: ${err?.message || err}`);
    }
  }
  try {
    await invalidateProductionData('transferAndStageCompensate');
  } catch (err) {
    errors.push(`cache invalidate failed: ${err?.message || err}`);
  }
  if (errors.length > 0) {
    throw new ApiError(
      httpStatus.INTERNAL_SERVER_ERROR,
      `Transfer/stage failed and rollback was incomplete. ${errors.join('; ')}`
    );
  }
}

/**
 * Map URL floor aliases to canonical floor names used by article updates.
 * @param {string} floor
 * @returns {string}
 */
function normalizeFloorName(floor) {
  const raw = String(floor || '').trim();
  const mapping = {
    FinalChecking: 'Final Checking',
    finalchecking: 'Final Checking',
    'final-checking': 'Final Checking',
    SecondaryChecking: 'Secondary Checking',
    secondarychecking: 'Secondary Checking',
    'secondary-checking': 'Secondary Checking',
    Silicon: 'Silicon',
    silicon: 'Silicon',
  };
  return mapping[raw] || raw;
}

/**
 * True when Checking / Secondary Checking qty should go through qualityInspection.
 * @param {string} floor
 * @param {object} row
 * @returns {boolean}
 */
function shouldUseQualityInspection(floor, row) {
  const normalized = normalizeFloorName(floor);
  if (normalized !== 'Checking' && normalized !== 'Secondary Checking') return false;
  if (row?.qualityInspection) return true;
  return (
    Number(row?.m1Quantity || 0) > 0 ||
    Number(row?.m2Quantity || 0) > 0 ||
    Number(row?.m3Quantity || 0) > 0 ||
    Number(row?.m4Quantity || 0) > 0 ||
    Number(row?.inspectedQuantity || 0) > 0
  );
}

/**
 * Apply one article row using the same write path the floor currently uses.
 * Checking/SC qty uses qualityInspection; other floors use updateArticleProgress.
 * @param {string} floor
 * @param {string} orderId
 * @param {object} row
 * @param {object|null} actor
 * @returns {Promise<object>}
 */
async function applyArticleRow(floor, orderId, row, actor) {
  const articleId = String(row?.articleId || '').trim();
  if (!MONGO_ID.test(articleId)) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Invalid articleId: ${articleId || '(empty)'}`);
  }
  if (shouldUseQualityInspection(floor, row)) {
    const m1 = Number(row.m1Quantity || 0);
    const m2 = Number(row.m2Quantity || 0);
    const m3 = Number(row.m3Quantity || 0);
    const m4 = Number(row.m4Quantity || 0);
    const article = await Article.findById(articleId);
    if (!article) {
      throw new ApiError(httpStatus.NOT_FOUND, 'Article not found');
    }
    const floorKey = article.getFloorKey(normalizeFloorName(floor));
    const remaining = Number(article.floorQuantities?.[floorKey]?.remaining || 0);
    const batchTotal = m1 + m2 + m3 + m4;
    if (batchTotal > remaining) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        `batch total (${batchTotal}) exceeds remaining (${remaining})`
      );
    }
    await qualityInspection(
      articleId,
      {
        floor: normalizeFloorName(floor),
        inspectedQuantity: Number(row.inspectedQuantity || m1 + m2 + m3 + m4),
        m1Quantity: m1,
        m2Quantity: m2,
        m3Quantity: m3,
        m4Quantity: m4,
        remarks: row.remarks,
        userId: row.userId,
        floorSupervisorId: row.floorSupervisorId,
      },
      actor
    );
    return Article.findById(articleId);
  }
  const progress = { ...row };
  delete progress.articleId;
  delete progress.qualityInspection;
  delete progress.inspectedQuantity;
  return updateArticleProgress(floor, orderId, articleId, progress, actor);
}

/**
 * One request: update floor articles, then stage the outbound container.
 * If staging fails, article qty and bag contents are restored on the server.
 * @param {string} floor
 * @param {string} orderId
 * @param {{ articles?: Array<object>, container: { barcode: string, activeFloor: string, activeItems?: Array<object>, addItem?: { article: string, quantity: number }, skipPatch?: boolean }, restageOnly?: boolean }} body
 * @param {object|null} user
 * @returns {Promise<{ articles: object[], container: object }>}
 */
export async function transferAndStage(floor, orderId, body, user = null) {
  const restageOnly = Boolean(body?.restageOnly);
  const containerBody = body?.container || {};
  const barcode = String(containerBody.barcode || '').trim();
  const nextFloor = String(containerBody.activeFloor || '').trim();
  if (!barcode) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'container.barcode is required');
  }
  if (!nextFloor) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'container.activeFloor is required');
  }

  const articleRows = Array.isArray(body?.articles) ? body.articles : [];
  if (!restageOnly && articleRows.length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'articles are required unless restageOnly is true');
  }

  const containerSnap = await snapshotContainer(barcode);
  assertContainerCanStage(containerSnap, nextFloor, restageOnly);

  const skipPatch =
    Boolean(containerBody.skipPatch) ||
    isAlreadyStaged(containerSnap, nextFloor, containerBody.activeItems || []);

  const articleSnaps = [];
  const updatedArticles = [];
  const bodyUserId = String(articleRows[0]?.userId || articleRows[0]?.floorSupervisorId || '').trim();
  const actor = user || (MONGO_ID.test(bodyUserId) ? { id: bodyUserId, _id: bodyUserId } : null);

  try {
    if (!restageOnly) {
      for (const row of articleRows) {
        const articleId = String(row?.articleId || '').trim();
        if (!MONGO_ID.test(articleId)) {
          throw new ApiError(httpStatus.BAD_REQUEST, `Invalid articleId: ${articleId || '(empty)'}`);
        }
        articleSnaps.push(await snapshotArticle(articleId));
        const updated = await applyArticleRow(floor, orderId, row, actor);
        updatedArticles.push(updated);
      }
    }

    let container = await findContainerDoc(barcode);
    if (!skipPatch) {
      const patch = { activeFloor: nextFloor };
      if (containerBody.addItem) {
        patch.addItem = containerBody.addItem;
      } else {
        patch.activeItems = containerBody.activeItems || [];
      }
      container = await updateContainersMasterByBarcode(barcode, patch, actor);
    }

    return {
      articles: updatedArticles,
      container,
    };
  } catch (err) {
    try {
      await compensate(articleSnaps, containerSnap);
    } catch (compensateErr) {
      throw compensateErr;
    }
    if (err instanceof ApiError) throw err;
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      err?.message || 'Transfer and container stage failed; article and bag were restored'
    );
  }
}
