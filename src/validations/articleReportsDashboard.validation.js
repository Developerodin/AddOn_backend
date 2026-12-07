import Joi from 'joi';

/** Live snapshot. Optional factory code picks one article. There is no date range. */
export const getArticleReportsDashboard = {
  query: Joi.object().keys({
    factoryCode: Joi.string().trim().max(80).allow(''),
  }),
};
