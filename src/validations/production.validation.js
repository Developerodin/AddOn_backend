import Joi from 'joi';
import { objectId } from './custom.validation.js';

// ==================== ORDER VALIDATIONS ====================

const createProductionOrder = {
  body: Joi.object().keys({
    orderNumber: Joi.string().optional(),
    priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low').required(),
    articles: Joi.array().items(
      Joi.object().keys({
        articleNumber: Joi.string().min(4).max(5).required(),
        knittingCode: Joi.string().optional().allow(''),
        plannedQuantity: Joi.number().integer().min(1).max(100000).required(),
        linkingType: Joi.string().valid('Auto Linking', 'Rosso Linking', 'Hand Linking').required(),
        priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low').required(),
        remarks: Joi.string().optional(),
        machineId: Joi.string().custom(objectId).optional()
      })
    ).min(1).required(),
    orderNote: Joi.string().optional(),
    customerId: Joi.string().custom(objectId).optional(),
    customerName: Joi.string().optional(),
    customerOrderNumber: Joi.string().optional(),
    plannedStartDate: Joi.date().optional(),
    plannedEndDate: Joi.date().optional(),
    createdBy: Joi.string().custom(objectId).required()
  }),
};

const getProductionOrders = {
  query: Joi.object().keys({
    orderNumber: Joi.string(),
    priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low'),
    status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
    currentFloor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch'),
    customerId: Joi.string().custom(objectId),
    customerName: Joi.string(),
    customerOrderNumber: Joi.string(),
    createdBy: Joi.string().custom(objectId),
    lastModifiedBy: Joi.string().custom(objectId),
    search: Joi.string().allow('').max(80),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer(),
    populate: Joi.string(),
    /** `list` = lean supervisor table (projected articles, no machines/logs). */
    view: Joi.string().valid('list'),
  }),
};

const getProductionOrder = {
  params: Joi.object().keys({
    orderId: Joi.string().custom(objectId),
  }),
};

const updateProductionOrder = {
  params: Joi.object().keys({
    orderId: Joi.required().custom(objectId),
  }),
  body: Joi.object()
    .keys({
      orderNumber: Joi.string(),
      priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low'),
      status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
      orderNote: Joi.string(),
      customerId: Joi.string().custom(objectId),
      customerName: Joi.string(),
      customerOrderNumber: Joi.string(),
      plannedStartDate: Joi.date(),
      plannedEndDate: Joi.date(),
      lastModifiedBy: Joi.string().custom(objectId),
      articles: Joi.array().items(
        Joi.object().keys({
          _id: Joi.string().custom(objectId).optional(),
          id: Joi.string().optional(),
          articleNumber: Joi.string().min(4).max(5).optional(),
          knittingCode: Joi.string().optional().allow(''),
          plannedQuantity: Joi.number().integer().min(1).max(100000).optional(),
          linkingType: Joi.string().valid('Auto Linking', 'Rosso Linking', 'Hand Linking').optional(),
          priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low').optional(),
          remarks: Joi.string().optional(),
          machineId: Joi.string().custom(objectId).optional()
        })
      ).optional()
    })
    .min(1),
};

const deleteProductionOrder = {
  params: Joi.object().keys({
    orderId: Joi.string().custom(objectId),
  }),
};

// ==================== FLOOR OPERATIONS VALIDATIONS ====================

const getFloorOrders = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch').required(),
  }),
  query: Joi.object().keys({
    status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
    priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low'),
    search: Joi.string(),
    machineId: Joi.string().custom(objectId),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer(),
    populate: Joi.string(),
    articleView: Joi.alternatives().try(Joi.boolean(), Joi.string().valid('true', 'false', '1', '0')),
  }),
};

/** Dispatch-only: same query as floor orders, but dispatch `transferredData` is pending warehouse inward only. */
const getDispatchPendingWarehousePrintOrders = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Dispatch').required(),
  }),
  query: Joi.object().keys({
    status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
    priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low'),
    search: Joi.string(),
    machineId: Joi.string().custom(objectId),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer(),
    populate: Joi.string()
  }),
};

const createDispatchTransferNote = {
  body: Joi.object().keys({
    categoryLabel: Joi.string().trim().allow('').optional(),
  }),
  query: Joi.object().keys({
    status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
    priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low'),
    search: Joi.string(),
    machineId: Joi.string().custom(objectId),
  }),
};

const previewDispatchTransferNote = {
  query: Joi.object().keys({
    status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
    priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low'),
    search: Joi.string(),
    machineId: Joi.string().custom(objectId),
  }),
};

const getAlreadyPrintedTransferNotes = {
  query: Joi.object().keys({
    startDate: Joi.date().optional(),
    endDate: Joi.date().optional(),
    search: Joi.string().allow('').optional(),
    limit: Joi.number().integer().min(1).max(20).optional(),
    page: Joi.number().integer().min(1).optional(),
  }),
};

const getDispatchTransferNotes = {
  query: Joi.object().keys({
    startDate: Joi.date().optional(),
    endDate: Joi.date().optional(),
    search: Joi.string().optional(),
    sortBy: Joi.string().optional(),
    limit: Joi.number().integer().optional(),
    page: Joi.number().integer().optional(),
  }),
};

const getDispatchTransferNoteReport = {
  query: Joi.object().keys({
    startDate: Joi.date().optional(),
    endDate: Joi.date().optional(),
    search: Joi.string().optional(),
  }),
};

const getDispatchTransferNote = {
  params: Joi.object().keys({
    transferNoteId: Joi.string().custom(objectId).required(),
  }),
};

const updateArticleProgress = {
  params: Joi.object().keys({
    floor: Joi.string()
      .valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'FinalChecking', 'Warehouse', 'Dispatch')
      .required(),
    orderId: Joi.string().custom(objectId).required(),
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    completedQuantity: Joi.number().integer().min(0).optional(),
    remarks: Joi.string().optional(),
    // Final Checking specific fields
    m1Quantity: Joi.number().integer().min(0).optional(),
    m2Quantity: Joi.number().integer().min(0).optional(),
    m3Quantity: Joi.number().integer().min(0).optional(),
    m4Quantity: Joi.number().integer().min(0).optional(),
    // Knitting floor: weight of article (e.g. kg)
    weight: Joi.number().min(0).optional(),
    repairStatus: Joi.string().valid('Not Required', 'In Review', 'Repaired', 'Rejected').optional(),
    repairRemarks: Joi.string().optional(),
    brandingType: Joi.string().valid('Heat Transfer', 'Embroidery').optional(),
    userId: Joi.string().custom(objectId).required(),
    floorSupervisorId: Joi.string().custom(objectId).required(),
    machineId: Joi.string().custom(objectId).optional(),
    shiftId: Joi.string().optional(),
    // Branding / Final Checking / Dispatch: breakdown by styleCode/brand when PATCH triggers transfer
    // transferItems = canonical; transferredData = alias (frontend may send either)
    transferItems: Joi.array().items(
      Joi.object().keys({
        transferred: Joi.number().integer().min(1).required(),
        styleCode: Joi.string().trim().allow('').optional(),
        brand: Joi.string().trim().allow('').optional()
      })
    ).optional(),
    transferredData: Joi.array().items(
      Joi.object().keys({
        transferred: Joi.number().integer().min(1).required(),
        styleCode: Joi.string().trim().allow('').optional(),
        brand: Joi.string().trim().allow('').optional()
      })
    ).optional()
  }),
};

const transferAndStage = {
  params: Joi.object().keys({
    floor: Joi.string()
      .valid(
        'Knitting',
        'Linking',
        'Checking',
        'Washing',
        'Boarding',
        'Silicon',
        'Secondary Checking',
        'SecondaryChecking',
        'Branding',
        'Re-Boarding',
        'Final Checking',
        'FinalChecking',
        'Dispatch'
      )
      .required(),
    orderId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    restageOnly: Joi.boolean().optional(),
    articles: Joi.array()
      .items(
        Joi.object().keys({
          articleId: Joi.string().custom(objectId).required(),
          completedQuantity: Joi.number().min(0).optional(),
          remarks: Joi.string().optional().allow(''),
          m1Quantity: Joi.number().min(0).optional(),
          m2Quantity: Joi.number().min(0).optional(),
          m3Quantity: Joi.number().min(0).optional(),
          m4Quantity: Joi.number().min(0).optional(),
          inspectedQuantity: Joi.number().min(0).optional(),
          qualityInspection: Joi.boolean().optional(),
          weight: Joi.number().min(0).optional(),
          repairStatus: Joi.string().valid('Not Required', 'In Review', 'Repaired', 'Rejected').optional(),
          repairRemarks: Joi.string().optional().allow(''),
          brandingType: Joi.string().valid('Heat Transfer', 'Embroidery').optional(),
          userId: Joi.string().custom(objectId).optional(),
          floorSupervisorId: Joi.string().custom(objectId).optional(),
          machineId: Joi.string().custom(objectId).optional(),
          shiftId: Joi.string().optional(),
          transferItems: Joi.array()
            .items(
              Joi.object().keys({
                transferred: Joi.number().min(0.5).required(),
                styleCode: Joi.string().trim().allow('').optional(),
                brand: Joi.string().trim().allow('').optional(),
              })
            )
            .optional(),
          transferredData: Joi.array()
            .items(
              Joi.object().keys({
                transferred: Joi.number().min(0.5).required(),
                styleCode: Joi.string().trim().allow('').optional(),
                brand: Joi.string().trim().allow('').optional(),
              })
            )
            .optional(),
        })
      )
      .optional(),
    container: Joi.object()
      .keys({
        barcode: Joi.string().trim().required(),
        activeFloor: Joi.string().trim().required(),
        skipPatch: Joi.boolean().optional(),
        addItem: Joi.object()
          .keys({
            article: Joi.string().custom(objectId).required(),
            quantity: Joi.number().min(0.0001).required(),
          })
          .optional(),
        activeItems: Joi.array()
          .items(
            Joi.object().keys({
              article: Joi.string().custom(objectId).required(),
              quantity: Joi.number().min(0.0001).required(),
              transferItems: Joi.array()
                .items(
                  Joi.object().keys({
                    transferred: Joi.number().min(0).required(),
                    styleCode: Joi.string().trim().allow('').optional(),
                    brand: Joi.string().trim().allow('').optional(),
                  })
                )
                .optional(),
            })
          )
          .optional(),
      })
      .required(),
  }),
};

const revertFloorTransfer = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    floor: Joi.string()
      .valid('Final Checking', 'FinalChecking', 'Branding', 'Dispatch', 'Re-Boarding')
      .required(),
    transferItems: Joi.array()
      .items(
        Joi.object().keys({
          transferred: Joi.number().integer().min(1).required(),
          styleCode: Joi.string().trim().allow('').optional(),
          brand: Joi.string().trim().allow('').optional(),
        })
      )
      .min(1)
      .required(),
    m1Quantity: Joi.number().integer().min(0).optional(),
    m2Quantity: Joi.number().integer().min(0).optional(),
    m3Quantity: Joi.number().integer().min(0).optional(),
    m4Quantity: Joi.number().integer().min(0).optional(),
  }),
};

const transferArticle = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch').required(),
    orderId: Joi.string().custom(objectId).required(),
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    remarks: Joi.string().optional(),
    userId: Joi.string().custom(objectId).required(),
    floorSupervisorId: Joi.string().custom(objectId).required(),
    batchNumber: Joi.string().optional(),
    machineId: Joi.string().custom(objectId).optional(),
    quantity: Joi.number().integer().min(0).optional(),
    // Branding / Final Checking / Dispatch: breakdown; sum of transferred must equal transfer quantity.
    transferItems: Joi.array().items(
      Joi.object().keys({
        transferred: Joi.number().integer().min(1).required(),
        styleCode: Joi.string().trim().allow('').optional(),
        brand: Joi.string().trim().allow('').optional()
      })
    ).optional(),
    transferredData: Joi.array().items(
      Joi.object().keys({
        transferred: Joi.number().integer().min(1).required(),
        styleCode: Joi.string().trim().allow('').optional(),
        brand: Joi.string().trim().allow('').optional()
      })
    ).optional()
  }),
};

const getFloorStatistics = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch').required(),
  }),
  query: Joi.object().keys({
    dateFrom: Joi.date(),
    dateTo: Joi.date()
  }),
};

// ==================== QUALITY CONTROL VALIDATIONS ====================

const updateQualityCategories = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Checking', 'Secondary Checking', 'Final Checking').required(),
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    m1Quantity: Joi.number().integer().min(0).required(),
    m2Quantity: Joi.number().integer().min(0).required(),
    m3Quantity: Joi.number().integer().min(0).required(),
    m4Quantity: Joi.number().integer().min(0).required(),
    repairStatus: Joi.string().valid('Not Required', 'In Review', 'Repaired', 'Rejected').optional(),
    repairRemarks: Joi.string().optional(),
    userId: Joi.string().custom(objectId).required(),
    floorSupervisorId: Joi.string().custom(objectId).required()
  }),
};

const transferM2ForRepair = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Checking', 'Secondary Checking', 'Final Checking').required(),
    orderId: Joi.string().custom(objectId).required(),
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    quantity: Joi.number().integer().min(1).optional(),
    targetFloor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking').optional(),
    remarks: Joi.string().optional(),
    userId: Joi.string().custom(objectId).optional(),
    floorSupervisorId: Joi.string().custom(objectId).optional()
  }),
};

const shiftM2Items = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Checking', 'Secondary Checking', 'Final Checking').required(),
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    fromM2: Joi.number().integer().min(1).required(),
    toM1: Joi.number().integer().min(0).optional(),
    toM3: Joi.number().integer().min(0).optional(),
    toM4: Joi.number().integer().min(0).optional(),
    remarks: Joi.string().optional(),
    userId: Joi.string().custom(objectId).required(),
    floorSupervisorId: Joi.string().custom(objectId).required()
  }).custom((value, helpers) => {
    const { fromM2, toM1 = 0, toM3 = 0, toM4 = 0 } = value;
    if (toM1 + toM3 + toM4 !== fromM2) {
      return helpers.error('any.invalid', { message: 'Total shifted quantities must equal M2 quantity to shift' });
    }
    return value;
  }),
};

const confirmFinalQuality = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    confirmed: Joi.boolean().required(),
    remarks: Joi.string().optional(),
    userId: Joi.string().custom(objectId).required(),
    floorSupervisorId: Joi.string().custom(objectId).required()
  }),
};

const forwardToWarehouse = {
  params: Joi.object().keys({
    orderId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    remarks: Joi.string().optional(),
    userId: Joi.string().custom(objectId).required(),
    floorSupervisorId: Joi.string().custom(objectId).required()
  }),
};

/** Get single article by id */
const getArticle = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
};

const qualityInspection = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    inspectedQuantity: Joi.number().integer().min(0).allow(null).optional(),
    m1Quantity: Joi.number().integer().min(0).required(),
    m2Quantity: Joi.number().integer().min(0).required(),
    m3Quantity: Joi.number().integer().min(0).required(),
    m4Quantity: Joi.number().integer().min(0).required(),
    repairStatus: Joi.string().valid('Not Required', 'In Review', 'Repaired', 'Rejected').optional(),
    repairRemarks: Joi.string().allow('').optional(),
    remarks: Joi.string().allow('').optional(),
    floor: Joi.string().valid('Checking', 'Secondary Checking', 'Final Checking').optional(),
    userId: Joi.string().custom(objectId).optional(),
    floorSupervisorId: Joi.string().custom(objectId).optional(),
    machineId: Joi.string().optional(),
    shiftId: Joi.string().optional(),
    // For Final Checking: brand-wise transfer breakdown when M1 transfers to Warehouse
    transferItems: Joi.array().items(
      Joi.object().keys({
        transferred: Joi.number().integer().min(1).required(),
        styleCode: Joi.string().trim().allow('').optional(),
        brand: Joi.string().trim().allow('').optional()
      })
    ).optional()
  }).custom((value, helpers) => {
    const { inspectedQuantity, m1Quantity, m2Quantity, m3Quantity, m4Quantity } = value;
    const totalQualityQuantities = m1Quantity + m2Quantity + m3Quantity + m4Quantity;
    
    // Skip validation if inspectedQuantity is null
    if (inspectedQuantity !== null && totalQualityQuantities !== inspectedQuantity) {
      return helpers.error('any.invalid', { 
        message: `Total quality quantities (${totalQualityQuantities}) must equal inspected quantity (${inspectedQuantity})` 
      });
    }
    return value;
  }),
};

// ==================== REPORTS VALIDATIONS ====================

const getProductionDashboard = {
  query: Joi.object().keys({
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch')
  }),
};

const getEfficiencyReport = {
  query: Joi.object().keys({
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch'),
    dateFrom: Joi.date(),
    dateTo: Joi.date()
  }),
};

const getQualityReport = {
  query: Joi.object().keys({
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch'),
    dateFrom: Joi.date(),
    dateTo: Joi.date()
  }),
};

const getOrderTrackingReport = {
  params: Joi.object().keys({
    orderId: Joi.string().custom(objectId).required(),
  }),
};

const getArticleWiseData = {
  query: Joi.object().keys({
    articleNumber: Joi.string().min(1).max(20),
    knittingCode: Joi.string().min(1).max(50).optional(),
    search: Joi.string().min(1).max(50),
    status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
    orderNumber: Joi.string().min(1).max(50),
    limit: Joi.number().integer().min(1).max(100),
    page: Joi.number().integer().min(1),
    logsPerArticle: Joi.number().integer().min(0).max(100),
  }),
};

const getOrderSummaryReport = {
  query: Joi.object().keys({
    search: Joi.string().min(1).max(50),
    status: Joi.string().valid('Pending', 'In Progress', 'Completed', 'On Hold', 'Short Close', 'Cancelled'),
    priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low'),
    includeZeroPending: Joi.boolean().truthy('true', '1').falsy('false', '0'),
    limit: Joi.number().integer().min(1).max(10000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

/** Core Report: one row per factory code across warehouse, vendor PO, and production. */
const getCoreReport = {
  query: Joi.object().keys({
    search: Joi.string().min(1).max(80),
    limit: Joi.number().integer().min(1).max(10000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

export { getCoreReport };

/** Article position: warehouse, floors, vendor pending, sales, and stock projection per factory code. */
const getArticlePositionReport = {
  query: Joi.object().keys({
    search: Joi.string().min(1).max(80),
    limit: Joi.number().integer().min(1).max(10000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

export { getArticlePositionReport };

const getBacklogReport = {
  query: Joi.object().keys({
    year: Joi.number().integer().min(2020).max(2100),
    month: Joi.number().integer().min(1).max(12),
  }),
};

/** Production reports dashboard: from/to are inclusive IST dates, max 62 days. */
const getProductionReportsDashboard = {
  query: Joi.object().keys({
    from: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
    to: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
  }),
};

/** Daily production summary: per-floor qty transferred out, by IST calendar date. */
const getDailyProductionSummary = {
  query: Joi.object().keys({
    year: Joi.number().integer().min(2020).max(2100),
    month: Joi.number().integer().min(1).max(12),
    includeExtraRows: Joi.boolean(),
  }),
};

/** Vendor daily production summary uses the same year / month / extra-rows query. */
const getVendorDailyProductionSummary = getDailyProductionSummary;

/** Knitting floor: order/article/machine activity in an IST date range. */
const getKnittingFloorReport = {
  query: Joi.object().keys({
    startDate: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required(),
    endDate: Joi.string()
      .pattern(/^\d{4}-\d{2}-\d{2}$/)
      .required(),
    limit: Joi.number().integer().min(1).max(2000),
    page: Joi.number().integer().min(1),
    search: Joi.string().trim().max(80).allow(''),
  }),
};

/** Instant branding type update on an article (Branding floor). */
const updateArticleBrandingType = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    brandingType: Joi.string().valid('Heat Transfer', 'Embroidery').required(),
  }),
};

/** Update receivedData for a floor on an article. quantity = container qty to add to received (container accept flow) */
const updateArticleFloorReceivedData = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    floor: Joi.string()
      .valid(
        'Knitting',
        'Linking',
        'Checking',
        'Washing',
        'Boarding',
        'Silicon',
        'Secondary Checking',
        'Branding',
        'Re-Boarding',
        'Final Checking',
        'Warehouse',
        'Dispatch'
      )
      .required(),
    receivedData: Joi.object()
      .keys({
        receivedStatusFromPreviousFloor: Joi.string().trim().allow('', null),
        receivedInContainerId: Joi.string().custom(objectId).allow(null),
        receivedTimestamp: Joi.date().allow(null),
        transferred: Joi.number().integer().min(0).optional(),
        styleCode: Joi.string().trim().allow('', null).optional(),
        brand: Joi.string().trim().allow('', null).optional(),
      })
      .optional(),
    quantity: Joi.number().integer().min(0).optional(),
    // For Branding/Final Checking: breakdown by styleCode/brand. Sum of transferred = total quantity.
    receivedTransferItems: Joi.array().items(
      Joi.object().keys({
        transferred: Joi.number().integer().min(1).required(),
        styleCode: Joi.string().trim().allow('').optional(),
        brand: Joi.string().trim().allow('').optional()
      })
    ).optional()
  }),
};

const getArticleLogs = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  query: Joi.object().keys({
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    action: Joi.string(),
    floor: Joi.string(),
    limit: Joi.number().integer().min(1).max(1000),
    offset: Joi.number().integer(),
    sortBy: Joi.string(),
    page: Joi.number().integer().min(1),
  }),
};

const getOrderLogs = {
  params: Joi.object().keys({
    orderId: Joi.string().custom(objectId).required(),
  }),
  query: Joi.object().keys({
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    action: Joi.string(),
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch'),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer()
  }),
};

const getFloorLogs = {
  params: Joi.object().keys({
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch').required(),
  }),
  query: Joi.object().keys({
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    action: Joi.string(),
    userId: Joi.string().custom(objectId),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer()
  }),
};

const getUserLogs = {
  params: Joi.object().keys({
    userId: Joi.string().custom(objectId).required(),
  }),
  query: Joi.object().keys({
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    action: Joi.string(),
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch'),
    sortBy: Joi.string(),
    limit: Joi.number().integer(),
    page: Joi.number().integer()
  }),
};

const getLogStatistics = {
  query: Joi.object().keys({
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    groupBy: Joi.string().valid('day', 'week', 'month'),
    floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch'),
    action: Joi.string()
  }),
};

const getAuditTrail = {
  params: Joi.object().keys({
    orderId: Joi.string().custom(objectId).required(),
  }),
  query: Joi.object().keys({
    includeSystemLogs: Joi.boolean(),
    includeUserActions: Joi.boolean()
  }),
};

const getM4Articles = {
  query: Joi.object().keys({
    orderId: Joi.string().custom(objectId),
    search: Joi.string(),
    limit: Joi.number().integer().min(1).max(1000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

const getM4Logs = {
  query: Joi.object().keys({
    articleId: Joi.string().custom(objectId),
    orderId: Joi.string().custom(objectId),
    type: Joi.string().valid('ENTRY', 'OUTWARD'),
    sourceFloor: Joi.string().valid('Knitting', 'Checking', 'Secondary Checking', 'Final Checking'),
    machineId: Joi.string().custom(objectId),
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    search: Joi.string(),
    limit: Joi.number().integer().min(1).max(1000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

const getM4ArticleSummary = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  query: Joi.object().keys({
    logLimit: Joi.number().integer().min(1).max(100),
  }),
};

const markM4Outward = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    quantity: Joi.number().min(0.01).required(),
    remarks: Joi.string().trim().min(1).required(),
  }),
};

const getM3Articles = {
  query: Joi.object().keys({
    orderId: Joi.string().custom(objectId),
    search: Joi.string(),
    limit: Joi.number().integer().min(1).max(1000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

const getM3Logs = {
  query: Joi.object().keys({
    articleId: Joi.string().custom(objectId),
    orderId: Joi.string().custom(objectId),
    type: Joi.string().valid('ENTRY', 'OUTWARD'),
    sourceFloor: Joi.string().valid('Checking', 'Secondary Checking', 'Final Checking'),
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    search: Joi.string(),
    limit: Joi.number().integer().min(1).max(1000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

const getM3ArticleSummary = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  query: Joi.object().keys({
    logLimit: Joi.number().integer().min(1).max(100),
  }),
};

const markM3Outward = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  body: Joi.object().keys({
    quantity: Joi.number().min(0.01).required(),
    remarks: Joi.string().trim().min(1).required(),
  }),
};

const getM2Entries = {
  query: Joi.object().keys({
    orderId: Joi.string().custom(objectId),
    articleId: Joi.string().custom(objectId),
    sourceFloor: Joi.string().valid('Checking', 'Secondary Checking', 'Final Checking'),
    status: Joi.string().valid('OPEN', 'PARTIAL', 'RESOLVED'),
    includeResolved: Joi.string().valid('true', 'false'),
    search: Joi.string(),
    limit: Joi.number().integer().min(1).max(1000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

const getM2Logs = {
  query: Joi.object().keys({
    articleId: Joi.string().custom(objectId),
    orderId: Joi.string().custom(objectId),
    entryId: Joi.string(),
    type: Joi.string().valid('ENTRY', 'MERGE_TO_M1', 'TRANSFER_TO_M3', 'TRANSFER_TO_M4'),
    sourceFloor: Joi.string().valid('Checking', 'Secondary Checking', 'Final Checking'),
    dateFrom: Joi.date(),
    dateTo: Joi.date(),
    search: Joi.string(),
    limit: Joi.number().integer().min(1).max(1000),
    page: Joi.number().integer().min(1),
    sortBy: Joi.string(),
  }),
};

const getM2ArticleSummary = {
  params: Joi.object().keys({
    articleId: Joi.string().custom(objectId).required(),
  }),
  query: Joi.object().keys({
    logLimit: Joi.number().integer().min(1).max(100),
  }),
};

const m2TransferItemRowSchema = Joi.object().keys({
  transferred: Joi.number().min(0.01).required(),
  styleCode: Joi.string().trim().allow('').optional(),
  brand: Joi.string().trim().allow('').optional(),
});

const m2EntryActionBody = {
  params: Joi.object().keys({
    entryId: Joi.string().required(),
  }),
  body: Joi.object().keys({
    quantity: Joi.number().min(0.01).required(),
    remarks: Joi.string().trim().min(1).required(),
  }),
};

const markM2MergeToM1 = {
  params: Joi.object().keys({
    entryId: Joi.string().required(),
  }),
  body: Joi.object().keys({
    quantity: Joi.number().min(0.01).required(),
    remarks: Joi.string().trim().min(1).required(),
    transferItems: Joi.array().items(m2TransferItemRowSchema).optional(),
  }),
};

const markM2TransferToM3 = m2EntryActionBody;
const markM2TransferToM4 = m2EntryActionBody;


// ==================== BULK OPERATIONS VALIDATIONS ====================

const bulkCreateOrders = {
  body: Joi.object().keys({
    orders: Joi.array().items(
      Joi.object().keys({
        orderNumber: Joi.string().optional(),
        priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low').required(),
        articles: Joi.array().items(
          Joi.object().keys({
            articleNumber: Joi.string().min(4).max(5).required(),
            knittingCode: Joi.string().optional().allow(''),
            plannedQuantity: Joi.number().integer().min(1).max(100000).required(),
            linkingType: Joi.string().valid('Auto Linking', 'Rosso Linking', 'Hand Linking').required(),
            priority: Joi.string().valid('Urgent', 'High', 'Medium', 'Low').required(),
            remarks: Joi.string().optional()
          })
        ).min(1).required(),
        orderNote: Joi.string().optional(),
        customerId: Joi.string().custom(objectId).optional(),
        customerName: Joi.string().optional(),
        customerOrderNumber: Joi.string().optional(),
        plannedStartDate: Joi.date().optional(),
        plannedEndDate: Joi.date().optional(),
        createdBy: Joi.string().custom(objectId).required()
      })
    ).min(1).max(100),
    batchSize: Joi.number().integer().min(1).max(50).default(50)
  }),
};

const bulkUpdateArticles = {
  body: Joi.object().keys({
    updates: Joi.array().items(
      Joi.object().keys({
        floor: Joi.string().valid('Knitting', 'Linking', 'Checking', 'Washing', 'Boarding', 'Silicon', 'Secondary Checking', 'Branding', 'Re-Boarding', 'Final Checking', 'Warehouse', 'Dispatch').required(),
        orderId: Joi.string().custom(objectId).required(),
        articleId: Joi.string().custom(objectId).required(),
        completedQuantity: Joi.number().integer().min(0).optional(),
        remarks: Joi.string().optional(),
        m1Quantity: Joi.number().integer().min(0).optional(),
        m2Quantity: Joi.number().integer().min(0).optional(),
        m3Quantity: Joi.number().integer().min(0).optional(),
        m4Quantity: Joi.number().integer().min(0).optional(),
        weight: Joi.number().min(0).optional(),
        repairStatus: Joi.string().valid('Not Required', 'In Review', 'Repaired', 'Rejected').optional(),
        repairRemarks: Joi.string().optional(),
        userId: Joi.string().custom(objectId).required(),
        floorSupervisorId: Joi.string().custom(objectId).required(),
        machineId: Joi.string().custom(objectId).optional(),
        shiftId: Joi.string().optional()
      })
    ).min(1).max(100),
    batchSize: Joi.number().integer().min(1).max(50).default(50)
  }),
};

export default {
  // Order validations
  createProductionOrder,
  getProductionOrders,
  getProductionOrder,
  updateProductionOrder,
  deleteProductionOrder,
  
  // Floor operations validations
  getFloorOrders,
  getDispatchPendingWarehousePrintOrders,
  createDispatchTransferNote,
  previewDispatchTransferNote,
  getAlreadyPrintedTransferNotes,
  getDispatchTransferNotes,
  getDispatchTransferNoteReport,
  getDispatchTransferNote,
  updateArticleProgress,
  transferAndStage,
  revertFloorTransfer,
  transferArticle,
  getFloorStatistics,
  
  // Quality control validations
  updateQualityCategories,
  transferM2ForRepair,
  shiftM2Items,
  confirmFinalQuality,
  forwardToWarehouse,
  qualityInspection,
  getArticle,
  
  // Reports validations
  getProductionDashboard,
  getEfficiencyReport,
  getQualityReport,
  getOrderTrackingReport,
  getArticleWiseData,
  getOrderSummaryReport,
  getCoreReport,
  getArticlePositionReport,
  getBacklogReport,
  getDailyProductionSummary,
  getProductionReportsDashboard,
  getVendorDailyProductionSummary,
  getKnittingFloorReport,

  // Logging validations
  getArticleLogs,
  getOrderLogs,
  getFloorLogs,
  getUserLogs,
  getLogStatistics,
  getAuditTrail,

  // M4 Management validations
  getM4Articles,
  getM4Logs,
  getM4ArticleSummary,
  markM4Outward,

  // M3 Management validations
  getM3Articles,
  getM3Logs,
  getM3ArticleSummary,
  markM3Outward,

  // M2 Management validations
  getM2Entries,
  getM2Logs,
  getM2ArticleSummary,
  markM2MergeToM1,
  markM2TransferToM3,
  markM2TransferToM4,
  
  // Bulk operations validations
  bulkCreateOrders,
  bulkUpdateArticles,
  updateArticleBrandingType,
  updateArticleFloorReceivedData,
};
