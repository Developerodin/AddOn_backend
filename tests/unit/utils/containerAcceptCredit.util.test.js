import { describe, test, expect } from '@jest/globals';
import {
  creditContainerAcceptQty,
  maxReceivableFromPrev,
  receiveEventAlreadyApplied,
} from '../../../src/utils/containerAcceptCredit.util.js';

describe('containerAcceptCredit.util', () => {
  test('first use credits the full bag when dest has received nothing', () => {
    expect(
      creditContainerAcceptQty({
        bagQty: 255,
        destReceived: 0,
        prevTransferred: 255,
        hasPrevFloor: true,
      })
    ).toBe(255);
  });

  test('A840 reuse: second bag on the same container credits 255, not 5', () => {
    // Live bug: prior 125 on Container 1126, next bag 255, old code did 255 - 2*125 = 5.
    const destReceived = 125;
    const prevTransferred = 380;
    expect(maxReceivableFromPrev(prevTransferred, destReceived)).toBe(255);
    expect(
      creditContainerAcceptQty({
        bagQty: 255,
        destReceived,
        prevTransferred,
        hasPrevFloor: true,
      })
    ).toBe(255);
  });

  test('A4441 reuse: second bag credits 950, not 486', () => {
    expect(
      creditContainerAcceptQty({
        bagQty: 950,
        destReceived: 232,
        prevTransferred: 1182,
        hasPrevFloor: true,
      })
    ).toBe(950);
  });

  test('A6969 reuse: second bag credits 298, not 196', () => {
    expect(
      creditContainerAcceptQty({
        bagQty: 298,
        destReceived: 51,
        prevTransferred: 349,
        hasPrevFloor: true,
      })
    ).toBe(298);
  });

  test('retry after dest already caught up credits 0', () => {
    expect(
      creditContainerAcceptQty({
        bagQty: 255,
        destReceived: 380,
        prevTransferred: 380,
        hasPrevFloor: true,
      })
    ).toBe(0);
  });

  test('does not credit more than previous floor still has left', () => {
    expect(
      creditContainerAcceptQty({
        bagQty: 255,
        destReceived: 125,
        prevTransferred: 200,
        hasPrevFloor: true,
      })
    ).toBe(75);
  });

  test('sync redelivery matches container id + timestamp, reuse with a new timestamp does not', () => {
    const containerId = '699865138112b2ead7034861';
    const firstTs = '2026-11-02T14:40:42.110Z';
    const receivedData = [
      { receivedInContainerId: containerId, receivedTimestamp: firstTs, transferred: 125 },
    ];

    expect(
      receiveEventAlreadyApplied(receivedData, {
        containerId,
        receivedTimestamp: firstTs,
      })
    ).toBe(true);

    expect(
      receiveEventAlreadyApplied(receivedData, {
        containerId,
        receivedTimestamp: '2026-11-04T14:24:47.538Z',
      })
    ).toBe(false);
  });
});
