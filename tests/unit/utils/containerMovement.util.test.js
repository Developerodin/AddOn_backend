import { describe, test, expect } from '@jest/globals';
import mongoose from 'mongoose';
import {
  diffContainerItems,
  movementRefId,
  snapshotContainerItems,
} from '../../../src/utils/containerMovement.util.js';

const ARTICLE_A = '6ae0477d6ec40810f74427e2';
const ARTICLE_B = '6b1a38b1670895a259d574c2';

describe('containerMovement.util', () => {
  test('movementRefId reads Mongoose ObjectId without recursing on _id', () => {
    const oid = new mongoose.Types.ObjectId(ARTICLE_A);
    expect(oid._id).toBe(oid);
    expect(movementRefId(oid)).toBe(ARTICLE_A);
    expect(movementRefId({ _id: oid, articleNumber: 'A840' })).toBe(ARTICLE_A);
    expect(movementRefId(ARTICLE_A)).toBe(ARTICLE_A);
  });

  test('snapshot keeps article id and bag qty after populate-shaped refs', () => {
    expect(
      snapshotContainerItems([
        { article: { _id: ARTICLE_A, articleNumber: 'A840' }, quantity: 255 },
        { article: ARTICLE_A, quantity: 5 },
      ])
    ).toEqual([
      {
        key: `article:${ARTICLE_A}`,
        articleId: ARTICLE_A,
        vendorProductionFlowId: null,
        qtyOnBag: 260,
      },
    ]);
  });

  test('stage diff records added qty for a reused container second batch', () => {
    const before = [{ article: ARTICLE_A, quantity: 0 }];
    const after = [{ article: ARTICLE_A, quantity: 255 }];
    expect(diffContainerItems(before, after)).toEqual([
      {
        event: 'staged',
        articleId: ARTICLE_A,
        vendorProductionFlowId: null,
        qtyOnBag: 255,
        qtyDelta: 255,
      },
    ]);
  });

  test('clearing one article from a mixed bag records unstaged qty', () => {
    const before = [
      { article: ARTICLE_A, quantity: 125 },
      { article: ARTICLE_B, quantity: 88 },
    ];
    const after = [{ article: ARTICLE_B, quantity: 88 }];
    expect(diffContainerItems(before, after)).toEqual([
      {
        event: 'unstaged',
        articleId: ARTICLE_A,
        vendorProductionFlowId: null,
        qtyOnBag: 0,
        qtyDelta: -125,
      },
    ]);
  });
});
