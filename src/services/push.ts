// src/services/push.ts — the 'Notify me' action (Gate.tsx): asks Notification
// permission, subscribes this browser's push manager with the backend's VAPID
// public key (GET /api/push/vapid-public-key, docs/api.md), and posts the
// resulting subscription so the backend can push to it
// (POST /api/push/subscribe).
//
// Each account subscribes with its own backend (mw-9rp4hu.23). A service worker registration holds one subscription, made with
// one VAPID key, so account 1 keeps the app's own registration and every other account has a push-only registration of its
// own (src/push/accountScope.ts); the worker running in it knows which account a push is for by its scope (src/sw.ts).
import { accountsRepo } from '../data/repositories/accounts-repo';
import { FIRST_ACCOUNT_ID } from '../data/db';
import { scopeForAccount } from '../push/accountScope';
import { toast } from '../ui/toastStore';
import { apiFetch } from './apiAuth';
import { onAccountRemoved } from './accounts';
import { API_TIMEOUT_MS, ApiTimeoutError, withTimeout } from './timedFetch';

const NOT_READY = 'The app is not ready to receive notifications yet. Try again in a moment.';
const SERVICE_SILENT = 'Your phone’s notification service did not answer. Try again in a moment.';

/** How long each wait on the service worker may take (pwa-kit's push allows the same). */
const WORKER_LIMIT_MS = 10_000;

/** `work`, rejected with `words` after `ms`. */
function within<T>(work: Promise<T>, ms: number, words: string): Promise<T> {
  return withTimeout(work, false, ms).catch((err) => {
    throw err instanceof ApiTimeoutError ? new Error(words) : err;
  });
}

/** A wait on the service worker: where no worker is registered, `ready` never settles. */
function workerWithin<T>(work: Promise<T>): Promise<T> {
  return within(work, WORKER_LIMIT_MS, NOT_READY);
}

/** A wait on the push manager: subscribe asks the browser's push service over the network. */
function serviceWithin<T>(work: Promise<T>): Promise<T> {
  return within(work, API_TIMEOUT_MS, SERVICE_SILENT);
}

/** Tries at subscribe still waiting in time on each push manager, and how many tries have been given each endpoint in time.
 * The browser gives a second try the same subscription as the first, so neither may take it from under the other. */
const triesWaiting = new WeakMap<PushManager, number>();
const endpointsTaken = new Map<string, number>();

/** Unsubscribes what a try made and the backend was not told of: isPushSubscribed would else say notifications are on.
 * `mine` is how many of the tries given it are the caller's own; it is left alone where another has had it or is waiting
 * for it. Tried once more where the browser refuses or does not answer, and never rejects. */
async function takeBack(pushManager: PushManager, subscription: PushSubscription, mine: 0 | 1): Promise<void> {
  for (let tries = 0; tries < 2; tries += 1) {
    // Asked before each try: a later one may have been given it while the last was waiting.
    if (triesWaiting.get(pushManager) || (endpointsTaken.get(subscription.endpoint) ?? 0) > mine) return;
    try {
      await serviceWithin(subscription.unsubscribe());
      return;
    } catch {
      // tried once more
    }
  }
}

/** pushManager.subscribe, given up on after API_TIMEOUT_MS. A subscription that comes later is taken back, and `giveUp`
 * takes back one that came in time, for a caller that then cannot tell the backend; one the browser held before is left
 * alone either way. */
async function subscribeWithin(
  pushManager: PushManager,
  options: PushSubscriptionOptionsInit,
): Promise<{ subscription: PushSubscription; giveUp: () => Promise<void> }> {
  const held = await serviceWithin(pushManager.getSubscription());
  const coming = pushManager.subscribe(options);
  triesWaiting.set(pushManager, (triesWaiting.get(pushManager) ?? 0) + 1);
  try {
    const subscription = await serviceWithin(coming);
    endpointsTaken.set(subscription.endpoint, (endpointsTaken.get(subscription.endpoint) ?? 0) + 1);
    return { subscription, giveUp: async () => (held ? undefined : takeBack(pushManager, subscription, 1)) };
  } catch (err) {
    if (!held) void coming.then((late) => takeBack(pushManager, late, 0)).catch(() => undefined);
    throw err;
  } finally {
    triesWaiting.set(pushManager, (triesWaiting.get(pushManager) ?? 1) - 1);
  }
}

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64Url.length % 4)) % 4);
  const base64 = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

export interface SubscribeToPushParams {
  /** This phone's own public key (hex) — the vault row's publicKeyHex, the
   * `to` a pushed record's payload must name for this subscription to fire. */
  publicKeyHex: string;
  /** This phone's unlocked raw master key, when a session key is cached — signs
   * the proof docs/api.md's Authentication requires on every /api call. */
  unlockedKey?: Uint8Array;
  /** The account to subscribe: the active one's when omitted. Its backend is called, and `unlockedKey` must be its key. */
  accountId?: string;
  /** The backend to call; the account's own when omitted. */
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

/** The registration an account's pushes come through: the app's own for account 1, else a push-only one made (from the same
 * worker script) on first use. A subscription can only be made on a registration whose worker is active, so this waits for it. */
async function registrationFor(accountId: string): Promise<ServiceWorkerRegistration> {
  const main = await workerWithin(navigator.serviceWorker.ready);
  if (accountId === FIRST_ACCOUNT_ID) return main;
  const script = (main.active ?? main.waiting ?? main.installing)?.scriptURL;
  if (!script) throw new Error(NOT_READY);
  const own = await workerWithin(navigator.serviceWorker.register(script, { scope: scopeForAccount(accountId) }));
  await activated(own);
  return own;
}

/** Resolves once the registration has an active worker; gives up after WORKER_LIMIT_MS. */
function activated(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.active) return Promise.resolve();
  const installing = registration.installing ?? registration.waiting;
  if (!installing) return Promise.reject(new Error('Notifications could not be set up for this account.'));
  let settle = () => {};
  const activation = new Promise<void>((resolve, reject) => {
    settle = () => {
      if (installing.state === 'activated') resolve();
      else if (installing.state === 'redundant') reject(new Error('Notifications could not be set up for this account.'));
    };
    installing.addEventListener('statechange', settle);
    settle();
  });
  return workerWithin(activation).finally(() => installing.removeEventListener('statechange', settle));
}

/** An account's own registration if it has one now (account 1's is the app's), without making one. */
async function existingRegistrationFor(accountId: string): Promise<ServiceWorkerRegistration | undefined> {
  if (accountId === FIRST_ACCOUNT_ID) return navigator.serviceWorker.getRegistration();
  const path = scopeForAccount(accountId);
  return (await navigator.serviceWorker.getRegistrations()).find((registration) => new URL(registration.scope).pathname === path);
}

/**
 * Asks for notification permission, subscribes this browser's push manager
 * with the backend's VAPID key, and posts the subscription so the backend
 * can push to it. Throws if permission is denied, or if either request
 * fails — the caller shows that as an error, same as syncMessages. Where the
 * last one fails, a subscription this call made is unsubscribed first.
 */
export async function subscribeToPush(params: SubscribeToPushParams): Promise<void> {
  // Pinned up front: a switch of account while the permission prompt is open does not move this to the other one.
  const accountId = params.accountId ?? accountsRepo.activeNow().id;
  const account = (await accountsRepo.list()).find((candidate) => candidate.id === accountId);
  if (!account && params.accountId !== undefined && params.apiBase === undefined) throw new Error(`There is no account ${accountId}.`);
  const apiOptions = { unlockedKey: params.unlockedKey, apiBase: params.apiBase ?? account?.backendUrl, fetchImpl: params.fetchImpl };

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  const keyResponse = await apiFetch('/push/vapid-public-key', undefined, apiOptions);
  if (!keyResponse.ok) throw new Error(`Could not fetch the VAPID public key (${keyResponse.status}).`);
  const { publicKey } = (await keyResponse.json()) as { publicKey: string };

  const registration = await registrationFor(accountId);
  const { subscription, giveUp } = await subscribeWithin(registration.pushManager, {
    userVisibleOnly: true,
    applicationServerKey: base64UrlToUint8Array(publicKey),
  });

  try {
    const subscribeResponse = await apiFetch(
      '/push/subscribe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pubkey: params.publicKeyHex, subscription: subscription.toJSON() }),
      },
      apiOptions,
    );
    if (!subscribeResponse.ok) throw new Error(`Could not register for push (${subscribeResponse.status}).`);
  } catch (err) {
    await giveUp();
    throw err;
  }
}

const SUBSCRIBED_SETTING = 'push-subscribed-at';

/** Whether this browser already holds a push subscription for the account (the active one's when none is named)
 * (plans/0021: the old "Notify me" button looked active again after every reload). */
export async function isPushSubscribed(accountId: string = accountsRepo.activeNow().id): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || typeof Notification === 'undefined') return false;
  if (Notification.permission !== 'granted') return false;
  try {
    const registration = await workerWithin(existingRegistrationFor(accountId));
    if (!registration) return false;
    return (await serviceWithin(registration.pushManager.getSubscription())) != null;
  } catch {
    return false;
  }
}

/** Cancels what the registration is subscribed to, tried once more where the browser refuses or does not answer: false when
 * the subscription may still be there. */
async function cancelSubscription(registration: ServiceWorkerRegistration): Promise<boolean> {
  // A browser with no push at all has nothing to cancel.
  const pushManager: PushManager | undefined = registration.pushManager;
  if (!pushManager) return true;
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      const subscription = await serviceWithin(pushManager.getSubscription());
      if (subscription) await serviceWithin(subscription.unsubscribe());
      return true;
    } catch {
      // tried once more
    }
  }
  return false;
}

/** Takes an account's push subscription down: the subscription is cancelled with the push service (which then answers its
 * backend's next push with 410, and the backend drops it, docs/api.md), and a push-only registration is dropped with it,
 * which drops its subscription too where the cancel did not. Each wait is limited; it rejects only where the subscription
 * may still be there. */
export async function unsubscribeFromPush(accountId: string): Promise<void> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const registration = await workerWithin(existingRegistrationFor(accountId));
  if (!registration) return;
  const cancelled = await cancelSubscription(registration);
  if (accountId !== FIRST_ACCOUNT_ID) {
    try {
      await workerWithin(registration.unregister());
      return;
    } catch {
      // a registration left behind with nothing subscribed pushes nothing
    }
  }
  if (!cancelled) throw new Error('The push subscription is still there.');
}

const STILL_NOTIFIED =
  'The account is removed, but this phone could not turn off its notifications. Turn them off for Postern in the phone\'s settings.';

// A removed account is no longer pushed to; where that could not be done, it is said. The removal does not wait for it.
onAccountRemoved((id) => {
  void unsubscribeFromPush(id).catch(() => toast(STILL_NOTIFIED, 'error', 10_000));
});

export async function rememberPushSubscribed(accountId?: string): Promise<void> {
  const { settingsRepo } = await import('../data/repositories');
  await settingsRepo.set(SUBSCRIBED_SETTING, Date.now(), accountId);
}

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
}
