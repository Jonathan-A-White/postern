// tests/e2e/host-slowdown.ts — mw-gq6.684: how much slower the page's main thread runs now than on a calm host.
// A spec that holds the app to a promise in real time ("opens within 3 s") scales that time by this, so the
// host's load cannot fail it while the app running 3x slower than it did still does.
import type { Page } from '@playwright/test';

/** What SPIN takes in the page's main thread on a calm host (ms): measured on the Laptop, median of 3, at load 10 on its 16 cores (not oversubscribed). */
export const CALM_SPIN_MS = 60;

/** A fixed amount of plain CPU work in the page, timed. */
async function spinOnce(page: Page): Promise<number> {
  return page.evaluate(() => {
    const start = performance.now();
    let x = 0;
    for (let i = 0; i < 20_000_000; i++) x = (x + i * 7) % 1_000_003;
    // keeps the loop from being thrown away
    if (x < 0) throw new Error('unreachable');
    return performance.now() - start;
  });
}

/** The page's slowness right now: 1 on a calm host, 4 when the same work takes four times as long (the median of 3). */
export async function hostSlowdown(page: Page): Promise<number> {
  const runs = [await spinOnce(page), await spinOnce(page), await spinOnce(page)].sort((a, b) => a - b);
  return Math.max(1, runs[1] / CALM_SPIN_MS);
}

/**
 * mw-gq6.908: the reading around a timed tap, for a spec that taps many times. A reading is hostSlowdown's three spins,
 * and on a browser slowed 20x at host 33x those cost 5-20 s on the wall (the in-page spin 1-2.5 s, plus the round trip of
 * each evaluate), six of them around every tap: 20 s or more of every tap. The tap before ended on a reading, so
 * the next tap starts from it (`before`) and reads only once, after itself (`after`). The first tap has none and reads.
 */
export class HostWatch {
  private last: number | undefined;
  private readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  /** The slowness the last reading found, read now only if there has been none. */
  async before(): Promise<number> {
    return this.last ?? this.after();
  }

  /** A reading now (three spins). */
  async after(): Promise<number> {
    this.last = await hostSlowdown(this.page);
    return this.last;
  }
}

/** The slowest the host was at any stretch of a window, read by a page of its own while another page is timed (mw-6ww.175.33). */
export interface HostWindow {
  /** Ends the readings and gives the window's worst: the largest median of three readings in a row (1 on a calm host). */
  stop(): Promise<number>;
}

/**
 * mw-6ww.175.33: the host as it was DURING a window, not at its two ends. A send of a 2 MB photo takes 15 to 25 s on a loaded host, and
 * another worker's 20x test that started in the middle of it was seen by neither the reading before it (1.3x) nor the one after (1.4x):
 * the page's longest task, 1942 ms, then met a promise scaled by 1.4x. A second page of the same browser, with no slowing on it, spins
 * on every quarter second until `stop`; its worst stretch scales the promise with the two ends.
 */
export async function watchHostSlowdown(page: Page): Promise<HostWindow> {
  const helper = await page.context().newPage();
  const spins: number[] = [];
  let running = true;
  const loop = (async () => {
    while (running) {
      try {
        spins.push(await spinOnce(helper));
      } catch {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  })();
  return {
    async stop() {
      running = false;
      await loop;
      await helper.close().catch(() => undefined);
      const runs = spins.length < 3 ? [Math.max(...spins, 0)] : spins.slice(2).map((_, i) => [...spins.slice(i, i + 3)].sort((a, b) => a - b)[1]);
      return Math.max(1, ...runs.map((ms) => ms / CALM_SPIN_MS));
    },
  };
}

/** One stretch in which the host did not run the page's process: a worker with nothing to do answered this late (ms, monotonic), ending at `end` (ms, the page's performance.now()). */
export interface HostStall {
  end: number;
  ms: number;
}

/** The stalls of the host seen from inside the page being timed (mw-6ww.175.67). */
export interface HostStalls {
  /** Every stall so far, oldest first (the page is asked, so any the worker has seen are in). */
  read(): Promise<HostStall[]>;
}

/** A gap of this much past a worker's own tick (ms) is a stall: a calm tick is 10 ms and a loaded host's lateness is what hostSlowdown scales by. */
export const STALL_MS = 150;

/** How many messages there and back set the worker's clock against the page's: the shortest one is kept. */
const CLOCK_ROUND_TRIPS = 20;

/** What watchHostStalls leaves on the page's window: its worker, and what to add to the worker's performance.now() to make the page's. */
interface HostStallWatch {
  worker: Worker;
  offset: number;
}

/**
 * mw-6ww.175.67: what the median-of-three readings cannot show. hostSlowdown and watchHostSlowdown scale a promise by how much slower the
 * host ran a fixed spin, and the median of three hides one stall: a send that met a single 2.8 s task (the host's: nothing the page was
 * doing) was held to a promise scaled by 2.3x and failed. A worker is started in the page being timed, so it lives in the page's own
 * process, CPU slowing aside: it does nothing but tick every 10 ms and note a tick that came more than STALL_MS late. A stall of the
 * process (the OS not running it, memory pressure) is late for the worker as well as for the page's main thread; a long task of the
 * page's own work (its main thread busy, the worker idle) is not. A spec adds the stalls that fell inside its timed window to its promise.
 */
export async function watchHostStalls(page: Page): Promise<HostStalls> {
  await page.evaluate(
    async ({ stallMs, roundTrips }) => {
      // mw-ev7oyy.114, .125: a stall's length and end are read from performance.now(), which the desktop's stepping wall clock does not move.
      const source = `
        let last = performance.now();
        const stalls = [];
        setInterval(() => {
          const now = performance.now();
          if (now - last - 10 > ${stallMs}) stalls.push({ end: now, ms: Math.round(now - last - 10) });
          last = now;
        }, 10);
        onmessage = (event) => postMessage(event.data === 'clock' ? performance.now() : stalls);`;
      const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
      // mw-ev7oyy.125: the worker's performance.now() counts from its own start. It answered somewhere between the send and the
      // reply, taken as the middle, so the offset is out by at most half the round trip; the shortest of several leaves out the
      // worker's own start and a busy host's late answers. Both clocks are monotonic, so once is enough. (Not got from the two
      // clocks' time origins: each is read off the wall clock at its own start, and a step between the two would be in it.)
      let shortest = Infinity;
      let offset = 0;
      for (let i = 0; i < roundTrips; i++) {
        const sent = performance.now();
        const answered = await new Promise<number>((resolve) => {
          worker.onmessage = (event) => resolve(event.data);
          worker.postMessage('clock');
        });
        const back = performance.now();
        if (back - sent < shortest) {
          shortest = back - sent;
          offset = (sent + back) / 2 - answered;
        }
      }
      (window as unknown as { hostStallWatch: HostStallWatch }).hostStallWatch = { worker, offset };
    },
    { stallMs: STALL_MS, roundTrips: CLOCK_ROUND_TRIPS },
  );
  return {
    read: () =>
      page.evaluate(
        () =>
          new Promise<{ end: number; ms: number }[]>((resolve) => {
            const { worker, offset } = (window as unknown as { hostStallWatch: HostStallWatch }).hostStallWatch;
            worker.onmessage = (event: MessageEvent<{ end: number; ms: number }[]>) => resolve(event.data.map((stall) => ({ end: stall.end + offset, ms: stall.ms })));
            worker.postMessage('read');
          }),
      ),
  };
}

/** The stalls that ended inside a window (ms, the page's performance.now()), added up: what the host took from a timed step that no ratio of spins shows. */
export function stalledWithin(stalls: HostStall[], from: number, to: number): number {
  return stalls.filter((stall) => stall.end > from && stall.end - stall.ms < to).reduce((sum, stall) => sum + stall.ms, 0);
}
