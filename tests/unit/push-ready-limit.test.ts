// mw-ft7ivqi: turning notifications on waited for the service worker with no limit, so where none was registered (or a
// new account's never activated) the button stayed busy for ever. Each wait ends after 10 s with the app's own line.
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateKey, Utils } from '@bsv/sdk';
import { MeScreen } from '../../src/cockpit/MeScreen';
import { db } from '../../src/data/db';
import { addAccount, resetAccounts } from '../../src/services/accounts';
import { lock, setKey } from '../../src/services/keySession';
import * as push from '../../src/services/push';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { challengeResponse, isChallengeRequest } from '../support/challenge-fetch';
import { installPushRegistrations } from '../support/push-registrations';

const NOT_READY = 'The app is not ready to receive notifications yet. Try again in a moment.';
const KEY = PrivateKey.fromRandom();
const MASTER = new Uint8Array(Utils.toArray(KEY.toHex(), 'hex'));
const PUBKEY = KEY.toPublicKey().toString();

/** A promise and the call that settles it: the test learns that the app has reached the wait. */
function signal(): { reached: Promise<void>; reach: () => void } {
  let reach!: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  return { reached, reach };
}

/** A serviceWorker whose `ready` never settles, as where no worker is registered. */
function neverReady(reach: () => void) {
  return {
    get ready() {
      reach();
      return new Promise<ServiceWorkerRegistration>(() => undefined);
    },
    getRegistration: async () => undefined,
    getRegistrations: async () => [],
  };
}

function install(serviceWorker: object): void {
  Object.defineProperty(navigator, 'serviceWorker', { value: serviceWorker, configurable: true, writable: true });
}

/** How `work` has ended so far: undefined while it is still waiting. */
function watch(work: Promise<void>): { said?: string } {
  const outcome: { said?: string } = {};
  void work.then(
    () => {
      outcome.said = 'subscribed';
    },
    (err: Error) => {
      outcome.said = err.message;
    },
  );
  return outcome;
}

beforeEach(async () => {
  await resetAccounts();
  await Promise.all([db.settings.clear(), db.view.clear()]);
  dismissAllToasts();
  Object.defineProperty(window, 'Notification', { value: { requestPermission: vi.fn(async () => 'granted'), permission: 'granted' }, configurable: true, writable: true });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.endsWith('/push/vapid-public-key')) return new Response(JSON.stringify({ publicKey: 'server-vapid-public-key' }), { status: 200 });
      return new Response('{}', { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  lock();
  dismissAllToasts();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mw-ft7ivqi AC-1: subscribeToPush gives up on a worker after 10 s', () => {
  it('rejects when serviceWorker.ready never settles', async () => {
    const { reached, reach } = signal();
    install(neverReady(reach));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const outcome = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER }));
    await reached;
    await vi.advanceTimersByTimeAsync(9_999);
    expect(outcome.said).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.said).toBe(NOT_READY);
  });

  it("rejects when a second account's new worker never activates, and takes its statechange listener away", async () => {
    await addAccount({ id: '2', name: 'Luke', backendUrl: 'https://luke.example/api' });
    const { reached, reach } = signal();
    const listeners = new Set<unknown>();
    const installing = {
      state: 'installing',
      addEventListener: vi.fn((_type: string, listener: unknown) => {
        listeners.add(listener);
        reach();
      }),
      removeEventListener: vi.fn((_type: string, listener: unknown) => listeners.delete(listener)),
    };
    install({
      ready: Promise.resolve({ active: { scriptURL: 'https://postern.allmymind.org/sw.js' } }),
      register: vi.fn(async () => ({ active: null, waiting: null, installing })),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const outcome = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER, accountId: '2' }));
    await reached;
    await vi.advanceTimersByTimeAsync(9_999);
    expect(outcome.said).toBeUndefined();
    expect(listeners.size).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.said).toBe(NOT_READY);
    expect(listeners.size).toBe(0);
  });
});

describe('mw-ft7ivqi AC-2: Me, after a worker that is not ready', () => {
  it('says so, lets Turn on be tapped again, and uses a worker that has come by then', async () => {
    vi.spyOn(push, 'pushSupported').mockReturnValue(true);
    vi.spyOn(push, 'isPushSubscribed').mockResolvedValue(false);
    const { reached, reach } = signal();
    install(neverReady(reach));
    setKey(MASTER);
    render(createElement(MeScreen));
    const button = await screen.findByRole('button', { name: 'Turn on' });

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.click(button);
    await reached;
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeDisabled();
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();

    await waitFor(() => expect(currentToasts().map((t) => t.text)).toContain(NOT_READY));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn on' })).toBeEnabled());

    installPushRegistrations();
    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(currentToasts().map((t) => t.text)).toContain('Notifications are on'));
  });
});
