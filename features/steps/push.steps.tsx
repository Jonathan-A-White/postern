// features/steps/push.steps.tsx — runs features/push.feature under vitest via
// @amiceli/vitest-cucumber. AC-1..4 exercise src/push/classOptions.ts directly
// (the same pure function src/sw.ts's push handler calls); AC-5/AC-6 exercise
// src/services/push.ts with Notification, navigator.serviceWorker, and fetch
// stubbed, since jsdom implements none of the Push API.
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { PrivateKey, Utils } from '@bsv/sdk';
import { notificationSpecForClass } from '../../src/push/classOptions';
import type { NotificationSpec } from '../../src/push/classOptions';
import { subscribeToPush } from '../../src/services/push';
import type { MessageClass } from '../../src/data/db';
import { challengeResponse, isChallengeRequest, receivedRequest, verifiesV2, type ReceivedRequest } from '../../tests/support/challenge-fetch';

const PUBLIC_KEY_HEX = 'aa'.repeat(33);
const FAKE_SUBSCRIPTION_JSON = { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } };
const UNLOCKED_KEY = PrivateKey.fromRandom();
const UNLOCKED_MASTER_KEY = new Uint8Array(Utils.toArray(UNLOCKED_KEY.toHex(), 'hex'));

function installNotificationMock(permission: NotificationPermission): void {
  Object.defineProperty(window, 'Notification', {
    value: { requestPermission: vi.fn(async () => permission) },
    configurable: true,
    writable: true,
  });
}

function installServiceWorkerMock(): void {
  Object.defineProperty(navigator, 'serviceWorker', {
    value: {
      ready: Promise.resolve({
        pushManager: {
          getSubscription: vi.fn(async () => null),
          subscribe: vi.fn(async () => ({ toJSON: () => FAKE_SUBSCRIPTION_JSON })),
        },
      }),
    },
    configurable: true,
    writable: true,
  });
}

let vapidKeyFetched: boolean;
let subscribeBody: unknown;
let authHeaders: string[];
let receivedRequests: ReceivedRequest[];

function installFetchMock(options: { unauthorized?: boolean } = {}) {
  vapidKeyFetched = false;
  subscribeBody = null;
  authHeaders = [];
  receivedRequests = [];
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (isChallengeRequest(url)) return challengeResponse();
    const auth = new Headers(init?.headers).get('Authorization');
    if (auth) {
      authHeaders.push(auth);
      receivedRequests.push(receivedRequest(input, init));
    }
    if (options.unauthorized) return new Response(JSON.stringify({ error: 'no licence held' }), { status: 401 });
    if (url.endsWith('/push/vapid-public-key')) {
      vapidKeyFetched = true;
      return new Response(JSON.stringify({ publicKey: 'server-vapid-public-key' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/push/subscribe')) {
      subscribeBody = JSON.parse(String(init?.body));
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

const feature = await loadFeature('features/push.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('mw-gq6.251: a message\'s notification shows the title and first words the push carried', ({ Given, Then, And }) => {
    let spec: NotificationSpec;

    Given('a pushed message titled "Message in general" with the words "Closing six now..."', () => {
      spec = notificationSpecForClass('message', 'direct:ab', undefined, { title: 'Message in general', body: 'Closing six now...' });
    });

    Then('the notification is titled "Message in general" and its body is "Closing six now..."', () => {
      expect(spec.title).toBe('Message in general');
      expect(spec.options.body).toBe('Closing six now...');
    });

    And('a pushed message with neither is titled "Message" with no body', () => {
      const bare = notificationSpecForClass('message', 'direct:ab', undefined, {});
      expect(bare.title).toBe('Message');
      expect(bare.options.body).toBeUndefined();
    });
  });

  Scenario('AC-1: decision-needed vibrates and stays until dismissed', ({ Given, Then }) => {
    let spec: NotificationSpec;

    Given('a pushed record of class "decision-needed"', () => {
      spec = notificationSpecForClass('decision-needed' as MessageClass, 'tx1');
    });

    Then('the notification vibrates and requires interaction to dismiss', () => {
      expect(spec.options.vibrate).toBeDefined();
      expect(spec.options.requireInteraction).toBe(true);
    });
  });

  Scenario("AC-2: landing is a normal alert whose repeats replace each other", ({ Given, Then }) => {
    let spec: NotificationSpec;

    Given('a pushed record of class "landing"', () => {
      spec = notificationSpecForClass('landing' as MessageClass, 'tx1');
    });

    Then('the notification is tagged "landing" so a repeat replaces it', () => {
      expect(spec.options.tag).toBe('landing');
      expect(spec.options.renotify).toBeFalsy();
    });
  });

  Scenario('AC-3: alarm is loud, insistent, and re-alerts on repeat', ({ Given, Then }) => {
    let spec: NotificationSpec;

    Given('a pushed record of class "alarm"', () => {
      spec = notificationSpecForClass('alarm' as MessageClass, 'tx1');
    });

    Then('the notification vibrates, requires interaction, and renotifies on repeat', () => {
      expect(spec.options.vibrate).toBeDefined();
      expect(spec.options.requireInteraction).toBe(true);
      expect(spec.options.renotify).toBe(true);
    });
  });

  Scenario('AC-4: message is a quiet, watch-friendly buzz', ({ Given, Then }) => {
    let spec: NotificationSpec;

    Given('a pushed record of class "message"', () => {
      spec = notificationSpecForClass('message' as MessageClass, 'tx1');
    });

    Then('the notification is a soft buzz that does not require interaction', () => {
      expect(spec.options.vibrate).toBeDefined();
      expect(spec.options.requireInteraction).toBeFalsy();
    });
  });

  Scenario('AC-5: subscribing posts the subscription', ({ Given, When, Then, And }) => {
    let thrown: Error | null;

    Given('notification permission will be granted', () => {
      installNotificationMock('granted');
      installServiceWorkerMock();
      vi.stubGlobal('fetch', installFetchMock());
    });

    When('this phone subscribes to push', async () => {
      thrown = null;
      try {
        await subscribeToPush({ publicKeyHex: PUBLIC_KEY_HEX });
      } catch (err) {
        thrown = err as Error;
      }
    });

    Then("the backend's VAPID key is fetched", () => {
      expect(thrown).toBeNull();
      expect(vapidKeyFetched).toBe(true);
    });

    And("the subscription is posted with this phone's public key", () => {
      expect(subscribeBody).toEqual({ pubkey: PUBLIC_KEY_HEX, subscription: FAKE_SUBSCRIPTION_JSON });
    });
  });

  Scenario('AC-6: a denied permission does not subscribe', ({ Given, When, Then }) => {
    let thrown: Error | null;

    Given('notification permission will be denied', () => {
      installNotificationMock('denied');
      installServiceWorkerMock();
      vi.stubGlobal('fetch', installFetchMock());
    });

    When('this phone subscribes to push', async () => {
      thrown = null;
      try {
        await subscribeToPush({ publicKeyHex: PUBLIC_KEY_HEX });
      } catch (err) {
        thrown = err as Error;
      }
    });

    Then('no subscription is posted', () => {
      expect(thrown).not.toBeNull();
      expect(subscribeBody).toBeNull();
    });
  });

  Scenario('mw-f758y.22.2 AC1: subscribing with an unlocked key signs the challenge on every call', ({ Given, When, Then }) => {
    Given('notification permission will be granted and a key is unlocked', () => {
      installNotificationMock('granted');
      installServiceWorkerMock();
      vi.stubGlobal('fetch', installFetchMock());
    });

    When('this phone subscribes to push', async () => {
      await subscribeToPush({ publicKeyHex: PUBLIC_KEY_HEX, unlockedKey: UNLOCKED_MASTER_KEY });
    });

    Then('both calls carried a signed proof of the unlocked key', async () => {
      expect(authHeaders).toHaveLength(2);
      for (const [i, header] of authHeaders.entries()) {
        const match = header.match(/^Postern2 ([0-9a-f]+):([0-9a-f]+):([0-9a-f]+)$/);
        expect(match).not.toBeNull();
        expect(match![1]).toBe(UNLOCKED_KEY.toPublicKey().toString());
        expect(await verifiesV2(header, receivedRequests[i])).toBe(true);
      }
    });
  });

  Scenario('mw-f758y.22.2 AC2: a 401 while subscribing shows "Licence required"', ({ Given, And, When, Then }) => {
    let thrown: Error | null;

    Given('notification permission will be granted and a key is unlocked', () => {
      installNotificationMock('granted');
      installServiceWorkerMock();
    });

    And('the backend answers every proved call with 401', () => {
      vi.stubGlobal('fetch', installFetchMock({ unauthorized: true }));
    });

    When('this phone subscribes to push', async () => {
      thrown = null;
      try {
        await subscribeToPush({ publicKeyHex: PUBLIC_KEY_HEX, unlockedKey: UNLOCKED_MASTER_KEY });
      } catch (err) {
        thrown = err as Error;
      }
    });

    Then('subscribing fails with "Licence required"', () => {
      expect(thrown?.message).toBe('Licence required');
    });
  });

  Scenario("mw-ft7ivqi: subscribing gives up when the app's worker is never ready", ({ Given, When, Then }) => {
    let said: string | undefined;
    let reached: Promise<void>;

    Given("notification permission will be granted and the app's worker is never ready", () => {
      installNotificationMock('granted');
      vi.stubGlobal('fetch', installFetchMock());
      reached = new Promise((reach) => {
        Object.defineProperty(navigator, 'serviceWorker', {
          value: {
            get ready() {
              reach();
              return new Promise(() => undefined);
            },
          },
          configurable: true,
          writable: true,
        });
      });
    });

    When('this phone subscribes to push and ten seconds pass', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      void subscribeToPush({ publicKeyHex: PUBLIC_KEY_HEX }).catch((err: Error) => {
        said = err.message;
      });
      await reached;
      await vi.advanceTimersByTimeAsync(10_000);
      vi.useRealTimers();
    });

    Then('subscribing fails with {string}', (_c, text: string) => {
      expect(said).toBe(text);
    });
  });

  const SERVICE_SILENT = 'Your phone’s notification service did not answer. Try again in a moment.';

  /** A push service that answers only when `answer` is called, and the app's try at subscribing to it. */
  function silentService() {
    const late = { endpoint: 'https://push.example/late', unsubscribe: vi.fn(async () => true) };
    const run = { late, answer: () => {}, said: undefined as string | undefined };
    let reach!: () => void;
    const reached = new Promise<void>((resolve) => {
      reach = resolve;
    });
    const install = () => {
      installNotificationMock('granted');
      vi.stubGlobal('fetch', installFetchMock());
      const subscribe = () =>
        new Promise((resolve) => {
          run.answer = () => resolve(late);
          reach();
        });
      Object.defineProperty(navigator, 'serviceWorker', {
        value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => null, subscribe } }) },
        configurable: true,
        writable: true,
      });
    };
    const subscribeAndWait = async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      void subscribeToPush({ publicKeyHex: PUBLIC_KEY_HEX }).catch((err: Error) => {
        run.said = err.message;
      });
      await reached;
      await vi.advanceTimersByTimeAsync(30_000);
      vi.useRealTimers();
    };
    return { run, install, subscribeAndWait };
  }

  Scenario("mw-ezd6y6w AC-1: subscribing gives up when the phone's notification service never answers", ({ Given, When, Then, And }) => {
    const { run, install, subscribeAndWait } = silentService();

    Given('notification permission will be granted and the notification service is silent', install);
    When('this phone subscribes to push and thirty seconds pass', subscribeAndWait);
    Then('subscribing fails with {string}', (_c, text: string) => {
      expect(text).toBe(SERVICE_SILENT);
      expect(run.said).toBe(text);
    });
    And('no subscription is posted', () => {
      expect(subscribeBody).toBeNull();
    });
  });

  Scenario('mw-ezd6y6w AC-2: a subscription that comes after the app gave up is taken down', ({ Given, When, And, Then }) => {
    const { run, install, subscribeAndWait } = silentService();

    Given('notification permission will be granted and the notification service is silent', install);
    When('this phone subscribes to push and thirty seconds pass', subscribeAndWait);
    And('the notification service answers after all', () => {
      run.answer();
    });
    Then('the late subscription is cancelled', async () => {
      await vi.waitFor(() => expect(run.late.unsubscribe).toHaveBeenCalledOnce());
    });
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});
