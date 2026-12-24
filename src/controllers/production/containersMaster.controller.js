import httpStatus from 'http-status';
import pick from '../../utils/pick.js';
import ApiError from '../../utils/ApiError.js';
import catchAsync from '../../utils/catchAsync.js';
import * as containersMasterService from '../../services/production/containersMaster.service.js';
import * as containerMovementService from '../../services/production/containerMovement.service.js';
import { summarizeUpcomingByFloor } from '../../services/production/containerFloorSummary.helper.js';

/**
 * Resolve the authenticated user id for ledger writes.
 * @param {import('express').Request} req
 * @returns {string|null}
 */
const requestUserId = (req) => req.user?.id || req.user?._id?.toString() || null;

const createContainersMaster = catchAsync(async (req, res) => {
  const doc = await containersMasterService.createContainersMaster(req.body);
  res.status(httpStatus.CREATED).send(doc);
});

const getContainerNamingPatterns = catchAsync(async (req, res) => {
  const result = await containersMasterService.getContainerNamingPatterns();
  res.send(result);
});

const bulkCreateContainersMaster = catchAsync(async (req, res) => {
  const result = await containersMasterService.bulkCreateContainersMaster(req.body);
  res.status(httpStatus.CREATED).send(result);
});

const getContainersMasters = catchAsync(async (req, res) => {
  const filter = pick(req.query, ['containerName', 'status', 'type', 'activeArticle', 'activeFloor', 'search']);
  const options = pick(req.query, ['sortBy', 'limit', 'page']);
  const result = await containersMasterService.queryContainersMasters(filter, options);
  res.send(result);
});

const getContainersMaster = catchAsync(async (req, res) => {
  const doc = await containersMasterService.getContainersMasterById(req.params.containerId);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found');
  res.send(doc);
});

const getContainerByBarcode = catchAsync(async (req, res) => {
  const doc = await containersMasterService.getContainerByBarcode(req.params.barcode);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  res.send(doc);
});

const getContainerWithArticlesByBarcode = catchAsync(async (req, res) => {
  const doc = await containersMasterService.getContainerWithArticlesByBarcode(req.params.barcode);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found for this barcode');
  res.send(doc);
});

const getContainerWithArticles = catchAsync(async (req, res) => {
  const doc = await containersMasterService.getContainerWithArticlesById(req.params.containerId);
  if (!doc) throw new ApiError(httpStatus.NOT_FOUND, 'Container not found');
  res.send(doc);
});

/** Containers on this floor (activeFloor) with article + qty per container */
const getContainersByFloorWithArticles = catchAsync(async (req, res) => {
  const { activeFloor } = req.params;
  const options = pick(req.query, ['status', 'contentDomain']);
  const list = await containersMasterService.getContainersWithArticlesByFloor(activeFloor, options);
  res.send({ floor: String(activeFloor || '').trim(), count: list.length, containers: list });
});

/**
 * Upcoming totals for every floor in one query. Does not hydrate articles.
 */
const getUpcomingFloorSummary = catchAsync(async (req, res) => {
  const floors = String(req.query.floors || '')
    .split(',')
    .map((floor) => floor.trim())
    .filter(Boolean);
  const results = await summarizeUpcomingByFloor({
    status: req.query.status,
    contentDomain: req.query.contentDomain,
    floors,
  });
  res.send({ results });
});

const updateContainersMaster = catchAsync(async (req, res) => {
  const doc = await containersMasterService.updateContainersMasterById(
    req.params.containerId,
    req.body,
    requestUserId(req)
  );
  res.send(doc);
});

const updateContainerByBarcode = catchAsync(async (req, res) => {
  const doc = await containersMasterService.updateContainersMasterByBarcode(
    req.params.barcode,
    req.body,
    requestUserId(req)
  );
  res.send(doc);
});

const acceptContainerByBarcode = catchAsync(async (req, res) => {
  const result = await containersMasterService.acceptContainerByBarcode(
    req.params.barcode,
    req.body || {},
    requestUserId(req)
  );
  res.send(result);
});

const clearActiveByBarcode = catchAsync(async (req, res) => {
  const doc = await containersMasterService.clearActiveByBarcode(req.params.barcode, requestUserId(req));
  res.send(doc);
});

const resetAllActive = catchAsync(async (req, res) => {
  const result = await containersMasterService.resetAllActive(requestUserId(req));
  res.send(result);
});

/**
 * List append-only container movement rows.
 */
const getContainerMovements = catchAsync(async (req, res) => {
  const filter = pick(req.query, [
    'containerId',
    'barcode',
    'containerName',
    'articleId',
    'articleNumber',
    'orderNumber',
    'event',
    'from',
    'to',
  ]);
  const options = pick(req.query, ['sortBy', 'limit', 'page']);
  const result = await containerMovementService.queryContainerMovements(filter, options);
  res.send(result);
});

/**
 * Recover container history for one article on one order.
 */
const recoverArticleContainerHistory = catchAsync(async (req, res) => {
  const result = await containerMovementService.recoverArticleContainerHistory({
    articleNumber: req.query.articleNumber,
    orderNumber: req.query.orderNumber,
  });
  res.send(result);
});

const deleteContainersMaster = catchAsync(async (req, res) => {
  await containersMasterService.deleteContainersMasterById(req.params.containerId);
  res.status(httpStatus.NO_CONTENT).send();
});

export {
  createContainersMaster,
  getContainerNamingPatterns,
  bulkCreateContainersMaster,
  getContainersMasters,
  getContainersMaster,
  getContainerByBarcode,
  getContainerWithArticlesByBarcode,
  getContainerWithArticles,
  getContainersByFloorWithArticles,
  getUpcomingFloorSummary,
  updateContainersMaster,
  updateContainerByBarcode,
  acceptContainerByBarcode,
  clearActiveByBarcode,
  resetAllActive,
  getContainerMovements,
  recoverArticleContainerHistory,
  deleteContainersMaster,
};
