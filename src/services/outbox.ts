// src/services/outbox.ts — the phone's outgoing queue (mw-jrx0s.10, Q5 A of mw-6ww.55): every
// tap, answer, message and talk turn is written to the Dexie outbox first and the caller goes
// on at once; this sender takes the rows in order, one at a time, through services/deliver.ts
// (direct, else on chain), and tries a failed one again after a growing wait. It resumes when
// the app opens (a reload loses nothing), and tries at once whenever the backend answers: the
// stream opens, or a sync or probe is answered though the stream is down (mw-j4usch0). A sent
// row waits until its own record or event is seen coming back (since-paging, or the
// `card_answered` event naming its txid) and is then acked.
// A 4xx the backend gives (other than 408 and 429) is final: the row is marked failed with the
// backend's words (a provider's page made plain) and the rows behind it go on, until he taps Retry or Discard (mw-jrx0s.21).
// Any other failure is kept on the row (its words, when, which attempt) and shown as the reason for the wait; after three
// such tries the backend's journal is told by the one GET that still goes (mw-o14xubc). While the backend answers, a row
// that fails is its own trouble and the rows behind it go on; out of reach, it holds them, in his order. A file's upload is
// given the time its size needs on a weak signal (timedFetch's requestTimeoutMs), not the 30 s of a small call: a camera
// picture cut off at 30 s sent nothing and was tried again every minute for ever, the typed messages held behind it (mw-o14xubc).
// A picture sent from a compose bar is queued as he chose it and cut down here when its turn comes (mw-8xe671n), so Send
// is free and the message shows, pending, at once. Talk turns are a lane of their own, so no upload or failing message holds one back; within the lane a turn never
// goes ahead of an earlier one that was refused or went on the chain and has not been seen (mw-q6n8m0.12).
import { answersRepo, eventsRepo, messagesRepo, newClientId, outboxRepo, settingsRepo, viewRepo } from '../data/repositories';
import { activeAccountDbId, type OutboxKind, type OutboxRow } from '../data/db';
import type { GovernorAction } from '../model/conversation';
import { retryDelay, shouldReportFailure, turnHeldBy } from '../model/outbox';
import { decodeView } from '../model/view';
import { apiFetch, ApiTimeoutError, BackendUnreachableError, isPermanentRefusal, RefusedError } from './apiAuth';
import { API_TIMEOUT_MS, requestTimeoutMs, withTimeout } from './timedFetch';
import { busyOf, plainMessage, waitingLine } from './chainBusy';
import type { TalkTurn } from '../model/talkLine';
import { attachmentMime, uploadAttachment } from './attachments';
import { deliverAction, deliverAnswer, deliverThreaded, writeBehind, type Delivered, type DeliverOptions } from './deliver';
import { deliverCallRequest } from './call';
import { backendReachable, getLiveState, deliverOptions, subscribeLive } from './live';
import { getKey, onKeyChange } from './keySession';
import { getActiveAccount, onAccountChange, onAccountLeaving } from './accounts';
import { deliverTurn } from './talk';
import { noteAfterBroadcast } from './noteAfterBroadcast';
import { messageRecords, type Attachment, type ThreadedBody, type ThreadRef } from './threads';
import { markSend } from './sendTiming';
import { jpegName, prepareImage } from '../images/shrink';
import { NOT_SAVED } from '../ui/writeFailed';

/** A file waiting to go with a message: stored whole, as base64 text (so no browser or test realm can lose its bytes), uploaded when its turn comes. */
export interface QueuedFile {
  name: string;
  type: string;
  data: string;
  /** A picture queued as he chose it, to be cut down (src/images/shrink.ts) before its upload (mw-8xe671n). */
  shrink?: true;
}

const CHUNK = 0x8000;

/** A file's bytes as base64 text, for the outbox row. */
export function packBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

/** A picture queued as he chose it, cut down and re-encoded as a JPEG as the composer once did on Send (mw-8xe671n): now in
 * the sender's time, so Send is free and the message in its thread at once. Any other file, or a picture the phone cannot
 * cut down, goes as it is. */
async function shrunk(file: QueuedFile): Promise<QueuedFile> {
  if (!file.shrink) return file;
  const original = new Blob([unpackBytes(file.data) as BlobPart], { type: file.type });
  const picture = await prepareImage(original);
  if (picture === original) return { name: file.name, type: file.type, data: file.data };
  return { name: jpegName(file.name), type: picture.type, data: await packFile(new Uint8Array(await picture.arrayBuffer())) };
}

/** packBytes in the browser's own time (mw-8xe671n): a FileReader's data URL, so a 2 MB photo does not hold the page for
 * half a second on a phone as packBytes does. Where there is no FileReader, packBytes. */
export async function packFile(bytes: Uint8Array): Promise<string> {
  if (typeof FileReader === 'undefined') return packBytes(bytes);
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('The file could not be read.'));
    reader.readAsDataURL(new Blob([bytes as BlobPart]));
  });
  return url.slice(url.indexOf(',') + 1);
}

function unpackBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** What each kind carries in its row's payload. */
export interface QueuedMessage {
  text: string;
  thread?: ThreadRef;
  files: QueuedFile[];
  re?: string;
  /** The one-tap action this message stands for (`verified`): once it has gone it is remembered as that action's answer. */
  settles?: string;
  /** Files already uploaded by an earlier try, in order, so a retry does not upload them again. */
  uploaded?: Attachment[];
  /** The parts of a message too long for one record that have gone, in order, so a retry goes on from the next (mw-fjpe9tx). */
  sentParts?: Delivered[];
}

/** The longest one stage of a try (one file's upload, or the message's delivery) may run before the sender gives up on it
 * and counts it a passing trouble: the row keeps its place and goes again after its retry wait (mw-gb92lmo). Every fetch has
 * its own API_TIMEOUT_MS; a delivery may take two of them in a row (the direct post, then the road over the chain), so this
 * is a backstop for whatever else could hang, and the lane never waits on one call for ever. */
export const DELIVER_STAGE_MS = 3 * API_TIMEOUT_MS;

/** `work` as a stage of a try: an ApiTimeoutError if it takes longer than `ms` (DELIVER_STAGE_MS). `sent` says whether it could have been acted on (a POST). */
function stage<T>(work: Promise<T>, sent: boolean, ms = DELIVER_STAGE_MS): Promise<T> {
  return withTimeout(work, sent, ms);
}

/** One file's upload as a stage of a try (mw-o14xubc): the time its size is given on the slowest uplink (requestTimeoutMs), and the
 * challenge and the answer's read on top; one that still runs out is thrown as an ApiTimeoutError naming the file, so the row says
 * what did not finish. */
async function uploadStage(file: QueuedFile, options: DeliverOptions): Promise<Attachment> {
  const bytes = unpackBytes(file.data);
  try {
    return await stage(uploadAttachment({ bytes, mime: attachmentMime(file.type), name: file.name, senderKey: options.key, recipientPublicKeyHex: options.mayorKey, apiBase: options.apiBase }), false, requestTimeoutMs(bytes.length) + 2 * API_TIMEOUT_MS);
  } catch (err) {
    if (err instanceof ApiTimeoutError) {
      const timedOut = new ApiTimeoutError(false);
      timedOut.message = `The upload of ${file.name} did not finish in time.`;
      throw timedOut;
    }
    throw err;
  }
}

/** How long acked rows are kept before they are forgotten. */
const KEEP_ACKED_MS = 24 * 60 * 60 * 1000;
/** A record kept by the phone's own write when it sent has this seq until since-paging brings the real one. */
const OWN_WRITE_SEQ = Number.MAX_SAFE_INTEGER;

/** The sender runs two lanes at once, each in order: Talk turns on their own, so a turn is never
 * held behind a long file upload or a message waiting for its next try; everything else on the other. */
type LaneName = 'turn' | 'main';
interface Lane {
  name: LaneName;
  draining: Promise<void> | undefined;
  again: { force: boolean } | undefined;
  timer: ReturnType<typeof setTimeout> | undefined;
}
const lanes: Lane[] = (['turn', 'main'] as const).map((name) => ({ name, draining: undefined, again: undefined, timer: undefined }));
let generation = 0;
/** Rows (by client id) that have gone and are not yet marked sent, because the phone refused the mark: a later pass marks them and never sends them again (mw-06ggew.98). */
const gone = new Map<string, Delivered>();
/** Set while the app leaves an account: no row is started, the one being sent is let finish into its own account's outbox. */
let paused = false;
/** How long leaving an account waits for the row being sent before it goes on without it. */
const LEAVE_WAIT_MS = 5_000;

/** The seq of the view the phone holds now (the one on screen), when it has one. */
async function shownViewSeq(accountId: string): Promise<number | undefined> {
  try {
    const stored = await viewRepo.get(accountId);
    return stored ? decodeView(stored.plaintext).seq : undefined;
  } catch {
    return undefined;
  }
}

/** The seq a row's payload carries (see enqueue). */
function viewSeqOf(row: OutboxRow): number | undefined {
  return typeof row.payload.viewSeq === 'number' ? row.payload.viewSeq : undefined;
}

/** The phone's own database refused to write what he did: it says NOT_SAVED, never the database's words, which are its `cause`. */
export class NotSavedError extends Error {
  constructor(cause: unknown) {
    super(NOT_SAVED, { cause });
    this.name = 'NotSavedError';
  }
}

/** Writes one thing he did to the outbox and wakes the sender; resolves once it is written, not once it is sent.
 * Rejects with NotSavedError when the phone refuses the write.
 * The row goes to `accountId`'s outbox: a caller that awaits first names the account he tapped in (mw-06ggew.136). */
export async function enqueue(row: { kind: OutboxKind; bead?: string; payload: Record<string, unknown>; thread?: string; label?: string; recorded?: string }, accountId: string = activeAccountDbId()): Promise<number> {
  // What he taps is judged against the view he was shown: its seq travels with the row (docs/protocol.md §13).
  // The row is the account's he tapped in, whichever is active when the view has been read (mw-06ggew.125).
  const viewSeq = row.kind === 'action' || row.kind === 'answer' || (row.kind === 'message' && typeof row.payload.settles === 'string') ? await shownViewSeq(accountId) : undefined;
  const id = await outboxRepo
    .add({ kind: row.kind, bead: row.bead ?? '', payload: viewSeq !== undefined ? { ...row.payload, viewSeq } : row.payload, ...(row.thread !== undefined ? { thread: row.thread } : {}), ...(row.label !== undefined ? { label: row.label } : {}), ...(row.recorded !== undefined ? { recorded: row.recorded } : {}) }, accountId)
    .catch((err: unknown) => {
      throw new NotSavedError(err);
    });
  markSend('queued');
  kickOutbox();
  return id;
}

/** `stillHere` says whether the app is still on the account the row was written in. */
async function deliverRow(row: OutboxRow, options: DeliverOptions, stillHere: () => boolean): Promise<Delivered> {
  switch (row.kind) {
    case 'answer':
      return stage(deliverAnswer(row.bead, String(row.payload.answer ?? ''), options, typeof row.payload.re === 'string' ? row.payload.re : undefined), true);
    case 'action':
      return stage(deliverAction(row.payload.action as GovernorAction, options), true);
    case 'turn':
      return deliverQueuedTurn(row, options, stillHere);
    case 'call':
      return stage(deliverCallRequest(String(row.payload.text ?? ''), Number(row.payload.at ?? 0), options), true);
    case 'message':
      return deliverMessage(row, options, stillHere);
  }
}

/** Keeps what a row has done so far on the row, unless the app has left the account the row is in (the row is then tried again, by its client id, when the account is back). */
async function keepProgress(stillHere: () => boolean, id: number, payload: Record<string, unknown>): Promise<void> {
  // Nothing is awaited between the check and the write, so the active account's store is the row's (so too in keepSentParts).
  if (!stillHere()) throw new AccountLeft();
  await outboxRepo.update(id, { payload });
}

/** As keepProgress, for a part that has gone out: a refused write does not fail the row, which would send the part again (mw-06ggew.98). */
async function keepSentParts(stillHere: () => boolean, id: number, payload: Record<string, unknown>): Promise<void> {
  if (!stillHere()) throw new AccountLeft();
  await noteAfterBroadcast(outboxRepo.update(id, { payload }), 'the parts that have gone');
}

/** Thrown in a row's try when the app has gone to another account: nothing more of it is written. */
class AccountLeft extends Error {
  constructor() {
    super('The account was switched while this was being sent.');
    this.name = 'AccountLeft';
  }
}

/**
 * A turn with files waiting: each is uploaded first (docs/protocol.md §8, once: a retry reuses the uploads already made, in order),
 * then the turn goes with all their references. A row an older build wrote holds one `file` and its `uploaded` reference.
 */
async function deliverQueuedTurn(row: OutboxRow, options: DeliverOptions, stillHere: () => boolean): Promise<Delivered> {
  const turn = row.payload.turn as TalkTurn;
  const old = row.payload.file as QueuedFile | undefined;
  const files = (row.payload.files as QueuedFile[] | undefined) ?? (old ? [old] : []);
  if (files.length === 0) return stage(deliverTurn(turn, options), true);
  const kept = row.payload.uploaded as Attachment[] | Attachment | undefined;
  const uploaded = Array.isArray(kept) ? [...kept] : kept ? [kept] : [];
  for (const file of files.slice(uploaded.length)) {
    uploaded.push(await uploadStage(file, options));
    await keepProgress(stillHere, row.id as number, { ...row.payload, uploaded });
  }
  return stage(deliverTurn({ ...turn, ...(uploaded.length === 1 ? { attachment: uploaded[0] } : { attachments: uploaded }) }, options), true);
}

/**
 * Uploads the message's files that are not up yet (docs/protocol.md §8), then delivers it as ONE message: one record, or when
 * its words are too long for one, its parts in order (*A message in parts*, mw-fjpe9tx), whatever build queued the row. Each
 * part goes under its own client id (the row's, then '-' and its number) and is kept on the row once it has gone, so a retry
 * sends only the parts still to go. The message is part 1: its txid is the row's.
 */
async function deliverMessage(row: OutboxRow, options: DeliverOptions, stillHere: () => boolean): Promise<Delivered> {
  const message = row.payload as unknown as QueuedMessage;
  let payload = row.payload;
  let files = message.files;
  if (files.some((file) => file.shrink)) {
    // its pictures are cut down first, once: the row keeps them as they will go
    files = [];
    for (const file of message.files) files.push(await stage(shrunk(file), false));
    payload = { ...payload, files };
    await keepProgress(stillHere, row.id as number, payload);
    markSend('shrunk');
  }
  const uploaded = [...(message.uploaded ?? [])];
  for (const file of files.slice(uploaded.length)) {
    uploaded.push(await uploadStage(file, options));
    payload = { ...payload, uploaded };
    await keepProgress(stillHere, row.id as number, payload);
  }
  const clientId = options.clientId ?? newClientId();
  let records: ThreadedBody[];
  try {
    records = messageRecords({ thread: message.thread, text: message.text, attachments: uploaded, re: message.re }, clientId);
  } catch (err) {
    // No way to send it can ever work: refused for good, so it waits for Discard and is not tried every minute.
    throw new RefusedError(thrownWords(err), 413);
  }
  if (records.length === 1) return stage(deliverThreaded(records[0], options), true);
  const sent = [...(message.sentParts ?? [])];
  for (const record of records.slice(sent.length)) {
    sent.push(await stage(deliverThreaded(record, { ...options, clientId: `${clientId}-${record.part}` }), true));
    payload = { ...payload, sentParts: sent };
    await keepSentParts(stillHere, row.id as number, payload);
  }
  return sent[0];
}

/** What the phone remembers of a delivered answer, action or message that settles one: the card it settles leaves the queue at once. */
function rememberDelivered(row: OutboxRow, delivered: Delivered, accountId: string): void {
  const viewSeq = viewSeqOf(row);
  const seq = viewSeq !== undefined ? { viewSeq } : {};
  if (row.kind === 'answer') writeBehind(answersRepo.save({ bead: row.bead, answer: String(row.payload.answer ?? ''), txid: delivered.txid, ...(typeof row.payload.re === 'string' ? { re: row.payload.re } : {}), ...seq }, accountId), 'your answer');
  else if (row.kind === 'action') {
    const action = row.payload.action as GovernorAction;
    // A To do card's hand edit (§13 todo_*) is judged by its own outbox row (src/todo/edits.ts): a todo_add has no bead and several edits may be on one.
    if (action.bead && !action.action.startsWith('todo_')) writeBehind(answersRepo.save({ bead: action.bead, answer: action.action, txid: delivered.txid, ...seq }, accountId), 'your action');
  } else if (row.kind === 'message' && typeof row.payload.settles === 'string') {
    writeBehind(answersRepo.save({ bead: row.bead, answer: row.payload.settles, txid: delivered.txid, ...seq }, accountId), 'your action');
  }
}

/** Acks every sent row whose own record is kept (by since-paging) or whose event has been heard; forgets old acked rows. */
export async function ackSent(accountId = activeAccountDbId()): Promise<void> {
  // Row ids count from 1 in every account's store: each read and write names the store, or a switch meanwhile marks another account's row (mw-06ggew.125).
  for (const row of await outboxRepo.sent(accountId)) {
    if (!row.txid) continue;
    const record = await messagesRepo.getByTxid(row.txid, accountId);
    const paged = record !== undefined && record.seq !== OWN_WRITE_SEQ;
    if (paged || (await eventsRepo.hasDetail(row.txid, accountId))) await outboxRepo.update(row.id as number, { state: 'acked' }, accountId);
  }
  await outboxRepo.pruneAcked(Date.now() - KEEP_ACKED_MS, accountId);
}

function wakeAt(lane: Lane, at: number): void {
  clearTimeout(lane.timer);
  lane.timer = setTimeout(() => kickLane(lane, false), Math.max(0, at - Date.now()));
}

/** The browser's own words for a fetch that got no response at all (Chrome, Safari, Firefox): a cut connection, a proxy that
 * dropped the request, a blocked CORS answer. Any other TypeError is the code's own and keeps its words. */
const FETCH_FAILED = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|network error)$/i;

function isFetchFailure(err: unknown): boolean {
  return err instanceof TypeError && FETCH_FAILED.test(err.message.trim());
}

/** The plain words a failed try leaves on its row, for the screen (mw-o14xubc): a cut connection, a timeout, a busy
 * WhatsOnChain or a provider refusal in one line, anything else in its own words. */
export function failureWords(err: unknown): string {
  if (isFetchFailure(err)) return 'The connection was cut before the backend answered.';
  if (err instanceof RefusedError || busyOf(err)) return waitingLine(err);
  return plainMessage(err);
}

/** The error's words as thrown, for the row's record. */
function thrownWords(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/** A short lower-case word for the backend's journal line: what kind of failure this was (mw-o14xubc). */
export function failureSlug(err: unknown): string {
  if (isFetchFailure(err)) return 'lost';
  if (err instanceof ApiTimeoutError) return 'timeout';
  if (err instanceof BackendUnreachableError) return 'gateway';
  if (busyOf(err)) return 'woc';
  if (err instanceof RefusedError) return `http${err.status}`;
  if (/spendable coins/.test(thrownWords(err))) return 'nocoins';
  return 'thrown';
}

/** The `why` the report gives: `outbox-<kind>-<slug>`, within the 24 lower-case characters the backend journals as given (docs/api.md). */
export function failureWhy(kind: OutboxKind, err: unknown): string {
  return `outbox-${kind}-${failureSlug(err)}`.slice(0, 24);
}

/** Tells the backend's journal that a row keeps failing on the phone (mw-o14xubc), by the one request that still goes while POSTs do not: the
 * bodiless view probe, saying why. The backend writes the key, the kind and the reason on its accepted line; the answer is not read. */
async function reportFailure(kind: OutboxKind, err: unknown, key: Uint8Array, apiBase?: string): Promise<void> {
  try {
    const response = await apiFetch(`/view?why=${failureWhy(kind, err)}`, { headers: { 'If-None-Match': '*' } }, { unlockedKey: key, apiBase });
    void response.body?.cancel().catch(() => undefined);
  } catch (reportErr) {
    console.warn('Could not report a failing outbox row:', reportErr);
  }
}

async function drain(lane: Lane, force: boolean): Promise<void> {
  const mine = generation;
  // The pass is this account's: every row it reads and marks is in this store.
  const accountId = activeAccountDbId();
  await ackSent(accountId);
  // Every pending row of the lane, oldest first: a row that fails on the phone's side no longer holds the rows behind it (mw-o14xubc).
  const rows = await outboxRepo.pending(lane.name, accountId);
  let lookAt: number | undefined;
  const look = (at: number) => {
    lookAt = lookAt === undefined ? at : Math.min(lookAt, at);
  };
  for (const row of rows) {
    if (mine !== generation || paused || accountId !== activeAccountDbId()) return;
    const now = Date.now();
    if (!force && row.nextAt !== undefined && row.nextAt > now) {
      look(row.nextAt);
      // A Talk turn in its wait holds the turns after it (they go in the order he spoke them), and so does any row while the
      // backend is out of reach (nothing behind it would go either, and his order is kept); while the backend answers, a row
      // waiting after its own failure lets the rows behind it go on.
      if (lane.name === 'turn' || !backendReachable(getLiveState())) break;
      continue;
    }
    // A try ahead of its wait (he came back to the app, the backend answered) that fails leaves the wait as it was (mw-j4usch0).
    const waitingUntil = row.nextAt !== undefined && row.nextAt > now ? row.nextAt : undefined;
    if (row.kind === 'turn') {
      // Turns reach the Mayor in the order he spoke them (mw-q6n8m0.12): one refused for good, or one that went on the chain and has not been seen yet, holds the turns after it.
      const earlier = await outboxRepo.turnsBefore(row.id as number, accountId);
      // One still waiting was put back (Retry) after this pass listed its rows: stop, and the pass Retry asked for sends it first
      // (mw-ev7oyy.107). One that has gone, its mark refused by the phone, holds nothing.
      if (earlier.some((turn) => turn.state === 'pending' && !gone.has(turn.clientId ?? ''))) break;
      const held = turnHeldBy(earlier, now);
      if (held) {
        if (held.lookAt !== undefined) look(held.lookAt);
        break;
      }
    }
    if (accountId !== activeAccountDbId()) return; // switched while the turns before were read: the row is not this account's to send now
    const home = getActiveAccount();
    const live = deliverOptions(getKey());
    // The row goes to the backend of the account it was written in, whatever account is active by the time a later step of it runs.
    const base = live ? { ...live, apiBase: home.backendUrl } : null;
    if (!base) {
      // Locked, or the Mayor not yet known: the next live state or key change wakes the sender; this is the fallback.
      // The row has now waited, so the status line says so.
      if (row.attempts === 0) await outboxRepo.update(row.id as number, { attempts: 1 }, accountId);
      look(now + retryDelay(row.attempts + 1));
      break;
    }
    // The row's id goes with every try; a row an older build wrote is given one now.
    const clientId = row.clientId ?? newClientId();
    if (row.clientId === undefined) await outboxRepo.update(row.id as number, { clientId }, accountId);
    // A message's txid is known before it is posted: kept on the row at once, so its own record, streamed back before the
    // reply to the post, is never shown beside its pending bubble (mw-pz7275r).
    const expected: Promise<void>[] = [];
    const options: DeliverOptions = {
      ...base,
      clientId,
      accountId,
      ...(row.kind === 'message' ? { onPosting: (txid: string) => void expected.push(outboxRepo.expectTxid(row.id as number, txid, accountId).catch((err: unknown) => console.warn('Could not keep the id of the post on this phone:', err))) } : {}),
    };
    let delivered: Delivered;
    try {
      delivered = gone.get(clientId) ?? (await deliverRow(row, options, () => mine === generation && getActiveAccount().id === home.id));
    } catch (err) {
      if (mine !== generation || err instanceof AccountLeft) return;
      const attempts = row.attempts + 1;
      const failedAt = Date.now();
      const error = { message: thrownWords(err), at: failedAt, attempt: attempts };
      if (isPermanentRefusal(err)) {
        // Refused for good (a 4xx): it is marked failed with the backend's words, waits for Retry or Discard, and the rows behind it go on.
        await outboxRepo.update(row.id as number, { state: 'failed', failure: plainMessage(err), attempts, nextAt: undefined, error }, accountId);
        continue;
      }
      // A passing trouble, or one that is not: the row keeps its place and every try's failure is kept on it and shown, in one plain
      // line (mw-o14xubc), so a row that fails the same way every time is never a bare countdown.
      const nextAt = Math.min(failedAt + retryDelay(attempts), waitingUntil ?? Infinity);
      const report = shouldReportFailure({ attempts, reportedAt: row.reportedAt }, failedAt);
      await outboxRepo.update(row.id as number, { attempts, nextAt, note: failureWords(err), error, ...(report ? { reportedAt: failedAt } : {}) }, accountId);
      if (report) void reportFailure(row.kind, err, options.key, options.apiBase);
      look(nextAt);
      // Out of reach, nothing behind it would go either and his order is kept. While the backend answers, the failure is this row's
      // own and the rows behind it go on; a Talk turn still waits on its earlier turn.
      if (lane.name === 'turn' || !backendReachable(getLiveState())) break;
      continue;
    }
    if (mine !== generation) return;
    await Promise.all(expected);
    gone.set(clientId, delivered);
    const marked = outboxRepo.update(row.id as number, { state: 'sent', txid: delivered.txid, sentAt: Date.now(), attempts: row.attempts + 1, nextAt: undefined, note: undefined, error: undefined }, accountId);
    await noteAfterBroadcast(marked.then(() => void gone.delete(clientId)), 'that it was sent');
    if (gone.has(clientId)) look(Date.now() + retryDelay(row.attempts + 1));
    rememberDelivered(row, delivered, accountId);
    // The note outlives the outbox row: the record that comes back is found by its txid.
    if (row.recorded) writeBehind(settingsRepo.addRecordedNote(delivered.txid, row.recorded, accountId), 'that it was recorded for later');
  }
  if (lookAt !== undefined && mine === generation) wakeAt(lane, lookAt);
}

/** Wakes one lane: one pass at a time. */
function kickLane(lane: Lane, force: boolean): void {
  if (paused) return; // leaving an account: kicked again when the next one is active
  if (lane.draining) {
    lane.again = { force: force || (lane.again?.force ?? false) };
    return;
  }
  const run = drain(lane, force)
    .catch((err: unknown) => console.warn('The outbox could not be read:', err))
    .finally(() => {
      if (lane.draining === run) lane.draining = undefined;
      const next = lane.again;
      lane.again = undefined;
      if (next) kickLane(lane, next.force);
    });
  lane.draining = run;
}

/** Wakes the sender: one pass at a time in each lane. `force` skips the wait a failed row set itself (the network is back). */
export function kickOutbox(force = false): void {
  for (const lane of lanes) kickLane(lane, force);
}

/** Retry on a refused row: back in the queue in its old place, and tried at once. */
export async function retryRow(id: number): Promise<void> {
  await outboxRepo.requeue(id);
  kickOutbox(true);
}

/** Discard on a refused row: forgotten, so the card or bubble it was on is as it was before. */
export async function discardRow(id: number): Promise<void> {
  const accountId = activeAccountDbId();
  const kind = (await outboxRepo.get(id, accountId))?.kind;
  await outboxRepo.remove(id, accountId);
  // A refused Talk turn held back the turns after it: they go on now.
  if (kind === 'turn') kickOutbox(true);
}

// Leaving an account: no row is started, the one being sent finishes into its own account's outbox (within LEAVE_WAIT_MS; a row still
// being sent after that has its late writes dropped and is tried again, by its client id, when its account is next active). The
// next account's rows are tried at once when it is active.
onAccountLeaving(async () => {
  paused = true;
  const sending = lanes.flatMap((lane) => (lane.draining ? [lane.draining] : []));
  if (sending.length > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.allSettled(sending), new Promise((resolve) => (timer = setTimeout(resolve, LEAVE_WAIT_MS)))]);
    clearTimeout(timer);
  }
  if (lanes.some((lane) => lane.draining)) generation++;
  for (const lane of lanes) {
    clearTimeout(lane.timer);
    lane.timer = undefined;
    lane.again = undefined;
  }
});
onAccountChange(() => {
  if (!paused) return;
  paused = false;
  kickOutbox(true);
});

/** Resolves once the sender has gone quiet (a test's seam; the app never waits on it). */
export async function settledOutbox(): Promise<void> {
  while (lanes.some((lane) => lane.draining)) await Promise.all(lanes.map((lane) => lane.draining));
}

/** Starts the sender for this page: resumes the queue now, and again whenever the phone may be back in reach. Resolves to its stop. */
export function startOutbox(): () => void {
  let live = getLiveState();
  const stopLive = subscribeLive(() => {
    const next = getLiveState();
    // Whenever the backend answers (the stream opens, a sync or a probe is answered, though the stream be down) the
    // rows are tried at once, not at the end of their wait (mw-j4usch0).
    const back =
      backendReachable(next) &&
      (!backendReachable(live) || live.status !== next.status || live.reconnects !== next.reconnects || live.syncs !== next.syncs || live.answered !== next.answered);
    live = next;
    // Every sync also looks for the records that ack what was sent.
    kickOutbox(back);
  });
  const stopKey = onKeyChange(() => kickOutbox(true));
  // Back in the app, or the browser says it is online: tried at once when the backend is reached. Otherwise the status
  // is what it was while the phone was away (offline would send a typed post to WhatsOnChain, not the backend): the
  // probe or sync that follows tries them the moment it is answered, and until then each row keeps its wait (mw-j4usch0).
  const online = () => kickOutbox(backendReachable(getLiveState()));
  const visible = () => {
    if (typeof document === 'undefined' || !document.hidden) kickOutbox(backendReachable(getLiveState()));
  };
  if (typeof window !== 'undefined') window.addEventListener('online', online);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visible);
  kickOutbox();
  return () => {
    stopLive();
    stopKey();
    if (typeof window !== 'undefined') window.removeEventListener('online', online);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visible);
  };
}

/** Forgets what this page holds in memory, as a reload does: the rows in Dexie stay. A test's seam. */
export function forgetOutboxState(): void {
  generation++;
  for (const lane of lanes) {
    clearTimeout(lane.timer);
    lane.timer = undefined;
    lane.draining = undefined;
    lane.again = undefined;
  }
}
