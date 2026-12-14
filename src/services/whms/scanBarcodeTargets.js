/**
 * Resolve which scan-session rows a scanned barcode should update.
 * Multipair pack EAN / pair style code → all children in that pair group.
 */

/**
 * True when a scan row is a multipair child.
 * @param {{ itemKind?: string, skuCode?: string, styleCode?: string, pairStyleCode?: string }} item
 * @returns {boolean}
 */
export function isMultiPairScanRow(item) {
  if (item?.itemKind === 'multiPair') return true;
  if (item?.itemKind === 'singlePair') return false;
  const sku = String(item?.skuCode || item?.pairStyleCode || '').trim();
  const style = String(item?.styleCode || '').trim();
  return Boolean(sku && style && sku !== style);
}

/**
 * Group key for multipair siblings.
 * @param {{ pairStyleCode?: string, skuCode?: string }} item
 * @returns {string}
 */
export function multipairGroupKey(item) {
  return String(item?.pairStyleCode || item?.skuCode || '').trim();
}

/**
 * All multipair siblings sharing a pair key.
 * @param {object[]} items
 * @param {string} pairKey
 * @returns {object[]}
 */
export function multipairSiblings(items, pairKey) {
  const key = String(pairKey || '').trim();
  if (!key) return [];
  return (items || []).filter((row) => multipairGroupKey(row) === key);
}

/**
 * Find scan targets for a barcode.
 * @param {object[]} items - Session items
 * @param {string} barcode - Scanned value
 * @param {{ pairStyleCodeFromCatalog?: string }} [opts] - Pair sku resolved from StyleCodePairs EAN/sku
 * @returns {object[]}
 */
export function findScanTargets(items, barcode, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const code = String(barcode || '').trim();
  if (!code || !list.length) return [];

  const catalogPair = String(opts.pairStyleCodeFromCatalog || '').trim();
  if (catalogPair) {
    const fromCatalog = multipairSiblings(list, catalogPair);
    if (fromCatalog.length) return fromCatalog;
  }

  const byPairEan = list.find((row) => String(row.pairEanCode || '').trim() === code);
  if (byPairEan && isMultiPairScanRow(byPairEan)) {
    return multipairSiblings(list, multipairGroupKey(byPairEan));
  }

  const byPairStyle = list.find(
    (row) =>
      String(row.pairStyleCode || '').trim() === code ||
      (isMultiPairScanRow(row) && String(row.skuCode || '').trim() === code),
  );
  if (byPairStyle) {
    return multipairSiblings(list, multipairGroupKey(byPairStyle));
  }

  const single =
    list.find((row) => String(row.eanCode || '').trim() === code) ||
    list.find((row) => String(row.styleCode || '').trim() === code) ||
    list.find((row) => String(row.skuCode || '').trim() === code);

  return single ? [single] : [];
}
