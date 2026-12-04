/**
 * Shade orderability for brand/supplier yarn rows (`yarnDetails.shadeStatus`).
 * Documents saved before this field existed have no status and stay orderable.
 */

/**
 * @param {unknown} value
 * @returns {'active' | 'inactive'}
 */
export const normalizeShadeStatus = (value) => (value === 'inactive' ? 'inactive' : 'active');

/**
 * @param {object | null | undefined} detail - Supplier yarnDetails entry
 * @returns {boolean} True when the shade may be placed on a new PO line
 */
export const isSupplierShadeActive = (detail) => {
  if (!detail) return true;
  if (detail.isActive === false) return false;
  return detail.shadeStatus !== 'inactive';
};

/**
 * Writes a concrete status so create/update does not persist an empty value.
 * @param {object} detail
 * @returns {object}
 */
export const applyShadeStatusDefault = (detail) => {
  if (!detail || typeof detail !== 'object') return detail;
  detail.shadeStatus = normalizeShadeStatus(detail.shadeStatus);
  return detail;
};

/**
 * @param {unknown} value
 * @returns {string}
 */
const norm = (value) => String(value ?? '').trim().toLowerCase();

/**
 * ObjectId, populated doc, or string → hex id.
 * @param {unknown} value
 * @returns {string}
 */
const catalogId = (value) => {
  if (value == null || value === '') return '';
  if (typeof value === 'object') {
    if (value._id) return String(value._id).trim();
    if (typeof value.toHexString === 'function') return value.toHexString();
    const asString = String(value);
    return /^[a-f0-9]{24}$/i.test(asString) ? asString : '';
  }
  return String(value).trim();
};

/**
 * @param {object} detail
 * @returns {string}
 */
const detailShadeCode = (detail) => norm(detail?.shadeNumber || detail?.shadeCode || detail?.shade);

/**
 * @param {object} item
 * @returns {string}
 */
const itemShadeCode = (item) => norm(item?.shadeCode || item?.shadeNumber || item?.shade);

/**
 * @param {object} item
 * @returns {string}
 */
const itemCatalogId = (item) => catalogId(item?.yarnCatalogId || item?.yarn || item?.yarnId);

/**
 * Supplier rows for the same yarn and the same shade as the PO line.
 * When the line has a shade but no yarn identity yet, match on shade alone.
 * @param {Array<object>} yarnDetails
 * @param {object} item
 * @returns {Array<object>}
 */
export const matchingShadeDetails = (yarnDetails, item) => {
  const details = Array.isArray(yarnDetails) ? yarnDetails : [];
  const shade = itemShadeCode(item);
  const yarn = norm(item?.yarnName);
  const catalog = itemCatalogId(item);
  const shadeMatches = details.filter((detail) => detailShadeCode(detail) === shade);

  if (catalog || yarn) {
    return shadeMatches.filter((detail) => {
      const detailCatalog = catalogId(detail?.yarnCatalogId);
      if (catalog && detailCatalog && catalog === detailCatalog) return true;
      const name = norm(detail?.yarnName);
      return Boolean(yarn && name && yarn === name);
    });
  }

  return shade ? shadeMatches : [];
};

/**
 * Same yarn identity and shade, used to keep a PO line that was saved before the shade was deactivated.
 * @param {object} a
 * @param {object} b
 * @returns {boolean}
 */
const sameYarnAndShade = (a, b) => {
  if (itemShadeCode(a) !== itemShadeCode(b)) return false;
  const catA = itemCatalogId(a);
  const catB = itemCatalogId(b);
  if (catA && catB) return catA === catB;
  const nameA = norm(a?.yarnName);
  const nameB = norm(b?.yarnName);
  return Boolean(nameA && nameB && nameA === nameB);
};

/**
 * @param {object} existing
 * @param {object} incoming
 * @returns {boolean}
 */
const isGrandfatheredLine = (existing, incoming) => {
  const existingId = String(existing?._id || '');
  const incomingId = String(incoming?._id || incoming?.id || '');
  if (!existingId || !incomingId || existingId !== incomingId) return false;
  return sameYarnAndShade(existing, incoming);
};

/**
 * First PO line that newly attaches an inactive shade, if any.
 * @param {object} args
 * @param {Array<object>} args.yarnDetails
 * @param {Array<object>} args.poItems
 * @param {Array<object>} [args.existingItems] - Lines already stored on this PO for the same supplier
 * @returns {string | null}
 */
export const findInactiveShadeViolation = ({ yarnDetails, poItems, existingItems = [] }) => {
  if (!Array.isArray(poItems)) return null;

  for (const item of poItems) {
    const grandfathered = (existingItems || []).some((existing) => isGrandfatheredLine(existing, item));
    const yarnLabel = String(item?.yarnName ?? '').trim() || 'this yarn';
    const yarnKey = norm(item?.yarnName);
    const named = (Array.isArray(yarnDetails) ? yarnDetails : []).filter(
      (detail) => yarnKey && norm(detail?.yarnName) === yarnKey
    );
    if (named.length && named.every((detail) => !isSupplierShadeActive(detail)) && !grandfathered) {
      return `Yarn "${yarnLabel}" has no active shade and cannot be ordered`;
    }

    const matches = matchingShadeDetails(yarnDetails, item);
    if (!matches.length) continue;
    if (matches.some((detail) => isSupplierShadeActive(detail))) continue;
    if (grandfathered) continue;

    const shadeLabel = String(item?.shadeCode ?? '').trim() || '(blank)';
    return `Shade "${shadeLabel}" for ${yarnLabel} is inactive and cannot be ordered`;
  }

  return null;
};
