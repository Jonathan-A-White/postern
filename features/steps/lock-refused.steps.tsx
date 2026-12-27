// features/steps/lock-refused.steps.tsx — runs features/lock-refused.feature (mw-06ggew.146): the real Me screen over
// the real session store (fake-indexeddb). The phone that refuses the delete is one whose session store still reads
// but rejects every delete, as a full or failing disk does, so the wrapped key stays where it was.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { MeScreen } from '../../src/cockpit/MeScreen';
import { db } from '../../src/data/db';
import { sessionRepo } from '../../src/data/repositories';
import { lock, setKey } from '../../src/services/keySession';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';

const KEY = new Uint8Array(32).fill(7);
const SAID = 'Locked here, but this phone could not forget the key. Opening the app again today may not ask for your fingerprint.';
const REFUSAL = 'QuotaExceededError: the disk is full';

const feature = await loadFeature('features/lock-refused.feature');

/** Whatever waits on the phone's answer has run. */
const settle = async () => {
  for (let n = 0; n < 20; n += 1) await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
};

const kept = () => db.session.get('daily');

let refusal: { mockRestore(): void } | undefined;
function refuseDeletes(): void {
  refusal = vi.spyOn(sessionRepo, 'clear').mockRejectedValue(new Error(REFUSAL));
}

async function unlock(): Promise<void> {
  act(() => setKey(KEY));
  await waitFor(async () => expect(await kept()).toBeDefined());
}

let shown: ReturnType<typeof render>;

async function open(refusing: boolean): Promise<void> {
  await unlock();
  if (refusing) refuseDeletes();
  shown = render(<MeScreen />);
}

async function tapLock(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
  await settle();
}

async function tapLockAndSeeItDeleted(): Promise<void> {
  await tapLock();
  await waitFor(async () => expect(await kept()).toBeUndefined());
  await settle();
}

const state = () => within(screen.getByRole('region', { name: 'Key' }));

async function fresh(): Promise<void> {
  cleanup();
  refusal = undefined;
  vi.restoreAllMocks();
  lock();
  await settle();
  dismissAllToasts();
  await db.session.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request) => (isChallengeRequest(String(url)) ? challengeResponse() : new Response('404 page not found', { status: 404 }))),
  );
}

describeFeature(feature, ({ Scenario, BeforeEachScenario }) => {
  BeforeEachScenario(fresh);

  afterAll(async () => {
    await fresh();
    vi.unstubAllGlobals();
  });

  const locked = () => {
    expect(state().getByText('Locked')).toBeInTheDocument();
    expect(state().queryByText('Unlocked')).not.toBeInTheDocument();
  };
  const nothingSaid = () => {
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(currentToasts()).toEqual([]);
  };

  Scenario('mw-06ggew.146 AC-2: a Lock the phone refuses still locks, and says the key was not forgotten', ({ Given, When, Then, And }) => {
    Given('the Me screen is open, unlocked, on a phone that refuses to delete the kept key', () => open(true));
    When('he taps Lock now', tapLock);
    Then('State reads Locked', locked);
    And("one alert says the phone could not forget the key, with none of the error's words", async () => {
      await waitFor(() => expect(state().getByRole('alert')).toHaveTextContent(SAID));
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(document.body).not.toHaveTextContent(/QuotaExceededError|disk is full/);
      // It is on the screen, so it is not toasted as well.
      expect(currentToasts()).toEqual([]);
      // What the line is about: the wrapped key is still on the phone.
      expect(await kept()).toBeDefined();
    });
  });

  Scenario('mw-06ggew.146 AC-2: a Lock that is written shows no line', ({ Given, When, Then, And }) => {
    Given('the Me screen is open and unlocked', () => open(false));
    When('he taps Lock now and the kept key is deleted', tapLockAndSeeItDeleted);
    Then('State reads Locked', locked);
    And('no alert and no toast is shown', nothingSaid);
  });

  Scenario('mw-06ggew.146: the line goes away when he unlocks, and a Lock that is written brings none back', ({ Given, When, Then, And }) => {
    Given('the Me screen is open, unlocked, on a phone that refuses to delete the kept key', () => open(true));
    When('he taps Lock now', tapLock);
    And('he unlocks again', async () => {
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(SAID));
      await unlock();
      await settle();
    });
    Then('no alert and no toast is shown', nothingSaid);
    When('the phone deletes again and he taps Lock now and the kept key is deleted', async () => {
      refusal?.mockRestore();
      await tapLockAndSeeItDeleted();
    });
    Then('State reads Locked', locked);
    And('no alert and no toast is shown', nothingSaid);
  });

  Scenario('mw-06ggew.146: once the Me screen is gone, a toast says it', ({ Given, When, Then }) => {
    Given('the Me screen is open, unlocked, on a phone that refuses to delete the kept key', () => open(true));
    // As the app does (src/App.tsx): with no key the Me screen gives way to the door, before the phone has answered.
    When('he taps Lock now and the Me screen closes before the phone answers', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
      shown.unmount();
      await settle();
    });
    Then("one toast says the phone could not forget the key, with none of the error's words", async () => {
      await waitFor(() => expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text: SAID })]));
    });
  });
});
