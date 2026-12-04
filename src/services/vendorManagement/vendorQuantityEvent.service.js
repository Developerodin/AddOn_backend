import VendorQuantityEventLog from '../../models/vendorManagement/vendorQuantityEventLog.model.js';
import { resolveVendorNextFloorKey } from './vendorProductionFlowFloorPatch.js';
import { isForwardVendorFloorMove } from '../production/vendorQuantityEventMath.js';

/**
 * User fields stored on a quantity event. Missing users become `system` so a
 * scripted transfer is still dated.
 * @param {Object|null|undefined} user
 * @returns {{ userId: string, userName: string }}
 */
function auditUser(user) {
  const rawId = user?.id || user?._id || user?.userId || 'system';
  return {
    userId: String(rawId),
    userName: String(user?.name || user?.userName || ''),
  };
}

/**
 * Writes one signed quantity event after the floor save has committed.
 * Zero deltas are skipped. Failures are logged and swallowed so the floor
 * save that already committed is not turned into an HTTP error.
 * @param {Object} params
 * @param {'m1'|'vm4'|'floor'} params.kind
 * @param {string} params.sourceFloor
 * @param {string|null} [params.toFloor]
 * @param {number} params.quantity
 * @param {Object} params.flow
 * @param {Object|null} [params.user]
 * @returns {Promise<Object|null>}
 */
export async function recordVendorQuantityEvent({
  kind,
  sourceFloor,
  toFloor = null,
  quantity,
  flow,
  user = null,
}) {
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty === 0 || !flow) return null;
  if (kind === 'floor' && !isForwardVendorFloorMove(sourceFloor, toFloor)) return null;

  try {
    const flowId = flow._id?.toString?.() ?? String(flow._id);
    return await VendorQuantityEventLog.createLogEntry({
      kind,
      sourceFloor,
      toFloor: kind === 'floor' ? toFloor : null,
      quantity: qty,
      vendorProductionFlowId: flowId,
      ...auditUser(user),
    });
  } catch (err) {
    console.error('[vendorQuantityEvent] write failed:', err?.message || err);
    return null;
  }
}

/**
 * Logs M1, VM4, and branding / re-boarding outbound deltas from a committed floor patch.
 * Compares persisted snapshots. Does not read the request body.
 * Secondary checking → branding and final checking → dispatch are not floor rows.
 * @param {Object} params
 * @param {Object} params.flow Updated flow document
 * @param {string} params.floorKey
 * @param {Object} params.before Floor snapshot before the patch
 * @param {Object} params.after Floor snapshot after the patch
 * @param {Object|null} [params.user]
 * @returns {Promise<void>}
 */
export async function recordVendorFloorPatchQuantityEvents({ flow, floorKey, before, after, user = null }) {
  if (!flow || !before || !after) return;

  if (floorKey === 'secondaryChecking' || floorKey === 'finalChecking') {
    await recordVendorQuantityEvent({
      kind: 'm1',
      sourceFloor: floorKey,
      quantity: Number(after.m1Quantity || 0) - Number(before.m1Quantity || 0),
      flow,
      user,
    });
  }

  if (floorKey === 'secondaryChecking') {
    await recordVendorQuantityEvent({
      kind: 'vm4',
      sourceFloor: floorKey,
      quantity: Number(after.vm4Quantity || 0) - Number(before.vm4Quantity || 0),
      flow,
      user,
    });
  }

  if (floorKey === 'branding' || floorKey === 'reBoarding') {
    const transferredDelta = Number(after.transferred || 0) - Number(before.transferred || 0);
    const toFloor =
      resolveVendorNextFloorKey(floorKey, flow.brandingType) ||
      (floorKey === 'branding' ? 'finalChecking' : 'finalChecking');
    await recordVendorQuantityEvent({
      kind: 'floor',
      sourceFloor: floorKey,
      toFloor,
      quantity: transferredDelta,
      flow,
      user,
    });
  }
}

/**
 * Logs an explicit floor-to-floor transfer that does not go through a floor patch.
 * Only branding, re-boarding, and dispatch → warehouse are report rows.
 * @param {Object} params
 * @param {Object} params.flow
 * @param {string} params.fromFloorKey
 * @param {string} params.toFloorKey
 * @param {number} params.quantity
 * @param {Object|null} [params.user]
 * @returns {Promise<Object|null>}
 */
export async function recordVendorOutboundFloorEvent({
  flow,
  fromFloorKey,
  toFloorKey,
  quantity,
  user = null,
}) {
  const isReportFloor =
    fromFloorKey === 'branding' ||
    fromFloorKey === 'reBoarding' ||
    (fromFloorKey === 'dispatch' && toFloorKey === 'warehouse');
  if (!isReportFloor) return null;

  return recordVendorQuantityEvent({
    kind: 'floor',
    sourceFloor: fromFloorKey,
    toFloor: toFloorKey,
    quantity,
    flow,
    user,
  });
}
