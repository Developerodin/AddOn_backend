import { describe, test, expect } from '@jest/globals';
import {
  findInactiveShadeViolation,
  isSupplierShadeActive,
  normalizeShadeStatus,
} from '../../../src/services/yarnManagement/yarnShadeStatus.util.js';

const activeDetail = {
  yarnName: '20s Cotton',
  yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  shadeNumber: 'S-1',
  shadeStatus: 'active',
};

const inactiveDetail = {
  yarnName: '20s Cotton',
  yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  shadeNumber: 'S-9',
  shadeStatus: 'inactive',
};

const legacyDetail = {
  yarnName: '20s Cotton',
  yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  shadeNumber: 'S-OLD',
};

describe('yarnShadeStatus.util', () => {
  test('missing shadeStatus is active', () => {
    expect(normalizeShadeStatus(undefined)).toBe('active');
    expect(normalizeShadeStatus(null)).toBe('active');
    expect(isSupplierShadeActive(legacyDetail)).toBe(true);
    expect(isSupplierShadeActive(inactiveDetail)).toBe(false);
  });

  test('rejects a new PO line that uses an inactive shade', () => {
    const message = findInactiveShadeViolation({
      yarnDetails: [activeDetail, inactiveDetail, legacyDetail],
      poItems: [
        {
          yarnName: '20s Cotton',
          yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          shadeCode: 'S-9',
        },
      ],
    });
    expect(message).toMatch(/S-9/);
    expect(message).toMatch(/inactive/);
  });

  test('allows an active shade and a legacy shade with no status', () => {
    expect(
      findInactiveShadeViolation({
        yarnDetails: [activeDetail, inactiveDetail, legacyDetail],
        poItems: [
          { yarnName: '20s Cotton', yarn: 'aaaaaaaaaaaaaaaaaaaaaaaa', shadeCode: 'S-1' },
          { yarnName: '20s Cotton', yarn: 'aaaaaaaaaaaaaaaaaaaaaaaa', shadeCode: 'S-OLD' },
        ],
      })
    ).toBeNull();
  });

  test('keeps an already-saved line whose shade was later marked inactive', () => {
    const lineId = 'bbbbbbbbbbbbbbbbbbbbbbbb';
    const message = findInactiveShadeViolation({
      yarnDetails: [inactiveDetail],
      existingItems: [
        {
          _id: lineId,
          yarnName: '20s Cotton',
          yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          shadeCode: 'S-9',
        },
      ],
      poItems: [
        {
          _id: lineId,
          yarnName: '20s Cotton',
          yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          shadeCode: 'S-9',
          quantity: 12,
        },
      ],
    });
    expect(message).toBeNull();
  });

  test('rejects changing a saved line onto an inactive shade', () => {
    const message = findInactiveShadeViolation({
      yarnDetails: [activeDetail, inactiveDetail],
      existingItems: [
        {
          _id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          yarnName: '20s Cotton',
          yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          shadeCode: 'S-1',
        },
      ],
      poItems: [
        {
          _id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          yarnName: '20s Cotton',
          yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          shadeCode: 'S-9',
        },
      ],
    });
    expect(message).toMatch(/S-9/);
  });

  test('rejects a new line for a yarn whose only shades are inactive', () => {
    const message = findInactiveShadeViolation({
      yarnDetails: [inactiveDetail],
      poItems: [
        {
          yarnName: '20s Cotton',
          yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          shadeCode: '',
        },
      ],
    });
    expect(message).toMatch(/no active shade/);
  });

  test('does not block a shade that is not on the supplier when the yarn still has an active shade', () => {
    expect(
      findInactiveShadeViolation({
        yarnDetails: [activeDetail, inactiveDetail],
        poItems: [{ yarnName: '20s Cotton', yarnCatalogId: 'aaaaaaaaaaaaaaaaaaaaaaaa', shadeCode: 'FREE' }],
      })
    ).toBeNull();
  });
});
