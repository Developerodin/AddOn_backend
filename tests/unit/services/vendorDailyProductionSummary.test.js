import { foldVendorQuantityEvents, isForwardVendorFloorMove } from '../../../src/services/production/vendorQuantityEventMath.js';
import { getVisibleVendorRows } from '../../../src/services/production/vendorDailyProductionSummaryRows.js';

describe('vendor daily production summary', () => {
  test('counts only downstream floor moves, including dispatch to warehouse', () => {
    expect(isForwardVendorFloorMove('branding', 'reBoarding')).toBe(true);
    expect(isForwardVendorFloorMove('branding', 'finalChecking')).toBe(true);
    expect(isForwardVendorFloorMove('reBoarding', 'finalChecking')).toBe(true);
    expect(isForwardVendorFloorMove('dispatch', 'warehouse')).toBe(true);
    expect(isForwardVendorFloorMove('finalChecking', 'branding')).toBe(false);
    expect(isForwardVendorFloorMove('secondaryChecking', 'branding')).toBe(true);
    expect(isForwardVendorFloorMove('dispatch', 'finalChecking')).toBe(false);
  });

  test('nets signed M1 and VM4 and drops backward transfers', () => {
    const folded = foldVendorQuantityEvents([
      { _id: { date: '2026-12-03', kind: 'm1', sourceFloor: 'secondaryChecking' }, qty: 10 },
      { _id: { date: '2026-12-03', kind: 'm1', sourceFloor: 'secondaryChecking' }, qty: -2 },
      { _id: { date: '2026-12-03', kind: 'vm4', sourceFloor: 'secondaryChecking' }, qty: 4 },
      { _id: { date: '2026-12-03', kind: 'vm4', sourceFloor: 'finalChecking' }, qty: 9 },
      { _id: { date: '2026-12-03', kind: 'floor', sourceFloor: 'branding', toFloor: 'finalChecking' }, qty: 7 },
      { _id: { date: '2026-12-03', kind: 'floor', sourceFloor: 'dispatch', toFloor: 'warehouse' }, qty: 3 },
      { _id: { date: '2026-12-03', kind: 'floor', sourceFloor: 'finalChecking', toFloor: 'branding' }, qty: 5 },
      { _id: { date: '2026-12-03', kind: 'm1', sourceFloor: 'finalChecking' }, qty: 0 },
    ]);

    expect(folded.m1Series.get('secondaryChecking').get('2026-12-03')).toBe(8);
    expect(folded.vm4Series.get('secondaryChecking').get('2026-12-03')).toBe(4);
    expect(folded.vm4Series.has('finalChecking')).toBe(false);
    expect(folded.transferSeries.get('branding').get('2026-12-03')).toBe(7);
    expect(folded.transferSeries.get('dispatch').get('2026-12-03')).toBe(3);
    expect(folded.transferSeries.has('finalChecking')).toBe(false);
    expect(folded.backwardQty).toBe(5);
    expect(folded.countedEvents).toBe(5);
  });

  test('hides Re-Boarding unless extra rows are requested and has no secondary M4 row', () => {
    const hidden = getVisibleVendorRows(false).map((row) => row.key);
    const shown = getVisibleVendorRows(true).map((row) => row.key);
    expect(hidden).not.toContain('reBoarding');
    expect(shown).toContain('reBoarding');
    expect(hidden).toContain('secondaryCheckingVm4');
    expect(hidden).not.toContain('secondaryCheckingM4');
    expect(shown).toContain('finalCheckingM4');
    expect(shown[shown.length - 1]).toBe('dispatch');
  });
});
