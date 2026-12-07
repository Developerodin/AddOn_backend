import Joi from 'joi';

const isoDate = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/);

export const getWarehouseReportsDashboard = {
  query: Joi.object().keys({
    from: isoDate,
    to: isoDate,
  }),
};

export const getSalesReportsDashboard = getWarehouseReportsDashboard;
