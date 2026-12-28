// features/steps/after-outage.steps.tsx — runs features/after-outage.feature (mw-gq6.276, mw-gq6.1573):
// the real live.ts loop, outbox, deliver and apiFetch, and the real LiveBadge, against a
// stubbed global fetch whose backend gives no answer at all (requests hang until aborted)
// and then answers again. The chain road works throughout (readChain finds nothing new);
// the key, the Mayor's key and the syncs are doubles; the clock is fake.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { PrivateKey } from '@bsv/sdk';
import { chainConfig } from 'spell-forge-bsv';
import { LiveBadge } from '../../src/cockpit/Shell';
import { db } from '../../src/data/db';
import { getLiveState, startLive, stopLive } from '../../src/services/live';
import { fetchMe } from '../../src/services/me';
import { getMayorPublicKey } from '../../src/services/messages';
import { enqueue, forgetOutboxState, settledOutbox, startOutbox } from '../../src/services/outbox';
import { settlePhone } from '../../tests/support/empty-phone';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';

const held = vi.hoisted(() => ({
  key: new Uint8Array(Array.from({ length: 32 }, (_, i) => i + 1)),
  mayorKey: '',
  up: false,
  /** Whether the Mayor's key is pinned by the real reconcileMayorKey, for the scenarios that read the pin. */
  realPin: false,
}));

held.mayorKey = PrivateKey.fromRandom().toPublicKey().toString();

vi.mock('../../src/services/keySession', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/keySession')>()),
  getKey: () => held.key,
}));
vi.mock('../../src/services/inbox', () => ({
  syncMessages: vi.fn(async () => {
    if (!held.up) throw new Error('The backend did not answer.');
    return { events: [] };
  }),
}));
vi.mock('../../src/services/view', () => ({
  refreshView: vi.fn(async () => {
    if (!held.up) throw new Error('The backend did not answer.');
    return 'unchanged';
  }),
}));
vi.mock('../../src/services/chainRead', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/chainRead')>()),
  readChain: vi.fn(async () => ({ rows: [], events: [], failed: 0 })),
}));
vi.mock('../../src/services/me', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/me')>();
  return {
    ...actual,
    fetchMe: vi.fn(actual.fetchMe),
    reconcileMayorKey: vi.fn(async (announced: string, accountId?: string) => (held.realPin ? actual.reconcileMayorKey(announced, accountId) : { pinned: held.mayorKey, offered: undefined })),
  };
});
vi.mock('../../src/services/vault', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/vault')>()),
  publicKeyHexFromMasterKey: () => '02' + '11'.repeat(32),
}));

const PING_MS = 25_000;
let stopOutbox: (() => void) | undefined;
/** Every direct post the backend took. */
const posted: string[] = [];
/** The requests (not the probes) sent while the backend did not answer, oldest first: each can still be answered late. */
let unanswered: { url: string; answer: (response: Response) => void }[] = [];
/** The streams the backend holds open. */
let streams: { drop: () => void }[] = [];
/** What the next GET /api/me is answered with, once. */
let lateMe: Response | undefined;
/** Whether the backend is slow over GET /api/me: it then answers when the step says. */
let meSlow = false;
let answerSlowMe: (() => void) | undefined;
/** How many GET /api/me reached the backend while it answered, and how many probes it answered. */
let meRequests = 0;
let probesAnswered = 0;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** An open event stream that pings; it ends when aborted. */
function pingingStream(signal: AbortSignal | null | undefined): Response {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const ping = () => {
        controller.enqueue(new TextEncoder().encode(': ping\n\n'));
        timer = setTimeout(ping, PING_MS);
      };
      ping();
      streams.push({
        drop: () => {
          clearTimeout(timer);
          controller.error(new TypeError('network error'));
        },
      });
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        controller.error(new DOMException('aborted', 'AbortError'));
      });
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function answer(url: string, init?: RequestInit): Promise<Response> {
  if (url.startsWith(chainConfig.providerBaseUrl)) return Promise.reject(new TypeError('Failed to fetch'));
  if (!held.up) {
    // A backend that gives no answer: nothing comes back, and an abort rejects it.
    return new Promise<Response>((resolve, reject) => {
      if (init?.cache !== 'no-store') unanswered.push({ url, answer: resolve });
      init?.signal?.addEventListener('abort', () => reject(new DOMException('signal is aborted without reason', 'AbortError')), { once: true });
    });
  }
  if (isChallengeRequest(url)) {
    if (init?.cache === 'no-store') probesAnswered += 1;
    return Promise.resolve(challengeResponse());
  }
  if (url.endsWith('/me')) {
    meRequests += 1;
    const response = lateMe ?? json({ pubkey: '', mayor: held.mayorKey, network: 'testnet', features: ['events', 'direct', 'view'] });
    lateMe = undefined;
    if (!meSlow) return Promise.resolve(response);
    return new Promise((resolve) => {
      answerSlowMe = () => resolve(response);
    });
  }
  if (url.endsWith('/events')) return Promise.resolve(pingingStream(init?.signal));
  if (url.endsWith('/messages') && init?.method === 'POST') {
    const txid = 'direct:' + (posted.length + 1).toString(16).padStart(64, '0');
    posted.push(txid);
    return Promise.resolve(json({ txid }));
  }
  // Anything else (the chain road's coins, a broadcast) is refused: only the direct road can carry a send here.
  return Promise.resolve(json({ error: 'not here' }, 503));
}

async function pass(ms: number): Promise<void> {
  await act(async () => {
    for (let spent = 0; spent < ms; spent += 1000) {
      await vi.advanceTimersByTimeAsync(Math.min(1000, ms - spent));
      await new Promise((resolve) => setImmediate(resolve));
    }
  });
}

async function letStorageRun(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
  });
}

/** A fresh app on an empty phone, its live loop and outbox started against the stubbed backend, the badge drawn. */
async function openApp(backend: { up: boolean; meSlow?: boolean; realPin?: boolean }): Promise<void> {
  stopOutbox?.();
  stopLive();
  cleanup();
  vi.useRealTimers();
  await settlePhone();
  forgetOutboxState();
  await db.outbox.clear();
  await db.settings.clear();
  held.up = backend.up;
  held.realPin = backend.realPin ?? false;
  meSlow = backend.meSlow ?? false;
  answerSlowMe = undefined;
  posted.length = 0;
  unanswered = [];
  streams = [];
  lateMe = undefined;
  meRequests = 0;
  probesAnswered = 0;
  vi.mocked(fetchMe).mockClear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => answer(String(input), init)));
  await act(async () => {
    startLive(new Uint8Array(32).fill(7));
    stopOutbox = startOutbox();
  });
  await letStorageRun();
  render(<LiveBadge />);
}

function connectionReadsLive(): void {
  expect(getLiveState().status).toBe('live');
  expect(getLiveState().me?.features).toContain('direct');
}

function badgeShowsLive(): void {
  expect(screen.getByTestId('live-badge')).toHaveTextContent(/^Live$/);
}

afterAll(() => {
  stopOutbox?.();
  stopLive();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const feature = await loadFeature('features/after-outage.feature');

describeFeature(feature, ({ Scenario, ScenarioOutline }) => {
  Scenario('mw-gq6.276 AC-1: the app opens while the backend does not answer, and once it answers the line is Live and what waited goes by the direct road', ({ Given, When, And, Then }) => {
    Given('the app opens while the backend does not answer and the chain does', () => openApp({ up: false }));
    And('he sends "Are you there?"', async () => {
      await act(async () => {
        await enqueue({ kind: 'message', payload: { text: 'Are you there?', files: [] } });
      });
      await letStorageRun();
    });
    When('30 seconds pass', () => pass(30_000));
    Then('the badge shows "Live from the chain"', async () => {
      await pass(10_000);
      expect(screen.getByTestId('live-badge')).toHaveTextContent('Live from the chain');
    });
    And('the message "Are you there?" is queued and not sent', async () => {
      const rows = await db.outbox.toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: 'message', state: 'pending' });
    });
    When('the backend answers again', () => {
      held.up = true;
    });
    And('1 minute passes', () => pass(60_000));
    Then('the connection reads "live"', () => {
      expect(getLiveState().status).toBe('live');
      expect(getLiveState().me?.features).toContain('direct');
    });
    And('the badge shows "Live"', () => {
      expect(screen.getByTestId('live-badge')).toHaveTextContent(/^Live$/);
    });
    And('the message "Are you there?" went by the direct road', async () => {
      await act(async () => settledOutbox());
      const rows = await db.outbox.toArray();
      expect(rows).toHaveLength(1);
      expect(rows[0].state).toBe('sent');
      expect(rows[0].txid).toMatch(/^direct:/);
      expect(posted).toEqual([rows[0].txid]);
    });
  });

  Scenario('mw-gq6.1573 AC-1: the app opens while the backend does not answer, the /api/me it asked just before the backend answers again never gets an answer, and the line is Live within 20 seconds', ({ Given, When, And, Then }) => {
    Given('the app opens while the backend does not answer and the chain does', () => openApp({ up: false }));
    When('3 seconds pass', () => pass(3_000));
    And('the backend answers again', () => {
      expect(fetchMe).toHaveBeenCalledTimes(1);
      held.up = true;
    });
    And('20 seconds pass', () => pass(20_000));
    Then('the connection reads "live"', connectionReadsLive);
    And('the badge shows "Live"', badgeShowsLive);
  });

  Scenario('mw-gq6.1573 AC-2: the /api/me asked in the loop, after a first that failed, never gets an answer, and the line is Live within 20 seconds of the backend answering again', ({ Given, When, And, Then }) => {
    Given('the app opens while the backend does not answer and the chain does', () => openApp({ up: false }));
    When('it asks /api/me again after the first asking failed', async () => {
      for (let i = 0; i < 200 && vi.mocked(fetchMe).mock.calls.length < 2; i++) await pass(1_000);
      expect(fetchMe).toHaveBeenCalledTimes(2);
      await expect(vi.mocked(fetchMe).mock.results[0].value).rejects.toThrow();
    });
    And('1 second passes', () => pass(1_000));
    And('the backend answers again', () => {
      held.up = true;
    });
    And('20 seconds pass', () => pass(20_000));
    Then('the connection reads "live"', connectionReadsLive);
    And('the badge shows "Live"', badgeShowsLive);
  });

  ScenarioOutline('mw-gq6.1573 AC-3: the /api/me that was given up is answered late with <late>, and nothing changes', ({ Given, When, And, Then }, variables) => {
    const otherKey = PrivateKey.fromRandom().toPublicKey().toString();
    Given('the app opens while the backend does not answer and the chain does', () => openApp({ up: false, realPin: true }));
    When('3 seconds pass', () => pass(3_000));
    And('the backend answers again', () => {
      held.up = true;
    });
    And('12 seconds pass', () => pass(12_000));
    Then('the connection reads "live"', connectionReadsLive);
    When('the given-up /api/me is answered late with <late>', async () => {
      lateMe = String(variables.late) === 'no licence' ? json({ error: 'no licence', reason: 'no_licence' }, 401) : json({ pubkey: '', mayor: otherKey, network: 'testnet', features: [] });
      const given = vi.mocked(fetchMe).mock.results[0].value as Promise<unknown>;
      const late = given.then(
        (me) => me,
        (err: Error) => err.name,
      );
      expect(unanswered[0].url).toMatch(/\/challenge$/); // the sign-in code the first /api/me still waits for
      unanswered[0].answer(challengeResponse());
      await letStorageRun();
      await pass(1_000);
      // The late answer did reach the call that was given up.
      expect(await late).toEqual(String(variables.late) === 'no licence' ? 'NoLicenceError' : expect.objectContaining({ mayor: otherKey }));
      await letStorageRun();
    });
    Then('the connection still reads "live"', () => {
      connectionReadsLive();
      badgeShowsLive();
    });
    And("the Mayor's key is still the one pinned, with no other offered", async () => {
      expect(getLiveState().me?.mayor).toBe(held.mayorKey);
      expect(getLiveState().mayorKey).toBe(held.mayorKey);
      expect(getLiveState().offeredMayorKey).toBeUndefined();
      expect(await getMayorPublicKey()).toBe(held.mayorKey);
    });
  });

  Scenario('mw-gq6.1573 AC-4: a slow /api/me from a backend that answers every probe is asked once and is not cut', ({ Given, When, And, Then }) => {
    Given('the app opens against a backend that is slow to answer /api/me', () => openApp({ up: true, meSlow: true }));
    When('10 seconds pass', () => pass(10_000));
    And('the backend answers /api/me', async () => {
      answerSlowMe?.();
      await letStorageRun();
    });
    And('5 seconds pass', () => pass(5_000));
    Then('the connection reads "live"', connectionReadsLive);
    And('/api/me was asked once, while a probe was answered', () => {
      expect(fetchMe).toHaveBeenCalledTimes(1);
      expect(meRequests).toBe(1);
      expect(probesAnswered).toBeGreaterThan(0);
    });
  });

  Scenario('mw-gq6.1573: a stream reconnect waiting on a sign-in code that never comes is cut short too', ({ Given, When, And, Then }) => {
    Given('the app is Live', async () => {
      await openApp({ up: true });
      await pass(5_000);
      connectionReadsLive();
    });
    When('the stream drops as the backend stops answering', async () => {
      held.up = false;
      await act(async () => {
        for (const stream of streams) stream.drop();
      });
      await letStorageRun();
    });
    And('12 seconds pass', () => pass(12_000));
    And('the backend answers again', () => {
      expect(getLiveState().status).not.toBe('live');
      held.up = true;
    });
    And('10 seconds pass', () => pass(10_000));
    Then('the connection reads "live"', connectionReadsLive);
  });
});
