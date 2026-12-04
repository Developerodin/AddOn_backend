import mongoose from 'mongoose';

/** Event kinds written for the vendor daily production summary. */
export const VENDOR_QUANTITY_EVENT_KINDS = ['m1', 'vm4', 'floor'];

/** Floors that can appear as the source of a quantity event. */
export const VENDOR_QUANTITY_EVENT_FLOORS = [
  'secondaryChecking',
  'branding',
  'reBoarding',
  'finalChecking',
  'dispatch',
];

/**
 * Signed quantity deltas for vendor floors that have no other daily ledger.
 * M2/M3/M4 stay on their own logs. This collection is M1, VM4, and outbound transfers.
 */
const vendorQuantityEventLogSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true },
    kind: {
      type: String,
      required: true,
      enum: VENDOR_QUANTITY_EVENT_KINDS,
      index: true,
    },
    sourceFloor: {
      type: String,
      required: true,
      enum: VENDOR_QUANTITY_EVENT_FLOORS,
      index: true,
    },
    /** Set for `floor` events. Includes `warehouse` for dispatch outbound. */
    toFloor: { type: String, default: null },
    /** Signed delta. Zero is never stored. Negatives net out corrections. */
    quantity: { type: Number, required: true },
    vendorProductionFlowId: { type: String, required: true, index: true },
    timestamp: { type: Date, required: true, default: Date.now, index: true },
    userId: { type: String, required: true, index: true },
    userName: { type: String, default: '' },
  },
  { timestamps: true, collection: 'vendor_quantity_event_logs' }
);

vendorQuantityEventLogSchema.index({ kind: 1, sourceFloor: 1, timestamp: -1 });

/**
 * Inserts one quantity event.
 * @param {Object} logData
 * @returns {Promise<import('mongoose').Document>}
 */
vendorQuantityEventLogSchema.statics.createLogEntry = function createLogEntry(logData) {
  const log = new this({
    id: `VQEV-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
    ...logData,
    timestamp: logData.timestamp || new Date(),
  });
  return log.save();
};

const VendorQuantityEventLog = mongoose.model(
  'VendorQuantityEventLog',
  vendorQuantityEventLogSchema
);

export default VendorQuantityEventLog;
