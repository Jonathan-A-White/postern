// features/steps/lock-refused.steps.tsx — runs features/lock-refused.feature (mw-06ggew.146, mw-06ggew.150,
// mw-06ggew.164): the real Me screen, and the whole <App /> with its door and its Key screen, over the real session store (fake-indexeddb). The phone that refuses
// the delete is one whose session store still reads but rejects every delete, as a full or failing disk does, so the
// wrapped key stays where it was.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { App } from '../../src/App';
import { MeScreen } from '../../src/cockpit/MeScreen';
import { db } from '../../src/data/db';
import { sessionRepo, vaultRepo } from '../../src/data/repositories';
import { lock, setKey } from '../../src/services/keySession';
import { stopLive } from '../../src/services/live';
import { createMnemonic, deriveAesKeyFromPhrase, deriveMasterKey, publicKeyHexFromMasterKey, wrapKey } from '../../src/services/vault';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';
import { settlePhone } from '../../tests/support/empty-phone';

const KEY = new Uint8Array(32).fill(7);
const SAID = 'Locked here, but this phone could not forget the key. Opening the app again today may not ask for your fingerprint.';
const REFUSAL = 'QuotaExceededError: the disk is full';

// His key behind a recovery phrase, as a phone with no passkey PRF keeps it: the door unlocks it for real.
const PHRASE = createMnemonic();
const SALT = new Uint8Array(16).fill(3);
const MASTER = await deriveMasterKey(PHRASE);
const WRAPPED = await wrapKey(MASTER, await deriveAesKeyFromPhrase(PHRASE, SALT));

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

/** The whole app on Me, unlocked, on a phone that refuses the delete: Lock now swaps the screen for the door. */
async function openAppRefusing(): Promise<void> {
  await unlock();
  refuseDeletes();
  window.history.pushState({}, '', '/?v=me');
  render(<App />);
  await screen.findByRole('button', { name: 'Lock now' });
}

/** setTimeout is faked from here, so a toast's ten seconds can be made to pass; it still moves with the real clock. */
async function tapLockInApp(): Promise<void> {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  fireEvent.click(await screen.findByRole('button', { name: 'Lock now' }));
  await screen.findByLabelText('Recovery phrase');
  await settle();
}

async function typeAtTheDoor(words: string): Promise<void> {
  fireEvent.change(screen.getByLabelText('Recovery phrase'), { target: { value: words } });
  fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
  await settle();
}

const alerts = () => screen.queryAllByRole('alert').map((alert) => alert.textContent);

/** The whole app on the Key screen, unlocked: Lock mounts that screen again, outside the shell (src/App.tsx). */
async function openKeyScreen(refusing: boolean): Promise<void> {
  await unlock();
  if (refusing) refuseDeletes();
  window.history.pushState({}, '', '/?v=key');
  render(<App />);
  await screen.findByRole('button', { name: 'Lock' });
}

async function tapLockOnKeyScreen(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
  await screen.findByLabelText('Recovery phrase');
  await settle();
}

async function keyScreenSaysIt(): Promise<void> {
  expect(screen.getByRole('heading', { name: 'The key vault' })).toBeInTheDocument();
  await waitFor(() => expect(alerts()).toEqual([SAID]));
  expect(screen.getAllByText(SAID)).toHaveLength(1);
  expect(currentToasts()).toEqual([]);
  expect(document.body).not.toHaveTextContent(/QuotaExceededError|disk is full/);
  expect(await kept()).toBeDefined();
}

/** The line is on the door, once, and nothing else says it. */
function doorSaysIt(): void {
  expect(screen.getByLabelText('Recovery phrase')).toBeInTheDocument();
  expect(alerts()).toEqual([SAID]);
  expect(screen.getAllByText(SAID)).toHaveLength(1);
  expect(currentToasts()).toEqual([]);
  expect(document.body).not.toHaveTextContent(/QuotaExceededError|disk is full/);
}

async function fresh(): Promise<void> {
  cleanup();
  stopLive();
  vi.useRealTimers();
  refusal = undefined;
  vi.restoreAllMocks();
  lock();
  await settle();
  dismissAllToasts();
  window.history.pushState({}, '', '/');
  await settlePhone();
  await Promise.all([db.session.clear(), db.vault.clear(), db.settings.clear()]);
  await vaultRepo.save({ mode: 'phrase', ciphertext: WRAPPED.ciphertext, iv: WRAPPED.iv, salt: SALT, publicKeyHex: publicKeyHexFromMasterKey(MASTER) });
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

  Scenario('mw-06ggew.146: once the Me screen is gone, no toast says it and the line is held', ({ Given, When, Then }) => {
    Given('the Me screen is open, unlocked, on a phone that refuses to delete the kept key', () => open(true));
    // As the app does (src/App.tsx): with no key the Me screen gives way to the door, before the phone has answered.
    When('he taps Lock now and the Me screen closes before the phone answers', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lock now' }));
      shown.unmount();
      await settle();
    });
    Then('no toast says it, and the line is still held to be shown', () => {
      nothingSaid();
      // Held in the session, not by the screen that went: drawn again, it is there. The door's own saying of it is mw-06ggew.150 below.
      render(<MeScreen />);
      expect(state().getByRole('alert')).toHaveTextContent(SAID);
      expect(currentToasts()).toEqual([]);
    });
  });

  Scenario('mw-06ggew.150 AC-1: a Lock the phone refuses is still said on the Unlock door after 15 s, and not toasted', ({ Given, When, Then }) => {
    Given('Postern is open on Me, unlocked, on a phone that refuses to delete the kept key', openAppRefusing);
    When('he taps Lock now in the app', tapLockInApp);
    Then('the Unlock door says the phone could not forget the key, and no toast does', async () => {
      doorSaysIt();
      expect(await kept()).toBeDefined();
    });
    When('15 seconds pass', async () => {
      await act(() => vi.advanceTimersByTimeAsync(15_000));
    });
    Then('the Unlock door still says it, and no toast does', doorSaysIt);
  });

  Scenario('mw-06ggew.150: a try at the door that fails does not take the line away', ({ Given, When, Then, And }) => {
    const WHY = '“nonsense” is not a recovery word.';
    Given('Postern is open on Me, unlocked, on a phone that refuses to delete the kept key', openAppRefusing);
    When('he taps Lock now in the app', tapLockInApp);
    And('he tries words that are not his recovery phrase', () => typeAtTheDoor('nonsense'));
    Then('the door says why the try failed and still says the key was not forgotten', async () => {
      await waitFor(() => expect(alerts()).toEqual([WHY, SAID]));
      // Both are the door's own lines: a toast is an alert too, and gone in ten seconds.
      expect(currentToasts()).toEqual([]);
    });
  });

  Scenario('mw-06ggew.150 AC-2: after he unlocks, a Lock that is written leaves no such line on the door', ({ Given, When, Then, And }) => {
    Given('Postern is open on Me, unlocked, on a phone that refuses to delete the kept key', openAppRefusing);
    When('he taps Lock now in the app', tapLockInApp);
    And('he unlocks at the door with his recovery phrase', async () => {
      await waitFor(() => expect(alerts()).toEqual([SAID]));
      await typeAtTheDoor(PHRASE);
      await screen.findByRole('button', { name: 'Lock now' });
      await waitFor(async () => expect(await kept()).toBeDefined());
      nothingSaid();
    });
    And('the phone deletes again and he taps Lock now in the app', async () => {
      refusal?.mockRestore();
      await tapLockInApp();
      await waitFor(async () => expect(await kept()).toBeUndefined());
      await settle();
    });
    Then('the Unlock door has no line about the key and no toast says it', () => {
      expect(screen.getByLabelText('Recovery phrase')).toBeInTheDocument();
      nothingSaid();
      expect(document.body).not.toHaveTextContent(SAID);
    });
  });

  Scenario('mw-06ggew.164 AC-1: a Lock the phone refuses on the Key screen is said there', ({ Given, When, Then }) => {
    Given('the Key screen is open, unlocked, on a phone that refuses to delete the kept key', () => openKeyScreen(true));
    When('he taps Lock on the Key screen', tapLockOnKeyScreen);
    Then('the Key screen says once, as an alert, that the phone could not forget the key', keyScreenSaysIt);
  });

  Scenario('mw-06ggew.164 AC-2: a Lock on the Key screen that is written shows no line', ({ Given, When, Then }) => {
    Given('the Key screen is open and unlocked', () => openKeyScreen(false));
    When('he taps Lock on the Key screen and the kept key is deleted', async () => {
      await tapLockOnKeyScreen();
      await waitFor(async () => expect(await kept()).toBeUndefined());
      await settle();
    });
    Then('the Key screen is locked with no line about the key', () => {
      expect(screen.getByText('The key is locked.')).toBeInTheDocument();
      nothingSaid();
    });
  });

  Scenario('mw-06ggew.164 AC-3: unlocking on the Key screen takes the line away', ({ Given, When, Then }) => {
    Given('the Key screen is open, unlocked, on a phone that refuses to delete the kept key', () => openKeyScreen(true));
    When('he taps Lock on the Key screen', tapLockOnKeyScreen);
    Then('the Key screen says once, as an alert, that the phone could not forget the key', keyScreenSaysIt);
    When('he unlocks on the Key screen with his recovery phrase', async () => {
      await typeAtTheDoor(PHRASE);
      await screen.findByText('Key unlocked');
      await settle();
    });
    Then('the Key screen is unlocked with no line about the key', () => {
      expect(screen.getByText('Key unlocked')).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(SAID);
      expect(currentToasts()).toEqual([]);
    });
  });
});
