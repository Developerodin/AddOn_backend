/**
 * Pure helpers for the append-only container movement ledger.
 * Keep container/article identity stable after a bag is cleared.
 */

const QTY_EPS = 1e-9;

/**
 * Coerce a quantity to a finite number.
 * @param {unknown} value
 * @returns {number}
 */
export function toMovementQty(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * True when value is a 24-char Mongo ObjectId hex string.
 * @param {unknown} value
 * @returns {boolean}
 */
function isMongoIdString(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value);
}

/**
 * Normalize a Mongo ref (ObjectId, populated doc, or string) to a 24-char id.
 * Mongoose ObjectId exposes `_id === itself`, so `_id` must not be followed blindly.
 * @param {unknown} ref
 * @param {number} [depth]
 * @returns {string|null}
 */
export function movementRefId(ref, depth = 0) {
  if (ref == null || depth > 4) return null;
  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    return isMongoIdString(trimmed) ? trimmed : null;
  }
  if (typeof ref !== 'object') return null;

  const asString = typeof ref.toString === 'function' ? String(ref.toString()) : '';
  if (isMongoIdString(asString)) return asString;

  if (ref._id != null && ref._id !== ref) {
    const fromUnderscoreId = movementRefId(ref._id, depth + 1);
    if (fromUnderscoreId) return fromUnderscoreId;
  }
  if (typeof ref.id === 'string') {
    const fromId = movementRefId(ref.id, depth + 1);
    if (fromId) return fromId;
  }
  return null;
}

/**
 * Stable key for one bag row: factory article or vendor flow.
 * @param {{ article?: unknown, vendorProductionFlow?: unknown, articleId?: unknown, vendorProductionFlowId?: unknown }} item
 * @returns {string|null}
 */
export function movementItemKey(item) {
  const articleId = movementRefId(item?.articleId ?? item?.article);
  if (articleId) return `article:${articleId}`;
  const flowId = movementRefId(item?.vendorProductionFlowId ?? item?.vendorProductionFlow);
  if (flowId) return `vpf:${flowId}`;
  return null;
}

/**
 * Snapshot current bag rows into ledger-ready identity + qty.
 * @param {Array<{ article?: unknown, vendorProductionFlow?: unknown, quantity?: unknown }>} items
 * @returns {Array<{ key: string, articleId: string|null, vendorProductionFlowId: string|null, qtyOnBag: number }>}
 */
export function snapshotContainerItems(items) {
  const byKey = new Map();
  (items || []).forEach((item) => {
    const articleId = movementRefId(item?.article);
    const vendorProductionFlowId = movementRefId(item?.vendorProductionFlow);
    const key = movementItemKey({ articleId, vendorProductionFlowId });
    const qtyOnBag = toMovementQty(item?.quantity);
    if (!key || qtyOnBag <= QTY_EPS) return;
    const existing = byKey.get(key);
    if (existing) {
      existing.qtyOnBag += qtyOnBag;
    } else {
      byKey.set(key, { key, articleId, vendorProductionFlowId, qtyOnBag });
    }
  });
  return Array.from(byKey.values());
}

/**
 * Diff bag contents before and after a stage/update.
 * Positive delta is staged qty; negative delta is removed qty.
 * @param {Array<object>} beforeItems
 * @param {Array<object>} afterItems
 * @returns {Array<{ event: 'staged'|'unstaged', articleId: string|null, vendorProductionFlowId: string|null, qtyOnBag: number, qtyDelta: number }>}
 */
export function diffContainerItems(beforeItems, afterItems) {
  const before = new Map(snapshotContainerItems(beforeItems).map((row) => [row.key, row]));
  const after = new Map(snapshotContainerItems(afterItems).map((row) => [row.key, row]));
  const keys = new Set([...before.keys(), ...after.keys()]);
  return Array.from(keys).reduce((changes, key) => {
    const prev = before.get(key);
    const next = after.get(key);
    const prevQty = prev ? prev.qtyOnBag : 0;
    const nextQty = next ? next.qtyOnBag : 0;
    const qtyDelta = nextQty - prevQty;
    if (Math.abs(qtyDelta) <= QTY_EPS) return changes;
    const identity = next || prev;
    changes.push({
      event: qtyDelta > 0 ? 'staged' : 'unstaged',
      articleId: identity.articleId,
      vendorProductionFlowId: identity.vendorProductionFlowId,
      qtyOnBag: nextQty,
      qtyDelta,
    });
    return changes;
  }, []);
}
