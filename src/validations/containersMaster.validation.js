import Joi from 'joi';
import { objectId } from './custom.validation.js';
import { ContainerStatus, ContainerType } from '../models/production/enums.js';

const statusValues = Object.values(ContainerStatus);
const typeValues = Object.values(ContainerType);

/** Query: Active, ACTIVE, inactive, etc. → canonical Active | Inactive (Joi 17: no .transform after .valid) */
const containerStatusFlexible = Joi.string().trim().custom((value, helpers) => {
  const v = String(value).toLowerCase();
  if (v === 'active') return ContainerStatus.ACTIVE;
  if (v === 'inactive') return ContainerStatus.INACTIVE;
  return helpers.error('any.only', { valids: [...statusValues, 'ACTIVE', 'INACTIVE'] });
});

const transferItemRowSchema = Joi.object().keys({
  transferred: Joi.number().min(0).required(),
  styleCode: Joi.string().allow('', null),
  brand: Joi.string().allow('', null),
});

/** Factory article XOR vendor production flow per row */
const activeItemSchema = Joi.object()
  .keys({
    article: Joi.string().custom(objectId),
    vendorProductionFlow: Joi.string().custom(objectId),
    quantity: Joi.number().min(0.0001).required(),
    transferItems: Joi.array().items(transferItemRowSchema),
  })
  .xor('article', 'vendorProductionFlow');

/** Reject duplicate article or vendorProductionFlow ids within activeItems (backend also merges on save). */
const activeItemsUniqueSchema = Joi.array()
  .items(activeItemSchema)
  .custom((items, helpers) => {
    if (!Array.isArray(items)) return items;
    const seen = new Set();
    for (const row of items) {
      const key = row.article ? `a:${row.article}` : row.vendorProductionFlow ? `v:${row.vendorProductionFlow}` : null;
      if (!key) continue;
      if (seen.has(key)) {
        return helpers.error('any.custom', {
          message: 'activeItems must not contain duplicate article or vendorProductionFlow ids',
        });
      }
      seen.add(key);
    }
    return items;
  });

export const createContainersMaster = {
  body: Joi.object().keys({
    containerName: Joi.string().trim().allow('', null),
    status: Joi.string()
      .valid(...statusValues)
      .default(ContainerStatus.ACTIVE),
    activeFloor: Joi.string().trim().allow('', null),
    activeItems: activeItemsUniqueSchema,
    type: Joi.string().valid(...typeValues),
    tearWeight: Joi.number().min(0),
  }),
};

export const getContainerNamingPatterns = {};

export const bulkCreateContainersMaster = {
  body: Joi.object().keys({
    count: Joi.number().integer().min(1).max(500).required(),
    type: Joi.string().valid(...typeValues).required(),
    tearWeight: Joi.number().min(0).required(),
    status: Joi.string().valid(...statusValues).default(ContainerStatus.ACTIVE),
    namePatternId: Joi.string().trim().allow('', null),
  }),
};

export const getContainersMasters = {
  query: Joi.object().keys({
    containerName: Joi.string().trim(),
    status: containerStatusFlexible,
    type: Joi.string().valid(...typeValues),
    activeArticle: Joi.string().trim(),
    activeFloor: Joi.string().trim(),
    search: Joi.string().trim(),
    sortBy: Joi.string(),
    limit: Joi.number().integer().min(1),
    page: Joi.number().integer().min(1),
  }),
};

export const getContainersMaster = {
  params: Joi.object().keys({
    containerId: Joi.string().custom(objectId).required(),
  }),
};

export const getContainerByBarcode = {
  params: Joi.object().keys({
    barcode: Joi.string().trim().required(),
  }),
};

/** Upcoming tab: counts and qty per floor, no article hydration. */
export const getUpcomingFloorSummary = {
  query: Joi.object().keys({
    status: containerStatusFlexible,
    contentDomain: Joi.string().valid('vendor', 'production').optional(),
    floors: Joi.string().trim().max(500),
  }),
};

/** List containers on a floor (activeFloor) with populated articles */
export const getContainersByFloorWithArticles = {
  params: Joi.object().keys({
    activeFloor: Joi.string().trim().required().min(1),
  }),
  query: Joi.object().keys({
    status: containerStatusFlexible,
    contentDomain: Joi.string().valid('vendor', 'production').optional(),
  }),
};

/** Update container's activeFloor, activeItems, addItem, type, tearWeight by barcode */
export const updateContainerByBarcode = {
  params: Joi.object().keys({
    barcode: Joi.string().trim().required(),
  }),
  body: Joi.object()
    .keys({
      activeFloor: Joi.string().trim().allow('', null),
      activeItems: activeItemsUniqueSchema,
      addItem: Joi.object()
        .keys({
          article: Joi.string().custom(objectId),
          vendorProductionFlow: Joi.string().custom(objectId),
          quantity: Joi.number().min(0.0001).required(),
          transferItems: Joi.array().items(transferItemRowSchema),
        })
        .xor('article', 'vendorProductionFlow'),
      type: Joi.string().valid(...typeValues),
      tearWeight: Joi.number().min(0),
    })
    .min(1),
};

/** Accept container on receiving floor - updates article floor received from container data */
export const acceptContainerByBarcode = {
  params: Joi.object().keys({
    barcode: Joi.string().trim().required(),
  }),
  body: Joi.object()
    .keys({
      vendorReceive: Joi.object()
        .keys({
          vendorProductionFlow: Joi.string().custom(objectId).optional(),
          quantity: Joi.number().min(0.0001).optional(),
          transferItems: Joi.array().items(transferItemRowSchema).min(1).optional(),
        })
        .or('quantity', 'transferItems')
        .optional(),
    })
    .unknown(true)
    .default({}),
};

/** Clear activeArticle and activeFloor for container by barcode */
export const clearActiveByBarcode = {
  params: Joi.object().keys({
    barcode: Joi.string().trim().required(),
  }),
};

/** Reset activeArticle and activeFloor for all containers */
export const resetAllActive = {};

export const updateContainersMaster = {
  params: Joi.object().keys({
    containerId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object()
    .keys({
      containerName: Joi.string().trim().allow('', null),
      status: Joi.string().valid(...statusValues),
      type: Joi.string().valid(...typeValues),
      tearWeight: Joi.number().min(0),
      activeFloor: Joi.string().trim().allow('', null),
      activeItems: activeItemsUniqueSchema,
    })
    .min(1),
};

export const deleteContainersMaster = {
  params: Joi.object().keys({
    containerId: Joi.string().custom(objectId).required(),
  }),
};

const movementEventValues = [
  'staged',
  'unstaged',
  'accept_snapshot',
  'accepted',
  'accept_skipped',
  'cleared',
  'reset',
];

/** Query append-only container qty history */
export const getContainerMovements = {
  query: Joi.object().keys({
    containerId: Joi.string().custom(objectId),
    barcode: Joi.string().trim(),
    containerName: Joi.string().trim(),
    articleId: Joi.string().custom(objectId),
    articleNumber: Joi.string().trim(),
    orderNumber: Joi.string().trim(),
    event: Joi.string().valid(...movementEventValues),
    from: Joi.date().iso(),
    to: Joi.date().iso(),
    sortBy: Joi.string(),
    limit: Joi.number().integer().min(1).max(500),
    page: Joi.number().integer().min(1),
  }),
};

/** Recover one article on one order: ledger + live bags */
export const recoverArticleContainerHistory = {
  query: Joi.object().keys({
    articleNumber: Joi.string().trim().required(),
    orderNumber: Joi.string().trim().required(),
  }),
};
