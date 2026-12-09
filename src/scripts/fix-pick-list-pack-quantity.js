#!/usr/bin/env node
/**
 * Rewrite unpicked pick lists so each pack slot gets a share of the line quantity.
 * The stored required qty was the line quantity copied onto every style-code slot.
 *
 * Skips any order or batch that already has a picked quantity, and any batch that
 * has left picking. Prints a dry-run unless --apply is passed.
 *
 * Local:
 *   npm run fix:pick-pack-qty
 *   npm run fix:pick-pack-qty -- --apply
 *
 * Production, on the server, after this code is deployed:
 *   NODE_ENV=production node src/scripts/fix-pick-list-pack-quantity.js
 *   NODE_ENV=production node src/scripts/fix-pick-list-pack-quantity.js --apply
 *
 * Optional: --order WO-2026-00069 (repeat the flag to name more than one)
 */
import mongoose from 'mongoose';
import config from '../config/config.js';
import WarehouseOrder, { WarehouseOrderFlowStatus } from '../models/whms/warehouseOrder.model.js';
import PickList from '../models/whms/pickList.model.js';
import PickListBatch, { PickListBatchStatus } from '../models/whms/pickListBatch.model.js';
import WarehouseInventoryLog from '../models/whms/warehouseInventoryLog.model.js';
import {
  buildPickRowKey,
  getOrderReservedQuantitiesByStyleCode,
  getPickupStatus,
  syncPickListForOrderLineItems,
} from '../services/whms/pickList.service.js';
import { applyWarehouseInventoryBlockedDelta } from '../services/whms/warehouseInventory.service.js';

const OPEN_FLOW = [WarehouseOrderFlowStatus.ORDER_CREATED, WarehouseOrderFlowStatus.PICKING];

/**
 * Read CLI flags. --apply writes. --order limits the run to those order numbers.
 * @param {string[]} argv
 * @returns {{ apply: boolean, orderNumbers: string[] }}
 */
function parseArgs(argv) {
  const orderNumbers = [];
  let apply = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--apply') apply = true;
    if (arg === '--order' && argv[i + 1]) {
      orderNumbers.push(String(argv[i + 1]).trim());
      i += 1;
    }
  }
  return { apply, orderNumbers };
}

/**
 * Sum stored pick-row quantities for one order.
 * @param {import('mongoose').Types.ObjectId|string} orderId
 * @returns {Promise<number>}
 */
async function storedPickTotal(orderId) {
  const rows = await PickList.find({ orderId }).select('quantity').lean();
  return rows.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
}

/**
 * Sum the pick quantities the current code would write for this order.
 * @param {object} order
 * @returns {Promise<number>}
 */
async function expectedPickTotal(order) {
  const byStyle = await getOrderReservedQuantitiesByStyleCode(order);
  let total = 0;
  for (const qty of byStyle.values()) total += qty;
  return total;
}

/**
 * True when a batch is still in picking and nobody has saved a pick.
 * @param {object|null} batch
 * @returns {boolean}
 */
function batchIsUnpicked(batch) {
  if (!batch || batch.status !== PickListBatchStatus.PICKING) return false;
  return (batch.items || []).every((item) => Number(item.pickedQty || 0) === 0);
}

/**
 * Collapse pick rows into batch lines. Same key the batch used when it was created.
 * @param {object[]} pickRows
 * @returns {object[]}
 */
function aggregatePickRows(pickRows) {
  const map = new Map();
  for (const row of pickRows) {
    const key = buildPickRowKey(row);
    const qty = Number(row.quantity || 0);
    const allocation = {
      orderId: row.orderId,
      pickListId: row._id,
      orderNumber: row.orderNumber || '',
      requiredQty: qty,
    };
    if (!map.has(key)) {
      map.set(key, {
        itemKey: key,
        styleCode: row.styleCode,
        skuCode: row.skuCode,
        styleCodeId: row.styleCodeId ?? null,
        eanCode: String(row.eanCode || '').trim(),
        size: row.size || '',
        shade: row.shade || '',
        requiredQty: qty,
        pickedQty: 0,
        status: 'pending',
        allocations: [allocation],
      });
      continue;
    }
    const agg = map.get(key);
    agg.requiredQty += qty;
    agg.allocations.push(allocation);
  }
  return [...map.values()];
}

/**
 * Replace a batch's required quantities from the pick rows now stored for its orders.
 * Picked quantities on a matching line are kept. Caller must only pass an unpicked batch.
 * @param {import('mongoose').Document} batch
 * @returns {Promise<{ before: number, after: number }>}
 */
async function refreshBatch(batch) {
  const before = (batch.items || []).reduce((sum, item) => sum + Number(item.requiredQty || 0), 0);
  const pickedByKey = new Map(
    (batch.items || []).map((item) => [item.itemKey, Number(item.pickedQty || 0)])
  );
  const pickRows = await PickList.find({ orderId: { $in: batch.orderIds } }).lean();
  const fresh = aggregatePickRows(pickRows).map((item) => {
    const pickedQty = pickedByKey.get(item.itemKey) || 0;
    return {
      ...item,
      pickedQty,
      status: getPickupStatus(pickedQty, item.requiredQty),
    };
  });
  const after = fresh.reduce((sum, item) => sum + Number(item.requiredQty || 0), 0);
  batch.items = fresh;
  batch.markModified('items');
  await batch.save();
  return { before, after };
}

/**
 * Release blocked stock that was reserved from the inflated pick qty.
 * Never increases a block. Uses the inventory log so a clamped website reserve is not over-released.
 * @param {object} order
 * @param {Map<string, number>} desiredByStyle
 * @returns {Promise<number>}
 */
async function releaseExcessBlock(order, desiredByStyle) {
  const heldRows = await WarehouseInventoryLog.aggregate([
    { $match: { 'meta.orderId': String(order._id) } },
    { $group: { _id: '$styleCode', held: { $sum: '$blockedDelta' } } },
  ]);
  let adjustments = 0;
  for (const row of heldRows) {
    const styleCode = String(row._id || '').trim();
    const held = Math.max(0, Number(row.held || 0));
    const desired = desiredByStyle.get(styleCode) || 0;
    const delta = Math.min(held, desired) - held;
    if (!styleCode || delta >= 0) continue;
    await applyWarehouseInventoryBlockedDelta({
      styleCode,
      deltaBlocked: delta,
      orderId: String(order._id),
      orderNumber: order.orderNumber,
      action: 'order_block_sync',
      message: `Pick qty is the line total, not times pack — blocked ${styleCode} (${delta})`,
    });
    adjustments += 1;
  }
  return adjustments;
}

/**
 * Desired quantity per style code from the pick rows just written.
 * @param {import('mongoose').Types.ObjectId|string} orderId
 * @returns {Promise<Map<string, number>>}
 */
async function desiredByStyleCode(orderId) {
  const rows = await PickList.find({ orderId }).select('styleCode quantity').lean();
  const desired = new Map();
  for (const row of rows) {
    const code = String(row.styleCode || '').trim();
    if (!code) continue;
    desired.set(code, (desired.get(code) || 0) + Number(row.quantity || 0));
  }
  return desired;
}

/**
 * Find open orders, rebuild inflated pick rows, and refresh unpicked batches.
 */
async function run() {
  const { apply, orderNumbers } = parseArgs(process.argv.slice(2));
  await mongoose.connect(config.mongoose.url, config.mongoose.options);

  const filter = { flowStatus: { $in: OPEN_FLOW } };
  if (orderNumbers.length) filter.orderNumber = { $in: orderNumbers };

  const orders = await WarehouseOrder.find(filter).select('orderNumber flowStatus activeBatchId');
  const batchCache = new Map();
  const changes = [];
  const skipped = [];
  const batchIdsToRefresh = new Set();

  for (const order of orders) {
    const pickedRows = await PickList.countDocuments({
      orderId: order._id,
      pickupQuantity: { $gt: 0 },
    });
    if (pickedRows > 0) {
      skipped.push({ orderNumber: order.orderNumber, reason: 'picks-started' });
      continue;
    }

    let batch = null;
    if (order.activeBatchId) {
      const batchId = String(order.activeBatchId);
      if (!batchCache.has(batchId)) {
        batchCache.set(batchId, await PickListBatch.findById(order.activeBatchId));
      }
      batch = batchCache.get(batchId);
      if (batch && !batchIsUnpicked(batch)) {
        skipped.push({ orderNumber: order.orderNumber, reason: `batch-${batch.status}-or-picked` });
        continue;
      }
    }

    const full = await WarehouseOrder.findById(order._id);
    const before = await storedPickTotal(order._id);
    const after = await expectedPickTotal(full);
    const batchTotal = batch
      ? (batch.items || []).reduce((sum, item) => sum + Number(item.requiredQty || 0), 0)
      : null;
    const orderStale = before !== after;
    const singleOrderBatch = batch != null && (batch.orderIds || []).length === 1;
    const batchStale = batch != null && (singleOrderBatch ? batchTotal !== after : orderStale);
    if (!orderStale && !batchStale) continue;

    changes.push({
      orderNumber: order.orderNumber,
      flowStatus: order.flowStatus,
      pickBefore: before,
      pickAfter: after,
      batchNumber: batch?.batchNumber || null,
    });

    if (!apply) continue;

    if (orderStale) {
      await syncPickListForOrderLineItems(full);
      await releaseExcessBlock(full, await desiredByStyleCode(order._id));
    }
    if (batch) batchIdsToRefresh.add(String(batch._id));
  }

  const batches = [];
  if (apply) {
    for (const batchId of batchIdsToRefresh) {
      const batch = await PickListBatch.findById(batchId);
      if (!batch || !batchIsUnpicked(batch)) {
        batches.push({ batchId, skipped: 'not-unpicked' });
        continue;
      }
      const totals = await refreshBatch(batch);
      batches.push({ batchNumber: batch.batchNumber, ...totals });
    }
  }

  console.log(
    JSON.stringify(
      {
        mode: apply ? 'apply' : 'dry-run',
        scanned: orders.length,
        wouldChange: changes.length,
        changes,
        skipped,
        batches,
      },
      null,
      2
    )
  );

  await mongoose.disconnect();
}

run().catch(async (error) => {
  console.error(error instanceof Error ? error.message : error);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
