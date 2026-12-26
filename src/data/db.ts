import Dexie, { type Table } from 'dexie';

export interface SettingRow {
  key: string;
  value: unknown;
}

// The saved prompts (server/README.md) and what the phone last heard of them; defined here for the same reason as MessageClass, and re-exported by src/services/prompts.ts.
export interface PromptOption {
  flag: string;
  type: 'duration' | 'string' | 'int' | 'bool' | 'text';
  default?: string;
  required?: boolean;
  help?: string;
}

export interface Prompt {
  name: string;
  summary: string;
  signature: PromptOption[];
  body: string;
  updatedAt: string;
  updatedBy: string;
}

/** What the phone last heard from GET /api/prompts, and when (ms). */
export interface PromptsCache {
  etag?: string;
  prompts: Prompt[];
  at: number;
}

// docs/protocol.md's message classes (`card` and `card-update`, §24, are a live card and its changes: kept as rows so a locked phone decrypts them later, but never a message in a list, an unread or a Need; `talk`, §20, is the Talk line's turns and `call`, §21, its call records: never a channel, an unread or a Need). Defined here (not in src/services/messages.ts,
// which re-exports it) so this file — the leaf data layer — never has to import from
// the service layer.
export const MESSAGE_CLASS_LIST = ['message', 'decision-needed', 'landing', 'alarm', 'move-home', 'talk', 'call', 'events', 'card', 'card-update'] as const;
export type MessageClass = (typeof MESSAGE_CLASS_LIST)[number];

/** Classes the backend carries that the phone never stores or shows: `grist` (§19) is an app's AI work for the factory and the mill's answer. */
export const PHONELESS_CLASSES = ['grist'] as const;

/** Every class docs/fixtures/contract.json lists (tests/unit/contract.test.ts): the phone's own and the ones it never sees. */
export const WIRE_CLASSES: readonly string[] = [...MESSAGE_CLASS_LIST, ...PHONELESS_CLASSES];

export interface MessageRow {
  /** `${txid}:${vout}` — the record's own on-chain outpoint. */
  id: string;
  txid: string;
  vout: number;
  /** The backend's own sequence number (docs/api.md), kept for ordering ties. */
  seq: number;
  class: MessageClass;
  to: string;
  from: string;
  /** Unix seconds, from the payload (docs/protocol.md). */
  ts: number;
  /** The payload's base64 `ct` field. */
  ciphertext: string;
  /** Set once decrypted with the unlocked key: as the recipient for a received
   * message, or as the sender's own key for a message this phone sent
   * (mw-1589l.27) — the same shared key either side of a message can derive
   * (docs/protocol.md §2). */
  plaintext?: string;
  direction: 'received' | 'sent';
  /** Set once decryption was attempted with the unlocked key and failed. */
  decryptFailed?: boolean;
  read: boolean;
  /** A Mayor's Talk answer only: whether it was played to its end or stopped by him. Stored false
   * (unheard); a row stored before this field existed has none, and counts as heard. */
  heard?: boolean;
  /** The thread this message belongs to (docs/protocol.md §1 and §6), as
   * src/services/threads.ts's `threadKey` encodes it: `bead:<id>`, `topic:<name>`,
   * or absent for the general thread — including every row stored before this
   * field existed. Computed once the message decrypts; a message that fails to
   * decrypt, or hasn't yet, reads as the general thread until it does. */
  thread?: string;
}

/** What he last did by hand to a Talk thread, per device and thread key: archived
 * it, or brought it back, at `at` (ms). It holds only until something newer is said
 * in the thread (src/model/threads.ts). Stored in the settings table (mw-2y46l.6). */
export type ArchiveChoices = Record<string, { archived: boolean; at: number }>;

// Recorded on a phrase-mode vault row so the UI can name, rather than merely
// report the absence of, the fingerprint ceremony's outcome:
// - webauthn-unavailable: this phone/browser has no WebAuthn platform authenticator.
// - passkey-created-without-prf: a passkey was created but returned no usable PRF secret.
// - prf-secret-empty: the passkey reported PRF support but its secret evaluated empty.
export type PrfFallbackReason = 'webauthn-unavailable' | 'passkey-created-without-prf' | 'prf-secret-empty';

// One row (id: 'current'), holding the last snapshot the app decrypted successfully
// (docs/protocol.md §7): plaintext kept whole rather than parsed apart per epic, so
// a schema change to the snapshot shape never needs a Dexie migration. `written_at`
// is duplicated from the plaintext so its age can be shown without parsing JSON.
export interface SnapshotRow {
  id: string;
  plaintext: string;
  written_at: string;
}

// One row per bead his tap or free-text reply has already answered (mw-tfne4.5):
// recorded the moment the reply broadcasts, so Needs you can hide the bead at once
// rather than waiting for the snapshot's next tick to catch up.
export interface AnswerRow {
  bead: string;
  answer: string;
  txid: string;
  /** The txid of the question card an answer was tapped on (docs/protocol.md §6); absent for an older answer or an action. */
  re?: string;
  /** Unix seconds. */
  ts: number;
  /** The seq of the view he was shown when he tapped (docs/protocol.md §11); absent when that view had none. */
  viewSeq?: number;
}

// One row per broadcast this phone made, kept until its spent outpoints drop off
// WhatsOnChain's unspent list (or 24h passes): mw-1589l.28, WhatsOnChain keeps listing
// a spent output for a while after the mempool transaction that spent it, so the next
// send must know to exclude it (and, since the list may omit the new change output for
// the same reason, know to spend that instead).
export interface PendingSpendRow {
  txid: string;
  /** `${txid}:${vout}` outpoints this transaction spent. */
  outpoints: string[];
  createdAt: Date;
  changeOutpoint?: { txid: string; vout: number; satoshis: number };
}

/** plans/0021: the live view (docs/protocol.md §11) as last decrypted — one row,
 * id 'current', so the cockpit opens on the last good copy while offline. `source`
 * says whether it came from the live endpoint or was converted from an old
 * backend's §7 snapshot. */
export interface ViewRow {
  id: string;
  plaintext: string;
  written_at: string;
  etag?: string;
  source: 'live' | 'snapshot';
  fetchedAt: number;
}

/** docs/protocol.md §22 (millwright's docs/events.md): one factory event, kept once by
 * its `seq` (the home's log number) whichever record, lane or txid brought it.
 * `ts` is RFC 3339 UTC. */
export interface EventRow {
  seq: number;
  ts: string;
  kind: string;
  bead: string;
  actor: string;
  from: string;
  to: string;
  detail: string;
  lane: string;
  /** The seq of the emergency this event ends (docs/events.md); absent on an event that ends none. */
  clears?: number;
}

/** One numbered item of a live card as the Mayor sent it (docs/protocol.md §24). `doneAt` is Unix seconds. */
export interface StoredCardItem {
  n: number;
  text: string;
  links: string[];
  expect?: { bead: string; state: string };
  done?: boolean;
  doneAt?: number;
}

/** A card-update record (§24): items added or replaced by `n`, links added by item number, items ticked. */
export interface StoredCardUpdate {
  txid: string;
  seq: number;
  /** Unix seconds, from the record. */
  ts: number;
  items: StoredCardItem[];
  links: Record<string, string[]>;
  tick: number[];
}

/** mw-nqur1n.11: one live card, keyed by the txid of its `card` record. The row may hold updates
 * before the card itself (they page in any order); `ticks` are this phone's own, item number to
 * the event's time (ms): the app ticks an item when its expected event arrives, no record needed. */
export interface CardRow {
  id: string;
  /** The thread it was sent to, as threadKey() writes it; absent is Factory. */
  thread?: string;
  card?: { title: string; prompt?: string; items: StoredCardItem[]; subscribe: { kinds: string[]; beads: string[] }; ts: number };
  updates: StoredCardUpdate[];
  ticks: Record<string, number>;
  /** When he last tapped a link on the card (ms): a touch that keeps it out of the archive (mw-v1uyku.1). */
  touchedAt?: number;
}

/** plans/0021: one bead's full detail (docs/protocol.md §12), decrypted, kept for
 * offline reading and for search over descriptions and comments. */
export interface BeadDetailRow {
  id: string;
  plaintext: string;
  fetchedAt: number;
}

/** plans/0021 decision 14: the once-a-day unlock. The master key, wrapped with a
 * non-extractable AES-GCM key this device generated, and when it lapses. The
 * device key cannot be read out of IndexedDB, only used by this origin. */
export interface SessionRow {
  id: string;
  deviceKey: CryptoKey;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
  expiresAt: number;
}

/** plans/0021 decision 12: files shared into Postern from Android's share sheet,
 * parked by the service worker until he picks the thread they go to. */
export interface ShareRow {
  id: string;
  createdAt: number;
  text?: string;
  files: { name: string; type: string; bytes: ArrayBuffer }[];
}

/** mw-jrx0s.10: one thing he did that is on its way to the Mayor, written before anything is sent.
 * `pending` until a backend or the chain has taken it, `sent` (with its `txid`) until its own record
 * or event is seen coming back, then `acked`. Rows go out oldest first, one at a time (Talk turns in a
 * lane of their own). `failed` (mw-jrx0s.21) is a row the backend refused for good: it waits for Retry or
 * Discard, and the rows behind it go on. */
export type OutboxKind = 'answer' | 'action' | 'turn' | 'message' | 'call';
export type OutboxState = 'pending' | 'sent' | 'acked' | 'failed';

export interface OutboxRow {
  id?: number;
  kind: OutboxKind;
  /** The bead the row is about; empty for a turn, a call or a message on no bead. */
  bead: string;
  /** What to send, by kind (src/services/outbox.ts). */
  payload: Record<string, unknown>;
  /** A message's thread key (src/services/threads.ts threadKey), absent for the general thread. */
  thread?: string;
  /** What he tapped, for a card that says it. */
  label?: string;
  /** Ms since the epoch. */
  created: number;
  attempts: number;
  /** Ms since the epoch: the next try waits until then. */
  nextAt?: number;
  txid?: string;
  /** The txids a direct post of this row will have if the backend takes it, known before it is posted (the sha256 of the script's bytes, docs/protocol.md §9), one per try: the record may come back on the stream before the reply to the post does, and a row whose own record is kept under one of these is not shown again as pending (mw-pz7275r). */
  expectTxids?: string[];
  /** Ms since the epoch: when the row was taken by the backend or the chain (a Talk turn on the chain holds the turns after it until its record is seen, or a while has passed). */
  sentAt?: number;
  /** Made once when the row is written (128 random bits, hex) and sent with every try, so the backend answers a retry of a send whose reply was lost with its first acceptance (mw-jrx0s.23). A row an older build wrote has none until its first try gives it one. */
  clientId?: string;
  state: OutboxState;
  /** What the backend said, when it refused the row for good (`state` is `failed`). */
  failure?: string;
  /** 'Recorded for after 21:00': what a message he sent while Ideas only was on shows under it (kept on the row, so a reload keeps it). */
  recorded?: string;
  /** One plain line for a row still waiting after a failed try: what held it, in his words (mw-o14xubc: every failure, not only one the backend answered with trouble); gone once the row has gone. */
  note?: string;
  /** The last try's failure, kept until the row goes or he taps Retry (mw-o14xubc): its words as thrown, when it was, and which attempt it was. */
  error?: OutboxError;
  /** Ms since the epoch: when the row's repeated failure was last reported to the backend's journal (mw-o14xubc). */
  reportedAt?: number;
}

/** What a failed try leaves on its row (mw-o14xubc). */
export interface OutboxError {
  message: string;
  /** Ms since the epoch. */
  at: number;
  /** The attempt that failed this way, counted from 1. */
  attempt: number;
}

export interface VaultRow {
  id: string;
  mode: 'prf' | 'phrase';
  ciphertext: ArrayBuffer;
  iv: Uint8Array;
  salt?: Uint8Array;
  credentialId?: ArrayBuffer;
  prfFallbackReason?: PrfFallbackReason;
  // The compressed secp256k1 public key (hex), derived once at creation and stored
  // in the clear: it is not secret, and the gate (src/services/licence.ts) needs it
  // to show the key's testnet address and check for a licence without unlocking
  // the wrapped private key.
  publicKeyHex: string;
}

/** mw-9rp4hu.4: the first account's id. Its store is the database this app has always had ('PosternDB'), so a phone
 * that upgrades keeps its cache in place; every other account has a database of its own. */
export const FIRST_ACCOUNT_ID = '1';
const FIRST_DB_NAME = 'PosternDB';

export function dbNameFor(accountId: string): string {
  return accountId === FIRST_ACCOUNT_ID ? FIRST_DB_NAME : `${FIRST_DB_NAME}-${accountId}`;
}

export class PosternDB extends Dexie {
  settings!: Table<SettingRow, string>;
  vault!: Table<VaultRow, string>;
  messages!: Table<MessageRow, string>;
  snapshot!: Table<SnapshotRow, string>;
  answers!: Table<AnswerRow, string>;
  pendingSpends!: Table<PendingSpendRow, string>;
  view!: Table<ViewRow, string>;
  beadDetails!: Table<BeadDetailRow, string>;
  session!: Table<SessionRow, string>;
  shares!: Table<ShareRow, string>;
  events!: Table<EventRow, number>;
  outbox!: Table<OutboxRow, number>;
  cards!: Table<CardRow, string>;

  constructor(name: string = FIRST_DB_NAME) {
    super(name);

    this.version(1).stores({
      settings: 'key',
    });

    this.version(2).stores({
      settings: 'key',
      vault: 'id',
    });

    this.version(3).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read',
    });

    this.version(4).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read',
      snapshot: 'id',
    });

    this.version(5).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read',
      snapshot: 'id',
      answers: 'bead',
    });

    this.version(6).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread',
      snapshot: 'id',
      answers: 'bead',
    });

    this.version(7).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread',
      snapshot: 'id',
      answers: 'bead',
      pendingSpends: 'txid',
    });

    // plans/0021: the cockpit's live view, bead details, daily unlock and share inbox.
    this.version(8).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread',
      snapshot: 'id',
      answers: 'bead',
      pendingSpends: 'txid',
      view: 'id',
      beadDetails: 'id, fetchedAt',
      session: 'id',
      shares: 'id, createdAt',
    });

    // mw-jrx0s.7: the factory's events (§22), by seq, projected onto the view.
    this.version(9).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread',
      snapshot: 'id',
      answers: 'bead',
      pendingSpends: 'txid',
      view: 'id',
      beadDetails: 'id, fetchedAt',
      session: 'id',
      shares: 'id, createdAt',
      events: 'seq, kind, bead',
    });

    // mw-jrx0s.10: the outgoing queue, in the order things were done; events indexed by the txid they name.
    this.version(10).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread',
      snapshot: 'id',
      answers: 'bead',
      pendingSpends: 'txid',
      view: 'id',
      beadDetails: 'id, fetchedAt',
      session: 'id',
      shares: 'id, createdAt',
      events: 'seq, kind, bead, detail',
      outbox: '++id, state, bead',
    });

    // mw-nqur1n.11: live cards (§24), by the txid of their card record.
    this.version(11).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread',
      snapshot: 'id',
      answers: 'bead',
      pendingSpends: 'txid',
      view: 'id',
      beadDetails: 'id, fetchedAt',
      session: 'id',
      shares: 'id, createdAt',
      events: 'seq, kind, bead, detail',
      outbox: '++id, state, bead',
      cards: 'id, thread',
    });

    // mw-gq6.712: events indexed by lane, so the banner, the Emergency screen and Needs you's count read the few
    // emergencies and not the whole history: a scan of every event took so long on his phone that a tapped banner stayed.
    this.version(12).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread',
      snapshot: 'id',
      answers: 'bead',
      pendingSpends: 'txid',
      view: 'id',
      beadDetails: 'id, fetchedAt',
      session: 'id',
      shares: 'id, createdAt',
      events: 'seq, kind, bead, detail, lane',
      outbox: '++id, state, bead',
      cards: 'id, thread',
    });

    // mw-gq6.718: messages indexed by class, so tidy.ts finds the events rows an older build stored by the index and
    // not by a walk of every message (a cursor step is a round trip on his phone).
    this.version(13).stores({
      settings: 'key',
      vault: 'id',
      messages: 'id, seq, ts, read, thread, class',
      snapshot: 'id',
      answers: 'bead',
      pendingSpends: 'txid',
      view: 'id',
      beadDetails: 'id, fetchedAt',
      session: 'id',
      shares: 'id, createdAt',
      events: 'seq, kind, bead, detail, lane',
      outbox: '++id, state, bead',
      cards: 'id, thread',
    });

    // mw-jrx0s.22 and mw-f758y.40: the old events rows and twin messages are removed by src/data/tidy.ts, once the
    // app is shown; a `ready` hook here would hold every query of every open behind a scan of the whole history (mw-4gkijo.1).
    // An open another window blocks, and a copy another window upgrades, are handled in src/data/dbTrouble.ts.
  }
}

/** The first account's store, which also holds the accounts themselves (src/data/repositories/accounts-repo.ts). */
export const defaultDb = new PosternDB();

const opened = new Map<string, PosternDB>([[FIRST_ACCOUNT_ID, defaultDb]]);
const watchers: ((store: PosternDB) => void)[] = [];
let activeId = FIRST_ACCOUNT_ID;

/** An account's store by its id, whichever account is active: for work that must land on the account it began for (mw-9rp4hu.5). */
export function accountDb(accountId: string): PosternDB {
  let found = opened.get(accountId);
  if (!found) {
    found = new PosternDB(dbNameFor(accountId));
    opened.set(accountId, found);
    for (const watch of watchers) watch(found);
  }
  return found;
}
const dbFor = accountDb;

/** Calls `watch` with every account's store, those already made and each one made later (src/data/dbTrouble.ts hangs its handlers on all of them). */
export function onEveryAccountDb(watch: (store: PosternDB) => void): void {
  watchers.push(watch);
  for (const store of opened.values()) watch(store);
}

/** Points `db` at this account's store. */
export function activateAccountDb(accountId: string): void {
  activeId = accountId;
}

export function activeAccountDbId(): string {
  return activeId;
}

/** Lets go of every store but the first account's (tests, and a relaunch's fresh start). */
export function closeOtherAccountDbs(): void {
  for (const [id, other] of opened) {
    if (id === FIRST_ACCOUNT_ID) continue;
    other.close();
    opened.delete(id);
  }
}

/** The named account's store, or the active one's when none is named. What outlives a switch of account (a sync, a send)
 * names the account it began for on every read and write (mw-06ggew.125). */
export const storeOf = (accountId?: string): PosternDB => (accountId === undefined ? db : accountDb(accountId));

/** The active account's store. Every repository reads and writes through this, so switching the account switches
 * what the cockpit shows without a line of the screens knowing; the target is looked up at each use. */
export const db: PosternDB = new Proxy(defaultDb, {
  get(_target, property) {
    const active = dbFor(activeId);
    const value: unknown = Reflect.get(active, property, active);
    return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(active) : value;
  },
});
