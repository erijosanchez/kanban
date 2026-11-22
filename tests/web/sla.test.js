import { describe, it, expect } from 'vitest';
import {
  workDaysBetween, isWorkDay, nextWorkDay, expectedDays, cardTiming, dateInZone, hourInZone, addDays,
} from '../../shared/sla.js';

const cal = { workDays: [1, 2, 3, 4, 5], holidays: ['2026-12-08'] };
// 2026-11-23 is a Monday.

describe('calendar', () => {
  it('knows working days, weekends and holidays', () => {
    expect(isWorkDay('2026-11-23', cal)).toBe(true);
    expect(isWorkDay('2026-11-28', cal)).toBe(false); // sábado
    expect(isWorkDay('2026-12-08', cal)).toBe(false); // feriado
  });

  it('counts working days after entering, skipping weekends and holidays', () => {
    expect(workDaysBetween('2026-11-23', '2026-11-23', cal)).toBe(0);
    expect(workDaysBetween('2026-11-23', '2026-11-25', cal)).toBe(2);
    expect(workDaysBetween('2026-11-27', '2026-11-30', cal)).toBe(1); // viernes → lunes
    expect(workDaysBetween('2026-12-07', '2026-12-09', cal)).toBe(1); // martes 8 es feriado
    expect(workDaysBetween('2026-11-25', '2026-11-23', cal)).toBe(0);
  });

  it('finds the next working day', () => {
    expect(nextWorkDay('2026-11-27', cal)).toBe('2026-11-30');
    expect(nextWorkDay('2026-12-07', cal)).toBe('2026-12-09');
  });

  it('formats dates and hours in a time zone', () => {
    const d = new Date('2026-11-23T03:30:00Z'); // 22:30 del domingo en Lima
    expect(dateInZone(d, 'America/Lima')).toBe('2026-11-22');
    expect(dateInZone(d, 'UTC')).toBe('2026-11-23');
    expect(hourInZone(d, 'America/Lima')).toBe(22);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('expected time', () => {
  it('scales by priority', () => {
    expect(expectedDays(5, 'medium')).toBe(5);
    expect(expectedDays(5, 'urgent')).toBe(2.5);
    expect(expectedDays(5, 'high', { high: 80 })).toBe(4);
    expect(expectedDays(null, 'urgent')).toBeNull();
    expect(expectedDays(1, 'urgent', { urgent: 10 })).toBe(0.5);
  });
});

describe('card timing', () => {
  const board = { workDays: [1, 2, 3, 4, 5], holidays: [], priorityPct: { urgent: 50, high: 100, medium: 100, low: 100 } };
  const col = { slaDays: 5, countsAs: 'doing' };
  const card = (over) => ({ enteredColumnAt: '2026-11-16T15:00:00Z', priority: 'medium', dueDate: null, ...over });
  const at = (today, c, column = col) => cardTiming(c, column, board, today, 'America/Lima');

  it('is ok, then warn at 75 %, then late after the expected days', () => {
    // Entered Monday 16; working days by date:
    expect(at('2026-11-18', card())).toMatchObject({ days: 2, sla: 'ok', status: 'ok' });
    expect(at('2026-11-20', card())).toMatchObject({ days: 4, sla: 'warn', status: 'warn' });
    expect(at('2026-11-23', card())).toMatchObject({ days: 5, sla: 'warn' });
    expect(at('2026-11-24', card())).toMatchObject({ days: 6, sla: 'late', status: 'late' });
  });

  it('gives urgent cards half the time', () => {
    expect(at('2026-11-19', card({ priority: 'urgent' }))).toMatchObject({ expected: 2.5, sla: 'late' });
  });

  it('flags due dates: tomorrow (next working day) warns, past is late', () => {
    const nosla = { slaDays: null, countsAs: 'doing' };
    expect(at('2026-11-20', card({ dueDate: '2026-11-23' }), nosla)).toMatchObject({ due: 'warn', status: 'warn', sla: null });
    expect(at('2026-11-20', card({ dueDate: '2026-11-20' }), nosla)).toMatchObject({ due: 'warn' });
    expect(at('2026-11-20', card({ dueDate: '2026-11-19' }), nosla)).toMatchObject({ due: 'late', status: 'late' });
    expect(at('2026-11-20', card({ dueDate: '2026-12-15' }), nosla)).toMatchObject({ due: null, status: null });
  });

  it('takes the worst of SLA and due date', () => {
    expect(at('2026-11-18', card({ dueDate: '2026-11-17' }))).toMatchObject({ sla: 'ok', due: 'late', status: 'late' });
  });

  it('ignores finished columns', () => {
    expect(at('2026-12-30', card({ dueDate: '2026-11-01' }), { slaDays: 2, countsAs: 'done' }).status).toBeNull();
  });

  it('uses the team time zone to know which day the card entered', () => {
    // 02:00 UTC on Tuesday 17 is still Monday 16 in Lima.
    expect(at('2026-11-17', card({ enteredColumnAt: '2026-11-17T02:00:00Z' })).days).toBe(1);
  });
});
