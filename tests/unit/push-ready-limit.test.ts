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
const SERVICE_SILENT = 'Your phone’s notification service did not answer. Try again in a moment.';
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

/** How many times the backend was sent a subscription. */
function subscriptionsPosted(): number {
  return vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/push/subscribe')).length;
}

/** A subscription as the browser hands one out. */
function subscriptionAt(endpoint: string) {
  return { endpoint, unsubscribe: vi.fn(async () => true), toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }) };
}

/** The app's own registration with a push service that answers only when the test says: `answer[n]` settles the nth subscribe. */
function silentPushService() {
  const { registrations } = installPushRegistrations();
  const { pushManager } = registrations[0];
  const answer: ((subscription: ReturnType<typeof subscriptionAt>) => void)[] = [];
  const { reached, reach } = signal();
  pushManager.subscribe.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer.push(resolve);
        reach();
      }),
  );
  return { pushManager, answer, reached };
}

/** A first try the app has given up on, the push service still silent. */
async function gaveUp(service: ReturnType<typeof silentPushService>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const outcome = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER }));
  await service.reached;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(outcome.said).toBe(SERVICE_SILENT);
}

describe('mw-ezd6y6w AC-1: subscribeToPush gives up on a silent browser', () => {
  it("rejects after 10 s when a second account's register never settles", async () => {
    await addAccount({ id: '2', name: 'Luke', backendUrl: 'https://luke.example/api' });
    const { reached, reach } = signal();
    install({
      ready: Promise.resolve({ active: { scriptURL: 'https://postern.allmymind.org/sw.js' } }),
      register: vi.fn(() => {
        reach();
        return new Promise(() => undefined);
      }),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const outcome = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER, accountId: '2' }));
    await reached;
    await vi.advanceTimersByTimeAsync(9_999);
    expect(outcome.said).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.said).toBe(NOT_READY);
  });

  it('rejects after 30 s when subscribe never settles, and tells the backend nothing', async () => {
    const service = silentPushService();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const outcome = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER }));
    await service.reached;
    await vi.advanceTimersByTimeAsync(29_999);
    expect(outcome.said).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.said).toBe(SERVICE_SILENT);
    expect(subscriptionsPosted()).toBe(0);
  });
});

describe('mw-ezd6y6w AC-2: a subscription that comes after the app gave up', () => {
  it('is unsubscribed where the browser held none before', async () => {
    const service = silentPushService();
    await gaveUp(service);

    const late = subscriptionAt('https://push.example/late');
    service.answer[0](late);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.unsubscribe).toHaveBeenCalledOnce();
    expect(subscriptionsPosted()).toBe(0);
  });

  it('is left alone where the browser held one before', async () => {
    const service = silentPushService();
    const held = subscriptionAt('https://push.example/held');
    service.pushManager.getSubscription.mockResolvedValue(held);
    await gaveUp(service);

    service.answer[0](held);
    await vi.advanceTimersByTimeAsync(0);
    expect(held.unsubscribe).not.toHaveBeenCalled();
  });

  it('is left alone where a second try has since had it and told the backend', async () => {
    const service = silentPushService();
    await gaveUp(service);

    // The browser gives a second try the same subscription.
    const same = subscriptionAt('https://push.example/retried');
    const second = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER }));
    await vi.waitFor(() => expect(service.answer).toHaveLength(2));
    service.answer[1](same);
    await vi.waitFor(() => expect(second.said).toBe('subscribed'));
    service.answer[0](same);
    await vi.advanceTimersByTimeAsync(0);
    expect(same.unsubscribe).not.toHaveBeenCalled();
  });

  it('is left alone while a second try is still waiting for it', async () => {
    const service = silentPushService();
    await gaveUp(service);

    const same = subscriptionAt('https://push.example/awaited');
    const second = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER }));
    await vi.waitFor(() => expect(service.answer).toHaveLength(2));
    service.answer[0](same);
    await vi.advanceTimersByTimeAsync(0);
    expect(same.unsubscribe).not.toHaveBeenCalled();
    service.answer[1](same);
    await vi.waitFor(() => expect(second.said).toBe('subscribed'));
  });

  it("is unsubscribed though another account's try is still waiting on its own registration", async () => {
    await addAccount({ id: '2', name: 'Luke', backendUrl: 'https://luke.example/api' });
    const service = silentPushService();
    await gaveUp(service);

    const { reached, reach } = signal();
    const luke = {
      active: {},
      pushManager: {
        getSubscription: async () => null,
        subscribe: () => {
          reach();
          return new Promise(() => undefined);
        },
      },
    };
    vi.mocked(navigator.serviceWorker.register).mockResolvedValueOnce(luke as unknown as ServiceWorkerRegistration);
    watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER, accountId: '2' }));
    await reached;

    const late = subscriptionAt('https://push.example/first-account');
    service.answer[0](late);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.unsubscribe).toHaveBeenCalledOnce();
  });
});

/** The browser holds `late` once it has answered, until an unsubscribe of it gets through: the first one does `firstTry`. */
function comeLate(service: ReturnType<typeof silentPushService>, endpoint: string, firstTry: () => Promise<boolean>) {
  const late = subscriptionAt(endpoint);
  let held: typeof late | null = late;
  late.unsubscribe.mockImplementation(async () => {
    held = null;
    return true;
  });
  late.unsubscribe.mockImplementationOnce(firstTry);
  service.pushManager.getSubscription.mockImplementation(async () => held);
  service.answer[0](late);
  return late;
}

describe('mw-uir710e AC-6: a late subscription is taken back though the first unsubscribe fails', () => {
  it('is unsubscribed by a second try where the first is refused', async () => {
    const service = silentPushService();
    await gaveUp(service);

    const late = comeLate(service, 'https://push.example/refused-once', () => Promise.reject(new Error('AbortError')));
    await vi.advanceTimersByTimeAsync(0);
    expect(late.unsubscribe).toHaveBeenCalledTimes(2);
    expect(await push.isPushSubscribed('1')).toBe(false);
  });

  it('is unsubscribed by a second try where the first never answers', async () => {
    const service = silentPushService();
    await gaveUp(service);

    const late = comeLate(service, 'https://push.example/silent-once', () => new Promise<boolean>(() => undefined));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(late.unsubscribe).toHaveBeenCalledTimes(2);
    expect(await push.isPushSubscribed('1')).toBe(false);
  });

  it('is not tried again where a later try has had it in the meantime', async () => {
    const service = silentPushService();
    await gaveUp(service);

    const late = comeLate(service, 'https://push.example/taken-meanwhile', () => new Promise<boolean>(() => undefined));
    await vi.advanceTimersByTimeAsync(0);
    const second = watch(push.subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER }));
    await vi.waitFor(() => expect(service.answer).toHaveLength(2));
    service.answer[1](late);
    await vi.waitFor(() => expect(second.said).toBe('subscribed'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(late.unsubscribe).toHaveBeenCalledOnce();
  });
});

describe('mw-uir710e AC-7: isPushSubscribed gives up on a browser that never answers', () => {
  /** What isPushSubscribed('1') has answered `ms` later: undefined while it is still waiting. */
  async function answeredAfter(ms: number): Promise<boolean | undefined> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let answered: boolean | undefined;
    void push.isPushSubscribed('1').then((on) => {
      answered = on;
    });
    await vi.advanceTimersByTimeAsync(ms);
    return answered;
  }

  it('answers false when getSubscription never settles', async () => {
    const { registrations } = installPushRegistrations();
    registrations[0].pushManager.getSubscription.mockImplementation(() => new Promise(() => undefined));
    expect(await answeredAfter(30_000)).toBe(false);
  });

  it('answers false when getRegistration never settles', async () => {
    installPushRegistrations();
    vi.mocked(navigator.serviceWorker.getRegistration).mockImplementation(() => new Promise(() => undefined));
    expect(await answeredAfter(10_000)).toBe(false);
  });
});
