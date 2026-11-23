import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { startIdle, stopIdle, stayActive, checkIdle, looksIdle, idleSecondsLeft, formatLeft } from '../../web/src/lib/idle.js';
import { fitWithin, formatBytes, imageFiles, rejectReason } from '../../web/src/lib/images.js';

/** Minimal window: event listeners we can fire by hand. */
function fakeWindow() {
  const handlers = {};
  return {
    addEventListener: (t, fn) => { (handlers[t] ??= new Set()).add(fn); },
    removeEventListener: (t, fn) => { handlers[t]?.delete(fn); },
    fire: (t, e = {}) => { for (const fn of handlers[t] ?? []) fn(e); },
    count: () => Object.values(handlers).reduce((n, s) => n + s.size, 0),
  };
}

describe('sign-out after inactivity (browser side)', () => {
  let clock, win, pings, expired, store;
  const MIN = 60_000;
  const start = (idleMinutes = 30) => startIdle({
    idleMinutes, now: () => clock, target: win, tickMs: 1e9,
    ping: () => { pings.push(clock); return Promise.resolve(); },
    onExpire: () => { expired++; },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 1_000_000;
    win = fakeWindow();
    pings = [];
    expired = 0;
    store = {};
    globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } };
  });
  afterEach(() => {
    stopIdle();
    vi.useRealTimers();
    delete globalThis.localStorage;
  });

  it('warns two minutes before and signs out at the limit', () => {
    start();
    clock += 27 * MIN; checkIdle();
    expect(idleSecondsLeft.value).toBeNull();
    clock += 1 * MIN + 6_000; checkIdle();
    expect(idleSecondsLeft.value).toBe(114);
    expect(formatLeft(idleSecondsLeft.value)).toBe('1:54');
    clock += 2 * MIN; checkIdle();
    expect(expired).toBe(1);
    expect(idleSecondsLeft.value).toBeNull();
    expect(win.count()).toBe(0); // listeners removed
  });

  it('clicks, keys and scrolling reset the timer; just looking does not', () => {
    start();
    clock += 20 * MIN;
    win.fire('pointerdown');
    clock += 20 * MIN; checkIdle();
    expect(expired).toBe(0);
    win.fire('pointermove'); // not an activity signal
    clock += 11 * MIN; checkIdle();
    expect(expired).toBe(1);
  });

  it('tells the server at most every 30 seconds, without losing the last activity', () => {
    start();
    clock += 31_000; win.fire('keydown');
    expect(pings).toHaveLength(1);
    clock += 5_000; win.fire('keydown');
    clock += 5_000; win.fire('wheel');
    expect(pings).toHaveLength(1);
    clock += 20_000; vi.advanceTimersByTime(25_000); // trailing ping for the activity in between
    expect(pings).toHaveLength(2);
  });

  it('"Seguir conectado" pings right away and hides the warning', () => {
    start();
    clock += 29 * MIN; checkIdle();
    expect(idleSecondsLeft.value).not.toBeNull();
    stayActive();
    expect(pings.at(-1)).toBe(clock);
    expect(idleSecondsLeft.value).toBeNull();
  });

  it('activity in another tab keeps this one alive', () => {
    start();
    clock += 25 * MIN;
    win.fire('storage', { key: 'pista-activity', newValue: String(clock) });
    clock += 25 * MIN; checkIdle();
    expect(expired).toBe(0);
    store['pista-activity'] = String(clock); // also read directly (e.g. after the tab slept)
    clock += 28 * MIN; checkIdle();
    expect(expired).toBe(0);
    expect(looksIdle(clock)).toBe(false);
    clock += 1 * MIN; // within 90 s of the limit: a 401 now is most likely the idle sign-out
    expect(looksIdle(clock)).toBe(true);
  });

  it('does nothing when the limit is off', () => {
    start(0);
    clock += 1e9; checkIdle();
    expect(expired).toBe(0);
    expect(win.count()).toBe(0);
  });
});

describe('image rules (browser side)', () => {
  it('keeps the aspect ratio when shrinking big images', () => {
    expect(fitWithin(5120, 2880)).toEqual({ width: 2560, height: 1440 });
    expect(fitWithin(1200, 3000)).toEqual({ width: 1024, height: 2560 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });

  it('formats sizes and filters non-images', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(284 * 1024)).toBe('284 KB');
    expect(formatBytes(1.25 * 1024 * 1024)).toBe('1.3 MB');
    const files = [{ type: 'image/png', name: 'a.png' }, { type: 'application/pdf', name: 'b.pdf' }, { type: 'image/svg+xml', name: 'c.svg' }];
    expect(imageFiles(files).map((f) => f.name)).toEqual(['a.png']);
    expect(rejectReason({ type: 'image/svg+xml', name: 'c.svg', size: 10 })).toMatch(/no es PNG/);
    expect(rejectReason({ type: 'image/jpeg', name: 'foto.jpg', size: 25 * 1024 * 1024 })).toMatch(/demasiado/);
    expect(rejectReason({ type: 'image/jpeg', name: 'foto.jpg', size: 8 * 1024 * 1024 })).toBeNull(); // shrinks before upload
  });
});
