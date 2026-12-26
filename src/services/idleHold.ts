// src/services/idleHold.ts — a hold on the phone (the wake lock, the silent loop) that
// lets go by itself after TALK_IDLE_MS with no hold, answer or tap, and takes itself
// again when one comes (mw-1ox07o.1). A screen kept lit for an hour of silence is the
// largest power draw the app has; it must not outlast the talk that wanted it.

/** How long an open talk keeps the phone awake with nothing happening. */
export const TALK_IDLE_MS = 5 * 60_000;

export interface IdleHold {
  /** Something happened: take the hold again if it was let go, and start the wait over. */
  rearm(): void;
  /** Let go for good. */
  release(): void;
}

/** What runs the wait: setTimeout's two calls, or a clock a test moves by hand (mw-06ggew.92). */
export interface IdleTimer {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const PAGE_TIMER: IdleTimer = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout> | undefined),
};

/** Takes `acquire`'s hold now and lets it go after `idleMs` unless `rearm` is called first. */
export function holdWhileActive(acquire: () => () => void, idleMs: number = TALK_IDLE_MS, timer: IdleTimer = PAGE_TIMER): IdleHold {
  let letGo: (() => void) | undefined;
  let waiting: unknown;
  let done = false;

  const drop = () => {
    const release = letGo;
    letGo = undefined;
    release?.();
  };
  const arm = () => {
    timer.clear(waiting);
    waiting = timer.set(drop, idleMs);
  };

  letGo = acquire();
  arm();
  return {
    rearm() {
      if (done) return;
      if (!letGo) letGo = acquire();
      arm();
    },
    release() {
      done = true;
      timer.clear(waiting);
      drop();
    },
  };
}
