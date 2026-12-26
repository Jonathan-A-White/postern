// tests/unit/host-stalls.test.ts — mw-6ww.175.67: the stalls of the host that fall inside a timed window are what a spec adds to its promise.
// mw-ev7oyy.114: the desktop's wall clock steps back about 2.5 s, so no length of time is read from it.
import type { Page } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stalledWithin, watchHostStalls } from '../e2e/host-slowdown';

/**
 * The watch run here on three clocks the test moves: the wall (Date.now), the page's monotonic one (performance.now) and the
 * worker's, which counts from the worker's own start. `hops` are what the first messages take, [there, back] in ms; the rest take 1 each.
 */
async function stallWorker(hops: [number, number][] = []) {
  const clock = { wall: 1_800_000_000_000, page: 60_000, worker: 0 };
  const pass = (monotonic: number, wall = monotonic) => {
    clock.page += monotonic;
    clock.worker += monotonic;
    clock.wall += wall;
  };
  let source = '';
  let tick = () => {};
  // time a message takes, lived through by the worker: its ticks in it are on time
  const travel = (ms: number) => {
    for (let left = ms; left > 0; left -= 10) {
      pass(Math.min(left, 10));
      tick();
    }
  };
  class FakeWorker {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    private back = 0;
    private readonly receive: (event: { data: unknown }) => void;
    constructor() {
      this.receive = new Function('setInterval', 'Date', 'performance', 'postMessage', 'onmessage', `${source}\nreturn onmessage;`)(
        (fn: () => void) => { tick = fn; },
        { now: () => clock.wall },
        { now: () => clock.worker },
        (data: unknown) => {
          travel(this.back);
          this.onmessage?.({ data: structuredClone(data) });
        },
        null,
      ) as (event: { data: unknown }) => void;
    }
    postMessage(data: unknown) {
      const [there, back] = hops.shift() ?? [1, 1];
      this.back = back;
      travel(there);
      this.receive({ data });
    }
  }
  vi.stubGlobal('Blob', class { constructor(parts: string[]) { source = parts.join(''); } });
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:stalls' });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('performance', { now: () => clock.page });
  const watch = await watchHostStalls({ evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg) } as unknown as Page);

  return {
    clock,
    /** The next tick comes `monotonic` ms later, while the wall clock moves by `wall` ms. */
    tickAfter(monotonic: number, wall = monotonic) {
      pass(monotonic, wall);
      tick();
    },
    read: () => watch.read(),
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('watchHostStalls when the wall clock steps', () => {
  it("measures a stall in full though the wall clock stepped back 2.5 s during it, and ends it on the page's clock", async () => {
    const worker = await stallWorker();
    worker.tickAfter(2_800, 2_800 - 2_500);
    const end = worker.clock.page;
    expect(await worker.read()).toEqual([{ end, ms: 2_790 }]);
  });

  it('makes no stall of a wall clock that stepped forward between two ticks on time', async () => {
    const worker = await stallWorker();
    worker.tickAfter(10, 10 + 2_500);
    expect(await worker.read()).toEqual([]);
  });

  // mw-ev7oyy.125
  it("counts a stall inside the tap's window and none outside it, though the wall clock stepped back 2.5 s after the page loaded", async () => {
    const worker = await stallWorker();
    worker.tickAfter(10, 10 - 2_500);
    worker.tickAfter(300); // before the tap
    worker.tickAfter(10);
    const tapAt = worker.clock.page; // as the spec takes it: the page's performance.now()
    worker.tickAfter(400); // inside
    const until = worker.clock.page;
    worker.tickAfter(10);
    worker.tickAfter(500); // after
    const stalls = await worker.read();
    expect(stalls.map((stall) => stall.ms)).toEqual([290, 390, 490]);
    expect(stalledWithin(stalls, tapAt, until)).toBe(390);
  });

  // mw-ev7oyy.125
  it("sets the worker's clock against the page's by the shortest round trip, so a slow start of the worker does not move a stall", async () => {
    const worker = await stallWorker([[400, 1]]);
    worker.tickAfter(300);
    const end = worker.clock.page;
    expect(await worker.read()).toEqual([{ end, ms: 290 }]);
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

  // mw-ev7oyy.125: a stall's end and the send's window are both the page's performance.now()
  it('take neither side of the stall window from the wall clock', () => {
    const offenders = ['host-slowdown.ts', 'picture-send.spec.ts'].filter((name) =>
      /timeOrigin|Date\.now/.test(readFileSync(path.join(process.cwd(), 'tests/e2e', name), 'utf-8')),
    );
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
