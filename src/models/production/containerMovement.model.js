import mongoose from 'mongoose';
import paginate from '../plugins/paginate.plugin.js';

export const CONTAINER_MOVEMENT_EVENTS = [
  'staged',
  'unstaged',
  'accept_snapshot',
  'accepted',
  'accept_skipped',
  'cleared',
  'reset',
];

/**
 * Append-only container qty ledger.
 * Survives bag clear/reuse so article + order + container + qty can be recovered later.
 */
const containerMovementSchema = new mongoose.Schema(
  {
    event: {
      type: String,
      required: true,
      enum: CONTAINER_MOVEMENT_EVENTS,
      index: true,
    },
    batchId: {
      type: String,
      required: true,
      index: true,
    },
    containerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ContainersMaster',
      required: true,
      index: true,
    },
    containerName: { type: String, default: '', index: true },
    barcode: { type: String, default: '', index: true },
    floor: { type: String, default: '' },
    articleId: { type: String, default: null, index: true },
    articleNumber: { type: String, default: '', index: true },
    orderId: { type: String, default: null, index: true },
    orderNumber: { type: String, default: '', index: true },
    vendorProductionFlowId: { type: String, default: null, index: true },
    qtyOnBag: { type: Number, required: true, default: 0 },
    qtyCredited: { type: Number, default: 0 },
    qtyDelta: { type: Number, default: 0 },
    userId: { type: String, default: 'system', index: true },
    remarks: { type: String, default: '' },
    timestamp: { type: Date, required: true, default: Date.now, index: true },
  },
  {
    timestamps: true,
    collection: 'container_movements',
  }
);

containerMovementSchema.index({ containerId: 1, timestamp: -1 });
containerMovementSchema.index({ barcode: 1, timestamp: -1 });
containerMovementSchema.index({ articleId: 1, timestamp: -1 });
containerMovementSchema.index({ orderNumber: 1, articleNumber: 1, timestamp: -1 });
containerMovementSchema.index({ event: 1, timestamp: -1 });
containerMovementSchema.plugin(paginate);

export default mongoose.model('ContainerMovement', containerMovementSchema);
