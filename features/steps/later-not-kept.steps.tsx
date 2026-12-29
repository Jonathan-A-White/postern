// features/steps/later-not-kept.steps.tsx — runs features/later-not-kept.feature (mw-06ggew.155): the whole <App />, with
// his Later handed to it as src/sw.ts hands it to an open window. The send is a double; the phone that will not keep
// a Later is one whose settings write rejects.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { App } from '../../src/App';
import { db } from '../../src/data/db';
import { settingsRepo, vaultRepo } from '../../src/data/repositories';
import { lock, setKey } from '../../src/services/keySession';
import { stopLive } from '../../src/services/live';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { NOT_SAVED } from '../../src/ui/writeFailed';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';
import { settlePhone } from '../../tests/support/empty-phone';

const doubles = vi.hoisted(() => ({
  sendCallLater: vi.fn<(ringTxid: string) => Promise<unknown>>(),
}));

vi.mock('../../src/cockpit/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/cockpit/send')>()),
  sendCallLater: doubles.sendCallLater,
}));

const feature = await loadFeature('features/later-not-kept.feature');

const KEY = new Uint8Array(32).fill(7);
const RINGS = ['direct:ring1', 'direct:ring2', 'direct:ring3'];
const REFUSAL = 'QuotaExceededError: the disk is full';

/** Whatever waits on the phone's answer has run. */
const settle = async () => {
  for (let n = 0; n < 20; n += 1) await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
};

const sent = () => doubles.sendCallLater.mock.calls.map(([ringTxid]) => ringTxid);

let worker: EventTarget;

async function fresh(): Promise<void> {
  cleanup();
  stopLive();
  vi.restoreAllMocks();
  doubles.sendCallLater.mockReset().mockResolvedValue({});
  lock();
  await settle();
  dismissAllToasts();
  window.history.pushState({}, '', '/?v=me');
  await settlePhone();
  await Promise.all([db.session.clear(), db.vault.clear(), db.settings.clear()]);
  await vaultRepo.save({ mode: 'phrase', ciphertext: new ArrayBuffer(48), iv: new Uint8Array(12), salt: new Uint8Array(16), publicKeyHex: '02'.repeat(33) });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request) => (isChallengeRequest(String(url)) ? challengeResponse() : new Response('404 page not found', { status: 404 }))),
  );
  worker = Object.assign(new EventTarget(), { controller: null, getRegistration: async () => undefined, ready: new Promise(() => undefined) });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
}

async function open(): Promise<void> {
  act(() => setKey(KEY));
  render(<App />);
  await screen.findByRole('button', { name: 'Lock now' });
  await settle();
}

function refuseLaters(only?: string): void {
  const real = settingsRepo.addPendingLater.bind(settingsRepo);
  vi.spyOn(settingsRepo, 'addPendingLater').mockImplementation((ringTxid, accountId) =>
    only === undefined || ringTxid === only ? Promise.reject(new Error(REFUSAL)) : real(ringTxid, accountId),
  );
}

async function tapLater(account?: string): Promise<void> {
  await act(async () => {
    worker.dispatchEvent(new MessageEvent('message', { data: { type: 'later', ring_txid: RINGS[0], account } }));
  });
  await settle();
}

async function saidOnce(): Promise<void> {
  const said = `Your Later: ${NOT_SAVED}`;
  await waitFor(() => expect(currentToasts().map((toast) => toast.text)).toEqual([said]));
  expect(screen.getAllByText(said)).toHaveLength(1);
  expect(document.body).not.toHaveTextContent(/QuotaExceededError|disk is full/);
}

describeFeature(feature, ({ Scenario, BeforeEachScenario }) => {
  BeforeEachScenario(fresh);

  afterAll(async () => {
    await fresh();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    vi.unstubAllGlobals();
  });

  Scenario('mw-06ggew.155 AC-1: a Later that fails to send and that the phone will not keep is said once', ({ Given, When, Then }) => {
    Given('Postern is open and unlocked, the Later cannot be sent and the phone will not keep it', async () => {
      doubles.sendCallLater.mockRejectedValue(new Error('offline'));
      await open();
      refuseLaters();
    });
    When('he taps Later on a ring', () => tapLater());
    Then('NOT_SAVED is shown once', async () => {
      await saidOnce();
      expect(sent()).toEqual([RINGS[0]]);
    });
  });

  Scenario('mw-06ggew.155 AC-2: a Later of another account that its store refuses is said once', ({ Given, When, Then, And }) => {
    Given('Postern is open and unlocked and the phone will not keep a Later', async () => {
      await open();
      refuseLaters();
    });
    When('he taps Later on a ring of another account', () => tapLater('another'));
    Then('NOT_SAVED is shown once', saidOnce);
    And('nothing was sent', () => {
      expect(sent()).toEqual([]);
    });
  });

  Scenario('mw-06ggew.155 AC-3: one waiting Later that is neither sent nor kept does not lose the others', ({ Given, When, Then, And }) => {
    Given('three Laters wait and the first can be neither sent nor kept', async () => {
      for (const ring of RINGS) await settingsRepo.addPendingLater(ring);
      doubles.sendCallLater.mockImplementation(async (ringTxid) => {
        if (ringTxid === RINGS[0]) throw new Error('offline');
        return {};
      });
      refuseLaters(RINGS[0]);
    });
    When('Postern is opened and unlocked', open);
    Then('the other two are sent, once each', async () => {
      await waitFor(() => expect(sent()).toEqual(RINGS));
      expect(await settingsRepo.takePendingLaters()).toEqual([]);
    });
    And('NOT_SAVED is shown once', saidOnce);
  });
});
