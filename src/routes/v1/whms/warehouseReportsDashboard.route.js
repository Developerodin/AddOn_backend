import express from 'express';
import auth from '../../../middlewares/auth.js';
import validate from '../../../middlewares/validate.js';
import * as warehouseReportsDashboardValidation from '../../../validations/whms/warehouseReportsDashboard.validation.js';
import * as warehouseReportsDashboardController from '../../../controllers/whms/warehouseReportsDashboard.controller.js';

const router = express.Router();

router.get(
  '/dashboard-summary',
  auth('getOrders'),
  validate(warehouseReportsDashboardValidation.getWarehouseReportsDashboard),
  warehouseReportsDashboardController.getWarehouseReportsDashboard
);

router.get(
  '/sales-dashboard-summary',
  auth('getOrders'),
  validate(warehouseReportsDashboardValidation.getSalesReportsDashboard),
  warehouseReportsDashboardController.getSalesReportsDashboard
);

export default router;
