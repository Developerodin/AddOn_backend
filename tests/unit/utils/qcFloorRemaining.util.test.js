import { describe, test, expect } from '@jest/globals';
import {
  captureFinalCheckingRollback,
  getFinalCheckingTransferable,
  getQcFloorRemaining,
  restoreFinalCheckingRollback,
  sumTransferItems,
} from '../../../src/utils/qcFloorRemaining.util.js';

describe('qcFloorRemaining.util — Final Checking transferable', () => {
  test('A101 leftover: remaining is 4 even though completed-transferred is 2', () => {
    const floorData = {
      received: 2220,
      completed: 2218,
      transferred: 2216,
      m1Transferred: 2216,
      m1Quantity: 9060,
      m2Quantity: 0,
      m3Quantity: 0,
      m4Quantity: 0,
    };

    expect(getQcFloorRemaining(floorData)).toBe(4);
    expect(getFinalCheckingTransferable(floorData)).toBe(4);
    expect(floorData.completed - floorData.transferred).toBe(2);
  });

  test('new M2/M3/M4 on this save reduce transferable', () => {
    const floorData = {
      received: 2220,
      transferred: 2216,
      m1Transferred: 2216,
    };
    expect(getFinalCheckingTransferable(floorData, { m2: 1, m4: 1 })).toBe(2);
  });

  test('uses the larger of m1Transferred and transferred', () => {
    expect(
      getQcFloorRemaining({
        received: 100,
        transferred: 90,
        m1Transferred: 80,
      })
    ).toBe(10);
  });

  test('sumTransferItems ignores blanks', () => {
    expect(sumTransferItems([{ transferred: 4 }, { transferred: 0 }, {}])).toBe(4);
    expect(sumTransferItems(null)).toBe(0);
  });

  test('rollback snapshot restores counters after a failed transfer save', () => {
    const article = {
      status: 'In Progress',
      progress: 90,
      completedAt: null,
      floorQuantities: {
        finalChecking: {
          completed: 2222,
          remaining: 0,
          transferred: 2216,
          m1Quantity: 9064,
          m1Transferred: 2216,
          m1Remaining: 6848,
          m2Quantity: 0,
          m3Quantity: 0,
          m4Quantity: 0,
          transferredData: [{ transferred: 4, brand: 'Peter England' }],
        },
      },
      markModified() {},
    };
    const snapshot = captureFinalCheckingRollback(
      {
        completed: 2218,
        remaining: 4,
        transferred: 2216,
        m1Quantity: 2216,
        m1Transferred: 2216,
        m1Remaining: 0,
        transferredData: [{ transferred: 2216, brand: 'Peter England' }],
      },
      { status: 'In Progress', progress: 88, completedAt: null }
    );

    restoreFinalCheckingRollback(article, 'finalChecking', snapshot);

    expect(article.floorQuantities.finalChecking.m1Quantity).toBe(2216);
    expect(article.floorQuantities.finalChecking.completed).toBe(2218);
    expect(article.floorQuantities.finalChecking.remaining).toBe(4);
    expect(article.floorQuantities.finalChecking.transferredData).toEqual([
      { transferred: 2216, brand: 'Peter England' },
    ]);
  });
});
