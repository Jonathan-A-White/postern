// tests/unit/outbox-stuck-rows.test.ts — mw-o14xubc: his phone read 'Unlocked · Live', polled fine, and no POST of
// any kind left it for a day while the status line counted down from a minute and started again. A try that fails
// on the phone's side, or whose request the connection cuts (a photo's upload, as a proxy that drops a too-large
// body gives the browser: a TypeError, not a status), was caught as a passing trouble: nothing of it was kept on
// the row or shown, it was tried once a minute for ever, and every typed message behind it waited in the lane.
// The real sender, deliver, apiFetch and Dexie; fetch and the live status are the doubles.
import { PrivateKey } from '@bsv/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chain, setChain, type Chain } from '../../src/chain';
import { db } from '../../src/data/db';
import { enqueue, failureSlug, failureWhy, failureWords, forgetOutboxState, kickOutbox, packBytes, settledOutbox } from '../../src/services/outbox';
import { ApiTimeoutError, BackendUnreachableError, RefusedError } from '../../src/services/apiAuth';
import { API_TIMEOUT_MS, requestTimeoutMs, UPLOAD_BYTES_PER_SECOND } from '../../src/services/timedFetch';
import { REPORT_AFTER_ATTEMPTS, REPORT_EVERY_MS, retryDelay } from '../../src/model/outbox';
import { settlePhone } from '../support/empty-phone';
import { challengeResponse, isChallengeRequest } from '../support/challenge-fetch';

const held = vi.hoisted(() => ({ key: new Uint8Array(Array.from({ length: 32 }, (_, i) => i + 1)), mayorKey: '', reachable: true }));

vi.mock('../../src/services/live', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/live')>()),
  deliverOptions: () => ({ key: held.key, mayorKey: held.mayorKey, direct: true, offline: !held.reachable }),
  // His header: Live, the stream open and every poll answered.
  getLiveState: () => ({ status: held.reachable ? 'live' : 'offline', me: null, reconnects: 0, syncs: 0, reached: held.reachable }),
}));
vi.mock('../../src/services/keySession', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/keySession')>()),
  getKey: () => held.key,
}));

held.mayorKey = PrivateKey.fromRandom().toPublicKey().toString();
const realChain: Chain = chain;
const chainSends = vi.fn(async () => 'cd'.repeat(32));

const accepted = () => new Response(JSON.stringify({ txid: 'direct:' + 'ab'.repeat(32) }), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** What the backend saw: every POST that reached it, and every GET /api/view?why= it journaled. */
let backend: { blobs: 'cut' | 'ok'; messages: 'ok' | 'cut'; posted: string[]; whys: string[]; uplink: number; stall: number; working: number; carrying: number };

/** His uplink that evening: the slowest the app waits for (UPLOAD_BYTES_PER_SECOND); what one picture's upload takes is its size over this. */
const SLOW_UPLINK_BYTES_PER_S = UPLOAD_BYTES_PER_SECOND;

/** A fetch's body as the bytes the uplink carries. */
function bodyLength(body: BodyInit | null | undefined): number {
  if (!body) return 0;
  if (typeof body === 'string') return body.length;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  if (body instanceof ArrayBuffer) return body.byteLength;
  return 0;
}

/** The time the uplink takes to carry `bytes`, or the browser's AbortError the moment the caller gives up (the body never reaches the backend). */
function carried(bytes: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    backend.carrying++;
    const timer = setTimeout(() => {
      backend.carrying--;
      resolve();
    }, Math.ceil((bytes / backend.uplink) * 1000));
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      backend.carrying--;
      reject(new DOMException('The user aborted a request.', 'AbortError'));
    });
  });
}

async function letStorageRun(): Promise<void> {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Lets real turns go by until `condition` holds. There is no round count to run out of, however slow the host: the work waited on always
 * ends (the backend double answers it), and a work that never ended would stop at the test's own timeout (mw-gq6.1511). */
async function until(condition: () => boolean): Promise<void> {
  while (!condition()) await letStorageRun();
}

/** Lets the work off the fake clock finish before the clock moves on: a request's own timeout runs on the fake clock, so time passed while its
 * challenge is still being made would time it out on a loaded host, however long the real work takes (mw-gq6.1248). */
async function workDone(): Promise<void> {
  await until(() => backend.working === 0);
}

/** Lets the sender get as far as it can without the clock: quiet, or waiting on an upload the fake clock times. Its seal and hash run off the
 * clock with no request yet to count, so workDone() alone would let a long step pass over them. */
async function senderAtRest(): Promise<void> {
  let idle = false;
  void settledOutbox().then(() => {
    idle = true;
  });
  await workDone();
  await until(() => backend.working === 0 && (idle || backend.carrying > 0));
}

/** Passes `ms`, from one timer due to the next (mw-06ggew.92: a second at a time, an hour was 144,000 real turns), and lets the sender work
 * only after a step in which one was due. */
async function pass(ms: number): Promise<void> {
  let over = false;
  const end = setTimeout(() => {
    over = true;
  }, ms);
  await senderAtRest();
  while (!over) {
    await vi.advanceTimersToNextTimerAsync();
    if (!over) await senderAtRest();
  }
  clearTimeout(end);
}

/** Holds the clock until the picture's upload has been made: the file is sealed by the browser's crypto (mw-8xe671n) and the
 * challenge's signing hashes the body, both off the clock, so on a loaded host the upload's own timer can start late. */
async function uploadMade(): Promise<void> {
  const made = () => vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith('/blobs'));
  await until(made);
}

/** Waits on the work off the fake clock, not on more fake time: the report of a failing row is sent without being waited for (reportFailure),
 * and its challenge takes `stall` rounds of real turns on a loaded host, so the journaled GET lands after settledOutbox() has resolved. */
async function reported(count: number): Promise<void> {
  await until(() => backend.whys.length >= count);
}

/** Passes time, a second at a time, until the sender is quiet (a try in flight ends at its own pace) or `maxMs` have gone by. */
async function quiet(maxMs: number): Promise<void> {
  let done = false;
  void settledOutbox().then(() => {
    done = true;
  });
  await letStorageRun();
  for (let spent = 0; !done && spent < maxMs; spent += 1000) await pass(1000);
  expect(done).toBe(true);
}

/** A photo as the composer queues it (src/cockpit/send.ts): kept whole, base64, uploaded when its turn comes. */
const photo = { name: 'IMG_4471.jpg', type: 'image/jpeg', data: btoa('not really a jpeg, but bytes') };
/** A camera picture: 400 KB, 40 s over his uplink, past the 30 s the old builds allowed any one request. */
const PICTURE_BYTES = 400_000;
const picture = { name: 'IMG_4472.jpg', type: 'image/jpeg', data: packBytes(new Uint8Array(PICTURE_BYTES).map((_, i) => i % 251)) };

beforeEach(async () => {
  await settlePhone();
  forgetOutboxState();
  await db.outbox.clear();
  held.reachable = true;
  backend = { blobs: 'cut', messages: 'ok', posted: [], whys: [], uplink: Infinity, stall: 30, working: 0, carrying: 0 };
  chainSends.mockClear();
  setChain({ ...realChain, sendText: chainSends } as Chain);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (isChallengeRequest(url)) {
        // A loaded host: the work off the fake clock (the seal, the challenge's signing) takes `stall` rounds of real turns.
        backend.working++;
        try {
          for (let i = 0; i < backend.stall; i++) await letStorageRun();
        } finally {
          backend.working--;
        }
        return challengeResponse();
      }
      if (url.includes('/view?why=')) {
        backend.whys.push(url.slice(url.indexOf('why=') + 4));
        return new Response(null, { status: 304 });
      }
      if (url.endsWith('/blobs')) {
        // The proxy in front of the backend drops the body: the browser reports no status, only a TypeError.
        if (backend.blobs === 'cut') throw new TypeError('Failed to fetch');
        // The body crosses his uplink first; nginx hands the backend the request only once the whole body is in.
        await carried(bodyLength(init?.body), init?.signal);
        backend.posted.push('blob');
        return new Response(JSON.stringify({ hash: 'ef'.repeat(32), size: 28 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/messages') && init?.method === 'POST') {
        if (backend.messages === 'cut') throw new TypeError('Failed to fetch');
        backend.posted.push('message');
        return accepted();
      }
      return new Response('{}', { status: 200 });
    }),
  );
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setChain(realChain);
  forgetOutboxState();
  await settlePhone();
});

/** The queue his phone held: a photo queued under 0.8.55 whose upload is cut every try, and typed messages after it under 0.8.56 and 0.8.57. */
async function hisQueue(): Promise<{ photo: number; typed: number[] }> {
  const photoId = (await db.outbox.add({ kind: 'message', bead: '', payload: { text: 'look at this', files: [photo] }, created: Date.now() - 3 * 3600_000, attempts: 6, nextAt: Date.now() + retryDelay(6), state: 'pending' })) as number;
  const typed = [
    (await db.outbox.add({ kind: 'message', bead: '', payload: { text: 'did the deploy go?', files: [] }, created: Date.now() - 2 * 3600_000, attempts: 0, state: 'pending' })) as number,
    (await db.outbox.add({ kind: 'message', bead: '', payload: { text: 'hello?', files: [] }, created: Date.now() - 3600_000, attempts: 0, state: 'pending' })) as number,
  ];
  return { photo: photoId, typed };
}

describe('his report (mw-o14xubc): Unlocked, Live, the count runs from a minute and starts again, and his messages stay pending', () => {
  /** His queue: a camera picture queued under 0.8.55 that his uplink carries in 40 s, and typed messages queued behind it under 0.8.56 and 0.8.57. */
  async function hisSlowQueue(): Promise<number[]> {
    backend.blobs = 'ok';
    backend.uplink = SLOW_UPLINK_BYTES_PER_S;
    const now = Date.now();
    return [
      (await db.outbox.add({ kind: 'message', bead: '', payload: { text: 'look at this', files: [picture] }, created: now - 3 * 3600_000, attempts: 6, nextAt: now + retryDelay(6), state: 'pending' })) as number,
      (await db.outbox.add({ kind: 'message', bead: '', payload: { text: 'did the deploy go?', files: [] }, created: now - 2 * 3600_000, attempts: 0, state: 'pending' })) as number,
      (await db.outbox.add({ kind: 'message', bead: '', payload: { text: 'hello?', files: [] }, created: now - 3600_000, attempts: 0, state: 'pending' })) as number,
    ];
  }

  it.each([0, 30, 600])('AC-1/AC-6: with %i rounds of real work off the clock per request, the picture whose upload outran the 30 s every request was given is given the time its size needs, so it and the typed messages behind it reach the backend within one retry', async (stall) => {
    backend.stall = stall;
    const rows = await hisSlowQueue();
    const from = Date.now();
    kickOutbox(true);
    // The clock waits for the upload to be made (the seal and the signing run off it), then passes the time the uplink takes
    // to carry the picture, well inside one retry's wait at the seventh try; then the sender is waited on, not the clock.
    await uploadMade();
    await pass(Math.ceil(PICTURE_BYTES / SLOW_UPLINK_BYTES_PER_S) * 1000 + 1_000);
    await until(() => backend.posted.length >= 4);
    await quiet(retryDelay(7));
    expect([...backend.posted].sort()).toEqual(['blob', 'message', 'message', 'message']);
    expect(chainSends).not.toHaveBeenCalled();
    for (const id of rows) {
      const row = await db.outbox.get(id);
      expect(row).toMatchObject({ state: 'sent' });
      expect((row?.sentAt as number) - from).toBeLessThanOrEqual(retryDelay(7));
    }
    expect(await db.outbox.get(rows[0])).toMatchObject({ attempts: 7 });
  });

  it('AC-1/AC-3: an upload that cannot finish even in the time its size is given leaves a reason that names the file, not a bare count', async () => {
    backend.blobs = 'ok';
    backend.uplink = SLOW_UPLINK_BYTES_PER_S / 10;
    const id = (await db.outbox.add({ kind: 'message', bead: '', payload: { text: 'look at this', files: [picture] }, created: Date.now(), attempts: 0, state: 'pending' })) as number;
    kickOutbox(true);
    await uploadMade();
    // The time its size is given, and a second: the one try fails, and the lane is quiet until its retry.
    await pass(requestTimeoutMs(PICTURE_BYTES) + 1_000);
    await quiet(API_TIMEOUT_MS);
    expect(backend.posted).toEqual([]);
    const row = await db.outbox.get(id);
    expect(row).toMatchObject({ state: 'pending', attempts: 1 });
    expect(row?.note).toBe('The upload of IMG_4472.jpg did not finish in time.');
    expect(row?.error).toMatchObject({ attempt: 1, message: 'The upload of IMG_4472.jpg did not finish in time.' });
  });
});

describe('a row whose every try fails while the phone reaches the backend (mw-o14xubc)', () => {
  it('AC-1/AC-3: the try that fails before any POST keeps its error on the row: the words, the time and the attempt, and a line to show', async () => {
    const { photo: id } = await hisQueue();
    kickOutbox(true);
    await settledOutbox();
    const row = await db.outbox.get(id);
    expect(row).toMatchObject({ state: 'pending', attempts: 7 });
    expect(row?.error).toMatchObject({ attempt: 7, at: Date.now() });
    expect(row?.error?.message).toMatch(/connection|could not be sent|Failed to fetch/i);
    expect(row?.note).toBeDefined();
    expect(backend.posted).not.toContain('blob');
  });

  it('AC-4: the typed messages behind it go to the backend on the same pass, and it keeps its own wait', async () => {
    const { photo: id, typed } = await hisQueue();
    kickOutbox(true);
    await settledOutbox();
    expect(backend.posted).toEqual(['message', 'message']);
    for (const typedId of typed) expect(await db.outbox.get(typedId)).toMatchObject({ state: 'sent' });
    expect(await db.outbox.get(id)).toMatchObject({ state: 'pending', attempts: 7 });
  });

  it('AC-4: a new message typed behind it goes at once, not after its minute', async () => {
    await hisQueue();
    kickOutbox(true);
    await settledOutbox();
    backend.posted = [];
    await enqueue({ kind: 'message', payload: { text: 'are you there?', files: [] } });
    await letStorageRun();
    await settledOutbox();
    expect(backend.posted).toEqual(['message']);
  });

  it('AC-4: a failure while the backend is out of reach still holds the rows behind it, in order', async () => {
    held.reachable = false;
    backend.messages = 'cut';
    chainSends.mockRejectedValue(new Error('No spendable coins available — fund this wallet before sending a message.'));
    await db.outbox.add({ kind: 'answer', bead: 'mw-a', payload: { answer: 'Yes' }, created: Date.now(), attempts: 0, state: 'pending' });
    await db.outbox.add({ kind: 'answer', bead: 'mw-b', payload: { answer: 'No' }, created: Date.now(), attempts: 0, state: 'pending' });
    kickOutbox(true);
    await settledOutbox();
    expect(backend.posted).toEqual([]);
    const rows = await db.outbox.orderBy('id').toArray();
    expect(rows.map((row) => row.attempts)).toEqual([1, 0]);
  });

  it('AC-2: while reachable, a typed post whose POST fails is never sent on chain, and the row says why', async () => {
    backend.messages = 'cut';
    const id = await enqueue({ kind: 'message', payload: { text: 'hello?', files: [] } });
    await letStorageRun();
    await settledOutbox();
    expect(chainSends).not.toHaveBeenCalled();
    const row = await db.outbox.get(id);
    expect(row).toMatchObject({ state: 'pending', attempts: 1 });
    expect(row?.note).toBeDefined();
    expect(row?.error?.attempt).toBe(1);
  });

  it('AC-5: after three failed tries the phone tells the backend once an hour, by a GET it journals with the row kind and the reason', async () => {
    const id = await enqueue({ kind: 'message', payload: { text: 'look', files: [photo] } });
    await letStorageRun();
    await settledOutbox();
    expect(backend.whys).toEqual([]);
    // Its second and third tries, at their waits.
    await pass(retryDelay(1) + 100);
    await settledOutbox();
    await pass(retryDelay(2) + 100);
    await settledOutbox();
    expect((await db.outbox.get(id))?.attempts).toBe(REPORT_AFTER_ATTEMPTS);
    await reported(1);
    expect(backend.whys).toEqual(['outbox-message-lost']);
    const reportedAt = (await db.outbox.get(id))?.reportedAt as number;
    expect(reportedAt).toBeGreaterThan(Date.now() - retryDelay(2) - 200);
    expect(reportedAt).toBeLessThanOrEqual(Date.now());
    // More tries within the hour say nothing more; the next after an hour says it again.
    await pass(retryDelay(3) + retryDelay(4) + retryDelay(5) + 300);
    await settledOutbox();
    expect(backend.whys).toHaveLength(1);
    // The hour, and one more wait at most: the first try after the hour (a try's own work, the seal and the hash, runs off
    // the clock, mw-8xe671n, so where the tries fall against the hour mark is not fixed).
    await pass(REPORT_EVERY_MS + retryDelay(7));
    await settledOutbox();
    await reported(2);
    expect(backend.whys).toHaveLength(2);
  });

  it('a Talk turn whose try fails on the phone still holds the turn after it', async () => {
    backend.messages = 'cut';
    await db.outbox.add({ kind: 'turn', bead: '', payload: { turn: { talk: { id: 't1', turn: 1 }, text: 'first' } }, created: Date.now(), attempts: 0, state: 'pending' });
    await db.outbox.add({ kind: 'turn', bead: '', payload: { turn: { talk: { id: 't1', turn: 2 }, text: 'second' } }, created: Date.now(), attempts: 0, state: 'pending' });
    kickOutbox(true);
    await settledOutbox();
    const rows = await db.outbox.orderBy('id').toArray();
    expect(rows.map((row) => row.attempts)).toEqual([1, 0]);
    expect(backend.posted).toEqual([]);
  });
});

describe('what a failure is called (mw-o14xubc)', () => {
  it('names the browser\'s fetch failure a cut connection, and keeps any other error\'s own words', () => {
    expect(failureWords(new TypeError('Failed to fetch'))).toBe('The connection was cut before the backend answered.');
    expect(failureWords(new TypeError('Load failed'))).toBe('The connection was cut before the backend answered.');
    expect(failureWords(new TypeError("Cannot read properties of undefined (reading 'slice')"))).toBe("Cannot read properties of undefined (reading 'slice')");
    expect(failureWords(new ApiTimeoutError(true))).toBe('The backend did not answer in time.');
    expect(failureWords(new Error('No spendable coins available — fund this wallet before sending a message.'))).toBe('No spendable coins available — fund this wallet before sending a message.');
    expect(failureWords(new RefusedError('WhatsOnChain said 429', 502))).toBe('WhatsOnChain is busy, trying again…');
  });

  it('gives the journal a why within 24 lower-case characters naming the kind and the reason', () => {
    expect(failureWhy('message', new TypeError('Failed to fetch'))).toBe('outbox-message-lost');
    expect(failureWhy('message', new ApiTimeoutError(false))).toBe('outbox-message-timeout');
    expect(failureWhy('answer', new BackendUnreachableError('gone'))).toBe('outbox-answer-gateway');
    expect(failureWhy('action', new RefusedError('busy', 503))).toBe('outbox-action-http503');
    expect(failureWhy('turn', new Error('No spendable coins available'))).toBe('outbox-turn-nocoins');
    expect(failureWhy('call', new DOMException('bad base64', 'InvalidCharacterError'))).toBe('outbox-call-thrown');
    expect(failureSlug(new RefusedError('WhatsOnChain said 429', 502))).toBe('woc');
    for (const kind of ['answer', 'action', 'turn', 'message', 'call'] as const) {
      for (const err of [new TypeError('Failed to fetch'), new ApiTimeoutError(true), new BackendUnreachableError('x'), new RefusedError('x', 500), new Error('y')]) {
        expect(failureWhy(kind, err)).toMatch(/^[a-z0-9-]{1,24}$/);
      }
    }
  });
});
