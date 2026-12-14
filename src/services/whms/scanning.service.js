import httpStatus from 'http-status';
import ApiError from '../../utils/ApiError.js';
import ScanSession, { ScanSessionStatus, ScanItemStatus, ScanItemKind } from '../../models/whms/scanSession.model.js';
import PickList from '../../models/whms/pickList.model.js';
import StyleCode from '../../models/styleCode.model.js';
import StyleCodePairs from '../../models/styleCodePairs.model.js';
import WarehouseOrder, { WarehouseOrderFlowStatus } from '../../models/whms/warehouseOrder.model.js';
import { transitionOrder } from './orderFlow.service.js';
import {
  findScanTargets,
  isMultiPairScanRow,
  multipairGroupKey,
} from './scanBarcodeTargets.js';

/**
 * Load pair EAN codes keyed by pairStyleCode.
 * @param {string[]} pairStyleCodes
 * @returns {Promise<Map<string, string>>}
 */
async function loadPairEanByStyleCode(pairStyleCodes) {
  const codes = [...new Set((pairStyleCodes || []).map((c) => String(c || '').trim()).filter(Boolean))];
  if (!codes.length) return new Map();
  const docs = await StyleCodePairs.find({ pairStyleCode: { $in: codes } })
    .select('pairStyleCode eanCode')
    .lean();
  return new Map(
    docs.map((doc) => [String(doc.pairStyleCode || '').trim(), String(doc.eanCode || '').trim()]),
  );
}

/**
 * Fill missing child EANs and multipair pack EANs from catalogue (persist when possible).
 * @param {import('mongoose').Document|object} session
 * @returns {Promise<object>} serialized session
 */
const enrichSessionEanCodes = async (session) => {
  const items = session.items || [];
  const missingChildCodes = [
    ...new Set(
      items
        .filter((i) => !String(i.eanCode || '').trim() && String(i.styleCode || '').trim())
        .map((i) => String(i.styleCode).trim()),
    ),
  ];
  const pairCodesNeedingEan = [
    ...new Set(
      items
        .filter(
          (i) =>
            isMultiPairScanRow(i) &&
            !String(i.pairEanCode || '').trim() &&
            String(i.pairStyleCode || i.skuCode || '').trim(),
        )
        .map((i) => String(i.pairStyleCode || i.skuCode).trim()),
    ),
  ];

  if (!missingChildCodes.length && !pairCodesNeedingEan.length) {
    return serializeSession(session);
  }

  const [styleDocs, pairEanByCode] = await Promise.all([
    missingChildCodes.length
      ? StyleCode.find({ styleCode: { $in: missingChildCodes } }).select('styleCode eanCode').lean()
      : Promise.resolve([]),
    loadPairEanByStyleCode(pairCodesNeedingEan),
  ]);
  const eanByCode = new Map(
    styleDocs.map((d) => [String(d.styleCode).trim(), String(d.eanCode || '').trim()]),
  );

  let changed = false;
  for (const item of items) {
    if (!String(item.eanCode || '').trim()) {
      const code = String(item.styleCode || '').trim();
      const ean = eanByCode.get(code) || '';
      if (ean) {
        item.eanCode = ean;
        changed = true;
      }
    }
    if (isMultiPairScanRow(item) && !String(item.pairEanCode || '').trim()) {
      const pairKey = multipairGroupKey(item);
      const pairEan = pairEanByCode.get(pairKey) || '';
      if (pairEan) {
        item.pairEanCode = pairEan;
        changed = true;
      }
    }
  }

  if (changed && typeof session.save === 'function') {
    await session.save();
  }

  return serializeSession(session);
};

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const itemStatusFor = (scannedQty, expectedQty) => {
  if (scannedQty <= 0) return ScanItemStatus.PENDING;
  if (scannedQty < expectedQty) return ScanItemStatus.SHORT;
  if (scannedQty === expectedQty) return ScanItemStatus.MATCHED;
  return ScanItemStatus.EXCESS;
};

const sessionSummary = (session) => {
  const items = session.items || [];
  return {
    totalItems: items.length,
    matched: items.filter((i) => i.status === ScanItemStatus.MATCHED).length,
    short: items.filter((i) => i.status === ScanItemStatus.SHORT).length,
    excess: items.filter((i) => i.status === ScanItemStatus.EXCESS).length,
    pending: items.filter((i) => i.status === ScanItemStatus.PENDING).length,
    totalExpected: items.reduce((s, i) => s + Number(i.expectedQty || 0), 0),
    totalScanned: items.reduce((s, i) => s + Number(i.scannedQty || 0), 0),
  };
};

const serializeSession = (session) => ({
  ...(session.toJSON ? session.toJSON() : session),
  summary: sessionSummary(session),
});

/**
 * Open a scan session for an order in the scanning stage. Items are seeded from
 * pick rows with picked quantity > 0 (expected = pickupQuantity).
 */
export const createSession = async (orderId, user) => {
  const order = await WarehouseOrder.findById(orderId);
  if (!order) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse order not found');

  const stage = order.flowStatus;
  if (![WarehouseOrderFlowStatus.SENT_TO_SCANNING, WarehouseOrderFlowStatus.SCANNING_IN_PROGRESS].includes(stage)) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Order must be in the scanning stage (current: "${stage}")`);
  }

  const existing = await ScanSession.findOne({ orderId, status: ScanSessionStatus.OPEN });
  if (existing) return enrichSessionEanCodes(existing);

  const pickRows = await PickList.find({ orderId, pickupQuantity: { $gt: 0 } })
    .sort({ styleCode: 1, size: 1 })
    .lean();
  if (!pickRows.length) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'No picked quantities found for this order');
  }

  const styleCodesNeedingEan = [
    ...new Set(
      pickRows
        .filter((row) => !String(row.eanCode || '').trim() && String(row.styleCode || '').trim())
        .map((row) => String(row.styleCode).trim()),
    ),
  ];
  const multipairSkus = [
    ...new Set(
      pickRows
        .filter((row) => {
          const sku = String(row.skuCode || '').trim();
          const style = String(row.styleCode || '').trim();
          return Boolean(sku && style && sku !== style);
        })
        .map((row) => String(row.skuCode).trim()),
    ),
  ];
  const [styleDocs, pairEanByCode] = await Promise.all([
    styleCodesNeedingEan.length
      ? StyleCode.find({ styleCode: { $in: styleCodesNeedingEan } }).select('styleCode eanCode').lean()
      : Promise.resolve([]),
    loadPairEanByStyleCode(multipairSkus),
  ]);
  const eanByStyleCode = new Map(
    styleDocs.map((d) => [String(d.styleCode).trim(), String(d.eanCode || '').trim()]),
  );

  const batchId = order.activeBatchId || pickRows[0]?.batchId || null;

  const session = await ScanSession.create({
    orderId,
    orderNumber: order.orderNumber,
    addonOrderId: order.addonOrderId,
    batchId,
    items: pickRows.map((row) => {
      const skuCode = String(row.skuCode || '').trim();
      const styleCode = String(row.styleCode || '').trim();
      const isMultiPair = Boolean(skuCode && styleCode && skuCode !== styleCode);
      const fromPick = String(row.eanCode || '').trim();
      return {
        pickListId: row._id,
        skuCode,
        styleCode,
        eanCode: fromPick || eanByStyleCode.get(styleCode) || '',
        size: row.size || '',
        shade: row.shade || '',
        itemKind: isMultiPair ? ScanItemKind.MULTI_PAIR : ScanItemKind.SINGLE_PAIR,
        pairStyleCode: isMultiPair ? skuCode : '',
        pairEanCode: isMultiPair ? pairEanByCode.get(skuCode) || '' : '',
        expectedQty: Number(row.pickupQuantity || 0),
        scannedQty: 0,
        status: ScanItemStatus.PENDING,
      };
    }),
    startedBy: user?._id ?? user?.id ?? null,
    startedByName: user?.name || user?.email || '',
  });

  if (stage === WarehouseOrderFlowStatus.SENT_TO_SCANNING) {
    await transitionOrder(orderId, WarehouseOrderFlowStatus.SCANNING_IN_PROGRESS, user, {}, { system: true });
  }

  return enrichSessionEanCodes(session);
};

const getOpenSession = async (sessionId) => {
  const session = await ScanSession.findById(sessionId);
  if (!session) throw new ApiError(httpStatus.NOT_FOUND, 'Scan session not found');
  if (session.status !== ScanSessionStatus.OPEN) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Scan session is ${session.status}`);
  }
  return session;
};

/**
 * Register a barcode scan.
 * Single-pair → one row. Multipair pack EAN / pair style → all children in that pair (+qty each).
 */
export const scanBarcode = async (sessionId, { barcode, qty = 1 }) => {
  const session = await getOpenSession(sessionId);

  const code = String(barcode || '').trim();
  if (!code) throw new ApiError(httpStatus.BAD_REQUEST, 'barcode is required');

  const addQty = Math.max(1, Number(qty || 1));
  const pairDoc = await StyleCodePairs.findOne({
    $or: [{ eanCode: code }, { pairStyleCode: code }],
  })
    .select('pairStyleCode eanCode')
    .lean();

  const targets = findScanTargets(session.items, code, {
    pairStyleCodeFromCatalog: pairDoc ? String(pairDoc.pairStyleCode || '').trim() : '',
  });
  if (!targets.length) {
    throw new ApiError(httpStatus.BAD_REQUEST, `Barcode "${code}" does not belong to this order`);
  }

  for (const item of targets) {
    item.scannedQty = Number(item.scannedQty || 0) + addQty;
    item.status = itemStatusFor(item.scannedQty, item.expectedQty);
  }
  await session.save();

  const scannedItems = targets.map((item) => (item.toJSON ? item.toJSON() : item));
  const pairKey =
    targets.length > 1 || isMultiPairScanRow(targets[0])
      ? multipairGroupKey(targets[0])
      : '';

  return {
    scannedItem: scannedItems[0],
    scannedItems,
    pairStyleCode: pairKey || undefined,
    session: serializeSession(session),
  };
};

/** Manual correction of a scanned quantity (scanning permission enforced at route). */
export const updateScanItem = async (sessionId, itemId, { scannedQty }) => {
  const session = await getOpenSession(sessionId);

  const item = session.items.id(itemId);
  if (!item) throw new ApiError(httpStatus.NOT_FOUND, 'Scan item not found');

  item.scannedQty = Number(scannedQty);
  item.status = itemStatusFor(item.scannedQty, item.expectedQty);
  await session.save();

  return serializeSession(session);
};

/**
 * Complete the session. Blocks when any row is short/excess/pending unless
 * `force` (mismatch override) or `closeWithShortQty` is set with remarks; then
 * moves the order to scanning-done.
 */
export const completeSession = async (
  sessionId,
  user,
  { force = false, closeWithShortQty = false, remarks = '' } = {}
) => {
  const session = await getOpenSession(sessionId);

  const summary = sessionSummary(session);
  const hasShortOrPending = summary.short + summary.pending > 0;
  const hasExcess = summary.excess > 0;
  const hasMismatch = summary.short + summary.excess + summary.pending > 0;

  if (closeWithShortQty) {
    if (hasExcess && !force) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        `Cannot close with short qty: ${summary.excess} item(s) have excess scans. Reduce scanned quantities first.`
      );
    }
    if (!hasShortOrPending && !force) {
      throw new ApiError(
        httpStatus.BAD_REQUEST,
        'All items are fully matched — use Complete instead of Close with Short Qty'
      );
    }
    session.closedWithShortQty = true;
    session.shortCloseRemarks = String(remarks || '').trim();
    session.mismatchOverride = hasMismatch;
    if (session.shortCloseRemarks) {
      session.overrideRemarks = session.shortCloseRemarks;
    }
  } else if (hasMismatch && !force) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      `Scanning has mismatches (${summary.pending} pending, ${summary.short} short, ${summary.excess} excess). Resolve them or complete with force + remarks.`
    );
  } else if (hasMismatch && force && !String(remarks || '').trim()) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Remarks are required when completing with mismatches');
  }

  if (!closeWithShortQty && hasMismatch && force) {
    session.mismatchOverride = true;
    session.overrideRemarks = String(remarks || '').trim();
  }

  session.status = ScanSessionStatus.COMPLETED;
  session.completedBy = user?._id ?? user?.id ?? null;
  session.completedByName = user?.name || user?.email || '';
  session.completedAt = new Date();
  await session.save();

  const completionRemark = closeWithShortQty
    ? `Closed with short qty${session.shortCloseRemarks ? `: ${session.shortCloseRemarks}` : ''}`
    : hasMismatch
      ? `Completed with mismatch override: ${session.overrideRemarks}`
      : 'Scanning completed';

  await transitionOrder(
    String(session.orderId),
    WarehouseOrderFlowStatus.SCANNING_DONE,
    user,
    { remarks: completionRemark },
    { system: true }
  );

  if (!hasMismatch || closeWithShortQty) {
    await transitionOrder(
      String(session.orderId),
      WarehouseOrderFlowStatus.SENT_TO_BILLING,
      user,
      {
        remarks: closeWithShortQty
          ? 'Auto-sent to billing after short-qty close'
          : 'Auto-sent to billing after successful scan',
      },
      { system: true }
    );
  }

  return serializeSession(session);
};

export const cancelSession = async (sessionId, user, { remarks = '' } = {}) => {
  const session = await getOpenSession(sessionId);
  session.status = ScanSessionStatus.CANCELLED;
  session.overrideRemarks = String(remarks || '').trim();
  session.completedBy = user?._id ?? user?.id ?? null;
  session.completedByName = user?.name || user?.email || '';
  await session.save();
  return serializeSession(session);
};

export const getSessionById = async (sessionId) => {
  const session = await ScanSession.findById(sessionId);
  if (!session) throw new ApiError(httpStatus.NOT_FOUND, 'Scan session not found');
  return enrichSessionEanCodes(session);
};

export const querySessions = async (query, options) => {
  const filter = {};
  if (query.orderId) filter.orderId = query.orderId;
  if (query.status) filter.status = query.status;
  if (query.q && String(query.q).trim()) {
    const regex = new RegExp(escapeRegex(String(query.q).trim()), 'i');
    filter.$or = [{ orderNumber: regex }, { addonOrderId: regex }];
  }
  const result = await ScanSession.paginate(filter, { sortBy: 'createdAt:desc', ...options });
  const orderIds = [...new Set((result.results || []).map((s) => String(s.orderId)).filter(Boolean))];
  const orders = orderIds.length
    ? await WarehouseOrder.find({ _id: { $in: orderIds } }).select('addonOrderId').lean()
    : [];
  const addonByOrderId = new Map(
    orders.map((o) => [String(o._id), o.addonOrderId ? String(o.addonOrderId).trim() : ''])
  );
  return {
    ...result,
    results: result.results.map((s) => {
      const serialized = serializeSession(s);
      const fromSession = serialized.addonOrderId ? String(serialized.addonOrderId).trim() : '';
      const fromOrder = addonByOrderId.get(String(s.orderId)) || '';
      return {
        ...serialized,
        addonOrderId: fromSession || fromOrder || undefined,
      };
    }),
  };
};
