/**
 * Row definitions for the Vendor Daily Production Summary.
 *
 * Same three kinds as the factory report:
 * - `floor`  — quantity transferred OUT of that floor on the IST date
 * - `m1`     — good-quality quantity booked on a QC floor that day
 * - `defect` — M2/M3/M4 ledger entries, plus VM4 which is vendor-only
 *
 * Re-Boarding is `extra` and hidden unless the caller asks for it.
 */

export const VENDOR_ROW_KIND_FLOOR = 'floor';
export const VENDOR_ROW_KIND_M1 = 'm1';
export const VENDOR_ROW_KIND_DEFECT = 'defect';

export const VENDOR_DEFECT_CATEGORY = {
  M2: 'M2',
  M3: 'M3',
  M4: 'M4',
  VM4: 'VM4',
};

/** Display labels for camelCase vendor floor keys. Warehouse is not a row. */
export const VENDOR_FLOOR_LABELS = {
  secondaryChecking: 'Secondary Checking',
  branding: 'Branding',
  reBoarding: 'Re-Boarding',
  finalChecking: 'Final Checking',
  dispatch: 'Dispatch',
};

/**
 * Ordered rows, top to bottom.
 * `floor` / `sourceFloor` are camelCase keys used to read the series.
 * @type {Array<{ key: string, label: string, kind: string, floor?: string, category?: string, sourceFloor?: string, extra?: boolean }>}
 */
export const VENDOR_DAILY_PRODUCTION_SUMMARY_ROWS = [
  {
    key: 'secondaryChecking',
    label: 'Secondary Checking',
    kind: VENDOR_ROW_KIND_M1,
    sourceFloor: 'secondaryChecking',
  },
  {
    key: 'secondaryCheckingM2',
    label: 'M2',
    kind: VENDOR_ROW_KIND_DEFECT,
    category: VENDOR_DEFECT_CATEGORY.M2,
    sourceFloor: 'secondaryChecking',
  },
  {
    key: 'secondaryCheckingM3',
    label: 'M3',
    kind: VENDOR_ROW_KIND_DEFECT,
    category: VENDOR_DEFECT_CATEGORY.M3,
    sourceFloor: 'secondaryChecking',
  },
  {
    key: 'secondaryCheckingVm4',
    label: 'VM4',
    kind: VENDOR_ROW_KIND_DEFECT,
    category: VENDOR_DEFECT_CATEGORY.VM4,
    sourceFloor: 'secondaryChecking',
  },
  {
    key: 'branding',
    label: 'Branding',
    kind: VENDOR_ROW_KIND_FLOOR,
    floor: 'branding',
  },
  {
    key: 'reBoarding',
    label: 'Re-Boarding',
    kind: VENDOR_ROW_KIND_FLOOR,
    floor: 'reBoarding',
    extra: true,
  },
  {
    key: 'finalChecking',
    label: 'Final Checking',
    kind: VENDOR_ROW_KIND_M1,
    sourceFloor: 'finalChecking',
  },
  {
    key: 'finalCheckingM2',
    label: 'M2',
    kind: VENDOR_ROW_KIND_DEFECT,
    category: VENDOR_DEFECT_CATEGORY.M2,
    sourceFloor: 'finalChecking',
  },
  {
    key: 'finalCheckingM3',
    label: 'M3',
    kind: VENDOR_ROW_KIND_DEFECT,
    category: VENDOR_DEFECT_CATEGORY.M3,
    sourceFloor: 'finalChecking',
  },
  {
    key: 'finalCheckingM4',
    label: 'M4',
    kind: VENDOR_ROW_KIND_DEFECT,
    category: VENDOR_DEFECT_CATEGORY.M4,
    sourceFloor: 'finalChecking',
  },
  {
    key: 'dispatch',
    label: 'Ready For Dispatch',
    kind: VENDOR_ROW_KIND_FLOOR,
    floor: 'dispatch',
  },
];

/**
 * Visible rows for a request. Re-Boarding is omitted unless `includeExtraRows`.
 * @param {boolean} [includeExtraRows=false]
 * @returns {Array<object>}
 */
export const getVisibleVendorRows = (includeExtraRows = false) =>
  includeExtraRows
    ? VENDOR_DAILY_PRODUCTION_SUMMARY_ROWS
    : VENDOR_DAILY_PRODUCTION_SUMMARY_ROWS.filter((row) => !row.extra);
