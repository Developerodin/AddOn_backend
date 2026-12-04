import httpStatus from 'http-status';
import mongoose from 'mongoose';
import { YarnPurchaseOrder, YarnBox, YarnCone, YarnRequisition, Supplier } from '../../models/index.js';
import ApiError from '../../utils/ApiError.js';
import { yarnPurchaseOrderStatuses, lotStatuses } from '../../models/yarnReq/yarnPurchaseOrder.model.js';
import * as supplierService from './supplier.service.js';
import { syncInventoriesFromStorageForCatalogIds } from './yarnInventory.service.js';
import { activeYarnBoxMatch, activeYarnConeMatch } from './yarnStockActiveFilters.js';
import logger from '../../config/logger.js';
import { captureYarnPurchaseOrderCreated, isApplyPilotEnabled } from '../sync/syncPilotCapture.js';
import { cachedYarnRead, YarnCacheResource, YarnCacheTtl, invalidateYarnPurchaseOrders, invalidateYarnStock } from './yarnReadCache.helper.js';
import { findInactiveShadeViolation } from './yarnShadeStatus.util.js';

/**
 * Rejects PO lines that newly attach an inactive brand/supplier shade.
 * A line already saved with that shade is left alone.
 * @param {import('mongoose').Types.ObjectId | string | null | undefined} supplierId
 * @param {Array<object>} poItems
 * @param {Array<object>} [existingItems]
 * @returns {Promise<void>}
 */
const assertPoItemsUseActiveShades = async (supplierId, poItems, existingItems = []) => {
  if (!supplierId || !Array.isArray(poItems) || poItems.length === 0) return;

  const supplier = await Supplier.findById(supplierId).lean();
  if (!supplier) return;

  const message = findInactiveShadeViolation({
    yarnDetails: supplier.yarnDetails,
    poItems,
    existingItems,
  });
  if (message) {
    throw new ApiError(httpStatus.BAD_REQUEST, message);
  }
};

/**
 * @param {object} purchaseOrder
 * @param {object} updateBody
 * @returns {{ supplierId: unknown, existingItems: Array<object> }}
 */
const shadeCheckContext = (purchaseOrder, updateBody) => {
  const previousSupplier = purchaseOrder?.supplier?._id || purchaseOrder?.supplier;
  const nextSupplier = updateBody?.supplier !== undefined ? updateBody.supplier : previousSupplier;
  const supplierChanged =
    updateBody?.supplier !== undefined && String(updateBody.supplier || '') !== String(previousSupplier || '');
  return {
    supplierId: nextSupplier,
    existingItems: supplierChanged ? [] : purchaseOrder?.poItems || [],
  };
};

/**
 * Enriches each PO line item with yarn subtype and colour for Excel/API consumers.
 * Sets item.yarnSubtype, item.colour, and item.yarnCatalogId.subtype, item.yarnCatalogId.colour.
 * @param {Object} po - Purchase order (plain object or doc with poItems)
 */
const enrichPoItemsWithSubtypeAndColour = (po) => {
  if (!po?.poItems?.length) return;
  po.poItems.forEach((item) => {
    const catalog = item.yarnCatalogId;
    const subtype =
      catalog?.yarnSubtype && typeof catalog.yarnSubtype === 'object'
        ? catalog.yarnSubtype.subtype
        : catalog?.yarnSubtype ?? null;
    const colour = catalog?.colorFamily?.name ?? catalog?.colorFamily?.colorCode ?? null;
    item.yarnSubtype = subtype ?? null;
    item.colour = colour ?? null;
    if (catalog && typeof catalog === 'object') {
      catalog.subtype = subtype ?? null;
      catalog.colour = colour ?? null;
    }
  });
};

export const getPurchaseOrders = async ({ startDate, endDate, statusCode }) =>
  cachedYarnRead({
    resource: YarnCacheResource.PURCHASE_ORDERS,
    operation: 'getPurchaseOrders',
    input: { startDate, endDate, statusCode },
    ttlSeconds: YarnCacheTtl.LIVE,
    loader: async () => {
      const start = new Date(startDate);
      start.setHours(0, 0, 0, 0);
      const end = new Date(endDate);
      end.setHours(23, 59, 59, 999);

      const filter = {
        createDate: {
          $gte: start,
          $lte: end,
        },
      };

      if (statusCode) {
        filter.currentStatus = statusCode;
      }

      const purchaseOrders = await YarnPurchaseOrder.find(filter)
      .populate({
        path: 'supplier',
        select: '_id brandName contactPersonName contactNumber email address city state pincode country gstNo',
      })
        .populate({
          path: 'poItems.yarnCatalogId',
          select: '_id yarnName yarnType status yarnSubtype colorFamily hsnCode',
        })
        .sort({ createDate: -1 })
        .lean();

      purchaseOrders.forEach(enrichPoItemsWithSubtypeAndColour);
      return purchaseOrders;
    },
  });

export const getPurchaseOrderById = async (purchaseOrderId) =>
  cachedYarnRead({
    resource: YarnCacheResource.PURCHASE_ORDERS,
    operation: 'getPurchaseOrderById',
    input: { purchaseOrderId },
    ttlSeconds: YarnCacheTtl.LIVE,
    loader: async () => {
      const purchaseOrder = await YarnPurchaseOrder.findById(purchaseOrderId)
        .populate({
          path: 'supplier',
          select: '_id brandName contactPersonName contactNumber email address city state gstNo',
        })
        .populate({
          path: 'poItems.yarnCatalogId',
          select: '_id yarnName yarnType status yarnSubtype colorFamily hsnCode',
        })
        .lean();

      if (purchaseOrder) enrichPoItemsWithSubtypeAndColour(purchaseOrder);
      return purchaseOrder;
    },
  });

/**
 * Get purchase order by PO number
 * @param {string} poNumber - PO number (e.g. PO-2026-554)
 * @returns {Promise<Object|null>}
 */
export const getPurchaseOrderByPoNumber = async (poNumber) =>
  cachedYarnRead({
    resource: YarnCacheResource.PURCHASE_ORDERS,
    operation: 'getPurchaseOrderByPoNumber',
    input: { poNumber },
    ttlSeconds: YarnCacheTtl.LIVE,
    loader: async () => {
      const purchaseOrder = await YarnPurchaseOrder.findOne({ poNumber })
        .populate({
          path: 'supplier',
          select: '_id brandName contactPersonName contactNumber email address city state gstNo',
        })
        .populate({
          path: 'poItems.yarnCatalogId',
          select: '_id yarnName yarnType status yarnSubtype colorFamily hsnCode',
        })
        .lean();

      if (purchaseOrder) enrichPoItemsWithSubtypeAndColour(purchaseOrder);
      return purchaseOrder;
    },
  });


/**
 * Get supplier tearweight for a yarn by PO number and yarn name.
 * Finds the PO by poNumber, gets its supplier, then returns that supplier's tearweight for the yarn.
 * @param {string} poNumber - PO number (e.g. PO-2026-415)
 * @param {string} yarnName - Yarn name (e.g. 110/70-Bottle Green-Bottle Green-Rubber/Rubber)
 * @returns {Promise<{ poNumber: string, supplierId: string, yarnName: string, tearweight: number | null, notFound: boolean }>}
 */
export const getSupplierTearweightByPoAndYarnName = async (poNumber, yarnName) => {
  const purchaseOrder = await YarnPurchaseOrder.findOne({ poNumber }).select('supplier poNumber').lean();
  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, `Purchase order not found for poNumber: ${poNumber}`);
  }
  const supplierId = purchaseOrder.supplier?.toString?.() || purchaseOrder.supplier;
  if (!supplierId) {
    throw new ApiError(httpStatus.NOT_FOUND, `Supplier not found for PO: ${poNumber}`);
  }
  const result = await supplierService.getSupplierYarnTearweight(supplierId, [yarnName]);
  const match = result.yarnTearweights.find((y) => y.yarnName === yarnName.trim());
  const notFound = result.notFound.includes(yarnName.trim());
  return {
    poNumber,
    supplierId: result.supplierId,
    yarnName: yarnName.trim(),
    tearweight: match ? match.tearweight : null,
    notFound,
  };
};

/**
 * Get the next sequential PO number for a given year.
 * Format: PO-YYYY-N where N is 3 digits (001–999), then 4 (1000–9999), 5, 6 as needed.
 * Finds the highest existing PO-YYYY-* in DB and returns PO-YYYY-(max+1).
 * @param {number} year - Full year (e.g. 2026)
 * @returns {Promise<string>} e.g. PO-2026-749
 */
export const getNextPoNumberForYear = async (year) => {
  const prefix = `PO-${year}-`;
  const result = await YarnPurchaseOrder.aggregate([
    { $match: { poNumber: { $regex: `^PO-${year}-[0-9]+$` } } },
    {
      $addFields: {
        seq: { $toInt: { $arrayElemAt: [{ $split: ['$poNumber', '-'] }, 2] } },
      },
    },
    { $match: { seq: { $ne: null, $gte: 0 } } },
    { $group: { _id: null, maxSeq: { $max: '$seq' } } },
  ]);
  const maxSeq = result[0]?.maxSeq;
  const nextSeq = typeof maxSeq === 'number' && Number.isInteger(maxSeq) ? maxSeq + 1 : 1;
  const suffix = nextSeq < 1000 ? String(nextSeq).padStart(3, '0') : String(nextSeq);
  return `${prefix}${suffix}`;
};

export const createPurchaseOrder = async (purchaseOrderBody) => {
  // Always generate next sequential PO number (ignore client value so sequence is authoritative)
  const year = new Date().getFullYear();
  const poNumber = await getNextPoNumberForYear(year);
  const body = { ...purchaseOrderBody, poNumber };

  const existing = await YarnPurchaseOrder.findOne({ poNumber });
  if (existing) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'PO number already exists');
  }

  const statusLogs = body.statusLogs || [];
  const currentStatus = body.currentStatus || 'submitted_to_supplier';

  const payload = {
    ...body,
    currentStatus,
    statusLogs,
  };

  if (Array.isArray(payload.poItems)) {
    payload.poItems = payload.poItems.map((item) => {
      const next = { ...item };
      const catalogRef = next.yarnCatalogId || next.yarn;
      delete next.yarn;
      delete next.id;
      if (catalogRef) {
        next.yarnCatalogId = catalogRef;
      } else {
        delete next.yarnCatalogId;
      }
      return next;
    });
  }

  await assertPoItemsUseActiveShades(payload.supplier, payload.poItems, []);

  const purchaseOrder = await YarnPurchaseOrder.create(payload);
  // Factory sync pilot: post-commit, own try/catch, no session. Never changes the response.
  try {
    if (isApplyPilotEnabled()) await captureYarnPurchaseOrderCreated(purchaseOrder);
  } catch (syncErr) {
    logger.error(`[sync] yarnPurchaseOrderCreated capture threw: ${syncErr && syncErr.message}`);
  }
  await invalidateYarnPurchaseOrders('createPurchaseOrder');
  await invalidateYarnStock('createPurchaseOrder');
  return purchaseOrder;
};

export const updatePurchaseOrderById = async (purchaseOrderId, updateBody) => {
  const purchaseOrder = await YarnPurchaseOrder.findById(purchaseOrderId);

  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  }

  if (updateBody.poNumber && updateBody.poNumber !== purchaseOrder.poNumber) {
    const poExists = await YarnPurchaseOrder.findOne({ poNumber: updateBody.poNumber, _id: { $ne: purchaseOrderId } });
    if (poExists) {
      throw new ApiError(httpStatus.BAD_REQUEST, 'PO number already exists');
    }
  }

  // Only apply fields that were actually sent (undefined = omit so we don't overwrite existing data)
  const safeUpdate = Object.fromEntries(
    Object.entries(updateBody).filter(([, value]) => value !== undefined)
  );

  const shadeContext = shadeCheckContext(purchaseOrder, safeUpdate);
  if (Array.isArray(safeUpdate.poItems) && safeUpdate.poItems.length > 0) {
    await assertPoItemsUseActiveShades(shadeContext.supplierId, safeUpdate.poItems, shadeContext.existingItems);
  } else if (safeUpdate.supplier !== undefined) {
    await assertPoItemsUseActiveShades(shadeContext.supplierId, purchaseOrder.poItems || [], []);
  }

  // Update poItems by _id so subdoc _ids are preserved (packListDetails.poItems reference these).
  // Build a new array and assign once so Mongoose casts/validates correctly.
  if (Array.isArray(safeUpdate.poItems) && safeUpdate.poItems.length > 0) {
    const existingItems = purchaseOrder.poItems || [];
    const toId = (item) => (item._id ?? item.id)?.toString?.();
    const incomingIds = new Set(
      safeUpdate.poItems.map(toId).filter(Boolean)
    );
    const poItemFields = [
      'yarnName',
      'yarnCatalogId',
      'yarn',
      'sizeCount',
      'shadeCode',
      'pantoneName',
      'rate',
      'quantity',
      'estimatedDeliveryDate',
      'gstRate',
      'sourceRequisitionId',
      'stagedFromRequisitions',
    ];
    const newPoItems = safeUpdate.poItems.map((inc) => {
      const incId = toId(inc);
      const existingDoc = incId
        ? existingItems.find((e) => (e._id || e).toString() === incId)
        : null;
      const base = existingDoc
        ? { _id: existingDoc._id }
        : {};
      poItemFields.forEach((key) => {
        if (inc[key] !== undefined) base[key] = inc[key];
      });
      if (base.yarnCatalogId === undefined && inc.yarn != null) {
        base.yarnCatalogId = inc.yarn;
      }
      return base;
    });
    purchaseOrder.poItems = newPoItems;
    delete safeUpdate.poItems;
  }

  // Merge packListDetails so nested poItems/files are preserved when incoming has empty or omitted
  if (Array.isArray(safeUpdate.packListDetails)) {
    const existing = purchaseOrder.packListDetails || [];
    safeUpdate.packListDetails = safeUpdate.packListDetails.map((incoming, i) => {
      const existingEntry =
        existing[i] != null && typeof existing[i].toObject === 'function'
          ? existing[i].toObject()
          : existing[i] || {};
      const merged = { ...existingEntry, ...incoming };
      if (
        incoming.poItems === undefined ||
        (Array.isArray(incoming.poItems) && incoming.poItems.length === 0)
      ) {
        merged.poItems = existingEntry.poItems || [];
      }
      if (
        incoming.files === undefined ||
        (Array.isArray(incoming.files) && incoming.files.length === 0)
      ) {
        merged.files = existingEntry.files || [];
      }
      return merged;
    });
  }

  Object.assign(purchaseOrder, safeUpdate);
  await purchaseOrder.save();
  await invalidateYarnPurchaseOrders('updatePurchaseOrderById');
  await invalidateYarnStock('updatePurchaseOrderById');
  return purchaseOrder;
};

/**
 * Delete a yarn PO permanently. Allowed for `draft`, `submitted_to_supplier`, and `in_transit`.
 * Deleting a draft releases linked requisitions (attached draft / source line) back to the requisition list.
 * @param {string} purchaseOrderId - Mongo _id
 * @returns {Promise<object>} Removed document
 */
export const deletePurchaseOrderById = async (purchaseOrderId) => {
  const purchaseOrder = await YarnPurchaseOrder.findById(purchaseOrderId);

  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  }

  const deletableStatuses = ['draft', 'submitted_to_supplier', 'in_transit'];
  if (!deletableStatuses.includes(purchaseOrder.currentStatus)) {
    throw new ApiError(
      httpStatus.BAD_REQUEST,
      'Purchase order cannot be deleted in its current status'
    );
  }

  if (purchaseOrder.currentStatus === 'draft') {
    const poOid = purchaseOrder._id;
    /** Full reset so rows return to “In requisition” and leave the PO draft queue drawer. */
    const releaseDraftTiedRequisitions = {
      $set: {
        poSent: false,
        draftForPo: false,
      },
      $unset: {
        attachedDraftPoId: '',
      },
    };

    const sourceReqOids = [];
    const catalogIdStrings = new Set();
    for (const item of purchaseOrder.poItems || []) {
      const sid = item.sourceRequisitionId;
      if (sid && mongoose.Types.ObjectId.isValid(String(sid))) {
        sourceReqOids.push(new mongoose.Types.ObjectId(String(sid)));
      }
      const cid = item.yarnCatalogId;
      if (cid && mongoose.Types.ObjectId.isValid(String(cid))) {
        catalogIdStrings.add(String(cid));
      }
    }

    const primaryOr = [{ attachedDraftPoId: poOid }];
    if (sourceReqOids.length > 0) {
      primaryOr.push({ _id: { $in: sourceReqOids } });
    }
    await YarnRequisition.updateMany({ $or: primaryOr }, releaseDraftTiedRequisitions);

    await YarnRequisition.updateMany(
      { linkedPurchaseOrderId: poOid },
      {
        $set: { poSent: false, draftForPo: false },
        $unset: { attachedDraftPoId: '', linkedPurchaseOrderId: '' },
      }
    );

    const supplierRaw = purchaseOrder.supplier;
    const supStr = supplierRaw?._id ? String(supplierRaw._id) : supplierRaw != null ? String(supplierRaw) : '';
    if (supStr && mongoose.Types.ObjectId.isValid(supStr) && catalogIdStrings.size > 0) {
      const supOid = new mongoose.Types.ObjectId(supStr);
      const catOids = [...catalogIdStrings].map((id) => new mongoose.Types.ObjectId(id));
      await YarnRequisition.updateMany(
        {
          preferredSupplierId: supOid,
          yarnCatalogId: { $in: catOids },
          linkedPurchaseOrderId: null,
          $or: [{ attachedDraftPoId: poOid }, { draftForPo: true }],
        },
        releaseDraftTiedRequisitions
      );
    }
  }

  await purchaseOrder.deleteOne();
  await invalidateYarnPurchaseOrders('deletePurchaseOrderById');
  await invalidateYarnStock('deletePurchaseOrderById');
  return purchaseOrder;
};

export const updatePurchaseOrderStatus = async (purchaseOrderId, statusCode, updatedBy, notes = null) => {
  const purchaseOrder = await YarnPurchaseOrder.findById(purchaseOrderId);

  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  }

  if (!yarnPurchaseOrderStatuses.includes(statusCode)) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Invalid status code');
  }

  purchaseOrder.currentStatus = statusCode;
  purchaseOrder.statusLogs.push({
    statusCode,
    updatedBy: {
      username: updatedBy.username,
      user: updatedBy.user_id,
    },
    notes: notes || undefined,
  });

  if (statusCode === 'goods_received' || statusCode === 'goods_partially_received') {
    if (!purchaseOrder.goodsReceivedDate) {
      purchaseOrder.goodsReceivedDate = new Date();
    }
  }

  await purchaseOrder.save();
  await invalidateYarnPurchaseOrders('updatePurchaseOrderStatus');
  await invalidateYarnStock('updatePurchaseOrderStatus');
  return purchaseOrder;
};

export const updateLotStatus = async (poNumber, lotNumber, lotStatus) => {
  const purchaseOrder = await YarnPurchaseOrder.findOne({ poNumber });

  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  }

  if (!lotStatuses.includes(lotStatus)) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Invalid lot status');
  }

  if (!purchaseOrder.receivedLotDetails || purchaseOrder.receivedLotDetails.length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'No received lot details found for this purchase order');
  }

  // Find the lot in receivedLotDetails
  const lotIndex = purchaseOrder.receivedLotDetails.findIndex(
    (lot) => lot.lotNumber === lotNumber
  );

  if (lotIndex === -1) {
    throw new ApiError(httpStatus.NOT_FOUND, `Lot ${lotNumber} not found in received lot details`);
  }

  // Update the lot status
  purchaseOrder.receivedLotDetails[lotIndex].status = lotStatus;

  await purchaseOrder.save();
  await invalidateYarnPurchaseOrders('updateLotStatus');
  await invalidateYarnStock('updateLotStatus');
  return purchaseOrder;
};

export const updateLotStatusAndQcApprove = async (poNumber, lotNumber, lotStatus, updatedBy, notes, qcData) => {
  const purchaseOrder = await YarnPurchaseOrder.findOne({ poNumber });

  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  }

  if (!lotStatuses.includes(lotStatus)) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'Invalid lot status');
  }

  if (!purchaseOrder.receivedLotDetails || purchaseOrder.receivedLotDetails.length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'No received lot details found for this purchase order');
  }

  // Find the lot in receivedLotDetails
  const lotIndex = purchaseOrder.receivedLotDetails.findIndex(
    (lot) => lot.lotNumber === lotNumber
  ); 

  if (lotIndex === -1) {
    throw new ApiError(httpStatus.NOT_FOUND, `Lot ${lotNumber} not found in received lot details`);
  }

  // Update the lot status
  purchaseOrder.receivedLotDetails[lotIndex].status = lotStatus;

  // Map lot status to box QC status label
  let qcStatus = null;
  let actionMessage = '';

  if (lotStatus === 'lot_accepted') {
    qcStatus = 'qc_approved';
    actionMessage = 'QC approved';
  } else if (lotStatus === 'lot_rejected') {
    qcStatus = 'qc_rejected';
    actionMessage = 'QC rejected';
  } else if (lotStatus === 'lot_returned_to_vendor') {
    qcStatus = 'qc_rejected';
    actionMessage = 'Lot marked return to vendor (QC)';
  }

  // Persist lot-level qcData on PO (canonical for history; works even when no yarn boxes exist)
  if (qcStatus) {
    const userId = updatedBy?.user_id != null ? String(updatedBy.user_id).trim() : '';
    const hasValidUser = userId && mongoose.Types.ObjectId.isValid(userId);
    const lotQcPayload = {
      status: qcStatus,
      date: new Date(),
      username: updatedBy?.username ?? undefined,
      ...(hasValidUser && { user: userId }),
    };
    if (qcData?.remarks !== undefined) {
      lotQcPayload.remarks = qcData.remarks;
    }
    if (qcData?.mediaUrl && typeof qcData.mediaUrl === 'object') {
      lotQcPayload.mediaUrl = qcData.mediaUrl;
    }
    purchaseOrder.receivedLotDetails[lotIndex].qcData = lotQcPayload;
    purchaseOrder.markModified('receivedLotDetails');
  }

  // Update receivedBy if provided (only set user when valid ObjectId to avoid cast error)
  if (updatedBy) {
    const userId = updatedBy.user_id != null ? String(updatedBy.user_id).trim() : '';
    const hasValidUser = userId && mongoose.Types.ObjectId.isValid(userId);
    purchaseOrder.receivedBy = {
      username: updatedBy.username ?? undefined,
      ...(hasValidUser && { user: userId }),
      receivedAt: new Date(),
    };
  }

  if (lotStatus === 'lot_accepted' && !purchaseOrder.goodsReceivedDate) {
    purchaseOrder.goodsReceivedDate = purchaseOrder.receivedBy?.receivedAt || new Date();
  }

  await purchaseOrder.save();

  // Update all boxes for this PO and lot with QC data

  const boxes = await YarnBox.find({ poNumber, lotNumber, ...activeYarnBoxMatch });

  if (boxes.length > 0 && qcStatus) {
    // Prepare QC update fields
    const qcUpdateFields = {
      'qcData.status': qcStatus,
      'qcData.date': new Date(),
    };

    if (updatedBy) {
      qcUpdateFields['qcData.user'] = updatedBy.user_id;
      qcUpdateFields['qcData.username'] = updatedBy.username;
    }

    if (qcData.remarks !== undefined) {
      qcUpdateFields['qcData.remarks'] = qcData.remarks;
    }

    if (qcData.mediaUrl && typeof qcData.mediaUrl === 'object') {
      qcUpdateFields['qcData.mediaUrl'] = qcData.mediaUrl;
    }

    // Update all boxes for this lot
    await YarnBox.updateMany({ poNumber, lotNumber, ...activeYarnBoxMatch }, { $set: qcUpdateFields });
  }

  // Fetch updated boxes
  const updatedBoxes = await YarnBox.find({ poNumber, lotNumber, ...activeYarnBoxMatch });

  const message = qcStatus
    ? `Successfully updated lot status to ${lotStatus} and ${actionMessage} ${updatedBoxes.length} boxes for lot ${lotNumber}`
    : `Successfully updated lot status to ${lotStatus} for lot ${lotNumber}`;

  await invalidateYarnPurchaseOrders('updateLotStatusAndQcApprove');
  await invalidateYarnStock('updateLotStatusAndQcApprove');
  return {
    purchaseOrder,
    boxes: updatedBoxes,
    updatedBoxesCount: updatedBoxes.length,
    qcStatus: qcStatus || null,
    message,
  };
};

/**
 * Archive/delete a lot by poNumber and lotNumber (soft-delete boxes/cones for inventory parity with vendor return).
 * Order: 1) Archive active cones for lot boxIds, 2) Archive active boxes, 3) Remove lot from PO receivedLotDetails.
 * @param {string} poNumber - PO number
 * @param {string} lotNumber - Lot number
 * @returns {Promise<{ purchaseOrder, deletedConesCount, deletedBoxesCount, message }>}
 */
export const deleteLotByPoAndLotNumber = async (poNumber, lotNumber) => {
  const po = (poNumber || '').trim();
  const lot = (lotNumber || '').trim();
  if (!po || !lot) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'poNumber and lotNumber are required');
  }

  const purchaseOrder = await YarnPurchaseOrder.findOne({ poNumber: po });
  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  }

  const hasLot = purchaseOrder.receivedLotDetails?.some((l) => (l.lotNumber || '').trim() === lot);
  if (!hasLot) {
    throw new ApiError(httpStatus.NOT_FOUND, `Lot ${lot} not found in received lot details`);
  }

  const boxes = await YarnBox.find({
    poNumber: po,
    lotNumber: lot,
    ...activeYarnBoxMatch,
  })
    .select('boxId yarnCatalogId')
    .lean();
  const boxIds = boxes.map((b) => b.boxId);

  const conesLean = await YarnCone.find({
    poNumber: po,
    boxId: { $in: boxIds },
    ...activeYarnConeMatch,
  })
    .select('yarnCatalogId')
    .lean();
  const catalogIdSet = new Set();
  for (const b of boxes) {
    if (b.yarnCatalogId) catalogIdSet.add(String(b.yarnCatalogId));
  }
  for (const c of conesLean) {
    if (c.yarnCatalogId) catalogIdSet.add(String(c.yarnCatalogId));
  }

  const archivedAt = new Date();
  const coneArchive = {
    returnedToVendorAt: archivedAt,
    issueStatus: 'returned_to_vendor',
    coneStorageId: null,
  };
  const boxArchive = {
    returnedToVendorAt: archivedAt,
    storageLocation: null,
    storedStatus: false,
  };

  const conesResult = await YarnCone.updateMany(
    { poNumber: po, boxId: { $in: boxIds }, ...activeYarnConeMatch },
    { $set: coneArchive }
  );
  const deletedConesCount = conesResult.modifiedCount ?? 0;

  const boxesResult = await YarnBox.updateMany(
    { poNumber: po, lotNumber: lot, ...activeYarnBoxMatch },
    { $set: boxArchive }
  );
  const deletedBoxesCount = boxesResult.modifiedCount ?? 0;

  await YarnPurchaseOrder.updateOne(
    { poNumber: po },
    { $pull: { receivedLotDetails: { lotNumber: lot } } }
  );
  const updatedPo = await YarnPurchaseOrder.findOne({ poNumber: po })
    .populate({ path: 'supplier', select: '_id brandName' })
    .populate({ path: 'poItems.yarnCatalogId', select: '_id yarnName' })
    .lean();

  await syncInventoriesFromStorageForCatalogIds([...catalogIdSet]);

  await invalidateYarnPurchaseOrders('deleteLotByPoAndLotNumber');
  await invalidateYarnStock('deleteLotByPoAndLotNumber');
  return {
    purchaseOrder: updatedPo,
    deletedConesCount,
    deletedBoxesCount,
    message: `Lot ${lot} removed: ${deletedConesCount} cone(s), ${deletedBoxesCount} box(es) archived; lot removed from PO.`,
  };
};

/**
 * QC approve all lots in a PO at once.
 * @param {string} purchaseOrderId - MongoDB _id of PO
 * @param {Object} updatedBy - { username, user_id }
 * @param {string} [notes] - notes (default: 'QC approved all lots')
 * @param {string} [remarks] - remarks for QC
 * @returns {Promise<{ purchaseOrder, lotsApproved, totalBoxesUpdated, results }>}
 */
export const qcApproveAllLotsForPo = async (purchaseOrderId, updatedBy, notes = 'QC approved all lots', remarks = '') => {
  const purchaseOrder = await YarnPurchaseOrder.findById(purchaseOrderId);
  if (!purchaseOrder) {
    throw new ApiError(httpStatus.NOT_FOUND, 'Purchase order not found');
  }
  const poNumber = purchaseOrder.poNumber;
  const receivedLotDetails = purchaseOrder.receivedLotDetails || [];
  if (receivedLotDetails.length === 0) {
    throw new ApiError(httpStatus.BAD_REQUEST, 'No received lot details found for this purchase order');
  }

  const lotStatus = 'lot_accepted';
  const qcData = { remarks: remarks || '', mediaUrl: null };
  const results = [];
  let totalBoxesUpdated = 0;

  for (const lot of receivedLotDetails) {
    const lotNumber = lot.lotNumber;
    try {
      const r = await updateLotStatusAndQcApprove(
        poNumber,
        lotNumber,
        lotStatus,
        updatedBy,
        notes || 'QC approved all lots',
        qcData
      );
      results.push({ lotNumber, success: true, boxesUpdated: r.updatedBoxesCount });
      totalBoxesUpdated += r.updatedBoxesCount || 0;
    } catch (err) {
      results.push({ lotNumber, success: false, error: err.message || String(err) });
    }
  }

  const updatedPo = await YarnPurchaseOrder.findById(purchaseOrderId)
    .populate({ path: 'supplier', select: '_id brandName' })
    .populate({ path: 'poItems.yarnCatalogId', select: '_id yarnName' })
    .lean();

  await invalidateYarnPurchaseOrders('qcApproveAllLotsForPo');
  await invalidateYarnStock('qcApproveAllLotsForPo');
  return {
    purchaseOrder: updatedPo,
    lotsApproved: results.filter((r) => r.success).length,
    lotsFailed: results.filter((r) => !r.success).length,
    totalBoxesUpdated,
    results,
    message: `QC approved ${results.filter((r) => r.success).length} lot(s), ${totalBoxesUpdated} boxes updated for PO ${poNumber}`,
  };
};

