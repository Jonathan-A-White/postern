// features/steps/app-update.steps.tsx — runs features/app-update.feature under vitest via
// @amiceli/vitest-cucumber: the real update logic (pwa-kit/app-update) and banner on a
// fake service worker container (tests/support/fake-registration.ts).
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { startAppUpdates, TAKE_OVER_PATIENCE_MS, UPDATE_CHECK_EVERY_MS } from 'pwa-kit/app-update';
import { UpdateBanner } from '../../src/cockpit/UpdateBanner';
import { updateOptions } from '../../src/services/whatsNew';
import { fakeSetup, fakeWorker, type FakeSetup, type FakeWorker } from '../../tests/support/fake-registration';

const feature = await loadFeature('features/app-update.feature');

describeFeature(feature, ({ Scenario, BeforeEachScenario, AfterEachScenario }) => {
  let setup: FakeSetup;
  let waiting: FakeWorker | undefined;
  let stop: (() => void) | undefined;

  function open(withWaiting: boolean) {
    cleanup();
    waiting = withWaiting ? fakeWorker() : undefined;
    setup = fakeSetup({ waiting });
    stop = startAppUpdates({ container: setup.container, registration: setup.registration, reload: setup.reload }).stop;
    render(<UpdateBanner />);
  }

  /** Opens with Postern's own judge (updateOptions) over a `fetch` that answers as `answer` says. */
  function openJudged(answer: (signal?: AbortSignal | null) => Promise<Response>) {
    cleanup();
    vi.stubGlobal('fetch', (_url: unknown, init?: RequestInit) => answer(init?.signal));
    waiting = fakeWorker();
    setup = fakeSetup({ waiting });
    stop = startAppUpdates({ container: setup.container, registration: setup.registration, reload: setup.reload }, updateOptions()).stop;
    render(<UpdateBanner />);
  }

  /** A server that says nothing: the request ends only if the app aborts it, as a browser's does. */
  const silent = (signal?: AbortSignal | null) =>
    new Promise<Response>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

  /** Headers come at once and the body never does. */
  const stalled = async () => new Response(new ReadableStream());

  async function pass(ms: number) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  }

  BeforeEachScenario(() => void vi.useFakeTimers());
  AfterEachScenario(() => {
    stop?.();
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // A tap an earlier scenario left is not the next one's.
    sessionStorage.clear();
  });
  afterAll(() => cleanup());

  Scenario('AC-1: a worker waiting behind the one in control shows Update ready, tap to reload', ({ Given, Then }) => {
    Given('Postern is open on a phone whose service worker has a newer build waiting', () => open(true));
    Then('the update banner reads "Update ready, tap to reload"', () => {
      expect(screen.getByRole('button', { name: 'Update ready, tap to reload' })).toBeEnabled();
    });
  });

  Scenario('AC-2: no waiting worker shows no banner', ({ Given, Then }) => {
    Given('Postern is open on a phone with nothing waiting', () => open(false));
    Then('there is no update banner', () => {
      expect(screen.queryByText('Update ready, tap to reload')).toBeNull();
    });
  });

  Scenario('AC-3: the tap tells the waiting worker to take over and the page reloads once when it has', ({ Given, When, Then, And }) => {
    Given('Postern is open on a phone whose service worker has a newer build waiting', () => open(true));
    When('he taps the update banner', () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update ready, tap to reload' }));
    });
    Then('the waiting worker is sent SKIP_WAITING', () => {
      expect(waiting!.postMessage).toHaveBeenCalledTimes(1);
      expect(waiting!.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });
    And('the banner goes dead and says "Updating…"', () => {
      expect(screen.getByRole('button', { name: 'Updating…' })).toBeDisabled();
    });
    When('the new worker takes control twice over', () => {
      act(() => {
        setup.controllerChanges();
        setup.controllerChanges();
      });
    });
    Then('the page has reloaded exactly once', () => {
      expect(setup.reload).toHaveBeenCalledTimes(1);
    });
  });

  Scenario('mw-he81zu AC-5: a build that has not taken over within the patience loads anyway, once', ({ Given, When, Then, And }) => {
    Given('Postern is open on a phone whose service worker has a newer build waiting', () => open(true));
    When('he taps the update banner', () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update ready, tap to reload' }));
    });
    And('the new worker does not take over for 10 seconds', () => {
      act(() => void vi.advanceTimersByTime(TAKE_OVER_PATIENCE_MS));
    });
    Then('the page has reloaded exactly once', () => {
      expect(setup.reload).toHaveBeenCalledTimes(1);
    });
  });

  Scenario('AC-4: the app looks for an update on start, on return to the foreground and every 30 minutes', ({ Given, When, Then }) => {
    Given('Postern is open on a phone with nothing waiting', () => open(false));
    Then('it has looked for an update once', () => {
      expect(setup.registration.update).toHaveBeenCalledTimes(1);
    });
    When('the phone brings Postern back to the foreground', () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    Then('it has looked for an update twice', () => {
      expect(setup.registration.update).toHaveBeenCalledTimes(2);
    });
    When('30 minutes pass', () => void vi.advanceTimersByTime(UPDATE_CHECK_EVERY_MS));
    Then('it has looked for an update 3 times', () => {
      expect(setup.registration.update).toHaveBeenCalledTimes(3);
    });
  });

  Scenario('mw-mr4xgrw.108 AC-1: a tap the old version will not let go of says to close the app and open it again', ({ Given, When, Then, And }) => {
    Given('he tapped Update ready and the page reloaded while the old version would not let go', async () => {
      // Each page is a fresh copy of the kit and the banner; the session storage is what the reload keeps.
      async function loadPage(held: FakeWorker) {
        vi.resetModules();
        const kit = await import('pwa-kit/app-update');
        const banner = await import('../../src/cockpit/UpdateBanner');
        setup = fakeSetup({ waiting: held });
        stop = kit.startAppUpdates({ container: setup.container, registration: setup.registration, reload: setup.reload }).stop;
        render(<banner.UpdateBanner />);
      }
      cleanup();
      const held = fakeWorker();
      await loadPage(held);
      fireEvent.click(screen.getByRole('button', { name: 'Update ready, tap to reload' }));
      act(() => void vi.advanceTimersByTime(TAKE_OVER_PATIENCE_MS));
      expect(setup.reload).toHaveBeenCalledTimes(1);
      stop?.();
      cleanup();
      await loadPage(held);
    });
    Then('the update banner reads "Close the app and open it again to finish the update."', () => {
      expect(screen.getByText('Close the app and open it again to finish the update.')).toBeInTheDocument();
    });
    And('the update banner has no button', () => {
      expect(screen.queryByRole('button')).toBeNull();
    });
    When('the new worker takes control at last', () => {
      act(() => setup.controllerChanges());
    });
    Then('the page reloads once more and there is no update banner', () => {
      expect(setup.reload).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('Close the app and open it again to finish the update.')).toBeNull();
    });
  });

  Scenario('mw-wn2cic4 AC-1: a server that never answers for the changelog still gets Update ready', ({ Given, When, Then }) => {
    Given('a newer build is waiting and the server never answers for its changelog', () => openJudged(silent));
    Then('there is no update banner yet', async () => {
      await pass(0);
      expect(screen.queryByText('Update ready, tap to reload')).toBeNull();
    });
    When('10 seconds pass', () => pass(10_000));
    Then('the update banner reads "Update ready, tap to reload"', () => {
      expect(screen.getByRole('button', { name: 'Update ready, tap to reload' })).toBeEnabled();
    });
  });

  Scenario('mw-wn2cic4 AC-2: a changelog that begins to arrive and then stalls still gets Update ready', ({ Given, When, Then }) => {
    Given('a newer build is waiting and its changelog begins to arrive and then stalls', () => openJudged(stalled));
    Then('there is no update banner yet', async () => {
      await pass(0);
      expect(screen.queryByText('Update ready, tap to reload')).toBeNull();
    });
    When('30 seconds pass', () => pass(30_000));
    Then('the update banner reads "Update ready, tap to reload"', () => {
      expect(screen.getByRole('button', { name: 'Update ready, tap to reload' })).toBeEnabled();
    });
  });
});
