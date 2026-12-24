/**
 * Dest-floor container accept credit.
 *
 * Factory containers are reused across batches. A container id in receivedData
 * is not proof that the current staged bag was already booked.
 * Retry / sync safety uses previous-floor transferred minus dest received,
 * plus an exact receive-event match (container id + timestamp).
 */

/**
 * Finite quantity, else 0.
 * @param {unknown} value
 * @returns {number}
 */
export function toAcceptQty(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Qty dest may still receive from the previous floor.
 * @param {unknown} prevTransferred
 * @param {unknown} destReceived
 * @returns {number}
 */
export function maxReceivableFromPrev(prevTransferred, destReceived) {
  return Math.max(0, toAcceptQty(prevTransferred) - toAcceptQty(destReceived));
}

/**
 * Qty to credit for the bag currently staged on dest.
 * Caps by receivable handoff. Does not subtract lifetime qty for this container id.
 * @param {{ bagQty: unknown, destReceived?: unknown, prevTransferred?: unknown, hasPrevFloor?: boolean }} input
 * @returns {number}
 */
export function creditContainerAcceptQty({ bagQty, destReceived = 0, prevTransferred = 0, hasPrevFloor = true }) {
  const bag = Math.max(0, toAcceptQty(bagQty));
  if (!hasPrevFloor) return bag;
  return Math.min(bag, maxReceivableFromPrev(prevTransferred, destReceived));
}

/**
 * True when this exact receive event is already stored on the floor.
 * Used for sync redelivery. A later reuse of the same container has a new timestamp.
 * @param {Array<{ receivedInContainerId?: unknown, receivedTimestamp?: unknown, transferred?: unknown }>|null|undefined} receivedData
 * @param {{ containerId?: unknown, receivedTimestamp?: unknown }} event
 * @returns {boolean}
 */
export function receiveEventAlreadyApplied(receivedData, event = {}) {
  const containerId = event.containerId != null ? String(event.containerId) : '';
  if (!containerId || event.receivedTimestamp == null || event.receivedTimestamp === '') {
    return false;
  }
  const ts = new Date(event.receivedTimestamp).getTime();
  if (!Number.isFinite(ts)) return false;

  return (receivedData || []).some((row) => {
    if (String(row?.receivedInContainerId || '') !== containerId) return false;
    if (row?.receivedTimestamp == null || row.receivedTimestamp === '') return false;
    return new Date(row.receivedTimestamp).getTime() === ts;
  });
}
