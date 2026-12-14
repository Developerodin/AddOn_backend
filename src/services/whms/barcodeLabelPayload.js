/**
 * Pure helpers that turn pick-list batch lines into printable barcode labels.
 * Multipair children (skuCode = pair, styleCode = child) collapse to one pair label.
 */

/**
 * True when a pick row is a multipair child (pair sku differs from child style).
 * @param {{ skuCode?: string, styleCode?: string }} item
 * @returns {boolean}
 */
export function isMultiPairPickItem(item) {
  const sku = String(item?.skuCode || '').trim();
  const style = String(item?.styleCode || '').trim();
  return Boolean(sku && style && sku !== style);
}

/**
 * Complete multipair packs assemblable from child picked quantities.
 * @param {Array<{ pickedQty?: number }>} children
 * @returns {number}
 */
export function multipairPackQuantity(children) {
  const list = Array.isArray(children) ? children : [];
  if (!list.length) return 0;
  return Math.min(...list.map((row) => Math.max(0, Number(row.pickedQty || 0))));
}

/**
 * Lookup catalogue fields for a pick row (pair key preferred for multipair).
 * @param {{ styleCode?: string, skuCode?: string }} item
 * @param {Map<string, object>} catalogByStyle
 * @returns {object}
 */
export function catalogForPickItem(item, catalogByStyle) {
  const map = catalogByStyle instanceof Map ? catalogByStyle : new Map();
  const style = String(item?.styleCode || '').trim();
  const sku = String(item?.skuCode || '').trim();
  if (isMultiPairPickItem(item) && sku && map.has(sku)) return map.get(sku) || {};
  return map.get(style) || map.get(sku) || {};
}

/**
 * Group multipair children by pair sku + pack size.
 * @param {object[]} items
 * @returns {Map<string, object[]>}
 */
function groupMultiPairChildren(items) {
  const groups = new Map();
  for (const item of items) {
    if (!isMultiPairPickItem(item)) continue;
    const sku = String(item.skuCode || '').trim();
    const size = String(item.size || '').trim();
    const key = `${sku}||${size}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/**
 * Build one sticker payload row.
 * @param {object} fields
 * @returns {object}
 */
function toLabelRow(fields) {
  const eanCode = String(fields.eanCode || '').trim();
  const styleCode = String(fields.styleCode || '').trim();
  return {
    styleCode,
    skuCode: String(fields.skuCode || styleCode).trim(),
    eanCode,
    size: String(fields.size || '').trim(),
    shade: String(fields.shade || '').trim(),
    colour: String(fields.colour || fields.shade || '').trim(),
    barcode: eanCode || styleCode,
    quantity: Math.max(0, Number(fields.quantity || 0)),
    mrp: Number(fields.mrp || 0),
    productName: String(fields.productName || ''),
    productType: String(fields.productType || ''),
    pairCount: Number(fields.pairCount || 1) || 1,
    netQuantity: String(fields.netQuantity || ''),
    footLength: String(fields.footLength || ''),
    pack: String(fields.pack || ''),
    brand: String(fields.brand || ''),
  };
}

/**
 * Build printable barcode labels from batch pick items.
 * Single-pair → one label per style. Multipair → one label per pair sku (pair EAN / style).
 * @param {object[]} items - Batch items (already EAN-resolved when possible)
 * @param {Map<string, object>} catalogByStyle - From buildBarcodeCatalogByStyleCode
 * @param {{ styleCode?: string, extraQty?: number }} [opts]
 * @returns {object[]}
 */
export function buildBarcodeLabelsFromBatchItems(items, catalogByStyle, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const filterCode = String(opts.styleCode || '').trim();
  const extra = Math.max(0, Number(opts.extraQty || 0));

  const singles = list.filter((item) => !isMultiPairPickItem(item));
  const multiGroups = groupMultiPairChildren(list);
  const labels = [];

  for (const item of singles) {
    const style = String(item.styleCode || '').trim();
    if (filterCode && style !== filterCode && String(item.skuCode || '').trim() !== filterCode) {
      continue;
    }
    const baseQty = Number(item.pickedQty || 0);
    const qty = baseQty + (filterCode ? extra : 0);
    if (qty <= 0) continue;
    const catalog = catalogForPickItem(item, catalogByStyle);
    labels.push(
      toLabelRow({
        styleCode: style,
        skuCode: item.skuCode || style,
        eanCode: catalog.eanCode || item.eanCode,
        size: item.size,
        shade: item.shade || catalog.colour,
        colour: catalog.colour || item.shade,
        quantity: qty,
        mrp: catalog.mrp,
        productName: catalog.productName,
        productType: catalog.productType,
        pairCount: catalog.pairCount || 1,
        netQuantity: catalog.netQuantity,
        footLength: catalog.footLength,
        pack: catalog.pack,
        brand: catalog.brand,
      }),
    );
  }

  for (const [, children] of multiGroups) {
    const first = children[0];
    const pairSku = String(first.skuCode || '').trim();
    if (
      filterCode &&
      pairSku !== filterCode &&
      !children.some((row) => String(row.styleCode || '').trim() === filterCode)
    ) {
      continue;
    }

    const packQty = multipairPackQuantity(children);
    const qty = packQty + (filterCode ? extra : 0);
    if (qty <= 0) continue;

    const catalog = catalogForPickItem(first, catalogByStyle);
    const shade =
      String(first.shade || '').trim() ||
      String(catalog.colour || '').trim() ||
      children.map((row) => String(row.shade || '').trim()).find(Boolean) ||
      '';

    labels.push(
      toLabelRow({
        styleCode: pairSku,
        skuCode: pairSku,
        eanCode: catalog.eanCode || first.eanCode,
        size: first.size,
        shade,
        colour: catalog.colour || shade,
        quantity: qty,
        mrp: catalog.mrp,
        productName: catalog.productName,
        productType: catalog.productType,
        pairCount: catalog.pairCount || children.length || 1,
        netQuantity: catalog.netQuantity,
        footLength: catalog.footLength,
        pack: catalog.pack,
        brand: catalog.brand,
      }),
    );
  }

  return labels;
}
