import mongoose from 'mongoose';
import { toJSON, paginate } from '../plugins/index.js';

export const ScanSessionStatus = Object.freeze({
  OPEN: 'open',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
});

export const ScanItemStatus = Object.freeze({
  PENDING: 'pending',
  SHORT: 'short',
  MATCHED: 'matched',
  EXCESS: 'excess',
});

export const ScanItemKind = Object.freeze({
  SINGLE_PAIR: 'singlePair',
  MULTI_PAIR: 'multiPair',
});

const scanItemSchema = mongoose.Schema(
  {
    pickListId: { type: mongoose.SchemaTypes.ObjectId, ref: 'PickList', default: null },
    skuCode: { type: String, trim: true },
    styleCode: { type: String, required: true, trim: true },
    eanCode: { type: String, trim: true, default: '' },
    size: { type: String, trim: true, default: '' },
    shade: { type: String, trim: true, default: '' },
    itemKind: {
      type: String,
      enum: Object.values(ScanItemKind),
      default: null,
    },
    /** Pair style code for multi-pair child rows (skuCode on pick list). */
    pairStyleCode: { type: String, trim: true, default: '' },
    /** Multipair pack EAN from StyleCodePairs (scan this to fill all children). */
    pairEanCode: { type: String, trim: true, default: '' },
    /** Quantity expected = picked quantity confirmed by the Barcode Team. */
    expectedQty: { type: Number, required: true, min: 0 },
    scannedQty: { type: Number, default: 0, min: 0 },
    status: {
      type: String,
      enum: Object.values(ScanItemStatus),
      default: ScanItemStatus.PENDING,
    },
  },
  { _id: true }
);

const scanSessionSchema = mongoose.Schema(
  {
    orderId: { type: mongoose.SchemaTypes.ObjectId, ref: 'WarehouseOrder', required: true },
    orderNumber: { type: String, trim: true },
    addonOrderId: { type: String, trim: true },
    batchId: { type: mongoose.SchemaTypes.ObjectId, ref: 'PickListBatch', default: null },
    status: {
      type: String,
      enum: Object.values(ScanSessionStatus),
      default: ScanSessionStatus.OPEN,
    },
    items: { type: [scanItemSchema], default: [] },

    startedBy: { type: mongoose.SchemaTypes.ObjectId, ref: 'User', default: null },
    startedByName: { type: String, trim: true, default: '' },
    completedBy: { type: mongoose.SchemaTypes.ObjectId, ref: 'User', default: null },
    completedByName: { type: String, trim: true, default: '' },
    completedAt: { type: Date },

    /** Set when a supervisor completes despite mismatches. */
    mismatchOverride: { type: Boolean, default: false },
    overrideRemarks: { type: String, trim: true, default: '' },
    /** Set when scanning team closes an order with fewer units than expected. */
    closedWithShortQty: { type: Boolean, default: false },
    shortCloseRemarks: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

scanSessionSchema.index({ orderId: 1, status: 1 });
scanSessionSchema.index({ status: 1, createdAt: -1 });

scanSessionSchema.plugin(toJSON);
scanSessionSchema.plugin(paginate);

const ScanSession = mongoose.model('ScanSession', scanSessionSchema, 'whms_scan_sessions');
export default ScanSession;
