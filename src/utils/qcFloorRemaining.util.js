/**
 * Final Checking transferable qty uses QC remaining (received − M1 transferred − defects),
 * matching the floor-supervisor drawer. completed − transferred under-counts leftover work.
 */

/**
 * Qty already moved off a QC floor.
 * Uses the larger of m1Transferred and transferred so a desync cannot over-transfer.
 * @param {Object|null|undefined} floorData
 * @returns {number}
 */
export function getQcFloorMovedQty(floorData) {
  const m1Transferred = Number(floorData?.m1Transferred) || 0;
  const transferred = Number(floorData?.transferred) || 0;
  return Math.max(m1Transferred, transferred);
}

/**
 * QC remaining still on the floor: received − moved − M2 − M3 − M4.
 * @param {Object|null|undefined} floorData
 * @returns {number}
 */
export function getQcFloorRemaining(floorData) {
  const received = Number(floorData?.received) || 0;
  const m2 = Number(floorData?.m2Quantity) || 0;
  const m3 = Number(floorData?.m3Quantity) || 0;
  const m4 = Number(floorData?.m4Quantity) || 0;
  return Math.max(0, received - getQcFloorMovedQty(floorData) - m2 - m3 - m4);
}

/**
 * Sum transferred qty on brand/style transfer rows.
 * @param {Array<{ transferred?: number }>|null|undefined} transferItems
 * @returns {number}
 */
export function sumTransferItems(transferItems) {
  if (!Array.isArray(transferItems)) return 0;
  return transferItems.reduce((sum, item) => sum + (Number(item?.transferred) || 0), 0);
}

/**
 * Final Checking qty that can still be transferred on this save, after new defects.
 * @param {Object|null|undefined} floorData
 * @param {{ m2?: number, m3?: number, m4?: number }} [defectDeltas]
 * @returns {number}
 */
export function getFinalCheckingTransferable(floorData, defectDeltas = {}) {
  const extraDefects =
    (Number(defectDeltas.m2) || 0) +
    (Number(defectDeltas.m3) || 0) +
    (Number(defectDeltas.m4) || 0);
  return Math.max(0, getQcFloorRemaining(floorData) - extraDefects);
}

/**
 * Snapshot Final Checking counters so a failed transfer can undo the pre-transfer save.
 * @param {Object} floorData
 * @param {Object} article
 * @returns {Object}
 */
export function captureFinalCheckingRollback(floorData, article) {
  return {
    completed: floorData?.completed || 0,
    remaining: floorData?.remaining || 0,
    transferred: floorData?.transferred || 0,
    m1Quantity: floorData?.m1Quantity || 0,
    m1Transferred: floorData?.m1Transferred || 0,
    m1Remaining: floorData?.m1Remaining || 0,
    m2Quantity: floorData?.m2Quantity || 0,
    m3Quantity: floorData?.m3Quantity || 0,
    m4Quantity: floorData?.m4Quantity || 0,
    transferredData: Array.isArray(floorData?.transferredData)
      ? floorData.transferredData.map((row) => ({ ...row }))
      : [],
    status: article?.status,
    progress: article?.progress,
    completedAt: article?.completedAt ?? null,
  };
}

/**
 * Restore a Final Checking snapshot after a failed transfer.
 * @param {Object} article
 * @param {string} floorKey
 * @param {Object} snapshot
 */
export function restoreFinalCheckingRollback(article, floorKey, snapshot) {
  const floorData = article?.floorQuantities?.[floorKey];
  if (!floorData || !snapshot) return;

  floorData.completed = snapshot.completed;
  floorData.remaining = snapshot.remaining;
  floorData.transferred = snapshot.transferred;
  floorData.m1Quantity = snapshot.m1Quantity;
  floorData.m1Transferred = snapshot.m1Transferred;
  floorData.m1Remaining = snapshot.m1Remaining;
  floorData.m2Quantity = snapshot.m2Quantity;
  floorData.m3Quantity = snapshot.m3Quantity;
  floorData.m4Quantity = snapshot.m4Quantity;
  floorData.transferredData = Array.isArray(snapshot.transferredData)
    ? snapshot.transferredData.map((row) => ({ ...row }))
    : [];
  article.status = snapshot.status;
  article.progress = snapshot.progress;
  article.completedAt = snapshot.completedAt;
  if (typeof article.markModified === 'function') {
    article.markModified('floorQuantities');
  }
}
