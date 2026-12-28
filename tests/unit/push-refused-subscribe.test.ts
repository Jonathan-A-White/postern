// mw-uir710e: subscribeToPush subscribed the browser, then posted the subscription to the backend. Where that was refused or
// never answered he saw the error, but the browser kept the subscription, so after a reload the app said notifications
// were on and none arrived. A subscription the try made is now taken back before the error is thrown.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateKey, Utils } from '@bsv/sdk';
import { resetAccounts } from '../../src/services/accounts';
import { isPushSubscribed, subscribeToPush } from '../../src/services/push';
import { challengeResponse, isChallengeRequest } from '../support/challenge-fetch';
import { installPushRegistrations } from '../support/push-registrations';

const REFUSED = 'Could not register for push (500).';
const UNANSWERED = 'The backend did not answer in time.';
const KEY = PrivateKey.fromRandom();
const MASTER = new Uint8Array(Utils.toArray(KEY.toHex(), 'hex'));
const PUBKEY = KEY.toPublicKey().toString();

/** Every subscription a browser makes has an endpoint of its own. */
let made = 0;

/** A browser as it is: subscribe hands out the subscription it holds, or makes one; unsubscribe drops it. */
function browser() {
  const { pushManager } = installPushRegistrations().registrations[0];
  const held: { now: ReturnType<typeof subscription> | null } = { now: null };
  function subscription() {
    made += 1;
    const endpoint = `https://push.example/${made}`;
    return {
      endpoint,
      unsubscribe: vi.fn(async () => {
        held.now = null;
        return true;
      }),
      toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
    };
  }
  pushManager.getSubscription.mockImplementation(async () => held.now);
  pushManager.subscribe.mockImplementation(async () => (held.now ??= subscription()));
  return { pushManager, held, subscription };
}

/** What the backend says to each POST /push/subscribe, in turn. */
let answers: (() => Promise<Response>)[] = [];
let posted = 0;

const refuse = async () => new Response('{}', { status: 500 });
const accept = async () => new Response('{}', { status: 200 });
const never = () => new Promise<Response>(() => undefined);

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

function turnOn(): Promise<void> {
  return subscribeToPush({ publicKeyHex: PUBKEY, unlockedKey: MASTER });
}

beforeEach(async () => {
  await resetAccounts();
  answers = [];
  posted = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      if (url.endsWith('/push/vapid-public-key')) return new Response(JSON.stringify({ publicKey: 'server-vapid-public-key' }), { status: 200 });
      posted += 1;
      return (answers.shift() ?? accept)();
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mw-uir710e: a subscription the backend was not told of is taken back', () => {
  it('AC-1: where the backend refuses it', async () => {
    browser();
    answers = [refuse];

    await expect(turnOn()).rejects.toThrow(REFUSED);
    expect(await isPushSubscribed('1')).toBe(false);
  });

  it('AC-2: where the backend never answers', async () => {
    browser();
    answers = [never];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const outcome = watch(turnOn());
    await vi.waitFor(() => expect(posted).toBe(1));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(outcome.said).toBe(UNANSWERED);
    expect(await isPushSubscribed('1')).toBe(false);
  });

  it('AC-3: but one the browser held before is left alone', async () => {
    const phone = browser();
    const before = phone.subscription();
    phone.held.now = before;
    answers = [refuse];

    await expect(turnOn()).rejects.toThrow(REFUSED);
    expect(before.unsubscribe).not.toHaveBeenCalled();
    expect(await isPushSubscribed('1')).toBe(true);
  });

  it('is left alone where a second try has since had it and told the backend', async () => {
    const phone = browser();
    let refuseFirst = () => {};
    answers = [
      () =>
        new Promise<Response>((resolve) => {
          refuseFirst = () => resolve(new Response('{}', { status: 500 }));
        }),
      accept,
    ];

    const first = watch(turnOn());
    await vi.waitFor(() => expect(posted).toBe(1));
    await turnOn();
    refuseFirst();

    await vi.waitFor(() => expect(first.said).toBe(REFUSED));
    expect(phone.held.now?.unsubscribe).not.toHaveBeenCalled();
    expect(await isPushSubscribed('1')).toBe(true);
  });

  it('AC-4: is tried once more where the browser refuses the unsubscribe, and he gets the first error', async () => {
    const phone = browser();
    const own = phone.subscription();
    own.unsubscribe.mockRejectedValue(new Error('AbortError'));
    phone.pushManager.subscribe.mockImplementation(async () => (phone.held.now = own));
    answers = [refuse];

    await expect(turnOn()).rejects.toThrow(REFUSED);
    expect(own.unsubscribe).toHaveBeenCalledTimes(2);
  });

  it('AC-4: and where the unsubscribe never answers he gets the first error after two limited waits', async () => {
    const phone = browser();
    const own = phone.subscription();
    // vi.waitFor moves a faked clock as it polls, so the test is told when the unsubscribe starts.
    let asked = () => {};
    const unsubscribing = new Promise<void>((resolve) => {
      asked = resolve;
    });
    own.unsubscribe.mockImplementation(() => {
      asked();
      return new Promise<boolean>(() => undefined);
    });
    phone.pushManager.subscribe.mockImplementation(async () => (phone.held.now = own));
    answers = [refuse];
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const outcome = watch(turnOn());
    await unsubscribing;
    await vi.advanceTimersByTimeAsync(59_999);
    expect(outcome.said).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.said).toBe(REFUSED);
    expect(own.unsubscribe).toHaveBeenCalledTimes(2);
  });
});
