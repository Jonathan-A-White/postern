// mw-06ggew.125: a sync still at work after a switch of account has given up waiting for it (QUIET_LIMIT_MS) writes into
// the store of the account it began for, or not at all. `db` looks the active account up at each use, so every case here
// holds account B's sync in the middle, switches to account 1 (A), lets it go on, and reads A's store and screen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { PrivateKey } from '@bsv/sdk';
import { accountDb, activateAccountDb, db } from '../../src/data/db';
import { messagesRepo } from '../../src/data/repositories';
import { addAccount, loadAccounts, resetAccounts, switchAccount } from '../../src/services/accounts';
import { lock, setKey } from '../../src/services/keySession';
import { QUIET_LIMIT_MS, getLiveState, startLive, stopLive } from '../../src/services/live';
import { encryptMessage, type MessageClass } from '../../src/services/messages';
import { encodeThreadedMessage } from '../../src/services/threads';
import { dismissAnswerWaiting, getAnswerWaiting } from '../../src/services/answerWaiting';
import { clearStandby, getStandby } from '../../src/services/standby';
import { reconcileMayorKey } from '../../src/services/me';
import { deliver, settledWrites } from '../../src/services/deliver';
import { ackSent, forgetOutboxState } from '../../src/services/outbox';

vi.mock('../../src/services/session', () => ({
  persistSession: vi.fn(async () => true),
  restoreSession: vi.fn(async () => null),
  clearSession: vi.fn(async () => undefined),
}));
vi.mock('../../src/services/presence', () => ({ fetchMayorHere: () => Promise.resolve(undefined) }));
// The sealing of a view is not what is under test: a document is its own text here.
vi.mock('../../src/services/documents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/documents')>()),
  openDocument: vi.fn(async (body: string) => body),
}));

const KEY_A = new Uint8Array(PrivateKey.fromHex('0a'.repeat(32)).toArray());
const KEY_B = new Uint8Array(PrivateKey.fromHex('0b'.repeat(32)).toArray());
const PUB_B = PrivateKey.fromHex('0b'.repeat(32)).toPublicKey().toString();
const MAYOR_A = PrivateKey.fromHex('0c'.repeat(32));
const MAYOR_B = PrivateKey.fromHex('0d'.repeat(32));
const B_URL = 'https://b.example/api';
const CURSOR = 'messages-cursor';

const view = (name: string) => JSON.stringify({ v: 2, written_at: '2026-01-01T00:00:00Z', hosts: [{ name, last_sync: '' }] });

function record(seq: number, messageClass: MessageClass, text: string) {
  const payload = encryptMessage({ text, class: messageClass, senderPrivateKeyHex: MAYOR_B.toHex(), recipientPublicKeyHex: PUB_B });
  return { seq, txid: seq.toString(16).padStart(64, '0'), vout: 0, payload };
}

/** B's one page: a message in a channel of its own, an answer on the Talk line, and a live card. */
const pageOfB = () => [
  record(1, 'message', encodeThreadedMessage({ thread: { topic: 'luke garden' }, text: 'one' })),
  record(2, 'talk', JSON.stringify({ talk: { id: 't1', turn: 1 }, role: 'answer', text: 'two' })),
  record(3, 'card', JSON.stringify({ title: 'Card of B', items: [] })),
];

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function letStorageRun(turns = 100): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
}

async function until(held: () => boolean | Promise<boolean>): Promise<void> {
  const end = Date.now() + 10_000;
  while (!(await held())) {
    if (Date.now() > end) throw new Error('It never happened.');
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const json = (body: unknown, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let pageB: unknown[];
/** What B's GET /view answers with, when it answers. */
let viewOfB: () => Promise<Response>;
let viewAskedOfB: boolean;

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const ofB = url.startsWith(B_URL);
  if (url.endsWith('/challenge')) return json({ nonce: 'c'.repeat(64) });
  if (url.endsWith('/me')) return json({ pubkey: '', mayor: (ofB ? MAYOR_B : MAYOR_A).toPublicKey().toString(), network: 'testnet', features: ['view'] });
  if (url.includes('/messages') && init?.method === 'POST') return json({ txid: 'direct:' + 'ab'.repeat(32) });
  if (url.includes('/messages')) {
    const since = Number(new URL(url, 'https://a.example').searchParams.get('since'));
    return ofB && since === 0 ? json({ records: pageB, next: 3 }) : json({ records: [], next: since });
  }
  if (url.includes('/view')) {
    if (!ofB) return json(view('host of A'));
    viewAskedOfB = true;
    return viewOfB();
  }
  return json({}, 404);
});

let b: Awaited<ReturnType<typeof addAccount>>;

beforeEach(async () => {
  vi.useRealTimers();
  vi.stubGlobal('fetch', fetchStub);
  stopLive();
  forgetOutboxState();
  lock();
  dismissAnswerWaiting();
  clearStandby();
  await resetAccounts();
  await loadAccounts();
  b = await addAccount({ name: 'Luke', backendUrl: B_URL });
  // B is a new account each time, its store empty; account 1's is the same from case to case.
  await Promise.all([db.messages.clear(), db.view.clear(), db.cards.clear(), db.outbox.clear()]);
  await db.settings.delete('mayor-public-key');
  await db.settings.put({ key: CURSOR, value: 7 });
  pageB = pageOfB();
  viewOfB = async () => json(view('host of B'));
  viewAskedOfB = false;
});

afterEach(async () => {
  stopLive();
  vi.useRealTimers();
  await letStorageRun();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Account B on screen, its first sync begun. */
async function startB(): Promise<void> {
  await switchAccount(b.id);
  setKey(KEY_B);
  startLive(KEY_B);
}

/** The switch to account 1 (A) while B's sync is held: it gives up waiting after QUIET_LIMIT_MS. */
async function leaveForA(): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let switched = false;
  const switching = switchAccount('1').then(() => (switched = true));
  await letStorageRun();
  await vi.advanceTimersByTimeAsync(QUIET_LIMIT_MS - 100);
  expect(switched).toBe(false);
  await vi.advanceTimersByTimeAsync(200);
  await switching;
  vi.useRealTimers();
}

/** A's connection starts and finishes its first sync. */
async function startA(): Promise<void> {
  setKey(KEY_A);
  startLive(KEY_A);
  await until(() => getLiveState().syncs === 1);
}

/** Holds B's page between the first record and the second, outside any transaction. */
function holdMidPage() {
  const gate = deferred();
  let held = false;
  const real = messagesRepo.atomically.bind(messagesRepo);
  let calls = 0;
  vi.spyOn(messagesRepo, 'atomically').mockImplementation(async <T>(...args: Parameters<typeof real>) => {
    if (++calls === 2) {
      held = true;
      await gate.promise;
    }
    return real(...args) as Promise<T>;
  });
  return { gate, held: () => held };
}

/** Holds B's page inside the second record's transaction, between its reads and its write. */
function holdInTransaction() {
  const gate = deferred();
  let held = false;
  const real = messagesRepo.findTwin.bind(messagesRepo);
  let calls = 0;
  vi.spyOn(messagesRepo, 'findTwin').mockImplementation(async (...args: Parameters<typeof real>) => {
    if (++calls === 2) {
      held = true;
      await Dexie.waitFor(gate.promise);
    }
    return real(...args);
  });
  return { gate, held: () => held };
}

async function expectNothingOfBInA(): Promise<void> {
  expect((await accountDb('1').messages.toArray()).map((row) => row.txid)).toEqual([]);
  expect(await accountDb('1').cards.count()).toBe(0);
  expect((await accountDb('1').settings.get(CURSOR))?.value).toBe(7);
}

describe('a sync that outlives a switch of account', () => {
  it.each([
    ['in the middle of a page', holdMidPage],
    ['inside a record’s transaction', holdInTransaction],
  ])('held %s, then let go: A’s store holds nothing of B, and A’s screen says nothing of B', async (_name, hold) => {
    const { gate, held } = hold();
    await startB();
    await until(held);
    await leaveForA();
    await startA();

    gate.resolve();
    await letStorageRun(300);

    await expectNothingOfBInA();
    expect(await messagesRepo.countUnread()).toBe(0);
    expect(getAnswerWaiting()).toBeUndefined();
    expect(getLiveState().error).toBeUndefined();
    expect(getLiveState().syncs).toBe(1);
    expect(getLiveState().mayorKey).toBe(MAYOR_A.toPublicKey().toString());
  });

  it('held on B’s view fetch: A’s stored view stays A’s own', async () => {
    const answer = deferred<Response>();
    viewOfB = () => answer.promise;
    await startB();
    await until(() => viewAskedOfB);
    await leaveForA();
    await startA();
    expect((await accountDb('1').view.get('current'))?.plaintext).toBe(view('host of A'));

    answer.resolve(json(view('host of B')));
    await letStorageRun(300);

    expect((await accountDb('1').view.get('current'))?.plaintext).toBe(view('host of A'));
    expect(getLiveState().error).toBeUndefined();
  });

  it('a late answer of B’s does not say on A’s screen that B’s home is down', async () => {
    const answer = deferred<Response>();
    viewOfB = () => answer.promise;
    await startB();
    await until(() => viewAskedOfB);
    await leaveForA();
    await startA();

    answer.resolve(json({ standby: true, home: 'laptop' }, 503));
    await letStorageRun(300);

    expect(getStandby()).toBeNull();
    expect(getLiveState().error).toBeUndefined();
  });

  it('that finishes within the limit still has all its records in B’s store', async () => {
    const { gate, held } = holdMidPage();
    await startB();
    await until(held);
    const switching = switchAccount('1');
    await letStorageRun();
    gate.resolve();
    await switching;

    expect(await accountDb(b.id).messages.count()).toBe(3);
    expect(await accountDb(b.id).cards.count()).toBe(1);
    await expectNothingOfBInA();
  });

  it('that never settles holds the switch no longer than the limit', async () => {
    const { gate, held } = holdMidPage();
    await startB();
    await until(held);
    await leaveForA(); // asserts it is still waiting just short of the limit, and done just past it
    gate.resolve();
    await letStorageRun(300);
  });
});

describe('the other writes that can be at work when the account changes', () => {
  it('the Mayor’s key is pinned in the store of the account that asked', async () => {
    await switchAccount(b.id);
    const pinning = reconcileMayorKey(MAYOR_B.toPublicKey().toString());
    activateAccountDb('1'); // what a switch does, between the read of the pin and its write
    await pinning;
    expect(await accountDb('1').settings.get('mayor-public-key')).toBeUndefined();
    expect((await accountDb(b.id).settings.get('mayor-public-key'))?.value).toBe(MAYOR_B.toPublicKey().toString());
  });

  it('a sent message is kept in the store of the account it was sent from', async () => {
    await switchAccount(b.id);
    const sending = deliver('hello', 'message', { key: KEY_B, mayorKey: MAYOR_B.toPublicKey().toString(), direct: true, apiBase: B_URL });
    activateAccountDb('1');
    await sending;
    await settledWrites();
    expect(await accountDb('1').messages.count()).toBe(0);
    expect(await accountDb(b.id).messages.count()).toBe(1);
  });

  it('acking B’s sent rows does not touch the row of the same id in A’s outbox', async () => {
    const txid = 'cd'.repeat(32);
    const row = { kind: 'action' as const, bead: 'mw-1', payload: {}, created: Date.now(), attempts: 1, state: 'sent' as const, txid };
    const idB = await accountDb(b.id).outbox.add({ ...row });
    const idA = await accountDb('1').outbox.add({ ...row, txid: 'ef'.repeat(32), id: idB });
    await accountDb(b.id).events.put({ seq: 1, kind: 'x', bead: 'mw-1', detail: txid, ts: '', to: '', lane: 'ordinary' } as never);
    await switchAccount(b.id);
    const acking = ackSent();
    activateAccountDb('1');
    await acking;
    expect((await accountDb('1').outbox.get(idA))?.state).toBe('sent');
    expect((await accountDb(b.id).outbox.get(idB))?.state).toBe('acked');
  });
});
