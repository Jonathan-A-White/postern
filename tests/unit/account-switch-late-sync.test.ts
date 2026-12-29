// mw-06ggew.125: a sync still at work after a switch of account has given up waiting for it (QUIET_LIMIT_MS) writes into
// the store of the account it began for, or not at all. `db` looks the active account up at each use, so every case here
// holds account B's sync in the middle, switches to account 1 (A), lets it go on, and reads A's store and screen.
// mw-06ggew.132: the rest of what outlives a switch: the answer and ring bars, a queued file's upload, the coins a
// spend picks, waiting Later taps, and what the sweep for the same fault found beside them.
// mw-06ggew.136: a message or a Talk turn he sends is the account's he sent it in, though its files are still being packed
// (or its parts queued, or its card read) when he switches.
// mw-ncb3zqc: and so is what he said, though the recogniser's last words or the voice note come back after the switch.
// mw-06ggew.158: and a key he is making, restoring or unlocking, though the passkey or the derivation answers after it.
// mw-06ggew.165: and a filter he saves or deletes, or a thread he archives, though the list is still being read.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import { PrivateKey, Transaction } from '@bsv/sdk';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { installMic } from 'voice-kit/testing/mic';
import { chainConfig } from 'spell-forge-bsv';
import { App } from '../../src/App';
import { KeyVault } from '../../src/key';
import { addAccountByUrl } from '../../src/services/accountSetup';
import { unlockWithPasskey, unlockWithPhrase } from '../../src/services/unlock';
import { deriveAesKeyFromPhrase, deriveAesKeyFromPrf, deriveMasterKey, publicKeyHexFromMasterKey, wrapKey } from '../../src/services/vault';
import type { VaultRow } from '../../src/data/db';
import { installMockAuthenticator, removeMockAuthenticator } from '../support/webauthn-mock';
import { Composer } from '../../src/cockpit/Composer';
import { keepFailedWords } from '../../src/cockpit/useDraft';
import { currentToasts } from '../../src/ui/toastStore';
import { NeedCard } from '../../src/cockpit/NeedCard';
import { forgetTaps, useOneTap } from '../../src/cockpit/oneTap';
import { deleteFilter, saveFilter } from '../../src/cockpit/savedFilters';
import { sendToThread, sendTurn } from '../../src/cockpit/send';
import { useTalkLine } from '../../src/cockpit/useTalkLine';
import { accountDb, activateAccountDb, db } from '../../src/data/db';
import { accountsRepo, draftsRepo, messagesRepo, outboxRepo, settingsRepo, vaultRepo } from '../../src/data/repositories';
import { EMPTY_FILTER, type SavedFilter } from '../../src/model/filter';
import { EMPTY_SETTING, recordedWords } from '../../src/model/ideasOnly';
import type { Need } from '../../src/model/view';
import { forgetHeardIdeasOnly } from '../../src/services/ideasOnly';
import { installHonestSpeech } from '../support/honest-speech';
import { addAccount, loadAccounts, resetAccounts, switchAccount } from '../../src/services/accounts';
import { getKey, lock, setKey, setKeyFor } from '../../src/services/keySession';
import { QUIET_LIMIT_MS, deliverOptions, getLiveState, startLive, stopLive } from '../../src/services/live';
import { dismissIncomingRing, getIncomingRing, ringInApp } from '../../src/services/ringIn';
import { enqueue, packBytes, settledOutbox } from '../../src/services/outbox';
import { inSpendTurn } from '../../src/services/spendable';
import { sendTextMessage } from '../../src/services/send';
import { issueLicence } from '../../src/services/issue';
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

/** While set, a file's sealing waits for it: the upload that follows is asked for only then. */
const sealing = vi.hoisted(() => ({ gate: undefined as Promise<void> | undefined, held: false }));
vi.mock('../../src/services/messages', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/messages')>();
  return {
    ...real,
    sealAttachment: async (...args: Parameters<typeof real.sealAttachment>) => {
      if (sealing.gate) {
        sealing.held = true;
        await sealing.gate;
      }
      return real.sealAttachment(...args);
    },
  };
});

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
/** What both backends say they serve. */
let features: string[];
/** What B's POST /messages answers with. */
let postToB: () => Promise<Response>;
/** What B's GET /utxos answers with. */
let utxosOfB: () => Promise<Response>;

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const ofB = url.startsWith(B_URL);
  if (url.endsWith('/challenge')) return json({ nonce: 'c'.repeat(64) });
  if (url.endsWith('/me')) return json({ pubkey: '', mayor: (ofB ? MAYOR_B : MAYOR_A).toPublicKey().toString(), network: 'testnet', features });
  if (url.includes('/messages') && init?.method === 'POST') return ofB ? postToB() : json({ txid: 'direct:' + 'ab'.repeat(32) });
  if (url.endsWith('/blobs')) return json({ hash: 'ab'.repeat(32), size: 40 });
  if (url.includes('/utxos/')) return ofB ? utxosOfB() : json({ utxos: [] });
  if (url.endsWith('/broadcast')) return json({ txid: '9'.repeat(64) });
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
  dismissIncomingRing();
  forgetTaps();
  sealing.gate = undefined;
  sealing.held = false;
  fetchStub.mockClear();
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
  features = ['view'];
  postToB = async () => json({ txid: 'direct:' + 'cd'.repeat(32) });
  utxosOfB = async () => json({ utxos: [] });
});

afterEach(async () => {
  cleanup();
  lock();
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

/** The switch to account 1 (A) while something of B's is held: each thing waited for on leaving is given up on within its limit. */
async function switchPast(): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const switching = switchAccount('1');
  await letStorageRun();
  await vi.advanceTimersByTimeAsync(QUIET_LIMIT_MS * 2);
  await switching;
  vi.useRealTimers();
}

/** The full addresses asked of the backend that end with `end`, or hold it, with the method when one is named. */
const asked = (end: string, method?: string): string[] =>
  fetchStub.mock.calls.filter(([input, init]) => String(input).includes(end) && (method === undefined || init?.method === method)).map(([input]) => String(input));

const addressB = () => PrivateKey.fromHex('0b'.repeat(32)).toAddress(chainConfig.network);

describe('mw-06ggew.128: the bars of the account he left', () => {
  it('B’s waiting answer and B’s incoming ring are both gone after the switch', async () => {
    await startB();
    await until(() => getAnswerWaiting() !== undefined);
    expect(await ringInApp({ txid: 'ring-b', reason: 'B calls' })).toBe('banner');
    expect(getIncomingRing()?.txid).toBe('ring-b');

    await switchAccount('1');

    expect(getAnswerWaiting()).toBeUndefined();
    expect(getIncomingRing()).toBeUndefined();
  });

  it('a ring of B’s still asking for its notification at the switch puts no banner on A’s screen', async () => {
    const registration = deferred<undefined>();
    vi.stubGlobal('Notification', { permission: 'granted' });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: () => registration.promise } });
    try {
      await switchAccount(b.id);
      const ringing = ringInApp({ txid: 'ring-b', reason: 'B calls' });
      await switchAccount('1');
      registration.resolve(undefined);
      await ringing;

      expect(getIncomingRing()).toBeUndefined();
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });
});

describe('mw-06ggew.129: a queued file’s upload', () => {
  it('still sealing at the switch, goes to B’s backend', async () => {
    const gate = deferred();
    sealing.gate = gate.promise;
    await startB();
    await until(() => getLiveState().syncs === 1);
    await enqueue({ kind: 'message', payload: { text: 'a photo', files: [{ name: 'a.txt', type: 'text/plain', data: packBytes(new Uint8Array([1, 2, 3])) }] } });
    await until(() => sealing.held);
    await switchPast();

    gate.resolve();
    await until(() => asked('/blobs', 'POST').length > 0);
    await settledOutbox();

    expect(asked('/blobs', 'POST')).toEqual([`${B_URL}/blobs`]);
  });
});

describe('mw-06ggew.130: the coins a spend of B’s picks', () => {
  const SPENT = '1'.repeat(64);
  const FREE = '2'.repeat(64);

  it('come from B’s pending spends, and the settled ones are forgotten in B’s store alone', async () => {
    const spend = (txid: string, outpoint: string) => ({ txid, outpoints: [outpoint], createdAt: new Date() });
    await accountDb('1').pendingSpends.clear();
    await accountDb('1').pendingSpends.put(spend('settled', `${'f'.repeat(64)}:0`));
    await accountDb(b.id).pendingSpends.bulkPut([spend('waiting', `${SPENT}:0`), spend('settled', `${'f'.repeat(64)}:0`)]);
    const list = deferred<Response>();
    utxosOfB = () => list.promise;
    await switchAccount(b.id);
    const sending = sendTextMessage({ text: 'hi', class: 'message', senderKey: KEY_B, recipientPublicKeyHex: MAYOR_B.toPublicKey().toString(), apiBase: B_URL });
    await until(() => asked('/utxos/').length === 1);

    await switchAccount('1');
    list.resolve(json({ utxos: [{ txid: SPENT, vout: 0, satoshis: 5000 }, { txid: FREE, vout: 0, satoshis: 5000 }] }));
    const txid = await sending;

    const broadcast = fetchStub.mock.calls.find(([input]) => String(input).endsWith('/broadcast'));
    const { rawtx } = JSON.parse(String(broadcast?.[1]?.body)) as { rawtx: string };
    expect(Transaction.fromHex(rawtx).inputs.map((input) => input.sourceTXID)).toEqual([FREE]);
    expect((await accountDb(b.id).pendingSpends.toArray()).map((row) => row.txid).sort()).toEqual([txid, 'waiting'].sort());
    expect((await accountDb('1').pendingSpends.toArray()).map((row) => row.txid)).toEqual(['settled']);
  });

  it('an issue waiting its turn at the switch still asks B’s backend for the coins', async () => {
    const turn = deferred();
    await switchAccount(b.id);
    const ahead = inSpendTurn(addressB(), () => turn.promise);
    const issuing = issueLicence({ issuerKey: KEY_B, holderPublicKeyHex: MAYOR_A.toPublicKey().toString(), collection: 'c' }).catch((err: unknown) => err);
    await switchAccount('1');
    turn.resolve();
    await ahead;
    await issuing;

    expect(asked('/utxos/')).toEqual([`${B_URL}/utxos/${addressB()}`]);
  });
});

describe('mw-06ggew.131: two Later taps taken in B, the account switched while the first is being sent', () => {
  const RINGS = ['direct:ring1', 'direct:ring2'];
  const waitingIn = async (id: string) => ((await accountDb(id).settings.get('pendingLaters'))?.value as string[] | undefined) ?? [];

  beforeEach(() => {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: Object.assign(new EventTarget(), { controller: null, getRegistration: async () => undefined, ready: new Promise(() => undefined) }) });
  });
  afterEach(() => {
    cleanup();
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });

  it.each([
    ['is taken', 200, [RINGS[1]]],
    ['is refused', 500, RINGS],
  ])('the first %s: what is not sent waits in B’s store, and A holds neither', async (_name, status, kept) => {
    features = ['view', 'direct'];
    await accountDb('1').settings.delete('pendingLaters');
    const answer = deferred<Response>();
    postToB = () => answer.promise;
    await startB();
    await until(() => getLiveState().syncs === 1);
    await vaultRepo.save({ mode: 'phrase', ciphertext: new ArrayBuffer(48), iv: new Uint8Array(12), salt: new Uint8Array(16), publicKeyHex: PUB_B });
    for (const ring of RINGS) await settingsRepo.addPendingLater(ring);
    render(createElement(App));
    await until(() => asked('/messages', 'POST').length === 1);

    await act(() => switchAccount('1'));
    await act(async () => {
      answer.resolve(json(status === 200 ? { txid: 'direct:' + 'cd'.repeat(32) } : { error: 'no' }, status));
      await letStorageRun(300);
    });
    await settledWrites();

    expect(asked('/messages', 'POST')).toEqual([`${B_URL}/messages`]);
    expect(await waitingIn(b.id)).toEqual(kept);
    expect(await waitingIn('1')).toEqual([]);
  });
});

describe('mw-06ggew.132: what the sweep found', () => {
  it('a send made before the switch keeps B’s backend and B’s store', async () => {
    await startB();
    await until(() => getLiveState().syncs === 1);

    expect(deliverOptions(KEY_B)).toMatchObject({ apiBase: B_URL, accountId: b.id });
  });

  it('a tap sent in B does not hold the button of A’s bead of the same name', async () => {
    await switchAccount(b.id);
    const inB = renderHook(() => useOneTap('mw-1', 'release'));
    await act(() => inB.result.current.tap(async () => 'sent'));
    expect(inB.result.current.waiting).toBe(true);
    inB.unmount();

    await act(() => switchAccount('1'));

    expect(renderHook(() => useOneTap('mw-1', 'release')).result.current.waiting).toBe(false);
  });
});

/** Holds every file's packing (outbox.ts packFile) until the gate opens. */
function holdPacking() {
  const gate = deferred();
  let held = false;
  const real = FileReader.prototype.readAsDataURL;
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader, blob: Blob) {
    held = true;
    void gate.promise.then(() => real.call(this, blob));
  });
  return { gate, held: () => held };
}

const PICTURE = { name: 'a.txt', type: 'text/plain', bytes: new Uint8Array([1, 2, 3]) };
const rowsOf = (id: string) => accountDb(id).outbox.toArray();

describe('mw-06ggew.136: what he sends is the account’s he sent it in', () => {
  beforeEach(async () => {
    forgetHeardIdeasOnly();
    await accountDb('1').outbox.clear();
    await switchAccount(b.id);
    setKey(KEY_B);
  });

  it.each([
    ['a message', () => sendToThread(undefined, 'a photo', [PICTURE])],
    ['a Talk turn', () => sendTurn({ talk: { id: 't1', turn: 1 }, role: 'turn', text: 'a photo' }, [PICTURE])],
  ])('%s with a file, the account switched while the file is packed: the row is in the first account’s outbox alone', async (_name, send) => {
    const { gate, held } = holdPacking();
    const sending = send();
    await until(held);
    await switchAccount('1');
    gate.resolve();
    await sending;
    await settledOutbox();

    expect((await rowsOf(b.id)).map((row) => row.state)).toEqual(['pending']);
    expect(await rowsOf('1')).toEqual([]);
  });

  it('Ideas only on in the first account and off in the second, switched while the file is packed: the row carries the first account’s note', async () => {
    const onUntil = Math.floor(Date.now() / 1000) + 3600;
    await accountsRepo.update(b.id, { ideasOnly: { key: PUB_B, setting: EMPTY_SETTING, state: { on: true, until: onUntil, by: 'until' }, at: Date.now() } });
    const { gate, held } = holdPacking();
    const sending = sendToThread(undefined, 'a photo', [PICTURE]);
    await until(held);
    await switchAccount('1');
    setKey(KEY_A);
    gate.resolve();
    await sending;

    expect((await rowsOf(b.id)).map((row) => row.recorded)).toEqual([recordedWords(onUntil, Date.now())]);
  });

  it('a long Talk turn switched while its first part is written: every part is in the first account’s outbox', async () => {
    const mic = installMic(window);
    const speech = installHonestSpeech();
    try {
      const gate = deferred();
      let held = false;
      const real = outboxRepo.add.bind(outboxRepo);
      vi.spyOn(outboxRepo, 'add').mockImplementationOnce(async (...args: Parameters<typeof real>) => {
        held = true;
        await gate.promise;
        return real(...args);
      });
      const view = renderHook(() => useTalkLine());
      await waitFor(() => expect(view.result.current.supported).toBe(true));
      act(() => {
        view.result.current.words.begin();
      });
      act(() => view.result.current.words.send('word '.repeat(5000).trim()));
      await until(() => held);
      await switchAccount('1');
      gate.resolve();
      await until(async () => (await rowsOf(b.id)).length + (await rowsOf('1')).length > 1);
      await letStorageRun(300);

      expect((await rowsOf(b.id)).length).toBeGreaterThan(1);
      expect(await rowsOf('1')).toEqual([]);
      view.unmount();
    } finally {
      mic.uninstall();
      speech.uninstall();
    }
  });

  it('an answer whose card is still being read at the switch is in the first account’s outbox', async () => {
    const gate = deferred();
    let held = false;
    const real = messagesRepo.inThread.bind(messagesRepo);
    const need = { kind: 'question', bead: 'mw-1', epic: '', title: 'Which day?', since: new Date().toISOString(), text: '', recommended: '', options: ['Weekly'], blocks: 0, steps: [] } as unknown as Need;
    render(createElement(NeedCard, { need }));
    const option = await screen.findByRole('button', { name: /Weekly/ });
    vi.spyOn(messagesRepo, 'inThread').mockImplementation(async (...args: Parameters<typeof real>) => {
      held = true;
      await gate.promise;
      return real(...args);
    });
    fireEvent.click(option);
    await until(() => held);
    await act(() => switchAccount('1'));
    await act(async () => {
      gate.resolve();
      await letStorageRun(300);
    });

    expect((await rowsOf(b.id)).map((row) => row.kind)).toEqual(['answer']);
    expect(await rowsOf('1')).toEqual([]);
  });
});

describe('mw-ncb3zqc: a spoken message released just before the switch is the account’s he spoke in', () => {
  let mic: ReturnType<typeof installMic>;
  let speech: ReturnType<typeof installHonestSpeech>;
  const onUntil = () => Math.floor(Date.now() / 1000) + 3600;

  beforeEach(async () => {
    forgetHeardIdeasOnly();
    await accountDb('1').outbox.clear();
    await switchAccount(b.id);
    setKey(KEY_B);
    mic = installMic(window);
    speech = installHonestSpeech();
  });
  afterEach(() => {
    cleanup();
    speech.uninstall();
    mic.uninstall();
  });

  /** Holds the fake's `stop` (the recogniser's last words, or the recording) until the gate opens. */
  function holdStop(prototype: { stop(): void }) {
    const gate = deferred();
    let held = false;
    const real = prototype.stop;
    vi.spyOn(prototype, 'stop').mockImplementation(function (this: { stop(): void }) {
      held = true;
      void gate.promise.then(() => real.call(this));
    });
    return { gate, held: () => held };
  }

  const heardSomething = () => mic.recognitions.length > 0 && new Promise<void>((resolve) => mic.recognitions.at(-1)?.addEventListener('result', () => resolve()));

  /** The real Composer, its bar held until some words have come. What `after` returns is App's key: the screen starts again. */
  async function holdTheComposer() {
    const view = render(createElement(Composer, { key: b.id, thread: undefined }));
    fireEvent.click(screen.getByRole('button', { name: 'Speak a message' }));
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Hold to talk' }));
    await waitFor(() => expect(mic.recognitions).toHaveLength(1));
    await act(async () => void (await heardSomething()));
    const bar = screen.getByRole('button', { name: 'Release to send' });
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 300, bottom: 96, width: 300, height: 96, x: 0, y: 0, toJSON: () => ({}) });
    const letGo = () => fireEvent.pointerUp(bar, { clientX: 10, clientY: 10 });
    const leave = async () => {
      await act(() => switchAccount('1'));
      setKey(KEY_A);
      view.rerender(createElement(Composer, { key: '1', thread: undefined }));
    };
    return { letGo, leave };
  }

  async function ideasOnlyOnForB(until: number): Promise<void> {
    await accountsRepo.update(b.id, { ideasOnly: { key: PUB_B, setting: EMPTY_SETTING, state: { on: true, until, by: 'until' }, at: Date.now() } });
  }

  const inEitherOutbox = async () => (await rowsOf(b.id)).length + (await rowsOf('1')).length > 0;

  it('the recogniser’s last words come back after the switch: the message is in the first account’s outbox, with its Ideas only note', async () => {
    const until_ = onUntil();
    await ideasOnlyOnForB(until_);
    const composer = await holdTheComposer();
    const { gate, held } = holdStop(mic.SpeechRecognition.prototype);
    composer.letGo();
    await until(held);
    await composer.leave();
    await act(async () => {
      gate.resolve();
      await until(inEitherOutbox);
      await settledOutbox();
    });

    expect(await rowsOf('1')).toEqual([]);
    expect((await rowsOf(b.id)).map((row) => [row.kind, row.recorded])).toEqual([['message', recordedWords(until_, Date.now())]]);
  });

  it('the voice note comes back after the switch: the message and its note are in the first account’s outbox', async () => {
    // a browser that cannot list its inputs is one the hold records on (voice-kit useHold)
    Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: undefined, configurable: true });
    const composer = await holdTheComposer();
    await waitFor(() => expect(mic.recorders).toHaveLength(1));
    const { gate, held } = holdStop(mic.MediaRecorder.prototype);
    composer.letGo();
    await until(held);
    await composer.leave();
    await act(async () => {
      gate.resolve();
      await until(inEitherOutbox);
      await settledOutbox();
    });

    expect(await rowsOf('1')).toEqual([]);
    const rows = await rowsOf(b.id);
    expect(rows.map((row) => row.kind)).toEqual(['message']);
    expect((rows[0].payload.files as { type: string }[]).map((file) => file.type)).toEqual(['audio/webm']);
  });

  it('a held Talk turn whose last words come back after the switch is in the first account’s outbox', async () => {
    const view = renderHook(() => useTalkLine());
    await waitFor(() => expect(view.result.current.supported).toBe(true));
    act(() => view.result.current.press());
    await act(() => until(() => mic.recognitions.length === 1));
    await act(async () => void (await heardSomething()));
    expect(view.result.current.transcript).not.toBe('');
    const { gate, held } = holdStop(mic.SpeechRecognition.prototype);
    let released!: Promise<void>;
    act(() => void (released = view.result.current.release()));
    await until(held);
    await act(() => switchAccount('1'));
    view.unmount();
    gate.resolve();
    await released;
    await letStorageRun(300);
    await settledOutbox();

    expect(await rowsOf('1')).toEqual([]);
    const rows = await rowsOf(b.id);
    expect(rows.map((row) => row.kind)).toEqual(['turn']);
    expect((rows[0].payload.turn as { text: string }).text).not.toBe('');
  });

  it('a Talk turn from words sent after the switch took the line is in the first account’s outbox', async () => {
    const view = renderHook(() => useTalkLine());
    await waitFor(() => expect(view.result.current.supported).toBe(true));
    act(() => void view.result.current.words.begin());
    const { words } = view.result.current;
    await act(() => switchAccount('1'));
    view.unmount();
    words.send('which day');
    await letStorageRun(300);
    await settledOutbox();

    expect(await rowsOf('1')).toEqual([]);
    expect((await rowsOf(b.id)).map((row) => row.label)).toEqual(['which day']);
  });

  // mw-06ggew.157: and words that are to wait in the box go into its draft once he has left it.
  describe('mw-06ggew.157: words that come back once the composer has gone', () => {
    /** Me > Talk > Send: by button, so letting go puts the words in the box. */
    const sendByButton = () => localStorage.setItem('postern.talk', JSON.stringify({ send: 'button' }));
    afterEach(() => localStorage.removeItem('postern.talk'));
    const key = draftsRepo.keyFor(undefined);
    const draftOf = async (id: string) => (await accountDb(id).settings.get(key))?.value as string | undefined;
    const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    const times = (text: string, words: string) => text.split(words).length - 1;

    /** The real Composer, its bar held until some words have come, `before` put in the box meanwhile. */
    async function hold(before: string, release = 'Release to keep it in the box') {
      const view = render(createElement(Composer, { key: b.id, thread: undefined }));
      fireEvent.click(screen.getByRole('button', { name: 'Speak a message' }));
      fireEvent.pointerDown(await screen.findByRole('button', { name: 'Hold to talk' }));
      await waitFor(() => expect(mic.recognitions).toHaveLength(1));
      await act(async () => void (await heardSomething()));
      if (before) {
        act(() => keepFailedWords(key, { body: before, words: before }, b.id));
        await until(async () => (await draftOf(b.id)) === before);
      }
      const said = screen.getByTestId('live-transcript').textContent!;
      const bar = screen.getByRole('button', { name: release });
      vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 300, bottom: 96, width: 300, height: 96, x: 0, y: 0, toJSON: () => ({}) });
      const letGo = () => fireEvent.pointerUp(bar, { clientX: 10, clientY: 10 });
      return { view, letGo, said };
    }

    async function comeBack(gate: { resolve: () => void }): Promise<void> {
      await act(async () => {
        gate.resolve();
        await letStorageRun(300);
        await settledOutbox();
      });
    }

    it('Send by button, switched before they come: the old words and the new are each once in the first account’s draft', async () => {
      sendByButton();
      const { view, letGo, said } = await hold('the old words');
      const { gate, held } = holdStop(mic.SpeechRecognition.prototype);
      letGo();
      await until(held);
      await act(() => switchAccount('1'));
      setKey(KEY_A);
      view.rerender(createElement(Composer, { key: '1', thread: undefined }));
      await comeBack(gate);

      await until(async () => ((await draftOf(b.id)) ?? '').includes(said));
      const draft = (await draftOf(b.id))!;
      expect(times(draft, 'the old words')).toBe(1);
      expect(times(draft, said)).toBe(1);
      expect(await draftOf('1')).toBeUndefined();
      expect(await rowsOf(b.id)).toEqual([]);
    });

    it('Send by button, left and opened again before they come: the box holds them and what he typed there', async () => {
      sendByButton();
      const { view, letGo, said } = await hold('the old words');
      const { gate, held } = holdStop(mic.SpeechRecognition.prototype);
      letGo();
      await until(held);
      view.unmount();
      render(createElement(Composer, { key: b.id, thread: undefined }));
      await waitFor(() => expect(box().value).toBe('the old words'));
      fireEvent.change(box(), { target: { value: 'the old words and typed since' } });
      await comeBack(gate);

      await waitFor(() => expect(box().value).toContain(said));
      expect(times(box().value, 'the old words')).toBe(1);
      expect(times(box().value, 'typed since')).toBe(1);
      expect(times(box().value, said)).toBe(1);
      await until(async () => (await draftOf(b.id)) === box().value);
    });

    it('Send by button, the voice note of such a hold is not kept, and one toast says so', async () => {
      Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: undefined, configurable: true });
      sendByButton();
      const { view, letGo, said } = await hold('');
      await waitFor(() => expect(mic.recorders).toHaveLength(1));
      const { gate, held } = holdStop(mic.MediaRecorder.prototype);
      letGo();
      await until(held);
      view.unmount();
      await comeBack(gate);

      await until(async () => (await draftOf(b.id)) === said);
      expect(currentToasts().filter((shown) => shown.text.includes('recording was not'))).toHaveLength(1);
    });

    it('Send on release, left and opened again before they come: what he typed there stays in the draft', async () => {
      const { view, letGo } = await hold('', 'Release to send');
      const { gate, held } = holdStop(mic.SpeechRecognition.prototype);
      letGo();
      await until(held);
      view.unmount();
      render(createElement(Composer, { key: b.id, thread: undefined }));
      fireEvent.change(box(), { target: { value: 'typed since' } });
      await until(async () => (await draftOf(b.id)) === 'typed since');
      await comeBack(gate);

      await until(async () => (await rowsOf(b.id)).length > 0);
      await letStorageRun();
      expect((await rowsOf(b.id)).map((row) => row.kind)).toEqual(['message']);
      expect(await draftOf(b.id)).toBe('typed since');
    });
  });
});

describe('mw-06ggew.158: a key made, restored or unlocked while he switches account is the account’s he began in', () => {
  const PHRASE = `${'abandon '.repeat(11)}about`;

  /** The second account's own vault row, and its key in hand; the first account is on screen with neither. */
  let seeded: VaultRow;

  beforeEach(async () => {
    lock();
    await accountDb('1').vault.clear();
    seeded = { id: 'default', mode: 'phrase', ciphertext: new Uint8Array(48).fill(7).buffer, iv: new Uint8Array(12).fill(8), salt: new Uint8Array(16).fill(9), publicKeyHex: PUB_B };
    await accountDb(b.id).vault.put(seeded);
    setKeyFor(b.id, KEY_B);
  });

  afterEach(() => {
    removeMockAuthenticator();
  });

  const bytes = (value: unknown) => (value === undefined ? undefined : Array.from(new Uint8Array(value as ArrayBuffer)));
  const stored = (row: VaultRow | undefined) => row && { ...row, ciphertext: bytes(row.ciphertext), iv: bytes(row.iv), salt: bytes(row.salt), credentialId: bytes(row.credentialId) };

  /** A fingerprint phone whose next assertion waits for the gate. */
  function holdPasskey() {
    const gate = deferred();
    let held = false;
    const authenticator = installMockAuthenticator({ prfSupported: true });
    const answer = authenticator.get.getMockImplementation() as () => Promise<unknown>;
    authenticator.get.mockImplementation(async () => {
      held = true;
      await gate.promise;
      return answer();
    });
    return { gate, held: () => held };
  }

  /** No passkey: the derivation of the wrapping key from the phrase waits for the gate. */
  function holdDerivation() {
    const gate = deferred();
    let held = false;
    const real = crypto.subtle.deriveKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'deriveKey').mockImplementation((async (...args: Parameters<typeof real>) => {
      held = true;
      await gate.promise;
      return real(...args);
    }) as typeof crypto.subtle.deriveKey);
    return { gate, held: () => held };
  }

  const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));

  async function restore(): Promise<void> {
    await click('Restore from a phrase');
    fireEvent.change(screen.getByLabelText('Recovery phrase'), { target: { value: PHRASE } });
    await click('Restore');
  }

  async function writeDown(): Promise<void> {
    await click('Generate a new key');
    await screen.findAllByTestId('mnemonic-word');
    await click("I've written it down");
  }

  async function expectTheSecondAsItWas(): Promise<void> {
    expect(stored(await accountDb(b.id).vault.get('default'))).toEqual(stored(seeded));
    expect(getKey()).toEqual(KEY_B);
  }

  it.each([
    ['a restore', 'the passkey is awaited', restore, holdPasskey],
    ['a restore', 'the phrase alone wraps the key', restore, holdDerivation],
    ['‘I’ve written it down’', 'the passkey is awaited', writeDown, holdPasskey],
    ['‘I’ve written it down’', 'the phrase alone wraps the key', writeDown, holdDerivation],
  ])('%s, switched while %s: the row and the key in hand are the first account’s, the second account as it was', async (_name, _while, make, hold) => {
    const { gate, held } = hold();
    const saved = vi.spyOn(vaultRepo, 'save');
    const view = render(createElement(KeyVault));
    await make();
    await until(held);
    await act(() => switchAccount(b.id));
    view.unmount(); // App starts every screen again under another account
    await act(async () => {
      gate.resolve();
      await until(() => saved.mock.results.length === 1);
      await saved.mock.results[0].value;
      await letStorageRun();
    });

    await expectTheSecondAsItWas();
    const row = await accountDb('1').vault.get('default');
    expect(row).toBeDefined();
    await switchAccount('1');
    const key = getKey() as Uint8Array;
    expect(key).not.toBeNull();
    expect(publicKeyHexFromMasterKey(key)).toBe(row?.publicKeyHex);
    if (make === restore) expect(key).toEqual(await deriveMasterKey(PHRASE));
  });

  /** The first account's stored key, wrapped by the passkey or by the phrase, with the next unlock held. */
  async function lockedFirst(mode: 'prf' | 'phrase'): Promise<{ row: VaultRow; gate: ReturnType<typeof deferred<void>>; held: () => boolean }> {
    const fields = { id: 'default', publicKeyHex: publicKeyHexFromMasterKey(KEY_A) };
    let row: VaultRow;
    let holding: ReturnType<typeof holdPasskey>;
    if (mode === 'prf') {
      const prompt = installMockAuthenticator({ prfSupported: true }).get as unknown as () => Promise<unknown>;
      const assertion = (await prompt()) as { getClientExtensionResults(): { prf: { results: { first: ArrayBuffer } } } };
      const wrapped = await wrapKey(KEY_A, await deriveAesKeyFromPrf(assertion.getClientExtensionResults().prf.results.first));
      row = { ...fields, mode, ...wrapped, credentialId: new Uint8Array(16).buffer };
      holding = holdPasskey();
    } else {
      const salt = new Uint8Array(16).fill(1);
      row = { ...fields, mode, salt, ...(await wrapKey(KEY_A, await deriveAesKeyFromPhrase(PHRASE, salt))) };
      holding = holdDerivation();
    }
    await accountDb('1').vault.put(row);
    return { row, ...holding };
  }

  async function expectOnlyTheFirstUnlocked(row: VaultRow): Promise<void> {
    await expectTheSecondAsItWas();
    expect(stored(await accountDb('1').vault.get('default'))).toEqual(stored(row));
    await switchAccount('1');
    expect(getKey()).toEqual(KEY_A);
  }

  it.each([
    ['the fingerprint', 'prf' as const],
    ['the phrase', 'phrase' as const],
  ])('an unlock on the Key screen by %s, switched before it ends: the first account is unlocked, the second as it was', async (_name, mode) => {
    const { row, gate, held } = await lockedFirst(mode);
    // The moment the first account's key is in hand, wherever it was put.
    const unwrapped = vi.spyOn(crypto.subtle, 'decrypt');
    const view = render(createElement(KeyVault));
    if (mode === 'prf') await click('Unlock with your fingerprint');
    else {
      fireEvent.change(await screen.findByLabelText('Recovery phrase'), { target: { value: PHRASE } });
      await click('Unlock');
    }
    await until(held);
    await act(() => switchAccount(b.id));
    view.unmount();
    await act(async () => {
      gate.resolve();
      await until(() => unwrapped.mock.results.length === 1);
      await unwrapped.mock.results[0].value;
      await letStorageRun();
    });

    await expectOnlyTheFirstUnlocked(row);
  });

  it.each([
    ['the fingerprint', 'prf' as const, (row: VaultRow) => unlockWithPasskey(row)],
    ['the phrase', 'phrase' as const, (row: VaultRow) => unlockWithPhrase(row, PHRASE)],
  ])('an unlock at the door by %s, switched before it ends: the first account is unlocked, the second as it was', async (_name, mode, unlock) => {
    const { row, gate, held } = await lockedFirst(mode);
    const unlocking = unlock(row);
    await until(held);
    await switchAccount(b.id);
    gate.resolve();
    await unlocking;

    await expectOnlyTheFirstUnlocked(row);
  });

  it('adding an account with this phone’s own key, switched while the key row is read: it has the key of the account he added it from', async () => {
    await accountDb('1').vault.put({ ...seeded, publicKeyHex: publicKeyHexFromMasterKey(KEY_A) });
    setKey(KEY_A);
    const gate = deferred();
    let held = false;
    const real = vaultRepo.get.bind(vaultRepo);
    vi.spyOn(vaultRepo, 'get').mockImplementationOnce(async () => {
      const row = real();
      held = true;
      await gate.promise;
      return row;
    });
    const adding = addAccountByUrl({ name: 'Mine', backendUrl: B_URL, key: { kind: 'same' } });
    await until(() => held);
    await switchAccount(b.id);
    gate.resolve();
    const { account } = await adding;

    expect((await accountDb(account.id).vault.get('default'))?.publicKeyHex).toBe(publicKeyHexFromMasterKey(KEY_A));
    await switchAccount(account.id);
    expect(getKey()).toEqual(KEY_A);
  });
});

describe('mw-06ggew.165: a filter saved or deleted, or a thread archived, while he switches account is the account’s he did it in', () => {
  const filter = (name: string): SavedFilter => ({ name, filter: EMPTY_FILTER });
  const FILTERS = 'saved-filters';
  const ARCHIVE = 'threadArchive';
  const kept = { old: { archived: true, at: 1 } };

  const read = async (accountId: string, key: string) => (await accountDb(accountId).settings.get(key))?.value;
  const names = async (accountId: string) => ((await read(accountId, FILTERS)) as SavedFilter[]).map((saved) => saved.name);

  beforeEach(async () => {
    for (const [accountId, name] of [['1', 'mine'], [b.id, 'Luke’s']]) {
      await accountDb(accountId).settings.bulkPut([
        { key: FILTERS, value: [filter(name)] },
        { key: ARCHIVE, value: kept },
      ]);
    }
  });

  /** The next read of the second account's settings has its row, and does not hand it over until the gate opens.
   * The second account's: the first's store holds the list of accounts too, so a held transaction there holds the switch. */
  function holdRead() {
    const gate = deferred();
    let held = false;
    const table = accountDb(b.id).settings;
    const real = table.get.bind(table);
    vi.spyOn(table, 'get').mockImplementationOnce((async (key: string) => {
      const row = await real(key);
      held = true;
      await Dexie.waitFor(gate.promise);
      return row;
    }) as never);
    return { gate, held: () => held };
  }

  /** He is in the second account, taps, and is in the first before the read is back. */
  async function switchedMidRead(write: () => Promise<void>): Promise<void> {
    await switchAccount(b.id);
    const { gate, held } = holdRead();
    const writing = write();
    await until(held);
    await switchAccount('1');
    gate.resolve();
    await writing;
  }

  async function expectTheFirstAsItWas(): Promise<void> {
    expect(await names('1')).toEqual(['mine']);
    expect(await read('1', ARCHIVE)).toEqual(kept);
  }

  it('a saved filter', async () => {
    await switchedMidRead(() => saveFilter(filter('new')));

    await expectTheFirstAsItWas();
    expect(await names(b.id)).toEqual(['Luke’s', 'new']);
  });

  it('a deleted filter', async () => {
    await switchedMidRead(() => deleteFilter('Luke’s'));

    await expectTheFirstAsItWas();
    expect(await names(b.id)).toEqual([]);
  });

  it('an archived thread', async () => {
    await switchedMidRead(() => settingsRepo.setThreadArchived('luke garden', true));

    await expectTheFirstAsItWas();
    expect(await read(b.id, ARCHIVE)).toEqual({ ...kept, 'luke garden': { archived: true, at: expect.any(Number) } });
  });

  it('two filters saved together are both kept', async () => {
    await Promise.all([saveFilter(filter('one')), saveFilter(filter('two'))]);

    expect(await names('1')).toEqual(['mine', 'one', 'two']);
  });
});
