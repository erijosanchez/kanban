import { describe, it, expect } from 'vitest';
import { niceTicks, weekLabel, days } from '../../web/src/lib/chart.js';

describe('chart helpers', () => {
  it('builds clean integer ticks that cover the max', () => {
    expect(niceTicks(0)).toEqual([0, 1]);
    expect(niceTicks(3)).toEqual([0, 1, 2, 3]);
    expect(niceTicks(7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(18)).toEqual([0, 5, 10, 15, 20]);
    expect(niceTicks(130)).toEqual([0, 50, 100, 150]);
  });
  it('formats week labels and day values in Spanish style', () => {
    expect(weekLabel('2026-11-16')).toBe('16 nov');
    expect(days(4.25)).toBe('4,3');
    expect(days(6)).toBe('6');
    expect(days(null)).toBe('—');
  });
});
