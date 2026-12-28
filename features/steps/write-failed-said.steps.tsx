// features/steps/write-failed-said.steps.tsx — runs features/write-failed-said.feature (mw-06ggew.77, .99, .111): writes
// whose failure comes back to a screen that may have closed, or to one of its rows while another is tapped. The real screens; the chain door, the billing
// backend and the blob read are doubles the scenario holds and then fails.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { useState, type ReactElement } from 'react';
import { PrivateKey, Utils } from '@bsv/sdk';
import { chain, setChain, type Chain } from '../../src/chain';
import { LEGACY_LICENCE_COLLECTION } from '../../src/services/collections';
import { IssueLicences } from '../../src/key/IssueLicences';
import { forgetIssuerWork } from '../../src/key/issuerWork';
import { KeyVault } from '../../src/key';
import { Conversation } from '../../src/cockpit/Conversation';
import { OutboxMark } from '../../src/cockpit/OutboxMark';
import { IdeasOnlySection } from '../../src/cockpit/IdeasOnlySection';
import { IdeasOnlyBanner } from '../../src/cockpit/IdeasOnlyBanner';
import { NeedCard } from '../../src/cockpit/NeedCard';
import { NeedsScreen } from '../../src/cockpit/NeedsScreen';
import { forgetTaps } from '../../src/cockpit/oneTap';
import { WaitingNote } from '../../src/cockpit/WaitingNote';
import { describeUntil, recordedWords, untilClock } from '../../src/model/ideasOnly';
import { addAccount, resetAccounts, switchAccount } from '../../src/services/accounts';
import { applyIdeasOnlyEvent, forgetHeardIdeasOnly, recordedNoteNow } from '../../src/services/ideasOnly';
import { mayorKeyState, reconcileMayorKey } from '../../src/services/me';
import { setMayorPublicKey } from '../../src/services/messages';
import { forgetLastKnown } from '../../src/cockpit/lastKnown';
import { MeScreen } from '../../src/cockpit/MeScreen';
import { RemindersSection } from '../../src/cockpit/RemindersSection';
import { TalkScreen } from '../../src/cockpit/TalkScreen';
import { useDraft } from '../../src/cockpit/useDraft';
import { useLiveQuery } from '../../src/cockpit/hooks';
import { FilterBar } from '../../src/cockpit/FilterBar';
import { SearchScreen } from '../../src/cockpit/SearchScreen';
import { saveFilter } from '../../src/cockpit/savedFilters';
import { parseRoute } from '../../src/nav/route';
import { navigate, useRoute } from '../../src/router';
import { sealDocument } from '../../src/services/documents';
import { fixtureDetail, MAYOR } from '../../tests/support/cockpit-fixture';
import { db, type MessageRow } from '../../src/data/db';
import { accountsRepo, draftsRepo, messagesRepo, outboxRepo, settingsRepo, vaultRepo } from '../../src/data/repositories';
import { forgetOutboxState, settledOutbox } from '../../src/services/outbox';
import { settlePhone } from '../../tests/support/empty-phone';
import { DEFAULT_NOTIFICATION_SETTINGS } from '../../src/push/classOptions';
import { DEFAULT_REMINDER_SETTINGS } from '../../src/push/reminder';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';
import { mergeConversation } from '../../src/model/conversation';
import { lock, setKey } from '../../src/services/keySession';
import { encodeThreadedMessage } from '../../src/services/threads';
import { createMnemonic, publicKeyHexFromMasterKey } from '../../src/services/vault';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { ISSUER_MASTER } from '../../tests/support/issue-burst';

const doubles = vi.hoisted(() => ({
  billing: undefined as Promise<void> | undefined,
  /** A held billing mark for one holder, where a scenario holds two at once. */
  billingFor: new Map<string, Promise<void>>(),
  blob: undefined as Promise<string> | undefined,
  /** A Mayor key the backend has offered, as the live state would carry it. */
  offered: undefined as string | undefined,
  /** Why each refresh of the view was asked for. */
  refreshed: [] as (string | undefined)[],
}));

vi.mock('../../src/services/live', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/services/live')>();
  return {
    ...actual,
    useLive: () => {
      const live = actual.useLive();
      return doubles.offered ? { ...live, offeredMayorKey: doubles.offered } : live;
    },
    refreshNow: (options?: Parameters<typeof actual.refreshNow>[0]) => {
      doubles.refreshed.push(options?.view);
      return actual.refreshNow(options);
    },
  };
});

vi.mock('../../src/services/billing', () => ({
  readApiOnly: async () => new Set<string>(),
  setApiOnly: (_key: Uint8Array, holder: string) => doubles.billingFor.get(holder) ?? doubles.billing,
}));
vi.mock('../../src/services/me', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/me')>()),
  fetchMe: async () => ({ pubkey: '', collections: [{ name: 'legend', app: 'Legend' }] }),
}));
vi.mock('../../src/services/blobs', () => ({ openAttachment: () => doubles.blob }));

const feature = await loadFeature('features/write-failed-said.feature');

const HOLDER_KEY = PrivateKey.fromHex('22'.repeat(32)).toPublicKey().toString();
const HOLDER_ADDRESS = 'mHolderOneAddress11111111111111111';
const HOLDER_SHOWN = 'mHolde…111111';
const SECOND_ADDRESS = 'mHolderTwoAddress22222222222222222';
const SECOND_TXID = 'b'.repeat(64);
const HOLDER_KEY_SHOWN = `${HOLDER_KEY.slice(0, 8)}…${HOLDER_KEY.slice(-6)}`;
const ORIGIN_TXID = 'a'.repeat(64);

/** A call the scenario holds, then fails or lets through. */
function held<T = never>(): { promise: Promise<T>; fail: (message: string) => Promise<void>; pass: (value: T) => Promise<void> } {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A call never made (a red run) must not count as an unhandled rejection.
  promise.catch(() => undefined);
  return {
    promise,
    fail: async (message) => {
      reject(new Error(message));
      await settle();
    },
    pass: async (value) => {
      resolve(value);
      await settle();
    },
  };
}

/** Whatever waits on an answer has run. */
const settle = async () => {
  for (let n = 0; n < 20; n += 1) await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
};

let restore: Chain | undefined;
let fail: (message: string) => Promise<void>;

function stubChain(door: Partial<Chain>): void {
  restore = setChain({ ...chain, ...door });
}

async function fresh(): Promise<void> {
  cleanup();
  vi.restoreAllMocks();
  if (restore) setChain(restore);
  restore = undefined;
  dismissAllToasts();
  lock();
  doubles.billing = undefined;
  doubles.billingFor.clear();
  doubles.blob = undefined;
  doubles.offered = undefined;
  doubles.refreshed.length = 0;
  vi.unstubAllGlobals();
  forgetLastKnown();
  forgetIssuerWork();
  forgetHeardIdeasOnly();
  // A retried outbox row is let finish before the phone is emptied (mw-gq6.557).
  await settlePhone();
  forgetOutboxState();
  await Promise.all([db.vault.clear(), db.settings.clear(), db.messages.clear(), db.outbox.clear()]);
}

afterAll(() => {
  cleanup();
  if (restore) setChain(restore);
  dismissAllToasts();
  lock();
  vi.restoreAllMocks();
});

const texts = () => currentToasts().map((t) => t.text);
const oneToast = async (text: string) => {
  await waitFor(() => expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text })]));
};
const noToast = () => expect(texts()).toEqual([]);

function expectNoKey(): void {
  for (const text of texts()) {
    expect(text).not.toContain(HOLDER_KEY);
    // neither his key nor any other run of hex long enough to be one
    expect(text).not.toMatch(/[0-9a-f]{32}/i);
  }
}

async function issuerScreen(door: Partial<Chain> = {}): Promise<void> {
  await fresh();
  stubChain({
    issuerBalance: async () => 50_000,
    issuedLicences: async () => [{ txid: ORIGIN_TXID, origin: `${ORIGIN_TXID}:0`, collection: 'legend', holder: HOLDER_ADDRESS, height: 100, revoked: false }],
    ...door,
  });
  render(<IssueLicences issuerKey={ISSUER_MASTER} />);
  await settle();
}

const revokeScreen = async () => {
  const call = held<{ txid: string }>();
  fail = call.fail;
  await issuerScreen({ revokeLicence: () => call.promise });
};
const confirmRevoke = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm revoke' }));
  await settle();
};

const entry = (txid: string, holder: string) => ({ txid, origin: `${txid}:0`, collection: 'legend', holder, height: 100, revoked: false });
const twoRows = { issuedLicences: async () => [entry(ORIGIN_TXID, HOLDER_ADDRESS), entry(SECOND_TXID, SECOND_ADDRESS)] };
const row = (n: 0 | 1) => within(screen.getAllByTestId('issued-row')[n]!);
const apiOnlySwitch = (n: 0 | 1) => row(n).getByRole('switch', { name: 'API only' });
const tap = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};

const twoBillingScreen = async () => {
  await issuerScreen(twoRows);
  const first = held<void>();
  const second = held<void>();
  doubles.billingFor.set(HOLDER_ADDRESS, first.promise).set(SECOND_ADDRESS, second.promise);
  return { first, second };
};

const issueForm = async () => {
  const call = held<never>();
  fail = call.fail;
  await issuerScreen({ issueLicence: () => call.promise });
};
const confirmIssue = async () => {
  fireEvent.change(screen.getByLabelText("Holder's public key"), { target: { value: HOLDER_KEY } });
  fireEvent.change(screen.getByLabelText('Collection'), { target: { value: 'legend' } });
  fireEvent.click(screen.getByRole('button', { name: 'Issue' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm issue' }));
  await settle();
};

const billingScreen = async () => {
  const call = held<void>();
  await issuerScreen();
  fail = call.fail;
  doubles.billing = call.promise;
};
const turnOnApiOnly = async () => {
  fireEvent.click(screen.getByRole('switch', { name: 'API only' }));
  await settle();
};

const mintScreen = async () => {
  await fresh();
  const call = held<never>();
  fail = call.fail;
  stubChain({
    cachedLicenceStatus: async () => undefined,
    checkLicence: async () => ({ held: false, checkedAt: '2026-10-15T00:00:00Z' }),
    mintPending: async () => undefined,
    balance: async () => 50_000,
    mint: () => call.promise,
  });
  await vaultRepo.save({ mode: 'phrase', ciphertext: new ArrayBuffer(1), iv: new Uint8Array(12), publicKeyHex: HOLDER_KEY });
  setKey(ISSUER_MASTER);
  render(<KeyVault />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Mint my licence (testnet)' })).toBeEnabled());
};
const tapMint = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Mint my licence (testnet)' }));
  await settle();
};

/** The vault write is held: what the Key screen does after it is the scenario's to see. */
function holdVaultWrite(): void {
  const call = held<void>();
  fail = call.fail;
  vi.spyOn(vaultRepo, 'save').mockImplementation(() => call.promise);
}

/** A thread with one PDF in it, whose bytes are held back. */
async function fileThread(name: string): Promise<void> {
  await fresh();
  const call = held<string>();
  fail = call.fail;
  doubles.blob = call.promise;
  setKey(ISSUER_MASTER);
  const row: MessageRow = {
    id: `${'cd'.repeat(32)}:0`,
    txid: 'cd'.repeat(32),
    vout: 0,
    seq: 1,
    class: 'message',
    to: '02'.padEnd(66, '0'),
    from: '03'.padEnd(66, '0'),
    ts: 1_790_000_000,
    ciphertext: '',
    plaintext: encodeThreadedMessage({ text: '', attachment: { hash: '01'.repeat(32), size: 2048, mime: 'application/pdf', name } }),
    direction: 'received',
    read: true,
  };
  render(<Conversation items={mergeConversation([row])} />);
  await settle();
}
const tapSaveFile = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Save report.pdf' }));
  await settle();
};

const FILTER = { text: 'postern', buckets: [], rigs: [], hosts: [], types: [] };

const filterBar = async () => {
  render(<FilterBar filter={FILTER} onChange={() => undefined} rigs={[]} hosts={[]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Save filter' }));
  await settle();
};
const nameAndSave = async (name: string) => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Filter name' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await settle();
};

// mw-06ggew.97: settings writes the phone's database refuses.
const REFUSAL = 'the disk is full';
const NOT_SAVED = 'Not saved on this phone. Please try again.';

/** The named repo write: the first call is held for the scenario to fail; `later` calls go through, or are held too. */
function holdWrite<T extends 'setNotificationSettings' | 'resetNotificationSettings' | 'setReminderSettings' | 'setThreadArchived'>(name: T, later: 'through' | 'held' = 'through') {
  const call = held<void>();
  fail = call.fail;
  const spy = vi.spyOn(settingsRepo, name);
  if (later === 'held') spy.mockImplementation(() => new Promise<void>(() => undefined));
  spy.mockImplementationOnce(() => call.promise);
}

const saidInline = (within_: HTMLElement) => {
  expect(within(within_).getByRole('alert')).toHaveTextContent(NOT_SAVED);
  expect(document.body).not.toHaveTextContent(REFUSAL);
  for (const text of texts()) expect(text).not.toContain(REFUSAL);
};

const alarmQuiet = () => within(screen.getByTestId('notification-row-alarm')).getByRole('checkbox', { name: 'Quiet' });
const notifications = () => screen.getByRole('region', { name: 'Notifications' });

async function meScreen(): Promise<void> {
  render(<MeScreen />);
  await screen.findByTestId('notification-row-alarm');
  await settle();
}

const meHeld = async (later: 'through' | 'held' = 'through') => {
  await fresh();
  holdWrite('setNotificationSettings', later);
  await meScreen();
};

async function remindersScreen(later: 'through' | 'held' = 'through', quietHours = false): Promise<void> {
  await fresh();
  if (quietHours) await settingsRepo.setReminderSettings({ ...DEFAULT_REMINDER_SETTINGS, quietHours: true });
  holdWrite('setReminderSettings', later);
  render(<RemindersSection />);
  await screen.findByRole('checkbox', { name: 'Sound and buzz' });
  await settle();
}
const soundAndBuzz = () => screen.getByRole('checkbox', { name: 'Sound and buzz' });
const reminders = () => screen.getByRole('region', { name: 'Reminders' });

const GARDEN: MessageRow = {
  id: `${'ee'.repeat(32)}:0`,
  txid: 'ee'.repeat(32),
  vout: 0,
  seq: 1,
  class: 'message',
  to: '02'.padEnd(66, '0'),
  from: '03'.padEnd(66, '0'),
  ts: Math.floor(Date.now() / 1000),
  ciphertext: '',
  plaintext: encodeThreadedMessage({ text: 'seeds', topic: 'garden' }),
  direction: 'received',
  read: true,
  thread: 'topic:garden',
};

async function talkScreen(thread?: string): Promise<void> {
  await fresh();
  await db.messages.put(GARDEN);
  holdWrite('setThreadArchived');
  render(<TalkScreen thread={thread} />);
  await screen.findAllByRole('button', { name: thread ? 'Archive channel' : 'Archive garden' });
  await settle();
}

/** A composer's words and the draft kept of them, without the composer. */
async function openDraft() {
  const box = renderHook(() => {
    const [text, setText] = useState('');
    useDraft('topic:garden', text, setText);
    return setText;
  });
  await settle();
  return box;
}

/** A backend that takes one key's Ideas only change and answers it. */
const FIRST_ID = 'mw-first.1';
const SECOND_ID = 'mw-second.2';
const noBead = () => new Response(JSON.stringify({ error: 'no such bead' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
const openButton = (id: string) => screen.getByRole('button', { name: `Open ${id}` });

/** Search over a backend that holds each look-up, by id, until the scenario answers it. */
async function openByIdScreen() {
  await fresh();
  const calls = new Map([FIRST_ID, SECOND_ID].map((id) => [id, held<Response>()]));
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (isChallengeRequest(url)) return challengeResponse();
      const id = decodeURIComponent(url.split('/beads/')[1] ?? '');
      asked.push(id);
      return calls.get(id)!.promise;
    }),
  );
  setKey(ISSUER_MASTER);
  window.history.replaceState(null, '', '/?v=search');
  // Search shown only while the route says so, as App shows it: leaving it unmounts it.
  function SearchPlace() {
    const route = useRoute();
    return route.view === 'search' ? <SearchScreen q={route.q} /> : null;
  }
  render(<SearchPlace />);
  const type = (text: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), { target: { value: text } });
  return {
    type,
    async lookUp(id: string): Promise<void> {
      type(id);
      await tap(openButton(id));
      await waitFor(() => expect(asked).toContain(id));
    },
    answer: (id: string) => calls.get(id)!.pass(noBead()),
    /** The bead itself answers, and the phone has finished keeping it. */
    async find(id: string): Promise<void> {
      const reader = PrivateKey.fromHex(Utils.toHex(Array.from(ISSUER_MASTER))).toPublicKey().toString();
      const sealed = await sealDocument(JSON.stringify({ ...fixtureDetail('mw-f758y.30.2')!, id }), MAYOR.toHex(), reader);
      await calls.get(id)!.pass(new Response(sealed, { status: 200 }));
      await waitFor(async () => expect(await db.beadDetails.get(id)).toBeDefined());
      await settle();
    },
  };
}

function ideasOnlyBackend(): { until: () => number; goDown: () => void } {
  let until = 0;
  let down = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (down) throw new TypeError('Failed to fetch');
      if (isChallengeRequest(String(url))) return challengeResponse();
      if (init?.method === 'PUT') until = (JSON.parse(String(init.body)) as { until: number }).until;
      const on = until * 1000 > Date.now();
      return new Response(JSON.stringify({ setting: { until, reaches: {} }, state: { on, until: on ? until : 0, by: on ? 'until' : '' } }), { status: 200 });
    }),
  );
  return {
    until: () => until,
    goDown: () => {
      down = true;
    },
  };
}

// mw-06ggew.115 (a): "Trust it" for a new Mayor key, on a phone that refuses to keep it.
const PINNED_KEY = PrivateKey.fromHex('33'.repeat(32)).toPublicKey().toString();
const OFFERED_KEY = PrivateKey.fromHex('44'.repeat(32)).toPublicKey().toString();

async function offeringScreen(shown: ReactElement): Promise<void> {
  await fresh();
  await setMayorPublicKey(PINNED_KEY);
  await reconcileMayorKey(OFFERED_KEY);
  doubles.offered = OFFERED_KEY;
  render(shown);
  await screen.findByRole('button', { name: 'Trust it' });
  await settle();
  vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error(REFUSAL));
}

// mw-06ggew.115 (b): every reader of the Ideas only answer, on a phone that refuses to keep it.
async function ideasOnlyReaders() {
  await fresh();
  await resetAccounts();
  const backend = ideasOnlyBackend();
  setKey(ISSUER_MASTER);
  const refusal = vi.spyOn(accountsRepo, 'update').mockRejectedValue(new Error(REFUSAL));
  render(
    <>
      <IdeasOnlySection />
      <IdeasOnlyBanner />
      <div data-testid="waiting-note">
        <WaitingNote />
      </div>
    </>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'For an hour' })).toBeEnabled());
  await settle();
  return { backend, refusal };
}

const ideasState = () => screen.getByTestId('ideas-only-state').textContent;
const waitingNote = () => screen.getByTestId('waiting-note').textContent;

async function allSayTheEnd(until: number): Promise<void> {
  await waitFor(() => expect(ideasState()).toBe(`On until ${describeUntil(until)}`));
  await waitFor(() => expect(screen.getByTestId('ideas-only-banner')).toHaveTextContent(`Ideas only until ${untilClock(until, Date.now())}`));
  expect(waitingNote()).toBe(recordedWords(until, Date.now()));
}

async function noneSaysOn(): Promise<void> {
  await settle();
  expect(ideasState()).not.toMatch(/^On until /);
  expect(screen.queryByTestId('ideas-only-banner')).not.toBeInTheDocument();
  expect(waitingNote()).toBe('Sent, waiting for the factory');
}

// mw-06ggew.109: he leaves the Key screen while a spend is in flight, and comes back to a new mount of it.
const comeBack = async () => {
  cleanup();
  render(<IssueLicences issuerKey={ISSUER_MASTER} />);
  await settle();
};
const onlyRevoke = () => screen.getByRole('button', { name: 'Revoke' });

let passRevoke: () => Promise<void>;
const passableRevokeScreen = async () => {
  const call = held<{ txid: string }>();
  fail = call.fail;
  passRevoke = () => call.pass({ txid: SECOND_TXID });
  await issuerScreen({ revokeLicence: () => call.promise });
};

const fillIssueForm = () => {
  fireEvent.change(screen.getByLabelText("Holder's public key"), { target: { value: HOLDER_KEY } });
  fireEvent.change(screen.getByLabelText('Collection'), { target: { value: 'legend' } });
};

// mw-06ggew.110: what of the Issue a licence form can be changed.
const holderField = () => screen.getByLabelText("Holder's public key");
const collectionChoice = () => screen.getByLabelText('Collection');
const scanButton = () => screen.getByRole('button', { name: 'Scan' });

/** A phone that has a QR reader and a camera that is still being opened. */
function withScanner(): void {
  vi.stubGlobal(
    'BarcodeDetector',
    class {
      detect = async () => [];
    },
  );
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise(() => undefined) } });
}

// mw-06ggew.123: a mint and an API only mark, held while he leaves the Key screen and comes back.
const mintLater = async (status: Awaited<ReturnType<typeof chain.checkLicence>>, offered: string) => {
  await fresh();
  const call = held<{ txid: string }>();
  let pending: Awaited<ReturnType<typeof chain.mintPending>>;
  const mint = vi.fn(() =>
    call.promise.then((result) => {
      pending = { txid: result.txid, at: '2026-10-15T00:00:00Z' };
      return result;
    }),
  );
  stubChain({
    cachedLicenceStatus: async () => undefined,
    checkLicence: async () => status,
    mintPending: async () => pending,
    balance: async () => 50_000,
    issuerBalance: async () => 50_000,
    issuedLicences: async () => [],
    mint,
  });
  await vaultRepo.save({ mode: 'phrase', ciphertext: new ArrayBuffer(1), iv: new Uint8Array(12), publicKeyHex: HOLDER_KEY });
  setKey(ISSUER_MASTER);
  render(<KeyVault />);
  await waitFor(() => expect(screen.getByRole('button', { name: offered })).toBeEnabled());
  return { call, mint };
};
const notLicensed = { held: false as const, checkedAt: '2026-10-15T00:00:00Z' };
const oldLicence = {
  held: true as const,
  checkedAt: '2026-10-15T00:00:00Z',
  collection: LEGACY_LICENCE_COLLECTION,
  outpoint: { txid: ORIGIN_TXID, vout: 0 },
};
const mintAndComeBack = async (label: string) => {
  await tap(screen.getByRole('button', { name: label }));
  cleanup();
  render(<KeyVault />);
  await waitFor(() => expect(screen.getByText('Balance: 50000 sats')).toBeInTheDocument());
  await settle();
};
const mintButton = (label = 'Mint my licence (testnet)') => screen.getByRole('button', { name: label });
const saysMinting = () => screen.queryByText('Minting your licence…');

const heldMark = async () => {
  await issuerScreen(twoRows);
  const call = held<void>();
  doubles.billingFor.set(HOLDER_ADDRESS, call.promise);
  return call;
};
const markAndComeBack = async () => {
  await tap(apiOnlySwitch(0));
  await comeBack();
};

// mw-06ggew.127: Retry, Retry now and Discard on an outbox mark, on a phone that refuses the write.
/** A refused row, or a pending one with its why open. */
async function markScreen(state: 'failed' | 'pending') {
  await fresh();
  const id = await db.outbox.add({ kind: 'action', bead: 'mw-a', payload: {}, created: 1, attempts: 3, state, ...(state === 'failed' ? { failure: 'unknown class' } : { note: 'cut' }) });
  // The mark drawn from the store, as its screens draw it: gone once the row is.
  function StoredMark() {
    const row = useLiveQuery(() => outboxRepo.get(id), [id], undefined);
    return row ? <OutboxMark row={row} /> : null;
  }
  const view = render(<StoredMark />);
  if (state === 'pending') await tap(await screen.findByRole('button', { name: 'Pending: tap for why' }));
  await screen.findByRole('button', { name: 'Discard' });
  return { id, view };
}

/** The repository write under a button, refused: every time, or once. */
function refuseOutboxWrite(button: string, once: boolean): void {
  const spy = vi.spyOn(outboxRepo, button === 'Discard' ? 'remove' : 'requeue');
  if (once) spy.mockRejectedValueOnce(new Error(REFUSAL));
  else spy.mockRejectedValue(new Error(REFUSAL));
}

const tapMark = async (name: string) => {
  await tap(screen.getByRole('button', { name }));
  await act(() => settledOutbox());
};
/** The alerts whose whole text is the words: a refused row's own alert holds more. */
const notSavedAlerts = () => screen.queryAllByRole('alert').filter((alert) => alert.textContent === NOT_SAVED);

// mw-06ggew.133: a field whose words are on their way is disabled.
const REPLY = 'Postpone it until Friday';
const replyBox = () => screen.getByRole('textbox', { name: 'Your reply' });
let sendHeld: ReturnType<typeof held<number>>;

async function replyCard(kind: 'review' | 'question'): Promise<void> {
  await fresh();
  forgetTaps();
  sendHeld = held<number>();
  vi.spyOn(outboxRepo, 'add').mockImplementationOnce(() => sendHeld.promise);
  render(<NeedCard need={{ kind, bead: 'mw-abc.1', epic: '', title: 'Digest', since: new Date(Date.now() - 60 * 60_000).toISOString(), text: 'Which?', recommended: '', options: ['Rebase', 'Merge'], blocks: 0, steps: [] }} />);
  fireEvent.click(screen.getByRole('button', { name: kind === 'question' ? 'Answer in words' : 'Reply' }));
  await settle();
}
const typeAndSend = async () => {
  fireEvent.change(replyBox(), { target: { value: REPLY } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await settle();
};
const replyDisabled = () => {
  expect(replyBox()).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
};

describeFeature(feature, ({ Scenario, AfterEachScenario }) => {
  AfterEachScenario(() => {
    cleanup();
    Reflect.deleteProperty(navigator, 'mediaDevices');
  });

  Scenario('mw-06ggew.110 AC-1: while an issue is in flight the holder field, Scan and Collection are disabled, and a failure leaves what he typed', ({ Given, When, Then, And }) => {
    Given('the Issue a licence form on a phone that can scan and a chain that holds the issue', async () => {
      await issueForm();
      withScanner();
    });
    When('he confirms the issue', confirmIssue);
    Then('the holder field, Scan and Collection are disabled', () => {
      expect(holderField()).toBeDisabled();
      expect(scanButton()).toBeDisabled();
      expect(collectionChoice()).toBeDisabled();
    });
    When('the held issue fails', () => fail('the node said no'));
    Then('the holder field, Scan and Collection can be used again', () => {
      expect(holderField()).toBeEnabled();
      expect(scanButton()).toBeEnabled();
      expect(collectionChoice()).toBeEnabled();
    });
    And('the holder field still holds what he typed', () => {
      expect(holderField()).toHaveValue(HOLDER_KEY);
    });
  });

  Scenario('mw-06ggew.110: a camera left open is closed when the issue is confirmed', ({ Given, When, Then }) => {
    Given('the Issue a licence form with the camera open and a chain that holds the issue', async () => {
      await issueForm();
      withScanner();
      fireEvent.change(holderField(), { target: { value: HOLDER_KEY } });
      await tap(scanButton());
      expect(screen.getByTestId('scan-video')).toBeInTheDocument();
    });
    When('he confirms the issue', confirmIssue);
    Then('the camera is closed and Scan is disabled', () => {
      expect(screen.queryByTestId('scan-video')).not.toBeInTheDocument();
      expect(scanButton()).toBeDisabled();
    });
  });

  Scenario('mw-06ggew.110: coming back to the Key screen during an issue finds the holder field and Collection disabled', ({ Given, When, Then }) => {
    Given('the Issue a licence form and a chain that holds the issue', issueForm);
    When('he confirms the issue, leaves the Key screen and comes back', async () => {
      await confirmIssue();
      await comeBack();
    });
    Then('the holder field and Collection are disabled', () => {
      expect(holderField()).toBeDisabled();
      expect(collectionChoice()).toBeDisabled();
    });
  });

  Scenario('mw-06ggew.77 AC-1: a revoke that fails after the Key screen closed is said in a toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the revoke', revokeScreen);
    When('he confirms the revoke, leaves the Key screen and the revoke fails', async () => {
      await confirmRevoke();
      cleanup();
      await fail('the node said no');
    });
    Then('one toast says the revoke failed for that holder', () => oneToast(`Revoke for ${HOLDER_SHOWN} failed: the node said no`));
    And('the toast holds no key', expectNoKey);
  });

  Scenario('mw-06ggew.77 AC-1: a revoke that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the revoke', revokeScreen);
    When('he confirms the revoke and the revoke fails', async () => {
      await confirmRevoke();
      await fail('the node said no');
    });
    Then('the Key screen says why the revoke failed', () => {
      expect(within(screen.getByTestId('issued-row')).getByRole('alert')).toHaveTextContent('the node said no');
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-1: an issue that fails after the Key screen closed is said in a toast', ({ Given, When, Then, And }) => {
    Given('the Issue a licence form and a chain that holds the issue', issueForm);
    When('he confirms the issue, leaves the Key screen and the issue fails', async () => {
      await confirmIssue();
      cleanup();
      await fail('the node said no');
    });
    Then('one toast says the issue failed for that holder', () => oneToast(`Issue to ${HOLDER_KEY_SHOWN} failed: the node said no`));
    And('the toast holds no key', expectNoKey);
  });

  Scenario('mw-06ggew.77 AC-1: an issue that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('the Issue a licence form and a chain that holds the issue', issueForm);
    When('he confirms the issue and the issue fails', async () => {
      await confirmIssue();
      await fail('the node said no');
    });
    Then('the Key screen says why the issue failed', () => {
      expect(within(screen.getByRole('region', { name: 'Issue a licence' })).getByRole('alert')).toHaveTextContent('the node said no');
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-1: a licence that was issued, with only its date not kept, is not called a failed issue once he has left', ({ Given, When, Then }) => {
    let goThrough: () => Promise<void>;
    Given('the Issue a licence form, a chain that holds the issue and a phone that cannot keep its date', async () => {
      let resolve!: () => void;
      const issued = new Promise<{ txid: string; origin: string; collection: string; holder: string }>((yes) => {
        resolve = () => yes({ txid: ORIGIN_TXID, origin: `${ORIGIN_TXID}:0`, collection: 'legend', holder: HOLDER_ADDRESS });
      });
      goThrough = async () => {
        resolve();
        await waitFor(() => expect(settingsRepo.set).toHaveBeenCalled());
        await settle();
      };
      await issuerScreen({ issueLicence: () => issued });
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
    });
    When('he confirms the issue, leaves the Key screen and the issue goes through', async () => {
      await confirmIssue();
      cleanup();
      await goThrough();
    });
    Then('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-1: a billing mark that fails after the Key screen closed is said in a toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the billing mark', billingScreen);
    When('he turns on API only, leaves the Key screen and the mark fails', async () => {
      await turnOnApiOnly();
      cleanup();
      await fail('the backend answered 500');
    });
    Then('one toast says the billing mark failed for that holder', () => oneToast(`Billing mark for ${HOLDER_SHOWN} failed: the backend answered 500`));
    And('the toast holds no key', expectNoKey);
  });

  Scenario('mw-06ggew.77 AC-1: a billing mark that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the billing mark', billingScreen);
    When('he turns on API only and the mark fails', async () => {
      await turnOnApiOnly();
      await fail('the backend answered 500');
    });
    Then('the Key screen says the billing mark was not saved', () => {
      expect(within(screen.getByTestId('issued-row')).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-2: a mint that fails after he has left the Key screen is said in a toast', ({ Given, When, Then }) => {
    Given('the Key screen offers a mint and the chain holds it', mintScreen);
    When('he taps Mint, leaves the Key screen and the mint fails', async () => {
      await tapMint();
      cleanup();
      await fail('the node said no');
    });
    Then('one toast says the mint failed', () => oneToast('Licence mint failed: the node said no'));
  });

  Scenario('mw-06ggew.77 AC-2: a mint that fails with the Key screen open is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('the Key screen offers a mint and the chain holds it', mintScreen);
    When('he taps Mint and the mint fails', async () => {
      await tapMint();
      await fail('the node said no');
    });
    Then('the Key screen says why the mint failed', () => {
      expect(screen.getByText('the node said no')).toBeInTheDocument();
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 AC-3: a refused save of a filter is said beside the box, which keeps the name', ({ Given, When, Then, And }) => {
    Given('a filter is being named and the settings write is refused', async () => {
      await fresh();
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
      await filterBar();
    });
    When('he saves the filter as "mine"', () => nameAndSave('mine'));
    Then('the filter bar says the filter was not saved', () => {
      expect(within(screen.getByTestId('filter-bar')).getByRole('alert')).toHaveTextContent('Could not save the filter: the disk is full');
    });
    And('the box still holds "mine"', () => {
      expect(screen.getByRole('textbox', { name: 'Filter name' })).toHaveValue('mine');
    });
  });

  Scenario('mw-06ggew.77 AC-3: a refused save of a filter that fails after he has left is said in a toast', ({ Given, When, Then }) => {
    Given('a filter is being named and the settings write is held', async () => {
      await fresh();
      const call = held<void>();
      fail = call.fail;
      vi.spyOn(settingsRepo, 'set').mockImplementation(() => call.promise);
      await filterBar();
    });
    When('he saves the filter as "mine", leaves the filter bar and the write fails', async () => {
      await nameAndSave('mine');
      cleanup();
      await fail('the disk is full');
    });
    Then('one toast says the filter "mine" was not saved', () => oneToast('“mine”: Could not save the filter: the disk is full'));
  });

  Scenario('mw-06ggew.77 AC-3: a refused delete of a filter is said in a toast and the filter stays', ({ Given, When, Then, And }) => {
    Given('a saved filter "mine" is listed in Search and the settings write is refused', async () => {
      await fresh();
      await saveFilter({ name: 'mine', filter: FILTER });
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
      render(<SearchScreen />);
      await screen.findByRole('button', { name: 'Delete mine' });
    });
    When('he deletes the filter "mine"', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete mine' }));
      await settle();
    });
    Then('one toast says the filter "mine" was not deleted', () => oneToast('“mine” was not deleted: the disk is full'));
    And('the filter "mine" is still listed', () => {
      expect(screen.getByRole('button', { name: 'Delete mine' })).toBeInTheDocument();
    });
  });

  Scenario('mw-06ggew.77 AC-4: an attachment save that fails after the thread closed is said in a toast', ({ Given, When, Then }) => {
    Given('a thread with a file "report.pdf" whose bytes the backend holds back', () => fileThread('report.pdf'));
    When('he taps Save, leaves the thread and the file fails to load', async () => {
      await tapSaveFile();
      cleanup();
      await fail('the backend answered 500');
    });
    Then('one toast says saving "report.pdf" failed', () => oneToast('Saving report.pdf failed: the backend answered 500'));
  });

  Scenario('mw-06ggew.77 AC-4: an attachment save that fails with the thread open is said in the thread and in no toast', ({ Given, When, Then, And }) => {
    Given('a thread with a file "report.pdf" whose bytes the backend holds back', () => fileThread('report.pdf'));
    When('he taps Save and the file fails to load', async () => {
      await tapSaveFile();
      await fail('the backend answered 500');
    });
    Then('the thread says the file could not be loaded', () => {
      expect(screen.getByText('Could not load this file: the backend answered 500')).toBeInTheDocument();
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.77 sweep: a new key that fails to be kept after he has left the Key screen is said in a toast', ({ Given, When, Then }) => {
    Given("a new key's words are shown and the vault write is held", async () => {
      await fresh();
      holdVaultWrite();
      render(<KeyVault />);
      fireEvent.click(await screen.findByRole('button', { name: 'Generate a new key' }));
      await screen.findAllByTestId('mnemonic-word');
    });
    When('he confirms the words, leaves the Key screen and the write fails', async () => {
      fireEvent.click(screen.getByRole('button', { name: "I've written it down" }));
      await waitFor(() => expect(vaultRepo.save).toHaveBeenCalled());
      cleanup();
      await fail('the disk is full');
    });
    Then('one toast says the key was not saved', () => oneToast('Saving the key failed: the disk is full'));
  });

  Scenario('mw-06ggew.77 sweep: a restored key that fails to be kept after he has left the Key screen is said in a toast', ({ Given, When, Then }) => {
    Given('a recovery phrase is typed to restore and the vault write is held', async () => {
      await fresh();
      holdVaultWrite();
      render(<KeyVault />);
      fireEvent.click(await screen.findByRole('button', { name: 'Restore from a phrase' }));
      fireEvent.change(screen.getByLabelText('Recovery phrase'), { target: { value: createMnemonic() } });
    });
    When('he taps Restore, leaves the Key screen and the write fails', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      await waitFor(() => expect(vaultRepo.save).toHaveBeenCalled());
      cleanup();
      await fail('the disk is full');
    });
    Then('one toast says the key was not saved', () => oneToast('Saving the key failed: the disk is full'));
  });

  Scenario('mw-06ggew.98 AC-1: a licence that was issued, with only its date not kept, is said as issued on the open screen, with its txid', ({ Given, When, Then, And }) => {
    Given('the Issue a licence form, a chain that takes the issue and a phone that cannot keep its date', async () => {
      await issuerScreen({
        issueLicence: async () => ({ txid: ORIGIN_TXID, origin: `${ORIGIN_TXID}:0`, collection: 'legend', holder: HOLDER_ADDRESS }),
      });
      vi.spyOn(settingsRepo, 'set').mockRejectedValue(new Error('the disk is full'));
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    When('he confirms the issue with the Key screen open', confirmIssue);
    Then('the Key screen says the licence was issued and shows its txid', async () => {
      const form = screen.getByRole('region', { name: 'Issue a licence' });
      await waitFor(() => expect(within(form).getByRole('link', { name: ORIGIN_TXID })).toBeInTheDocument());
      expect(form).toHaveTextContent(`Issued: ${ORIGIN_TXID}`);
      expect(console.warn).toHaveBeenCalledWith('Could not keep the date of the issue on this phone:', expect.any(Error));
    });
    And('no failure is said', () => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText('the disk is full')).not.toBeInTheDocument();
      noToast();
    });
  });

  Scenario("mw-06ggew.99 AC-1: while one row's revoke is in flight the other row's Revoke waits, and its failure is said on its own row", ({ Given, When, Then, And }) => {
    const revoke = vi.fn<Chain['revokeLicence']>();
    Given('two held licences on the Key screen and a backend that holds the revoke', async () => {
      const call = held<{ txid: string }>();
      fail = call.fail;
      revoke.mockReturnValue(call.promise);
      await issuerScreen({ ...twoRows, revokeLicence: revoke });
    });
    When('he confirms the revoke on the first row', async () => {
      await tap(row(0).getByRole('button', { name: 'Revoke' }));
      await tap(row(0).getByRole('button', { name: 'Confirm revoke' }));
    });
    Then("the second row's Revoke is disabled", () => {
      expect(row(1).getByRole('button', { name: 'Revoke' })).toBeDisabled();
    });
    When("he taps Revoke on the second row and the first row's revoke fails", async () => {
      await tap(row(1).getByRole('button', { name: 'Revoke' }));
      await fail('the node said no');
    });
    Then('the first row says why the revoke failed', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('the node said no');
      expect(row(1).queryByRole('alert')).not.toBeInTheDocument();
      expect(revoke).toHaveBeenCalledTimes(1);
    });
    And("the second row's Revoke can be tapped", () => {
      expect(row(1).getByRole('button', { name: 'Revoke' })).toBeEnabled();
    });
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.99 AC-2: two billing marks run side by side, and each row says what is its own', ({ Given, When, Then, And }) => {
    let marks: Awaited<ReturnType<typeof twoBillingScreen>>;
    Given('two held licences on the Key screen and a backend that holds each billing mark', async () => {
      marks = await twoBillingScreen();
    });
    When('he turns on API only on the first row and then on the second, and the first mark fails', async () => {
      await tap(apiOnlySwitch(0));
      await tap(apiOnlySwitch(1));
      await marks.first.fail('the backend answered 500');
    });
    Then('the first row says the billing mark was not saved', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
      expect(apiOnlySwitch(0)).toBeEnabled();
    });
    And("the second row's switch is still disabled and says it is saving", () => {
      expect(apiOnlySwitch(1)).toBeDisabled();
      expect(row(1).getByText('Saving…')).toBeInTheDocument();
    });
    When("the second row's mark is saved", () => marks.second.pass());
    Then("the second row's switch can be tapped again and shows API only", () => {
      expect(apiOnlySwitch(1)).toBeEnabled();
      expect(apiOnlySwitch(1)).toBeChecked();
      expect(row(1).queryByRole('alert')).not.toBeInTheDocument();
    });
    And('the first row still says its billing mark was not saved', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
    });
  });

  Scenario("mw-06ggew.99 AC-2: a failed billing mark stays on its row when the other row's switch is tapped", ({ Given, When, Then }) => {
    let marks: Awaited<ReturnType<typeof twoBillingScreen>>;
    Given('two held licences on the Key screen and a backend that holds each billing mark', async () => {
      marks = await twoBillingScreen();
    });
    When("the first row's mark fails and then he turns on API only on the second row", async () => {
      await tap(apiOnlySwitch(0));
      await marks.first.fail('the backend answered 500');
      await tap(apiOnlySwitch(1));
    });
    Then('the first row still says its billing mark was not saved', () => {
      expect(row(0).getByRole('alert')).toHaveTextContent('Could not save: the backend answered 500');
    });
  });

  Scenario('mw-06ggew.97 AC-1: a refused notification switch is said on Me, and the switch shows what is stored', ({ Given, When, Then, And }) => {
    Given('the Me screen and a phone that holds the notification settings write', () => meHeld());
    When('he turns on Alarms Quiet and the write fails', async () => {
      await tap(alarmQuiet());
      await fail(REFUSAL);
    });
    Then("Me says the change was not saved, with none of the error's words", () => saidInline(notifications()));
    And('the Alarms Quiet switch is off again', () => {
      expect(DEFAULT_NOTIFICATION_SETTINGS.alarm.quiet).toBe(false);
      expect(alarmQuiet()).not.toBeChecked();
    });
  });

  Scenario('mw-06ggew.97 AC-2: a later tap of a notification switch stands when the earlier write is refused', ({ Given, When, Then }) => {
    Given('the Me screen and a phone that holds the notification settings write', () => meHeld('held'));
    When('he taps Alarms Quiet three times and only the first write fails', async () => {
      for (let n = 0; n < 3; n += 1) await tap(alarmQuiet());
      await fail(REFUSAL);
    });
    Then('the Alarms Quiet switch is still on', () => {
      expect(alarmQuiet()).toBeChecked();
    });
  });

  Scenario('mw-06ggew.97 AC-1: a refused Reset to defaults is said on Me, and the switches show what is stored', ({ Given, When, Then, And }) => {
    Given('the Me screen with Alarms Quiet stored on and a phone that holds the reset', async () => {
      await fresh();
      await settingsRepo.setNotificationSettings({ ...DEFAULT_NOTIFICATION_SETTINGS, alarm: { ...DEFAULT_NOTIFICATION_SETTINGS.alarm, quiet: true } });
      holdWrite('resetNotificationSettings');
      await meScreen();
      await waitFor(() => expect(alarmQuiet()).toBeChecked());
    });
    When('he taps Reset to defaults and the write fails', async () => {
      await tap(screen.getByRole('button', { name: 'Reset to defaults' }));
      expect(alarmQuiet()).not.toBeChecked();
      await fail(REFUSAL);
    });
    Then("Me says the change was not saved, with none of the error's words", () => saidInline(notifications()));
    And('the Alarms Quiet switch is on again', () => {
      expect(alarmQuiet()).toBeChecked();
    });
  });

  Scenario('mw-06ggew.97 AC-1: a notification switch refused after he left Me is said in a toast', ({ Given, When, Then }) => {
    Given('the Me screen and a phone that holds the notification settings write', () => meHeld());
    When('he turns on Alarms Quiet, leaves Me and the write fails', async () => {
      await tap(alarmQuiet());
      cleanup();
      await fail(REFUSAL);
    });
    Then('one toast says the Alarms Quiet switch was not saved', () => oneToast(`Alarms, Quiet: ${NOT_SAVED}`));
  });

  Scenario('mw-06ggew.97 AC-1: a refused reminder switch is said, and the switch shows what is stored', ({ Given, When, Then, And }) => {
    Given('the Reminders section and a phone that holds the reminder write', () => remindersScreen());
    When('he turns off Sound and buzz and the write fails', async () => {
      await tap(soundAndBuzz());
      await fail(REFUSAL);
    });
    Then("Reminders says the change was not saved, with none of the error's words", () => saidInline(reminders()));
    And('Sound and buzz is on again', () => {
      expect(soundAndBuzz()).toBeChecked();
    });
  });

  Scenario('mw-06ggew.97 AC-2: a later tap of a reminder switch stands when the earlier write is refused', ({ Given, When, Then }) => {
    Given('the Reminders section and a phone that holds the reminder write', () => remindersScreen('held'));
    When('he taps Sound and buzz three times and only the first write fails', async () => {
      for (let n = 0; n < 3; n += 1) await tap(soundAndBuzz());
      await fail(REFUSAL);
    });
    Then('Sound and buzz is still off', () => {
      expect(soundAndBuzz()).not.toBeChecked();
    });
  });

  Scenario('mw-06ggew.97 AC-2: refused quiet hours go back to what is stored', ({ Given, When, Then, And }) => {
    Given('the Reminders section with quiet hours on and a phone that holds the reminder write', () => remindersScreen('through', true));
    When('he moves the quiet hours to start at 20:00 and the write fails', async () => {
      fireEvent.change(screen.getByLabelText('From'), { target: { value: '20:00' } });
      await settle();
      await fail(REFUSAL);
    });
    Then("Reminders says the change was not saved, with none of the error's words", () => saidInline(reminders()));
    And('the quiet hours start where they were stored', () => {
      expect(screen.getByLabelText('From')).toHaveValue(DEFAULT_REMINDER_SETTINGS.quietFrom);
    });
  });

  Scenario('mw-06ggew.97 AC-1: archiving the channel he is in, refused, is said in a toast', ({ Given, When, Then }) => {
    Given('the channel "garden" is open and a phone that holds the archive write', () => talkScreen('topic:garden'));
    When('he archives the channel and the write fails', async () => {
      await tap(screen.getByRole('button', { name: 'Archive channel' }));
      await fail(REFUSAL);
    });
    Then('one toast says "garden" was not saved, with none of the error\'s words', async () => {
      await oneToast(`garden: ${NOT_SAVED}`);
      expect(document.body).not.toHaveTextContent(REFUSAL);
    });
  });

  Scenario('mw-06ggew.97 AC-1: archiving a channel from the list, refused, is said on the screen and in no toast', ({ Given, When, Then, And }) => {
    Given('the channel list with "garden" and a phone that holds the archive write', () => talkScreen());
    When('he archives "garden" from the list and the write fails', async () => {
      await tap(screen.getByRole('button', { name: 'Archive garden' }));
      await fail(REFUSAL);
    });
    Then("the channel list says the change was not saved, with none of the error's words", () => saidInline(document.body));
    And('no toast is shown', noToast);
  });

  Scenario('mw-06ggew.97 sweep: a draft the phone refuses to keep is said once', ({ Given, When, Then }) => {
    let box: Awaited<ReturnType<typeof openDraft>>;
    Given('a composer whose draft writes are refused', async () => {
      await fresh();
      vi.spyOn(draftsRepo, 'save').mockRejectedValue(new Error(REFUSAL));
      box = await openDraft();
    });
    When('he types words and leaves the composer', async () => {
      // twice over, so two writes are refused while the one toast shows
      for (const words of ['water the beans', 'and the peas']) {
        act(() => box.result.current(words));
        box.unmount();
        await settle();
        box = await openDraft();
      }
      expect(draftsRepo.save).toHaveBeenCalledTimes(2);
    });
    Then('one toast says the draft was not saved', () => oneToast(`Your draft: ${NOT_SAVED}`));
  });

  Scenario('mw-06ggew.97 sweep: an Ideas only change the backend took is not called failed when the phone cannot keep it', ({ Given, When, Then, And }) => {
    Given('the Ideas only section, a backend that takes the change and a phone that cannot keep the answer', async () => {
      await fresh();
      ideasOnlyBackend();
      setKey(ISSUER_MASTER);
      vi.spyOn(accountsRepo, 'update').mockRejectedValue(new Error(REFUSAL));
      render(<IdeasOnlySection />);
      await waitFor(() => expect(screen.getByRole('button', { name: 'For an hour' })).toBeEnabled());
      await settle();
    });
    When('he turns Ideas only on for an hour', async () => {
      await tap(screen.getByRole('button', { name: 'For an hour' }));
    });
    Then('the Ideas only State reads on', async () => {
      await waitFor(() => expect(screen.getByTestId('ideas-only-state').textContent).toMatch(/^On until /));
    });
    And('no failure is said about Ideas only', () => {
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      noToast();
    });
  });

  Scenario('mw-06ggew.111 AC-1: an earlier look-up by id ending leaves a later one still busy', ({ Given, When, Then }) => {
    let search: Awaited<ReturnType<typeof openByIdScreen>>;
    Given('Search and a backend that holds each look-up by id', async () => {
      search = await openByIdScreen();
    });
    When('he taps Open for one id, then for a second, and the first look-up ends', async () => {
      await search.lookUp(FIRST_ID);
      await search.lookUp(SECOND_ID);
      await search.answer(FIRST_ID);
    });
    Then("the second id's Open is still busy", () => {
      expect(openButton(SECOND_ID)).toBeDisabled();
    });
    When('the second look-up ends', async () => {
      await search.answer(SECOND_ID);
    });
    Then('Search says there is no bead of the second id, and its Open can be tapped', async () => {
      expect(await screen.findByText(`no bead ${SECOND_ID}`)).toBeInTheDocument();
      await waitFor(() => expect(openButton(SECOND_ID)).toBeEnabled());
    });
  });

  Scenario("mw-06ggew.111 AC-1: an earlier look-up by id that ends late does not write over a later one's answer", ({ Given, When, Then }) => {
    let search: Awaited<ReturnType<typeof openByIdScreen>>;
    Given('Search and a backend that holds each look-up by id', async () => {
      search = await openByIdScreen();
    });
    When('he taps Open for one id, then for a second, the second look-up ends and then the first', async () => {
      await search.lookUp(FIRST_ID);
      await search.lookUp(SECOND_ID);
      await search.answer(SECOND_ID);
      expect(await screen.findByText(`no bead ${SECOND_ID}`)).toBeInTheDocument();
      await search.answer(FIRST_ID);
    });
    Then('Search still says there is no bead of the second id', () => {
      expect(screen.getByText(`no bead ${SECOND_ID}`)).toBeInTheDocument();
    });
  });

  Scenario('mw-06ggew.109 AC-1: a revoke still in flight when he comes back to the Key screen keeps Revoke disabled', ({ Given, When, Then }) => {
    Given('a held licence on the Key screen and a backend that holds the revoke', passableRevokeScreen);
    When('he confirms the revoke, leaves the Key screen and comes back', async () => {
      await confirmRevoke();
      await comeBack();
    });
    Then("the row's Revoke is disabled and the row says it is revoking", () => {
      expect(onlyRevoke()).toBeDisabled();
      expect(row(0).getByRole('status')).toHaveTextContent('Revoking…');
    });
    When('the held revoke goes through', () => passRevoke());
    Then('the row shows revoked and has no Revoke', () => {
      expect(row(0).getByText('revoked')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
      expect(row(0).queryByRole('status')).not.toBeInTheDocument();
    });
  });

  Scenario('mw-06ggew.109 AC-1: a revoke that fails after he has come back leaves Revoke to be tapped again', ({ Given, When, Then, And }) => {
    Given('a held licence on the Key screen and a backend that holds the revoke', revokeScreen);
    When('he confirms the revoke, leaves the Key screen and comes back', async () => {
      await confirmRevoke();
      await comeBack();
    });
    And('the held revoke fails', () => fail('the node said no'));
    Then("the row's Revoke can be tapped again", () => {
      expect(onlyRevoke()).toBeEnabled();
      expect(row(0).queryByRole('status')).not.toBeInTheDocument();
    });
    And('one toast says the revoke failed for that holder', () => oneToast(`Revoke for ${HOLDER_SHOWN} failed: the node said no`));
  });

  Scenario('mw-06ggew.109 sweep: an issue still in flight when he comes back to the Key screen cannot be issued again', ({ Given, When, Then, And }) => {
    const licence = { txid: SECOND_TXID, origin: `${SECOND_TXID}:0`, collection: 'legend', holder: SECOND_ADDRESS };
    const call = held<typeof licence>();
    const issueLicence = vi.fn(() => call.promise);
    Given('the Issue a licence form and a chain that will take the issue later', () => issuerScreen({ issueLicence }));
    When('he confirms the issue, leaves the Key screen, comes back and fills the form again', async () => {
      await confirmIssue();
      await comeBack();
      fillIssueForm();
    });
    Then('the Issue button is disabled and says it is issuing', () => {
      const form = within(screen.getByRole('region', { name: 'Issue a licence' }));
      expect(form.getByRole('button', { name: 'Issuing…' })).toBeDisabled();
      expect(form.queryByRole('button', { name: 'Issue' })).not.toBeInTheDocument();
      expect(issueLicence).toHaveBeenCalledTimes(1);
    });
    When('the held issue goes through', async () => {
      await call.pass(licence);
      // The date of the issue is written to the phone's database before the issue counts as ended.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Issue' })).toBeInTheDocument());
      await settle();
    });
    Then('the Issue button can be tapped and says Issue', () => {
      expect(screen.getByRole('button', { name: 'Issue' })).toBeEnabled();
    });
    And('the new licence is listed under Issued licences', () => {
      const issued = within(screen.getByRole('region', { name: 'Issued licences' }));
      expect(issued.getByTitle(SECOND_ADDRESS)).toBeInTheDocument();
    });
  });

  for (const [title, givenText, shown] of [
    ['mw-06ggew.115 AC-1: a refused "Trust it" on Me is said, and the offer to trust the key stays', 'the Me screen offering a new Mayor key and a phone that cannot keep it', <MeScreen />],
    ['mw-06ggew.115 AC-1: a refused "Trust it" on Needs you is said, and the offer to trust the key stays', 'Needs you offering a new Mayor key and a phone that cannot keep it', <NeedsScreen />],
  ] as const) {
    Scenario(title, ({ Given, When, Then, And }) => {
      Given(givenText, () => offeringScreen(shown));
      When('he taps Trust it', () => tap(screen.getByRole('button', { name: 'Trust it' })));
      Then("the screen says the change was not saved, with none of the error's words", () => saidInline(document.body));
      And('the new Mayor key is still offered', async () => {
        expect(screen.getByRole('button', { name: 'Trust it' })).toBeEnabled();
        expect(await mayorKeyState()).toEqual({ pinned: PINNED_KEY, offered: OFFERED_KEY });
        expect(doubles.refreshed).not.toContain('mayor-key');
      });
    });
  }

  const readersGiven = 'the Ideas only section, the banner and a waiting tap, with a phone that cannot keep the answer';
  const forAnHourTap = () => tap(screen.getByRole('button', { name: 'For an hour' }));

  Scenario('mw-06ggew.115 AC-2: an Ideas only answer the phone cannot keep is read the same by the section, the banner and the recorded words', ({ Given, When, Then, And }) => {
    let readers: Awaited<ReturnType<typeof ideasOnlyReaders>>;
    Given(readersGiven, async () => {
      readers = await ideasOnlyReaders();
    });
    When('he turns Ideas only on for an hour', forAnHourTap);
    Then('the section, the banner and the recorded words say the same end time', () => allSayTheEnd(readers.backend.until()));
    And('a message sent now is noted as recorded for after that time', async () => {
      expect(await recordedNoteNow()).toBe(recordedWords(readers.backend.until(), Date.now()));
    });
  });

  for (const [title, moveText, move] of [
    [
      'mw-06ggew.115 AC-3: an answer the phone could not keep is not shown for a second key',
      'a second key is unlocked with the backend out of reach',
      async () => {
        await act(async () => setKey(PrivateKey.fromHex('55'.repeat(32)).toArray('be', 32) as unknown as Uint8Array));
      },
    ],
    [
      'mw-06ggew.115 AC-3: an answer the phone could not keep is not shown for a second account',
      'he switches to a second account with the backend out of reach',
      async () => {
        await act(async () => {
          const second = await addAccount({ name: 'Second' });
          await switchAccount(second.id);
          setKey(ISSUER_MASTER);
        });
      },
    ],
  ] as const) {
    Scenario(title, ({ Given, When, Then, And }) => {
      let readers: Awaited<ReturnType<typeof ideasOnlyReaders>>;
      Given(readersGiven, async () => {
        readers = await ideasOnlyReaders();
      });
      When('he turns Ideas only on for an hour', forAnHourTap);
      And(moveText, async () => {
        await allSayTheEnd(readers.backend.until());
        readers.backend.goDown();
        await move();
      });
      Then('neither the section, the banner nor the recorded words say Ideas only is on', noneSaysOn);
      And('a message sent now is not noted as recorded for later', async () => {
        expect(await recordedNoteNow()).toBeUndefined();
        cleanup();
        lock();
        await resetAccounts();
      });
    });
  }

  Scenario('mw-06ggew.115 AC-3: an answer stored after the refusal is newer, and is the one shown', ({ Given, When, Then, And }) => {
    let readers: Awaited<ReturnType<typeof ideasOnlyReaders>>;
    let newer: number;
    Given(readersGiven, async () => {
      readers = await ideasOnlyReaders();
    });
    When('he turns Ideas only on for an hour', forAnHourTap);
    And('a newer answer that ends an hour later is stored', async () => {
      await allSayTheEnd(readers.backend.until());
      newer = readers.backend.until() + 3600;
      readers.refusal.mockRestore();
      await act(() =>
        settingsRepo.setIdeasOnly({ key: publicKeyHexFromMasterKey(ISSUER_MASTER), setting: { until: newer, reaches: {} }, state: { on: true, until: newer, by: 'until' }, at: Date.now() + 1000 }),
      );
      await settle();
    });
    Then('the section, the banner and the recorded words say the newer end time', () => allSayTheEnd(newer));
  });

  Scenario('mw-06ggew.115 sweep: a refused "Mark all read" on Needs you is said, and the thread stays unread', ({ Given, When, Then, And }) => {
    Given('Needs you with an unread message and a phone that cannot mark it read', async () => {
      await fresh();
      await db.messages.put({ ...GARDEN, read: false, ts: Math.floor(Date.now() / 1000) });
      vi.spyOn(messagesRepo, 'markThreadRead').mockRejectedValue(new Error(REFUSAL));
      render(<NeedsScreen />);
      await screen.findByRole('button', { name: 'Mark all read' });
      await settle();
    });
    When('he taps Mark all read', () => tap(screen.getByRole('button', { name: 'Mark all read' })));
    Then("the screen says the change was not saved, with none of the error's words", () => saidInline(screen.getByRole('region', { name: 'Unread from the Mayor' })));
    And('the message is still unread', async () => {
      expect(screen.getByRole('button', { name: 'Mark all read' })).toBeEnabled();
      expect(await db.messages.get(GARDEN.id)).toMatchObject({ read: false });
    });
  });

  Scenario('mw-06ggew.115 sweep: an Ideas only event the phone cannot keep is still shown', ({ Given, When, Then }) => {
    let until: number;
    Given(readersGiven, async () => {
      await ideasOnlyReaders();
    });
    When('the stream says Ideas only is on for an hour', async () => {
      const mine = publicKeyHexFromMasterKey(ISSUER_MASTER);
      until = Math.floor(Date.now() / 1000) + 3600;
      await act(async () => {
        expect(await applyIdeasOnlyEvent(mine, JSON.stringify({ key: mine, on: true, until }))).toBe(true);
      });
      await settle();
    });
    Then('the section, the banner and the recorded words say the same end time', () => allSayTheEnd(until));
  });

  Scenario('mw-06ggew.118 AC-1: a look-up by id that succeeds after he has left Search does not open the bead', ({ Given, When, Then }) => {
    let search: Awaited<ReturnType<typeof openByIdScreen>>;
    Given('Search in the app and a backend that holds each look-up by id', async () => {
      search = await openByIdScreen();
    });
    When('he taps Open for one id, leaves Search and the look-up finds the bead', async () => {
      await search.lookUp(FIRST_ID);
      act(() => navigate({ view: 'needs' }));
      await search.find(FIRST_ID);
    });
    Then('he stays where he went', () => {
      expect(parseRoute(window.location.search)).toMatchObject({ view: 'needs' });
    });
  });

  Scenario('mw-06ggew.118 AC-2: an earlier look-up by id that succeeds after a later Open does not open its bead', ({ Given, When, Then }) => {
    let search: Awaited<ReturnType<typeof openByIdScreen>>;
    Given('Search in the app and a backend that holds each look-up by id', async () => {
      search = await openByIdScreen();
    });
    When('he taps Open for one id, then for a second, and the first look-up finds the bead', async () => {
      await search.lookUp(FIRST_ID);
      await search.lookUp(SECOND_ID);
      await search.find(FIRST_ID);
    });
    Then("he stays in Search and the second id's Open is still busy", () => {
      expect(parseRoute(window.location.search).view).toBe('search');
      expect(openButton(SECOND_ID)).toBeDisabled();
    });
  });

  Scenario('mw-06ggew.118 AC-3: an id whose look-up is still running cannot be looked up again', ({ Given, When, Then }) => {
    let search: Awaited<ReturnType<typeof openByIdScreen>>;
    Given('Search in the app and a backend that holds each look-up by id', async () => {
      search = await openByIdScreen();
    });
    When('he taps Open for one id, then for a second, clears the box and types the first again', async () => {
      await search.lookUp(FIRST_ID);
      await search.lookUp(SECOND_ID);
      search.type('');
      search.type(FIRST_ID);
    });
    Then("the first id's Open is disabled", () => {
      expect(openButton(FIRST_ID)).toBeDisabled();
    });
  });

  for (const outcome of ['goes through', 'fails'] as const) {
    const title =
      outcome === 'goes through'
        ? 'mw-06ggew.123 AC-1: a mint still in flight when he comes back to the Key screen cannot be paid for again'
        : 'mw-06ggew.123 AC-1: a mint that fails after he has come back leaves Mint to be tapped again';
    Scenario(title, ({ Given, When, Then, And }) => {
      let minting: Awaited<ReturnType<typeof mintLater>>;
      Given('the Key screen offers a mint and the chain will take the mint later', async () => {
        minting = await mintLater(notLicensed, 'Mint my licence (testnet)');
      });
      When('he taps Mint, leaves the Key screen and comes back', () => mintAndComeBack('Mint my licence (testnet)'));
      Then('the Mint button is disabled and the screen says it is minting', () => {
        expect(mintButton()).toBeDisabled();
        expect(saysMinting()).toBeInTheDocument();
      });
      if (outcome === 'goes through') {
        When('the held mint goes through', () => minting.call.pass({ txid: SECOND_TXID }));
        Then('the screen shows the pending mint and offers no mint', () => {
          expect(screen.getByText(/waiting for the chain/)).toHaveTextContent(SECOND_TXID);
          expect(screen.queryByRole('button', { name: 'Mint my licence (testnet)' })).not.toBeInTheDocument();
          expect(saysMinting()).not.toBeInTheDocument();
        });
      } else {
        When('the held mint fails', () => minting.call.fail('the node said no'));
        Then('the Mint button can be tapped again and the screen no longer says it is minting', () => {
          expect(mintButton()).toBeEnabled();
          expect(saysMinting()).not.toBeInTheDocument();
        });
        And('one toast says the mint failed', () => oneToast('Licence mint failed: the node said no'));
      }
      And('the chain was asked to mint once', () => {
        expect(minting.mint).toHaveBeenCalledTimes(1);
      });
    });
  }

  Scenario('mw-06ggew.123 sweep: the mint offered beside an old licence is disabled the same way', ({ Given, When, Then }) => {
    Given('the Key screen with an old licence offers a mint and the chain will take the mint later', async () => {
      await mintLater(oldLicence, 'Mint my licence in postern');
    });
    When('he taps Mint in postern, leaves the Key screen and comes back', () => mintAndComeBack('Mint my licence in postern'));
    Then('the Mint in postern button is disabled and the screen says it is minting', () => {
      expect(mintButton('Mint my licence in postern')).toBeDisabled();
      expect(saysMinting()).toBeInTheDocument();
    });
  });

  Scenario("mw-06ggew.123 AC-2: an API only mark still saving when he comes back keeps that holder's switch disabled", ({ Given, When, Then }) => {
    let call: ReturnType<typeof held<void>>;
    Given('two held licences on the Key screen and a backend that holds the mark', async () => {
      call = await heldMark();
    });
    When('he turns API only on for the first holder, leaves the Key screen and comes back', markAndComeBack);
    Then("the first holder's API only switch is disabled and the second holder's is not", () => {
      expect(apiOnlySwitch(0)).toBeDisabled();
      expect(apiOnlySwitch(1)).toBeEnabled();
    });
    When('the held mark is saved', () => call.pass());
    Then("the first holder's switch shows API only and can be tapped", () => {
      expect(apiOnlySwitch(0)).toBeChecked();
      expect(apiOnlySwitch(0)).toBeEnabled();
      expect(row(0).getByTestId('issued-billing')).toHaveTextContent('Billing: API only');
      expect(apiOnlySwitch(1)).not.toBeChecked();
    });
  });

  Scenario('mw-06ggew.123 AC-2: an API only mark that fails after he has come back shows the old value', ({ Given, When, Then, And }) => {
    let call: ReturnType<typeof held<void>>;
    Given('two held licences on the Key screen and a backend that holds the mark', async () => {
      call = await heldMark();
    });
    When('he turns API only on for the first holder, leaves the Key screen and comes back', markAndComeBack);
    Then("the first holder's API only switch is disabled and the second holder's is not", () => {
      expect(apiOnlySwitch(0)).toBeDisabled();
      expect(apiOnlySwitch(1)).toBeEnabled();
    });
    When('the held mark fails', () => call.fail('the node said no'));
    Then("the first holder's switch shows the old value and can be tapped", () => {
      expect(apiOnlySwitch(0)).not.toBeChecked();
      expect(apiOnlySwitch(0)).toBeEnabled();
    });
    And('one toast says the billing mark failed for the first holder', () => oneToast(`Billing mark for ${HOLDER_SHOWN} failed: the node said no`));
  });

  const givenRow = { failed: 'a refused row on the screen', pending: 'a pending row on the screen with its why open' } as const;
  for (const [state, button, buttons] of [
    ['failed', 'Retry', ['Retry', 'Discard']],
    ['failed', 'Discard', ['Retry', 'Discard']],
    ['pending', 'Retry now', ['Retry now', 'Discard']],
    ['pending', 'Discard', ['Retry now', 'Discard']],
  ] as const) {
    const kind = state === 'failed' ? 'refused' : 'pending';

    Scenario(`mw-06ggew.127 AC-1: a refused "${button}" on a ${kind} row is said under the mark, and the buttons stay`, ({ Given, When, Then, And }) => {
      Given(`${givenRow[state]} and a phone that cannot write the outbox`, async () => {
        await markScreen(state);
        refuseOutboxWrite(button, false);
      });
      When(`he taps ${button}`, () => tapMark(button));
      Then("the mark says it was not saved, with none of the error's words", () => {
        expect(notSavedAlerts()).toHaveLength(1);
        expect(document.body).not.toHaveTextContent(REFUSAL);
      });
      And(`the buttons ${buttons.join(' and ')} are still there`, () => {
        for (const name of buttons) expect(screen.getByRole('button', { name })).toBeEnabled();
      });
      And('no toast is shown', noToast);
    });

    Scenario(`mw-06ggew.127 AC-2: a second "${button}" on a ${kind} row that is written takes the words away`, ({ Given, When, Then, And }) => {
      let id: number;
      Given(`${givenRow[state]} and a phone that cannot write the outbox once`, async () => {
        ({ id } = await markScreen(state));
        refuseOutboxWrite(button, true);
      });
      When(`he taps ${button}`, async () => {
        await tapMark(button);
        expect(notSavedAlerts()).toHaveLength(1);
      });
      And(`he taps ${button} again`, () => tapMark(button));
      Then('the mark no longer says it was not saved', async () => {
        await waitFor(() => expect(notSavedAlerts()).toHaveLength(0));
        noToast();
      });
      const written = button === 'Discard' ? 'the row is forgotten' : state === 'failed' ? 'the row waits to be sent again' : 'the row is put back as untried';
      And(written, async () => {
        if (button === 'Discard') {
          await waitFor(async () => expect(await db.outbox.get(id)).toBeUndefined());
          await waitFor(() => expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull());
          return;
        }
        // Requeued: its three tries and its old words are forgotten. The sender may have tried it once again since.
        await waitFor(async () => {
          const stored = await db.outbox.get(id);
          expect(stored?.state).toBe('pending');
          expect(stored?.attempts).toBeLessThan(3);
          expect(stored?.failure).toBeUndefined();
          expect(stored?.note).toBeUndefined();
        });
        if (state === 'failed') await waitFor(() => expect(screen.queryByTestId('failed-note')).toBeNull());
      });
    });
  }

  Scenario('mw-06ggew.127 sweep: a "Discard" refused after the mark is gone is said in a toast', ({ Given, When, Then }) => {
    let view: ReturnType<typeof render>;
    Given('a refused row on the screen and a phone that holds the outbox remove', async () => {
      ({ view } = await markScreen('failed'));
      const call = held<void>();
      fail = call.fail;
      vi.spyOn(outboxRepo, 'remove').mockImplementationOnce(() => call.promise);
    });
    When('he taps Discard, the mark goes and the write fails', async () => {
      await tap(screen.getByRole('button', { name: 'Discard' }));
      view.unmount();
      await fail(REFUSAL);
    });
    Then('one toast says the unsent item was not saved', () => oneToast(`Unsent item: ${NOT_SAVED}`));
  });

  for (const [title, kind, given] of [
    [
      'mw-06ggew.133 AC-1: while a reply on a Needs you card is being sent its box and Send are disabled, and once gone the box is closed and empty',
      'review',
      'a Needs you card with "Reply" opened and a phone that holds the send',
    ],
    [
      'mw-06ggew.133 AC-1: while an answer in words is being sent its box and Send are disabled, and once gone the box is closed',
      'question',
      'a Needs you question with "Answer in words" opened and a phone that holds the send',
    ],
  ] as const) {
    Scenario(title, ({ Given, When, Then }) => {
      Given(given, () => replyCard(kind));
      When('he types a reply and taps Send', typeAndSend);
      Then('the box "Your reply" and Send are disabled', replyDisabled);
      When('the send goes through', () => sendHeld.pass(1));
      if (kind === 'review') {
        Then('the reply box is closed, and empty when he opens it again', async () => {
          await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Your reply' })).toBeNull());
          fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
          expect(replyBox()).toHaveValue('');
          expect(replyBox()).toBeEnabled();
        });
      } else {
        Then('the reply box is closed and the card says he answered', async () => {
          await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Your reply' })).toBeNull());
          expect(screen.getByRole('status')).toHaveTextContent(`Answered: ${REPLY}`);
        });
      }
    });
  }

  for (const [title, kind, given] of [
    [
      'mw-06ggew.133 AC-2: a reply that is refused leaves the box enabled, with his words and the cursor in it',
      'review',
      'a Needs you card with "Reply" opened and a phone that holds the send',
    ],
    [
      'mw-06ggew.133 AC-2: an answer in words that is refused leaves the box enabled, with his words and the cursor in it',
      'question',
      'a Needs you question with "Answer in words" opened and a phone that holds the send',
    ],
  ] as const) {
    Scenario(title, ({ Given, When, Then, And }) => {
      Given(given, () => replyCard(kind));
      When('he types a reply and taps Send', typeAndSend);
      And('the keyboard closes and the send is refused', async () => {
        // A phone takes the focus off a disabled box; jsdom does not.
        screen.getByRole('button', { name: 'Talk' }).focus();
        await sendHeld.fail(REFUSAL);
      });
      Then('the box "Your reply" is enabled, holds his words and has the focus', () => {
        expect(replyBox()).toBeEnabled();
        expect(replyBox()).toHaveValue(REPLY);
        expect(replyBox()).toHaveFocus();
      });
    });
  }

  const filterName = () => screen.getByRole('textbox', { name: 'Filter name' });
  let saveHeld: ReturnType<typeof held<void>>;
  let saves: ReturnType<typeof vi.spyOn>;
  const holdFilterSave = async () => {
    await fresh();
    saveHeld = held<void>();
    saves = vi.spyOn(settingsRepo, 'set').mockImplementation(() => saveHeld.promise);
    await filterBar();
  };
  const saveTwice = async () => {
    await nameAndSave('mine');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await settle();
  };

  Scenario('mw-06ggew.133 AC-3: while a filter is being saved the name box and Save are disabled, and it is saved once', ({ Given, When, Then }) => {
    Given('a filter is being named and the settings write is held', holdFilterSave);
    When('he names it "mine" and taps Save twice', saveTwice);
    Then('the box "Filter name" and Save are disabled', () => {
      expect(filterName()).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });
    When('the save goes through', () => saveHeld.pass());
    Then('it was saved once and the naming box is closed', () => {
      expect(saves).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('textbox', { name: 'Filter name' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Save filter' })).toBeEnabled();
    });
  });

  Scenario('mw-06ggew.133 AC-3: a refused save of a filter leaves the name, says why and puts the cursor back', ({ Given, When, Then, And }) => {
    Given('a filter is being named and the settings write is held', holdFilterSave);
    When('he names it "mine" and taps Save twice', saveTwice);
    And('the keyboard closes and the save is refused', async () => {
      screen.getByRole('button', { name: 'Cancel' }).focus();
      await saveHeld.fail(REFUSAL);
    });
    Then('the box "Filter name" is enabled, holds "mine" and has the focus', () => {
      expect(filterName()).toBeEnabled();
      expect(filterName()).toHaveValue('mine');
      expect(filterName()).toHaveFocus();
    });
    And('the filter bar says why it was not saved', () => {
      expect(within(screen.getByTestId('filter-bar')).getByRole('alert')).toHaveTextContent(`Could not save the filter: ${REFUSAL}`);
    });
  });

  Scenario("mw-06ggew.154 AC-2: a Release on a Needs you card that the phone refuses to write is said as not saved, with none of the error's words", ({ Given, When, Then, And }) => {
    const release = () => screen.getByRole('button', { name: 'Release' });
    Given('a Needs you approve card and a phone that cannot write the outbox', async () => {
      await fresh();
      forgetTaps();
      vi.spyOn(outboxRepo, 'add').mockRejectedValue(new Error(REFUSAL));
      render(<NeedCard need={{ kind: 'approve', bead: 'mw-abc.1', epic: '', title: 'Digest', since: new Date(Date.now() - 60 * 60_000).toISOString(), text: 'Release it?', recommended: '', options: ['Release'], blocks: 0, steps: [] }} />);
      await settle();
    });
    When('he taps Release', async () => {
      await tap(release());
    });
    Then("one toast says the change was not saved, with none of the error's words", async () => {
      await waitFor(() => expect(currentToasts()).not.toEqual([]));
      expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text: NOT_SAVED })]);
    });
    And('nothing waits in the outbox', async () => {
      expect(await db.outbox.count()).toBe(0);
    });
    And('the Release button can be tapped again', () => {
      expect(release()).toBeEnabled();
    });
  });
});
