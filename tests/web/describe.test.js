import { describe, it, expect } from 'vitest';
import {
  describeNotification, notificationTone, describeHistory, timeAgo, splitMentions, mentionQuery,
  groupHistory, describeGroupedChecklist,
} from '../../web/src/lib/describe.js';

const data = { actorName: 'Carla Andrade', cardCode: 'PC-14', cardTitle: 'Registro de pedidos', columnName: 'In Progress' };

describe('notifications text', () => {
  it('describes each type in plain Spanish', () => {
    expect(describeNotification({ type: 'assigned', data }).title).toBe('Carla Andrade te asignó PC-14');
    expect(describeNotification({ type: 'mention', data: { ...data, excerpt: '¿usa la tabla?' } })).toEqual({ title: 'Carla Andrade te mencionó en PC-14', detail: '¿usa la tabla?' });
    expect(describeNotification({ type: 'blocked', data: { ...data, reason: 'Falta definir roles' } }).detail).toBe('Falta definir roles');
    expect(describeNotification({ type: 'due_soon', data: { ...data, reason: 'sla', days: 4, expected: 5 } }).title).toBe('PC-14 lleva 4 de 5 días en In Progress');
    expect(describeNotification({ type: 'late', data: { ...data, reason: 'sla', days: 3, expected: 2.5 } }).title).toBe('PC-14 superó su tiempo en In Progress (3 de 2,5 días)');
    expect(describeNotification({ type: 'late', data: { ...data, reason: 'due', dueDate: '2026-10-23' } }).title).toBe('PC-14 venció el 23 oct');
    expect(describeNotification({ type: 'due_soon', data: { ...data, reason: 'due', dueDate: '2026-11-28' } }).title).toBe('PC-14 vence el 28 nov');
  });
  it('picks a tone per type', () => {
    expect(notificationTone('late')).toBe('bad');
    expect(notificationTone('due_soon')).toBe('warn');
    expect(notificationTone('mention')).toBe('info');
  });
});

describe('history text', () => {
  const ctx = {
    people: new Map([[2, { name: 'Cristian Torres' }]]),
    columns: new Map([[10, { name: 'Backlog' }], [11, { name: 'In Progress' }]]),
    types: new Map([[5, { name: 'Spike' }]]),
  };
  it('describes moves, changes and checklist steps', () => {
    expect(describeHistory({ type: 'card.moved', fromColumnId: 10, toColumnId: 11 }, ctx)).toBe('movió de Backlog a In Progress');
    expect(describeHistory({ type: 'card.moved', fromColumnId: 99, toColumnId: 11 }, ctx)).toBe('movió de una columna eliminada a In Progress');
    expect(describeHistory({
      type: 'card.updated',
      changes: [{ field: 'priority', to: 'urgent' }, { field: 'assigneeId', to: 2 }, { field: 'dueDate', to: '2026-11-28' }, { field: 'typeId', to: 5 }],
    }, ctx)).toBe('cambió la prioridad a Urgente, asignó a Cristian Torres, puso fecha límite 28 nov, cambió el tipo a Spike');
    expect(describeHistory({ type: 'card.updated', changes: [{ field: 'blocked', to: true }, { field: 'blockedReason', to: 'x' }] }, ctx)).toBe('bloqueó la tarjeta');
    expect(describeHistory({ type: 'card.updated', changes: [{ field: 'assigneeId', to: null }] }, ctx)).toBe('quitó al responsable');
    expect(describeHistory({ type: 'checklist.changed', action: 'done', text: 'Formulario' }, ctx)).toBe('completó “Formulario”');
    expect(describeHistory({ type: 'card.created' }, ctx)).toBe('creó la tarjeta');
  });
});

describe('history grouping', () => {
  const step = (seq, by, action, at) => ({ seq, type: 'checklist.changed', by, action, text: `p${seq}`, at });
  it('merges consecutive same-person, same-action checklist steps', () => {
    const g = groupHistory([
      { seq: 1, type: 'card.created', by: 1, at: '2026-11-22T10:00:00Z' },
      step(2, 2, 'added', '2026-11-22T10:01:00Z'), step(3, 2, 'added', '2026-11-22T10:02:00Z'), step(4, 2, 'added', '2026-11-22T10:03:00Z'),
      step(5, 2, 'done', '2026-11-22T10:04:00Z'),
      step(6, 3, 'done', '2026-11-22T10:05:00Z'),
      step(7, 3, 'done', '2026-11-22T12:00:00Z'), // more than 30 min later
    ]);
    expect(g.map((x) => [x.seq, x.count ?? 1])).toEqual([[1, 1], [2, 3], [5, 1], [6, 1], [7, 1]]);
    expect(describeGroupedChecklist(g[1])).toBe('agregó 3 pasos al checklist');
    expect(describeGroupedChecklist({ action: 'done', count: 2 })).toBe('completó 2 pasos del checklist');
  });
});

describe('time ago', () => {
  const now = new Date('2026-11-22T15:00:00');
  it('is short and human', () => {
    expect(timeAgo('2026-11-22T14:59:30', now)).toBe('ahora');
    expect(timeAgo('2026-11-22T14:40:00', now)).toBe('hace 20 min');
    expect(timeAgo('2026-11-22T11:00:00', now)).toBe('hace 4 h');
    expect(timeAgo('2026-11-21T20:00:00', now)).toBe('ayer');
    expect(timeAgo('2026-11-12T10:00:00', now)).toBe('12 nov');
  });
});

describe('mentions', () => {
  it('splits comment text around mentioned names', () => {
    expect(splitMentions('@Sara Mendoza revisa esto, @Carla Andrade', ['Sara Mendoza', 'Carla Andrade'])).toEqual([
      { text: '@Sara Mendoza', mention: true }, { text: ' revisa esto, ' }, { text: '@Carla Andrade', mention: true },
    ]);
    expect(splitMentions('sin menciones', [])).toEqual([{ text: 'sin menciones' }]);
  });
  it('detects the query being typed after @', () => {
    expect(mentionQuery('Hola @Sa', 8)).toBe('Sa');
    expect(mentionQuery('Hola @', 6)).toBe('');
    expect(mentionQuery('Hola @Sara Me', 13)).toBe('Sara Me');
    expect(mentionQuery('correo@dominio', 14)).toBeNull();
    expect(mentionQuery('Hola Sara', 9)).toBeNull();
  });
});
