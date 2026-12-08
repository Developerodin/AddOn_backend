import httpStatus from 'http-status';
import catchAsync from '../../utils/catchAsync.js';
import pick from '../../utils/pick.js';
import ApiError from '../../utils/ApiError.js';
import * as warehouseInventoryService from '../../services/whms/warehouseInventory.service.js';
import { listWarehouseStockReport } from '../../services/whms/warehouseStockReport.service.js';
import {
  serializeWarehouseInventory,
  serializeWarehouseInventoryPage,
  serializeWarehouseInventoryLogPage,
} from '../../utils/warehouseInventorySerializer.js';

const withLogSummary = async (record) => {
  if (!record) return null;
  const logCount = await warehouseInventoryService.countWarehouseInventoryLogsByInventoryId(record._id);
  return serializeWarehouseInventory(record, { logCount });
};

/** Explicit JSON so clients always get a visible body (success flag + summary fields). */
const bulkImportJson = (result) => ({
  success: true,
  message: 'Bulk import completed',
  ...result,
});

/** Single row create OR `{ items: [...] }` bulk — same URL as many clients expect for “bulk-import”. */
const createOrBulkWarehouseInventory = catchAsync(async (req, res) => {
  if (Array.isArray(req.body?.items)) {
    const result = await warehouseInventoryService.bulkImportWarehouseInventory(req.body.items);
    return res.status(httpStatus.CREATED).json(bulkImportJson(result));
  }
  const record = await warehouseInventoryService.createWarehouseInventory(req.body);
  res.status(httpStatus.CREATED).send(await withLogSummary(record));
});

/** Full stock snapshot used by the warehouse stock report. */
const getWarehouseStockReport = catchAsync(async (req, res) => {
  const result = await listWarehouseStockReport();
  res.send(result);
});

const getWarehouseInventories = catchAsync(async (req, res) => {
  const filter = warehouseInventoryService.buildWarehouseInventoryFilter(req.query);
  const options = pick(req.query, ['sortBy', 'limit', 'page']);
  const result = await warehouseInventoryService.queryWarehouseInventories(filter, options);
  res.send(serializeWarehouseInventoryPage(result));
});

/** Single row by exact styleCode (case-insensitive): GET .../by-style-code?styleCode=ABC */
const getWarehouseInventoryByStyleCode = catchAsync(async (req, res) => {
  const record = await warehouseInventoryService.getWarehouseInventoryByStyleCode(req.query.styleCode);
  if (!record) throw new ApiError(httpStatus.NOT_FOUND, 'No warehouse inventory for this style code');
  res.send(await withLogSummary(record));
});

const getWarehouseInventory = catchAsync(async (req, res) => {
  const record = await warehouseInventoryService.getWarehouseInventoryById(req.params.inventoryId);
  if (!record) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse inventory not found');
  res.send(await withLogSummary(record));
});

const getWarehouseInventoryLogs = catchAsync(async (req, res) => {
  const record = await warehouseInventoryService.getWarehouseInventoryById(req.params.inventoryId);
  if (!record) throw new ApiError(httpStatus.NOT_FOUND, 'Warehouse inventory not found');
  const options = pick(req.query, ['sortBy', 'limit', 'page']);
  const page = await warehouseInventoryService.queryWarehouseInventoryLogsByInventoryId(
    req.params.inventoryId,
    options
  );
  res.send(serializeWarehouseInventoryLogPage(page));
});

const updateWarehouseInventory = catchAsync(async (req, res) => {
  const record = await warehouseInventoryService.updateWarehouseInventoryById(
    req.params.inventoryId,
    req.body,
    req.user?._id
  );
  res.send(await withLogSummary(record));
});

const deleteWarehouseInventory = catchAsync(async (req, res) => {
  await warehouseInventoryService.deleteWarehouseInventoryById(req.params.inventoryId);
  res.status(httpStatus.NO_CONTENT).send();
});

const bulkImportWarehouseInventory = catchAsync(async (req, res) => {
  const result = await warehouseInventoryService.bulkImportWarehouseInventory(req.body.items);
  res.status(httpStatus.CREATED).json(bulkImportJson(result));
});

export {
  createOrBulkWarehouseInventory,
  bulkImportWarehouseInventory,
  getWarehouseInventories,
  getWarehouseStockReport,
  getWarehouseInventoryByStyleCode,
  getWarehouseInventory,
  getWarehouseInventoryLogs,
  updateWarehouseInventory,
  deleteWarehouseInventory,
};
