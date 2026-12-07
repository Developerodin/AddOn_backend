import catchAsync from '../../utils/catchAsync.js';
import { getVendorReportsDashboard as loadVendorReportsDashboard } from '../../services/vendorManagement/vendorReportsDashboard.service.js';

/**
 * GET /vendor-management/reports/dashboard-summary
 * Slim totals for Vendor daily production summary and Vendor Report.
 */
export const getVendorReportsDashboard = catchAsync(async (req, res) => {
  const result = await loadVendorReportsDashboard({
    from: req.query.from,
    to: req.query.to,
  });
  res.send(result);
});
