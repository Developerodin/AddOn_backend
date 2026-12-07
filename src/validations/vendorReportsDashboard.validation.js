import Joi from 'joi';

/** Vendor reports dashboard: from/to are inclusive dates, max 62 days, checked in the service. */
export const getVendorReportsDashboard = {
  query: Joi.object().keys({
    from: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
    to: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/),
  }),
};
