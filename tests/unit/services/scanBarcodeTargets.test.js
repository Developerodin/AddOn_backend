import {
  findScanTargets,
  isMultiPairScanRow,
  multipairSiblings,
} from '../../../src/services/whms/scanBarcodeTargets.js';

describe('findScanTargets', () => {
  const items = [
    {
      styleCode: 'CHILD-1',
      skuCode: 'PAIR-A',
      pairStyleCode: 'PAIR-A',
      itemKind: 'multiPair',
      eanCode: '8901111111111',
      pairEanCode: '8902222222222',
      expectedQty: 2,
      scannedQty: 0,
    },
    {
      styleCode: 'CHILD-2',
      skuCode: 'PAIR-A',
      pairStyleCode: 'PAIR-A',
      itemKind: 'multiPair',
      eanCode: '8901111111118',
      pairEanCode: '8902222222222',
      expectedQty: 2,
      scannedQty: 0,
    },
    {
      styleCode: 'CHILD-3',
      skuCode: 'PAIR-A',
      pairStyleCode: 'PAIR-A',
      itemKind: 'multiPair',
      eanCode: '8901111111119',
      pairEanCode: '8902222222222',
      expectedQty: 2,
      scannedQty: 0,
    },
    {
      styleCode: 'SINGLE-1',
      skuCode: 'SINGLE-1',
      itemKind: 'singlePair',
      eanCode: '8903333333333',
      expectedQty: 4,
      scannedQty: 0,
    },
  ];

  it('credits all multipair children when pack EAN is scanned', () => {
    const targets = findScanTargets(items, '8902222222222');
    expect(targets).toHaveLength(3);
    expect(targets.map((t) => t.styleCode).sort()).toEqual(['CHILD-1', 'CHILD-2', 'CHILD-3']);
  });

  it('credits all multipair children when pair style code is scanned', () => {
    const targets = findScanTargets(items, 'PAIR-A');
    expect(targets).toHaveLength(3);
  });

  it('uses catalog pair sku when session has no pairEan yet', () => {
    const withoutPairEan = items.map((row) => ({ ...row, pairEanCode: '' }));
    const targets = findScanTargets(withoutPairEan, '8902222222222', {
      pairStyleCodeFromCatalog: 'PAIR-A',
    });
    expect(targets).toHaveLength(3);
  });

  it('still allows scanning a single child EAN', () => {
    const targets = findScanTargets(items, '8901111111118');
    expect(targets).toHaveLength(1);
    expect(targets[0].styleCode).toBe('CHILD-2');
  });

  it('matches single-pair by EAN', () => {
    const targets = findScanTargets(items, '8903333333333');
    expect(targets).toHaveLength(1);
    expect(targets[0].styleCode).toBe('SINGLE-1');
  });
});

describe('isMultiPairScanRow / multipairSiblings', () => {
  it('detects multipair rows', () => {
    expect(isMultiPairScanRow({ itemKind: 'multiPair', skuCode: 'P', styleCode: 'C' })).toBe(true);
    expect(isMultiPairScanRow({ itemKind: 'singlePair', skuCode: 'S', styleCode: 'S' })).toBe(false);
  });

  it('filters siblings by pair key', () => {
    const siblings = multipairSiblings(
      [
        { pairStyleCode: 'A', styleCode: '1' },
        { pairStyleCode: 'B', styleCode: '2' },
        { skuCode: 'A', styleCode: '3' },
      ],
      'A',
    );
    expect(siblings.map((s) => s.styleCode)).toEqual(['1', '3']);
  });
});
