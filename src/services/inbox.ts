// src/services/inbox.ts — fetches new records from GET /api/messages (docs/api.md),
// keeps only records naming this key as `to` or `from` (docs/protocol.md), decrypts
// what the unlocked key can, and advances the stored cursor so a repeat sync never
// re-fetches what's already indexed.
import { Utils } from '@bsv/sdk';
import { messagesRepo, settingsRepo } from '../data/repositories';
import { activeAccountDbId, type MessageRow } from '../data/db';
import { activeBackendUrl } from './accounts';
import { apiFetch } from './apiAuth';
import { decryptMessage, decryptMessageAsSender, type MessagePayload } from './messages';
import { threadKey, threadOf } from './threads';
import { isDirect } from '../model/twins';
import { decodeEventBatch, type EventBatch } from '../model/events';
import { applyCardRow } from './cards';
import { noteArrivedAnswer } from './answerWaiting';

const CURSOR_SETTING_KEY = 'messages-cursor';
/** Records asked for per page of GET /api/messages (the backend caps a page at 500). */
const PAGE_LIMIT = 200;

interface ApiRecord {
  seq: number;
  txid: string;
  vout: number;
  payload?: unknown;
}

interface ApiResponse {
  records: ApiRecord[];
  next: number;
  /** True when the page was cut short and `next` has more behind it; absent from an older backend. */
  more?: boolean;
}

export function isMessagePayload(payload: unknown): payload is MessagePayload {
  if (typeof payload !== 'object' || payload === null) return false;
  const p = payload as Record<string, unknown>;
  return (
    p.kind === 'msg' &&
    typeof p.class === 'string' &&
    typeof p.to === 'string' &&
    typeof p.from === 'string' &&
    typeof p.ts === 'number' &&
    typeof p.ct === 'string'
  );
}

function keyToHex(key: Uint8Array): string {
  return Utils.toHex(Array.from(key));
}

/** Decrypts a payload with the unlocked key: as the recipient for a received
 * message, or as the sender for a message this phone sent (mw-1589l.27) — the
 * same shared key either side of a message can derive (docs/protocol.md §2). */
function tryDecrypt(
  payload: MessagePayload,
  unlockedKeyHex: string,
  direction: MessageRow['direction'],
): Pick<MessageRow, 'plaintext' | 'decryptFailed'> {
  try {
    const plaintext =
      direction === 'sent' ? decryptMessageAsSender(payload, unlockedKeyHex) : decryptMessage(payload, unlockedKeyHex);
    return { plaintext };
  } catch {
    return { decryptFailed: true };
  }
}

/** Retries decrypting every stored, not-yet-decrypted message (received or sent)
 * with the given unlocked key — for the case the key is unlocked after messages
 * were already synced while it was locked. */
export async function decryptPendingMessages(unlockedKey: Uint8Array, accountId = activeAccountDbId()): Promise<void> {
  const unlockedKeyHex = keyToHex(unlockedKey);
  const rows = await messagesRepo.getAllStored(accountId);
  for (const row of rows) {
    if (row.plaintext !== undefined || row.decryptFailed) continue;
    const payload: MessagePayload = { v: 1, kind: 'msg', class: row.class, to: row.to, from: row.from, ts: row.ts, ct: row.ciphertext };
    const decrypted = tryDecrypt(payload, unlockedKeyHex, row.direction);
    // the row is read again inside the write, so a mark made since the list was read (heard, read) is kept (mw-gq6.912)
    const opened = await messagesRepo.atomically(async () => {
      const latest = (await messagesRepo.get(row.id, accountId)) ?? row;
      const merged = { ...latest, ...decrypted, thread: threadKey(threadOf(row.class, decrypted.plaintext)) };
      await messagesRepo.put(merged, accountId);
      return merged;
    }, accountId);
    await applyCardRow(opened, accountId);
  }
}

export interface RecordToStore {
  seq: number;
  txid: string;
  vout: number;
  payload: MessagePayload;
}

/**
 * Keeps one record that names this key as sender or recipient, decrypted if the key is
 * unlocked, under its outpoint (`txid:vout`). A row already kept is updated in place, never
 * duplicated. Resolves with the row, or `undefined` for a record that names neither side.
 * Shared by the backend's feed (syncMessages) and the phone's own read of the chain
 * (docs/protocol.md §21). Everything is read and written in the store of `accountId`, the account the caller began for:
 * the active one may change while this waits (mw-06ggew.125).
 */
export async function storeRecord(record: RecordToStore, publicKeyHex: string, unlockedKeyHex?: string, accountId = activeAccountDbId()): Promise<MessageRow | undefined> {
  const payload = record.payload;
  // An events batch (§22) is no message: syncMessages hands it to the projector instead.
  if (payload.class === 'events') return undefined;
  const isToMe = payload.to === publicKeyHex;
  const isFromMe = payload.from === publicKeyHex;
  if (!isToMe && !isFromMe) return undefined;

  // The row is read, changed and written back in one transaction, so a write that lands in between (the Talk line marking an answer
  // heard, a message marked read) is not put over with the copy read before it (mw-gq6.912).
  const kept = await messagesRepo.atomically(async () => {
    const id = `${record.txid}:${record.vout}`;
    let existing = await messagesRepo.get(id, accountId);
    // The same message already kept under another id (the Mayor's reply comes direct and on chain,
    // mw-f758y.40): one row, the direct one, which carries the channel and the bead.
    const twin = existing ? undefined : await messagesRepo.findTwin({ id, ciphertext: payload.ct, from: payload.from, to: payload.to, ts: payload.ts }, accountId);
    if (twin) {
      if (isDirect(twin) || !isDirect(record)) return undefined;
      // The direct copy arrives after its chain copy: it replaces the row, keeping what the phone already knows of it.
      await messagesRepo.remove(twin.id, accountId);
      existing = { ...twin, id };
    }
    const direction: MessageRow['direction'] = isFromMe ? 'sent' : 'received';

    const decrypted = unlockedKeyHex ? tryDecrypt(payload, unlockedKeyHex, direction) : {};
    const plaintext = existing?.plaintext ?? decrypted.plaintext;

    const row: MessageRow = {
      id,
      txid: record.txid,
      vout: record.vout,
      seq: record.seq,
      class: payload.class,
      to: payload.to,
      from: payload.from,
      ts: payload.ts,
      ciphertext: payload.ct,
      plaintext,
      decryptFailed: existing?.decryptFailed ?? decrypted.decryptFailed,
      direction,
      // A Talk turn, a call record or a live card is never unread: it is heard on the Talk line, not counted (§20, §21).
      read: existing?.read ?? (payload.class === 'talk' || payload.class === 'call' || payload.class === 'card' || payload.class === 'card-update'),
      thread: existing?.thread ?? threadKey(threadOf(payload.class, plaintext)),
      // What the Mayor says on the Talk line is unheard until it has been played or stopped (mw-am3yjh.1).
      ...(payload.class === 'talk' && direction === 'received' ? { heard: existing?.heard ?? false } : {}),
    };
    await messagesRepo.put(row, accountId);
    return { row, existing };
  }, accountId);
  if (!kept) return undefined;
  const { row, existing } = kept;
  await applyCardRow(row, accountId);
  // The screen is the active account's: a record of an account since left says nothing on it.
  if (!existing && accountId === activeAccountDbId()) noteArrivedAnswer(row, Date.now() / 1000);
  return row;
}

export interface SyncMessagesParams {
  /** This phone's own public key (hex) — the vault row's publicKeyHex. */
  publicKeyHex: string;
  /** Passed once the key is unlocked, so a received message can be decrypted as it arrives. */
  unlockedKey?: Uint8Array;
  /** The pinned Mayor (§15): the one key whose events records (§22) are read. */
  mayorKey?: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  /** Aborted when the sync is cut off: the page in flight is dropped and the cursor is not moved. */
  signal?: AbortSignal;
  /** The account the sync is for: the active one when the call is made, unless named. */
  accountId?: string;
}

export interface SyncMessagesResult {
  /** The events batches (§22) this page held, decrypted, sent by the pinned Mayor to this key. */
  events: EventBatch[];
}

/** An events record's batch, when it is the pinned Mayor's to this key and decrypts and parses; else undefined.
 * Shared by the backend's feed and the phone's own read of the chain (§21, §22). */
export function eventBatchOf(payload: MessagePayload, params: Pick<SyncMessagesParams, 'publicKeyHex' | 'mayorKey'>, unlockedKeyHex: string | undefined): EventBatch | undefined {
  if (!unlockedKeyHex || !params.mayorKey || payload.from !== params.mayorKey || payload.to !== params.publicKeyHex) return undefined;
  try {
    return decodeEventBatch(decryptMessage(payload, unlockedKeyHex));
  } catch {
    return undefined;
  }
}

/**
 * Drains every record newer than the stored cursor, a page (PAGE_LIMIT) at a time while
 * the backend says `more`: keeps the ones naming this key as sender or recipient,
 * decrypts what the unlocked key can, and stores the cursor after each page, so a
 * failure part-way leaves it at the last page stored and the next call resumes there.
 * An answer without `more` (an older backend) is one page. An events record is not kept
 * as a message: its batches, from every page, are handed back for src/services/events.ts
 * to project. Throws if a fetch fails — an offline caller should catch and fall back to
 * messagesRepo.getAll() for what's already stored.
 */
export async function syncMessages(params: SyncMessagesParams): Promise<SyncMessagesResult> {
  const unlockedKeyHex = params.unlockedKey ? keyToHex(params.unlockedKey) : undefined;
  const events: EventBatch[] = [];
  // The store and the backend are fixed here: every page, record and cursor is this account's, though the app switch meanwhile.
  const accountId = params.accountId ?? activeAccountDbId();
  const apiBase = params.apiBase ?? activeBackendUrl();

  let since = ((await settingsRepo.get(CURSOR_SETTING_KEY, accountId)) as number | undefined) ?? 0;
  for (;;) {
    params.signal?.throwIfAborted();
    const response = await apiFetch(`/messages?since=${since}&limit=${PAGE_LIMIT}`, params.signal ? { signal: params.signal } : undefined, {
      unlockedKey: params.unlockedKey,
      apiBase,
      fetchImpl: params.fetchImpl,
    });
    if (!response.ok) throw new Error(`Could not fetch messages (${response.status}).`);
    const body = (await response.json()) as ApiResponse;

    for (const record of body.records ?? []) {
      if (!isMessagePayload(record.payload)) continue;
      if (record.payload.class === 'events') {
        const batch = eventBatchOf(record.payload, params, unlockedKeyHex);
        if (batch) events.push(batch);
        continue;
      }
      await storeRecord({ seq: record.seq, txid: record.txid, vout: record.vout, payload: record.payload }, params.publicKeyHex, unlockedKeyHex, accountId);
    }

    params.signal?.throwIfAborted();
    await settingsRepo.set(CURSOR_SETTING_KEY, body.next, accountId);
    // A page that claims more but does not move the cursor on would be fetched again for ever.
    if (body.more !== true || body.next <= since) break;
    since = body.next;
  }

  if (params.unlockedKey) {
    await decryptPendingMessages(params.unlockedKey, accountId);
  }
  return { events };
}

export interface FetchRecordParams {
  txid: string;
  publicKeyHex: string;
  unlockedKey: Uint8Array;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Fetches the records of one transaction by its txid (GET /api/messages?txid=), keeps the ones naming
 * this key and decrypts them, leaving the stored cursor alone: a tap on a push is about that one message,
 * and does not wait for the sync (mw-8oshb2.1). Throws if the fetch fails. Resolves with the rows kept.
 */
export async function fetchRecordByTxid(params: FetchRecordParams): Promise<MessageRow[]> {
  const accountId = activeAccountDbId();
  const response = await apiFetch(`/messages?txid=${encodeURIComponent(params.txid)}`, undefined, {
    unlockedKey: params.unlockedKey,
    apiBase: params.apiBase,
    fetchImpl: params.fetchImpl,
  });
  if (!response.ok) throw new Error(`Could not fetch the message (${response.status}).`);
  const body = (await response.json()) as ApiResponse;
  const kept: MessageRow[] = [];
  for (const record of body.records ?? []) {
    if (!isMessagePayload(record.payload) || record.payload.class === 'events') continue;
    const row = await storeRecord({ seq: record.seq, txid: record.txid, vout: record.vout, payload: record.payload }, params.publicKeyHex, keyToHex(params.unlockedKey), accountId);
    if (row) kept.push(row);
  }
  return kept;
}
