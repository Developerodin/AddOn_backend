/**
 * Pure helpers for the vendor daily production summary.
 * Floor order matches the vendor pipeline, with warehouse after dispatch so a
 * dispatch → warehouse move counts as forward production.
 */

/** CamelCase floors, upstream to downstream. Warehouse is not a report row. */
export const VENDOR_FORWARD_FLOORS = [
  'secondaryChecking',
  'branding',
  'reBoarding',
  'finalChecking',
  'dispatch',
  'warehouse',
];

/**
 * True when `toFloor` is strictly downstream of `fromFloor`.
 * Backward moves (rework) are not production.
 * @param {string} fromFloor
 * @param {string} toFloor
 * @returns {boolean}
 */
export function isForwardVendorFloorMove(fromFloor, toFloor) {
  const fromIndex = VENDOR_FORWARD_FLOORS.indexOf(fromFloor);
  const toIndex = VENDOR_FORWARD_FLOORS.indexOf(toFloor);
  return fromIndex !== -1 && toIndex > fromIndex;
}

/**
 * Coerces a value to a finite number, defaulting to 0.
 * @param {unknown} value
 * @returns {number}
 */
export function toVendorEventNumber(value) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Adds a signed quantity into a group → date map.
 * @param {Map<string, Map<string, number>>} series
 * @param {string} groupKey
 * @param {string} dateKey
 * @param {number} qty
 */
export function addVendorEventQty(series, groupKey, dateKey, qty) {
  if (!groupKey || !dateKey || !qty) return;
  let byDate = series.get(groupKey);
  if (!byDate) {
    byDate = new Map();
    series.set(groupKey, byDate);
  }
  byDate.set(dateKey, (byDate.get(dateKey) || 0) + qty);
}

/**
 * Folds aggregated vendor quantity events into M1, VM4, and transfer series.
 * Negative deltas are kept. Backward floor moves are counted aside and dropped.
 * @param {Array<{ _id: { date?: string, kind?: string, sourceFloor?: string, toFloor?: string }, qty?: number }>} groups
 * @returns {{ m1Series: Map<string, Map<string, number>>, vm4Series: Map<string, Map<string, number>>, transferSeries: Map<string, Map<string, number>>, countedEvents: number, backwardQty: number }}
 */
export function foldVendorQuantityEvents(groups) {
  const m1Series = new Map();
  const vm4Series = new Map();
  const transferSeries = new Map();
  let countedEvents = 0;
  let backwardQty = 0;

  for (const group of groups || []) {
    const { date, kind, sourceFloor, toFloor } = group._id || {};
    const qty = toVendorEventNumber(group.qty);
    if (!date || !qty) continue;

    if (kind === 'm1') {
      addVendorEventQty(m1Series, sourceFloor, date, qty);
      countedEvents += 1;
      continue;
    }

    if (kind === 'vm4' && sourceFloor === 'secondaryChecking') {
      addVendorEventQty(vm4Series, sourceFloor, date, qty);
      countedEvents += 1;
      continue;
    }

    if (kind === 'floor') {
      if (!isForwardVendorFloorMove(sourceFloor, toFloor)) {
        backwardQty += qty;
        continue;
      }
      addVendorEventQty(transferSeries, sourceFloor, date, qty);
      countedEvents += 1;
    }
  }

  return { m1Series, vm4Series, transferSeries, countedEvents, backwardQty };
}
