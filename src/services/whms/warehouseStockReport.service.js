import mongoose from 'mongoose';
import Category from '../../models/category.model.js';
import Product from '../../models/product.model.js';
import StyleCode from '../../models/styleCode.model.js';
import WarehouseInventory from '../../models/whms/warehouseInventory.model.js';

/**
 * Distinct ObjectIds on a lean inventory field. Skips null refs.
 * @param {Array<Record<string, unknown>>} docs
 * @param {string} field
 * @returns {import('mongoose').Types.ObjectId[]}
 */
const uniqueObjectIds = (docs, field) => {
  const ids = new Set();
  for (const doc of docs) {
    const value = doc[field];
    if (value) ids.add(String(value));
  }
  return [...ids].map((id) => new mongoose.Types.ObjectId(id));
};

/**
 * Available qty, matching the inventory list serializer when the stored value is missing.
 * @param {Record<string, unknown>} doc
 * @returns {{ total: number, blocked: number, available: number }}
 */
const quantitiesOf = (doc) => {
  const total = Number(doc.totalQuantity) || 0;
  const blocked = Number(doc.blockedQuantity) || 0;
  const availNum = Number(doc.availableQuantity);
  const available = Number.isFinite(availNum) ? availNum : Math.max(0, total - blocked);
  return { total, blocked, available };
};

/**
 * One stock-report row. Fields match what the warehouse stock table and Excel export read.
 * @param {Record<string, unknown>} doc
 * @param {Map<string, Record<string, unknown>>} productById
 * @param {Map<string, string>} categoryNameById
 * @param {Map<string, Record<string, unknown>>} styleById
 * @returns {object}
 */
const toStockReportRow = (doc, productById, categoryNameById, styleById) => {
  const productDoc = doc.itemId ? productById.get(String(doc.itemId)) : undefined;
  const styleDoc = doc.styleCodeId ? styleById.get(String(doc.styleCodeId)) : undefined;
  const categoryName = productDoc?.category ? categoryNameById.get(String(productDoc.category)) : '';
  const product = productDoc
    ? {
        id: String(productDoc._id),
        ...(productDoc.name !== undefined ? { name: productDoc.name } : {}),
        ...(productDoc.factoryCode !== undefined ? { factoryCode: productDoc.factoryCode } : {}),
        ...(categoryName ? { category: categoryName } : {}),
      }
    : null;
  const styleCodeMaster = styleDoc
    ? {
        id: String(styleDoc._id),
        ...(styleDoc.styleCode !== undefined ? { styleCode: styleDoc.styleCode } : {}),
        ...(styleDoc.brand !== undefined ? { brand: styleDoc.brand } : {}),
      }
    : null;
  return {
    id: String(doc._id),
    product,
    styleCodeMaster,
    styleCode: doc.styleCode != null ? String(doc.styleCode) : '',
    quantities: quantitiesOf(doc),
  };
};

/**
 * Full warehouse stock snapshot for the stock report.
 * Same quantities and display fields as paging `GET /warehouse-inventory?sortBy=createdAt:desc`,
 * without product snapshots, images, or BOM graphs.
 * @returns {Promise<{ results: object[], totalResults: number }>}
 */
export const listWarehouseStockReport = async () => {
  const docs = await WarehouseInventory.find({})
    .select('styleCode totalQuantity blockedQuantity availableQuantity itemId styleCodeId createdAt')
    .sort({ createdAt: -1 })
    .lean();

  const [products, styles] = await Promise.all([
    Product.find({ _id: { $in: uniqueObjectIds(docs, 'itemId') } })
      .select('name factoryCode category')
      .lean(),
    StyleCode.find({ _id: { $in: uniqueObjectIds(docs, 'styleCodeId') } })
      .select('styleCode brand')
      .lean(),
  ]);

  const categoryIds = uniqueObjectIds(products, 'category');
  const categories = categoryIds.length
    ? await Category.find({ _id: { $in: categoryIds } }).select('name').lean()
    : [];

  const productById = new Map(products.map((product) => [String(product._id), product]));
  const styleById = new Map(styles.map((style) => [String(style._id), style]));
  const categoryNameById = new Map(
    categories
      .filter((category) => category.name != null && String(category.name).trim())
      .map((category) => [String(category._id), String(category.name).trim()]),
  );

  return {
    results: docs.map((doc) => toStockReportRow(doc, productById, categoryNameById, styleById)),
    totalResults: docs.length,
  };
};
