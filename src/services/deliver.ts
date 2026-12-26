// src/services/deliver.ts — sends anything the Governor says or taps (plans/0021
// decisions 5, 7 and 10): the §1 envelope, encrypted to the pinned Mayor, posted
// straight to the backend (docs/protocol.md §9) — one round trip, no coins. An
// old backend that has no direct delivery gets today's funded transaction
// instead; a typed post (any class, a picture excepted) while the phone knows the backend
// is out of reach (the live status is offline) gets that transaction too, sent through
// WhatsOnChain (§21). A direct post that fails while the phone does not know that is thrown
// with its reason, never put on chain in the same try (mw-o14xubc): the live status, which
// the failure marks as not reached, decides the road of the next try. Either way the sent
// message is stored at once, so it shows in its thread before the event stream echoes it back.
import { Hash, PrivateKey, Utils } from '@bsv/sdk';
import { encodeRecordScript } from 'spell-forge-bsv';
import { apiFetch, ApiTimeoutError, BackendUnreachableError, RefusedError, withTimeout } from './apiAuth';
import { encryptMessage, type MessageClass } from './messages';
import { chain, type ChainVia } from '../chain';
import { readErrorMessage } from './errorMessage';
import { encodeReply } from './questions';
import { encodeThreadedMessage, threadKey, threadOf, type ThreadedBody } from './threads';
import { RECORD_PAYLOAD_MAX_BYTES } from './recordCap';
import { messagesRepo } from '../data/repositories';
import { activeAccountDbId } from '../data/db';
import type { GovernorAction } from '../model/conversation';
import type { HomeHost } from './standby';
import { markSend } from './sendTiming';

export interface DeliverOptions {
  key: Uint8Array;
  mayorKey: string;
  /** Whether the backend takes direct delivery (docs/protocol.md §15). */
  direct: boolean;
  /** The phone knows the backend is out of reach (the live status is offline): a typed post skips the direct post and goes on chain (docs/protocol.md §21). */
  offline?: boolean;
  /** The outbox row's client id, sent with a direct post so the backend stores a retry once (docs/protocol.md §9). */
  clientId?: string;
  /** Told the txid a direct post will have, just before it is posted (the sha256 of its script, docs/protocol.md §9): the record can come back on the stream before the reply does (mw-pz7275r). */
  onPosting?: (txid: string) => void;
  /** Told when a call to the backend got no answer, so the live status stops reading Live. */
  onUnreachable?: () => void;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  /** The account the message is sent from, where its copy is kept: the active one when the send begins, unless named. */
  accountId?: string;
}

export interface Delivered {
  txid: string;
  channel: 'direct' | 'chain';
}

class DirectUnsupported extends Error {}

/** A call that never reached a working backend: no connection, no answer in time, or a gateway error. */
function isNetworkFailure(err: unknown): boolean {
  return err instanceof TypeError || err instanceof ApiTimeoutError || err instanceof BackendUnreachableError;
}

async function postDirect(scriptHex: string, options: DeliverOptions): Promise<string> {
  const response = await apiFetch(
    '/messages',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.clientId ? { scriptHex, clientId: options.clientId } : { scriptHex }) },
    { unlockedKey: options.key, apiBase: options.apiBase, fetchImpl: options.fetchImpl },
  );
  markSend('answered');
  if (response.status === 404 || response.status === 405) throw new DirectUnsupported();
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    throw new BackendUnreachableError(await readErrorMessage(response, 'The backend refused the message.'));
  }
  if (!response.ok) throw new RefusedError(await readErrorMessage(response, 'The backend refused the message.'), response.status);
  const body = (await withTimeout(response.json(), true)) as { txid?: unknown };
  if (typeof body.txid !== 'string') throw new Error('The backend took the message but named no id.');
  return body.txid;
}

/** Runs a local-cache write without holding the caller: a rejection is logged, a hang is ignored. */
export function writeBehind(write: Promise<unknown>, what: string): void {
  const tracked = write.catch((err: unknown) => console.warn(`Could not keep ${what} on this phone:`, err));
  writing.add(tracked);
  void tracked.finally(() => writing.delete(tracked));
}

const writing = new Set<Promise<unknown>>();

/** Resolves once every write-behind started so far has finished (a test's seam;
 * the app never waits on it, and a write that hangs keeps it waiting). */
export async function settledWrites(): Promise<void> {
  await Promise.all([...writing]);
}

async function rememberSent(
  txid: string,
  plaintext: string,
  messageClass: MessageClass,
  payload: ReturnType<typeof encryptMessage>,
  senderPrivateKeyHex: string,
  accountId: string,
): Promise<void> {
  const existing = await messagesRepo.get(`${txid}:0`, accountId);
  await messagesRepo.put({
    id: `${txid}:0`,
    txid,
    vout: 0,
    seq: existing?.seq ?? Number.MAX_SAFE_INTEGER,
    class: messageClass,
    to: payload.to,
    from: PrivateKey.fromHex(senderPrivateKeyHex).toPublicKey().toString(),
    ts: payload.ts,
    ciphertext: payload.ct,
    plaintext,
    direction: 'sent',
    read: true,
    thread: threadKey(threadOf(messageClass, plaintext)),
  }, accountId);
}

/** Encrypts `plaintext` to the Mayor and delivers it; resolves with its id. A post that carries
 * a picture or other file passes `carriesFiles`: it is never put on chain from the phone (§21), it waits. */
export async function deliver(plaintext: string, messageClass: MessageClass, options: DeliverOptions, carriesFiles = false): Promise<Delivered> {
  if (!options.mayorKey) throw new Error("The Mayor's key is not known yet — connect to the backend once first.");
  // Fixed before anything is awaited: a send that outlives a switch of account keeps its copy in its own store (mw-06ggew.125).
  const accountId = options.accountId ?? activeAccountDbId();
  const senderPrivateKeyHex = Utils.toHex(Array.from(options.key));
  const payload = encryptMessage({ text: plaintext, class: messageClass, senderPrivateKeyHex, recipientPublicKeyHex: options.mayorKey });
  // A record over the cap is never tried (mw-fjpe9tx): encodeRecordScript would throw on every road, every try, for ever. It is
  // refused for good, in plain words, so its row waits for Discard and the rows behind it go on. A message never gets here
  // too long: it goes as several records (threads.ts messageRecords).
  const payloadBytes = Utils.toArray(JSON.stringify(payload), 'utf8').length;
  if (payloadBytes > RECORD_PAYLOAD_MAX_BYTES) {
    throw new RefusedError(`Too long to send: ${payloadBytes} bytes, and one record takes ${RECORD_PAYLOAD_MAX_BYTES}.`, 413);
  }

  // A text post of any class (docs/protocol.md §21) goes on chain when the phone knows the backend
  // cannot be reached; one with a file waits for the backend as before. A direct post that fails is
  // thrown as it failed (the live status is told it was not reached): never the chain road in the
  // same try, so while the backend answers a typed post goes to it or says why not (mw-o14xubc).
  const onChainWhenDown = !carriesFiles;
  let via: ChainVia = 'backend';
  let delivered: Delivered | undefined;
  if (options.direct && !(onChainWhenDown && options.offline)) {
    try {
      const script = encodeRecordScript(Utils.toArray(JSON.stringify(payload), 'utf8'));
      options.onPosting?.(`direct:${Utils.toHex(Hash.sha256(script.toBinary()))}`);
      delivered = { txid: await postDirect(script.toHex(), options), channel: 'direct' };
    } catch (err) {
      if (isNetworkFailure(err)) options.onUnreachable?.();
      if (!(err instanceof DirectUnsupported)) throw err;
    }
  } else if (onChainWhenDown && options.offline) {
    via = 'whatsonchain';
  }
  if (!delivered) {
    const txid = await chain.sendText({
      text: plaintext,
      class: messageClass,
      senderKey: options.key,
      recipientPublicKeyHex: options.mayorKey,
      apiBase: options.apiBase,
      fetchImpl: options.fetchImpl,
      via,
      accountId,
    });
    delivered = { txid, channel: 'chain' };
  }

  // The server has answered: the message has gone. Keeping a local copy is not
  // part of sending, so a write that fails or hangs is logged and never awaited.
  writeBehind(rememberSent(delivered.txid, plaintext, messageClass, payload, senderPrivateKeyHex, accountId), 'the sent message');
  return delivered;
}

/** A message as it goes: one record of it, a part when it goes in parts (docs/protocol.md §8). */
export type ThreadedMessage = ThreadedBody;

export function deliverThreaded(message: ThreadedMessage, options: DeliverOptions): Promise<Delivered> {
  const carriesFiles = message.attachment !== undefined || (message.attachments?.length ?? 0) > 0;
  return deliver(encodeThreadedMessage(message), 'message', options, carriesFiles);
}

/** docs/protocol.md §6: his answer to a question on `bead`. */
export function deliverAnswer(bead: string, answer: string, options: DeliverOptions, re?: string): Promise<Delivered> {
  return deliver(encodeReply({ bead, answer, ...(re !== undefined ? { re } : {}) }), 'message', options);
}

/** docs/protocol.md §13: a one-tap action the Mayor's host applies at once. */
export function deliverAction(action: GovernorAction, options: DeliverOptions): Promise<Delivered> {
  return deliver(JSON.stringify(action), 'message', options);
}

/** Q2 of the factory's home (mw-43v9x.9): asks the Mayor to move the home to `host`.
 * The class rides in the clear, so the Mayor's host can act on it without reading. */
export function deliverMoveHome(host: HomeHost, options: DeliverOptions): Promise<Delivered> {
  return deliver(JSON.stringify({ host }), 'move-home', options);
}
