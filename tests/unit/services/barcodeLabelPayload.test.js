import {
  buildBarcodeLabelsFromBatchItems,
  isMultiPairPickItem,
  multipairPackQuantity,
} from '../../../src/services/whms/barcodeLabelPayload.js';

describe('isMultiPairPickItem', () => {
  it('detects multipair children', () => {
    expect(isMultiPairPickItem({ skuCode: 'PAIR-A', styleCode: 'CHILD-1' })).toBe(true);
  });

  it('treats matching sku/style as single', () => {
    expect(isMultiPairPickItem({ skuCode: 'S1', styleCode: 'S1' })).toBe(false);
  });
});

describe('multipairPackQuantity', () => {
  it('uses the minimum child picked qty as complete packs', () => {
    expect(
      multipairPackQuantity([{ pickedQty: 2 }, { pickedQty: 2 }, { pickedQty: 1 }]),
    ).toBe(1);
  });
});

describe('buildBarcodeLabelsFromBatchItems', () => {
  const catalog = new Map([
    [
      'CHILD-1',
      {
        eanCode: '8901111111111',
        mrp: 99,
        productName: 'Socks(Ankle)',
        pairCount: 3,
        netQuantity: '03 Pair (6N)',
        pack: '3',
        colour: 'White',
      },
    ],
    [
      'PAIR-A',
      {
        eanCode: '8902222222222',
        mrp: 299,
        productName: 'Socks(Ankle)',
        pairCount: 3,
        netQuantity: '03 Pair (6N)',
        pack: '3',
        colour: 'White',
      },
    ],
    [
      'SINGLE-1',
      {
        eanCode: '8903333333333',
        mrp: 149,
        productName: 'Socks(Crew)',
        pairCount: 1,
        netQuantity: '01 Pair (2N)',
        pack: '1 Pair',
        colour: 'Black',
      },
    ],
  ]);

  it('collapses multipair children into one pair-style label with pair EAN', () => {
    const labels = buildBarcodeLabelsFromBatchItems(
      [
        {
          styleCode: 'CHILD-1',
          skuCode: 'PAIR-A',
          size: 'Pack of 3',
          shade: 'White',
          pickedQty: 2,
          eanCode: '8901111111111',
        },
        {
          styleCode: 'CHILD-2',
          skuCode: 'PAIR-A',
          size: 'Pack of 3',
          shade: 'Grey',
          pickedQty: 2,
          eanCode: '8901111111118',
        },
        {
          styleCode: 'CHILD-3',
          skuCode: 'PAIR-A',
          size: 'Pack of 3',
          shade: 'Black',
          pickedQty: 2,
          eanCode: '8901111111119',
        },
        {
          styleCode: 'SINGLE-1',
          skuCode: 'SINGLE-1',
          size: 'Free Size',
          shade: 'Black',
          pickedQty: 4,
          eanCode: '8903333333333',
        },
      ],
      catalog,
    );

    expect(labels).toHaveLength(2);

    const pair = labels.find((row) => row.styleCode === 'PAIR-A');
    expect(pair).toMatchObject({
      styleCode: 'PAIR-A',
      skuCode: 'PAIR-A',
      eanCode: '8902222222222',
      barcode: '8902222222222',
      quantity: 2,
      pairCount: 3,
      mrp: 299,
    });

    const single = labels.find((row) => row.styleCode === 'SINGLE-1');
    expect(single).toMatchObject({
      styleCode: 'SINGLE-1',
      quantity: 4,
      eanCode: '8903333333333',
    });
  });

  it('filters multipair labels by child style or pair sku', () => {
    const items = [
      {
        styleCode: 'CHILD-1',
        skuCode: 'PAIR-A',
        size: 'Pack of 3',
        pickedQty: 2,
      },
      {
        styleCode: 'CHILD-2',
        skuCode: 'PAIR-A',
        size: 'Pack of 3',
        pickedQty: 2,
      },
      {
        styleCode: 'CHILD-3',
        skuCode: 'PAIR-A',
        size: 'Pack of 3',
        pickedQty: 2,
      },
    ];

    const byChild = buildBarcodeLabelsFromBatchItems(items, catalog, { styleCode: 'CHILD-2' });
    expect(byChild).toHaveLength(1);
    expect(byChild[0].styleCode).toBe('PAIR-A');
    expect(byChild[0].quantity).toBe(2);

    const byPair = buildBarcodeLabelsFromBatchItems(items, catalog, { styleCode: 'PAIR-A' });
    expect(byPair).toHaveLength(1);
    expect(byPair[0].barcode).toBe('8902222222222');
  });
});
