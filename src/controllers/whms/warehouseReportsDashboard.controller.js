import catchAsync from '../../utils/catchAsync.js';
import { getWarehouseReportsDashboard as loadWarehouseReportsDashboard } from '../../services/whms/warehouseReportsDashboard.service.js';
import { getSalesReportsDashboard as loadSalesReportsDashboard } from '../../services/whms/salesReportsDashboard.service.js';

/**
 * GET /whms/reports/dashboard-summary
 * Slim totals for the four warehouse reports.
 */
export const getWarehouseReportsDashboard = catchAsync(async (req, res) => {
  const result = await loadWarehouseReportsDashboard(req.query);
  res.send(result);
});

/**
 * GET /whms/reports/sales-dashboard-summary
 * Slim totals for the Sales and order report.
 */
export const getSalesReportsDashboard = catchAsync(async (req, res) => {
  const result = await loadSalesReportsDashboard(req.query);
  res.send(result);
});
