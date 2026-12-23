import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { playwrightTimeouts, playwrightTimingFilter } from 'pwa-kit/test-preset';
import { stopLeftoverPreview } from './scripts/preview-guard.mjs';
import { startPageSetupWatch } from './tests/support/page-setup-watch';
import { portIsFree, resolvePreviewPort, reuseExistingPreview } from './tests/support/preview-port';
import { shotSize } from './tests/support/shot-size';

// One preview server per worktree, on its hashed port or the next free one: see tests/support/preview-port.ts.
// A leftover preview of this checkout on a candidate port is stopped before the port is asked about.
const PREVIEW_PORT = resolvePreviewPort(process.cwd(), process.env, (port) => {
  if (!reuseExistingPreview()) stopLeftoverPreview(port);
  return portIsFree(port);
});
const PREVIEW_BASE_URL = `http://localhost:${PREVIEW_PORT}`;

// A vite preview of this checkout left on the port by an earlier run would fail this one ("already
// used", mw-gq6.403): stop it as the main process loads the config. The workers load it too, while
// the run's own server is up, so they (TEST_WORKER_INDEX) and a person reusing a server (PW_REUSE) skip it.
if (process.env.TEST_WORKER_INDEX === undefined && !reuseExistingPreview()) stopLeftoverPreview(PREVIEW_PORT);

// A context or page still not set up at 30 s puts a line in the run's output saying what it waits on (mw-gq6.936).
if (process.env.TEST_WORKER_INDEX !== undefined) startPageSetupWatch();

// This host's Chromium build needs libnspr4/libnss3/libasound2, which aren't
// installed system-wide here (no sudo). If a local copy has been unpacked to
// this well-known cache dir, point the dynamic linker at it; on a host that
// already has these libs, the directory is absent and this is a no-op.
const extraLibDir = join(homedir(), '.cache', 'ms-playwright-system-libs', 'usr', 'lib', 'x86_64-linux-gnu');
const browserEnv = existsSync(extraLibDir)
  ? { ...process.env, LD_LIBRARY_PATH: [extraLibDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') }
  : undefined;

// MW_TIMING=skip|only (the rig's timing tests: pwa-kit/test-preset) is read per project; no spec is tagged yet.
const timing = playwrightTimingFilter({ testMatch: ['**/*.spec.ts'] });

export default defineConfig({
  testDir: './tests/e2e',
  // pwa-kit/test-preset: a test's 60 s and expect()'s 20 s (its own wait is 5 s) on a loaded host (mw-40qzg4.1).
  ...playwrightTimeouts,
  fullyParallel: false,
  // mw gives a gate, an after-landing run and a Builder's test run JOBS (builder_jobs); Playwright reads its worker
  // count only from here. Unset, Playwright's own default (half the cores) stands (mw-6ww.175.69).
  workers: process.env.JOBS ? Number(process.env.JOBS) : undefined,
  // One more run, on a fresh browser, for a test whose page setup the watch stopped because the page's target detached
  // (mw-gq6.946); every other failure is marked not to be retried by the watch, so it fails once, as it always did.
  retries: 1,
  // The second reporter counts the tests run again for a detached page, for the last line of `npm run shots` (mw-6ww.175.61).
  reporter: [['list'], ['./tests/support/detached-retries-reporter.ts']],
  use: {
    baseURL: PREVIEW_BASE_URL,
    trace: 'retain-on-failure',
  },
  // channel: 'chromium' uses the full Chromium browser build rather than Playwright's
  // default headless-shell binary, which this host does not have installed at all.
  projects: [
    {
      name: 'chromium',
      ...timing,
      use: { ...devices['Desktop Chrome'], channel: 'chromium', launchOptions: { env: browserEnv } },
    },
    // Used only by `npm run shots` (--project=shots): every e2e spec's screenshot
    // (tests/e2e/shot.ts) at the size scripts/run-shots.mjs is on (SHOT_SIZE), else a 390px iPhone width.
    {
      name: 'shots',
      ...timing,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chromium',
        viewport: shotSize() ?? { width: 390, height: 844 },
        launchOptions: { env: browserEnv },
      },
      // The run after every landing, which publishes the shots, meets the host at its busiest: a worker starved while it
      // set a page up outran the preset's 60 s ("setting up page", key-vault, mw-gq6.684). Twice the preset's test budget.
      timeout: 2 * playwrightTimeouts.timeout,
      // A loaded host (swapping, likely) stalled every page at once for about 40 s, so tests of 1 to 9 s took 40 to 49 s
      // and a good story's gate was refused on the preset's 20 s (mw-06ggew.47). A met wait ends at once, so a passing
      // run is no slower. A spec's own shorter timeout wins over this: give one only where it means it.
      expect: { ...playwrightTimeouts.expect, timeout: 60_000 },
    },
  ],
  webServer: {
    // Through the guard, so the server and what it started end with the run, Ctrl+C and timeout included.
    command: `node scripts/preview-guard.mjs ${PREVIEW_PORT} -- npm run preview -- --port ${PREVIEW_PORT} --strictPort`,
    url: PREVIEW_BASE_URL,
    reuseExistingServer: reuseExistingPreview(),
    timeout: 60_000,
  },
});
