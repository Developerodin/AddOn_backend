import { quantitiesForPackSlots } from '../../../src/services/whms/pickListPackQuantity.js';

/**
 * Same merge the pick list uses: repeated style codes in one pack sum their slot shares.
 * @param {string[]} codes
 * @param {number} lineQuantity
 * @returns {Map<string, number>}
 */
function mergeSlotQuantities(codes, lineQuantity) {
  const shares = quantitiesForPackSlots(lineQuantity, codes.length);
  const totals = new Map();
  codes.forEach((code, index) => {
    const qty = shares[index] || 0;
    if (qty <= 0) return;
    totals.set(code, (totals.get(code) || 0) + qty);
  });
  return totals;
}

describe('quantitiesForPackSlots', () => {
  const packOfTen = [
    'ASC1SALFN00035',
    'ASC1SALFN00035',
    'ASC1SALFN00035',
    'ASC1SALFN00036',
    'ASC1SALFN00036',
    'ASC1SALFN00036',
    'ASC1SALFN00037',
    'ASC1SALFN00037',
    'ASC1SALFN00037',
    'ASC1SALFN00037',
  ];

  it('splits a website total of 10 across a pack of 10 as 3, 3, 4', () => {
    const totals = mergeSlotQuantities(packOfTen, 10);
    expect(totals.get('ASC1SALFN00035')).toBe(3);
    expect(totals.get('ASC1SALFN00036')).toBe(3);
    expect(totals.get('ASC1SALFN00037')).toBe(4);
    expect([...totals.values()].reduce((sum, qty) => sum + qty, 0)).toBe(10);
  });

  it('scales a total of 20 to 6, 6, 8 without multiplying by the pack', () => {
    const totals = mergeSlotQuantities(packOfTen, 20);
    expect(totals.get('ASC1SALFN00035')).toBe(6);
    expect(totals.get('ASC1SALFN00036')).toBe(6);
    expect(totals.get('ASC1SALFN00037')).toBe(8);
    expect([...totals.values()].reduce((sum, qty) => sum + qty, 0)).toBe(20);
  });

  it('gives every slot an equal share when the total divides the pack', () => {
    expect(quantitiesForPackSlots(10, 10)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('puts remainder pairs on the earliest slots', () => {
    expect(quantitiesForPackSlots(10, 3)).toEqual([4, 3, 3]);
  });

  it('returns no slots when the pair has no style codes', () => {
    expect(quantitiesForPackSlots(10, 0)).toEqual([]);
  });
});
