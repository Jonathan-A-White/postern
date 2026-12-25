// tests/unit/host-stalls.test.ts — mw-6ww.175.67: the stalls of the host that fall inside a timed window are what a spec adds to its promise.
// mw-ev7oyy.114: the desktop's wall clock steps back about 2.5 s, so no length of time is read from it.
import type { Page } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { stalledWithin, watchHostStalls, type HostStall } from '../e2e/host-slowdown';

/** The watch's own worker, run here on two clocks the test moves: the wall (Date.now) and the monotonic one (performance.now). */
async function stallWorker() {
  let source = '';
  vi.stubGlobal('Blob', class { constructor(parts: string[]) { source = parts.join(''); } });
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:stalls' });
  vi.stubGlobal('Worker', class {});
  await watchHostStalls({ evaluate: async (fn: (arg: number) => void, arg: number) => fn(arg) } as unknown as Page);
  vi.unstubAllGlobals();

  const clock = { wall: 1_800_000_000_000, monotonic: 5_000 };
  let tick = () => {};
  let stalls: HostStall[] = [];
  const read = new Function('setInterval', 'Date', 'performance', 'postMessage', 'onmessage', `${source}\nreturn onmessage;`)(
    (fn: () => void) => { tick = fn; },
    { now: () => clock.wall },
    { now: () => clock.monotonic },
    (seen: HostStall[]) => { stalls = seen; },
    null,
  ) as () => void;

  return {
    clock,
    /** The next tick comes `monotonic` ms later, while the wall clock moves by `wall` ms. */
    tickAfter(monotonic: number, wall: number) {
      clock.monotonic += monotonic;
      clock.wall += wall;
      tick();
    },
    read() {
      read();
      return stalls;
    },
  };
}

describe('watchHostStalls when the wall clock steps', () => {
  it('measures a stall in full though the wall clock stepped back 2.5 s during it, and ends it at the wall time', async () => {
    const worker = await stallWorker();
    worker.tickAfter(2_800, 2_800 - 2_500);
    expect(worker.read()).toEqual([{ end: worker.clock.wall, ms: 2_790 }]);
  });

  it('makes no stall of a wall clock that stepped forward between two ticks on time', async () => {
    const worker = await stallWorker();
    worker.tickAfter(10, 10 + 2_500);
    expect(worker.read()).toEqual([]);
  });
});

describe('the e2e specs', () => {
  it('time no duration from a start read off the wall clock', () => {
    const dir = path.join(process.cwd(), 'tests/e2e');
    const offenders = readdirSync(dir)
      .filter((name) => name.endsWith('.ts'))
      .filter((name) => /\bstarted = Date\.now\(\)/.test(readFileSync(path.join(dir, name), 'utf-8')));
    expect(offenders).toEqual([]);
  });
});

describe('stalledWithin', () => {
  const stalls = [
    { end: 1_000, ms: 300 }, // 700-1000: before the window
    { end: 5_000, ms: 2_800 }, // 2200-5000: inside it
    { end: 12_000, ms: 400 }, // 11600-12000: after it
  ];

  it('adds up the stalls inside the window', () => {
    expect(stalledWithin(stalls, 2_000, 6_000)).toBe(2_800);
  });

  it('counts a stall that ends inside the window or begins inside it', () => {
    expect(stalledWithin(stalls, 4_000, 6_000)).toBe(2_800);
    expect(stalledWithin(stalls, 0, 2_500)).toBe(300 + 2_800);
  });

  it('is nothing for a calm window', () => {
    expect(stalledWithin(stalls, 6_000, 11_000)).toBe(0);
    expect(stalledWithin([], 0, 1e12)).toBe(0);
  });
});
