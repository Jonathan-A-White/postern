// src/services/messages.ts — the postern message envelope: docs/protocol.md's
// { v, kind: 'msg', class, to, from, ts, ct } payload, BRC-78-encrypted (@bsv/sdk's
// EncryptedMessage, re-exported by spell-forge-bsv) so only the named recipient's
// private key can read the ciphertext, while every other field — including the
// class tag — stays plaintext JSON, readable by anyone who can see the chain.
import { PrivateKey, PublicKey, SymmetricKey, Utils } from '@bsv/sdk';
import { EncryptedMessage } from 'spell-forge-bsv';
import { settingsRepo, DEFAULT_BACKEND_URL } from '../data/repositories';
import type { MessageClass } from '../data/db';

export type { MessageClass };

/** The postern message channel's own testnet anchor (docs/protocol.md §3) — not
 * spell-forge-bsv's chainConfig.anchorAddress, which is the leaderboard's. */
export const ANCHOR_ADDRESS = 'mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5';

/** The API base the first account has: a relative path on the app's own origin, resolved at runtime — no
 * build-time host configuration needed. A call goes to the active account's backend (src/services/accounts.ts). */
export const API_BASE = DEFAULT_BACKEND_URL;

export interface MessagePayload {
  v: 1;
  kind: 'msg';
  class: MessageClass;
  to: string;
  from: string;
  ts: number;
  ct: string;
}

export interface EncryptMessageParams {
  text: string;
  class: MessageClass;
  senderPrivateKeyHex: string;
  recipientPublicKeyHex: string;
  /** Unix seconds. Defaults to now — a fixed value lets tests build reproducible payloads. */
  ts?: number;
}

/** Builds a docs/protocol.md record payload: the text BRC-78-encrypted for the
 * recipient, with the class tag and both public keys left in the clear. */
export function encryptMessage(params: EncryptMessageParams): MessagePayload {
  const sender = PrivateKey.fromHex(params.senderPrivateKeyHex);
  const recipient = PublicKey.fromString(params.recipientPublicKeyHex);
  const plaintextBytes = Utils.toArray(params.text, 'utf8');
  const encrypted = EncryptedMessage.encrypt(plaintextBytes, sender, recipient);

  return {
    v: 1,
    kind: 'msg',
    class: params.class,
    to: recipient.toString(),
    from: sender.toPublicKey().toString(),
    ts: params.ts ?? Math.floor(Date.now() / 1000),
    ct: Utils.toBase64(encrypted),
  };
}

export interface EncryptAttachmentParams {
  bytes: Uint8Array;
  senderPrivateKeyHex: string;
  recipientPublicKeyHex: string;
}

/** Encrypts image bytes for upload to POST /api/blobs (docs/protocol.md §8),
 * sharing the same BRC-78 primitive `encryptMessage` uses for a message body —
 * the ciphertext carries no envelope of its own (no v/kind/class/to/from/ts),
 * just the raw EncryptedMessage bytes, since the backend stores it opaquely. */
export function encryptAttachment(params: EncryptAttachmentParams): Uint8Array {
  const sender = PrivateKey.fromHex(params.senderPrivateKeyHex);
  const recipient = PublicKey.fromString(params.recipientPublicKeyHex);
  const encrypted = EncryptedMessage.encrypt(Array.from(params.bytes), sender, recipient);
  return new Uint8Array(encrypted);
}

/** The same BRC-78 bytes as encryptAttachment, the file's AES-GCM done by the browser's own crypto (mw-8xe671n): in a
 * browser @bsv/sdk's AES is plain JavaScript, and a 2 MB photo took 4 s of a phone's main thread, the page frozen. Only
 * the key is derived by the SDK, as EncryptedMessage.encrypt derives it: version, sender's key, recipient's key, key id,
 * then the IV (32 bytes), the ciphertext and its 16-byte tag. Where the browser has no crypto.subtle (a page not served
 * over https) or it refuses, the SDK seals it as before. */
export async function sealAttachment(params: EncryptAttachmentParams): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return encryptAttachment(params);
  const sender = PrivateKey.fromHex(params.senderPrivateKeyHex);
  const recipient = PublicKey.fromString(params.recipientPublicKeyHex);
  const keyId = crypto.getRandomValues(new Uint8Array(32));
  const invoice = `2-message encryption-${Utils.toBase64(Array.from(keyId))}`;
  const shared = sender.deriveChild(recipient, invoice).deriveSharedSecret(recipient.deriveChild(sender, invoice));
  const keyBytes = new Uint8Array(new SymmetricKey(shared.encode(true).slice(1)).toArray('be', 32));
  const iv = crypto.getRandomValues(new Uint8Array(32));
  let sealed: Uint8Array;
  try {
    const key = await subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
    sealed = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, tagLength: 128 }, key, params.bytes as BufferSource));
  } catch {
    return encryptAttachment(params);
  }
  const head = [...Utils.toArray(BRC78_VERSION, 'hex'), ...sender.toPublicKey().encode(true), ...recipient.encode(true)];
  const out = new Uint8Array(head.length + keyId.length + iv.length + sealed.length);
  out.set(head, 0);
  out.set(keyId, head.length);
  out.set(iv, head.length + keyId.length);
  out.set(sealed, head.length + keyId.length + iv.length);
  return out;
}

/** Decrypts a record payload's `ct` field with the recipient's private key. Throws
 * if `recipientPrivateKeyHex` isn't the key the message was encrypted for. */
export function decryptMessage(payload: MessagePayload, recipientPrivateKeyHex: string): string {
  const recipient = PrivateKey.fromHex(recipientPrivateKeyHex);
  const encryptedBytes = Utils.toArray(payload.ct, 'base64');
  const plaintextBytes = EncryptedMessage.decrypt(encryptedBytes, recipient);
  return Utils.toUTF8(plaintextBytes);
}

/** BRC-78's envelope version tag (docs/protocol.md §2; @bsv/sdk's EncryptedMessage). */
const BRC78_VERSION = '42421033';

/**
 * Decrypts a record payload's `ct` field with the SENDER's own private key — the
 * same symmetric key `encryptMessage` derived, recomputed from the envelope's own
 * header (docs/protocol.md §2): the recipient's public key and the random keyID
 * travel there in the clear alongside the sender's public key. `EncryptedMessage.decrypt`
 * itself insists the caller be the recipient (it compares the header's recipient key
 * against the caller's), so this rebuilds the same BRC-42 derivation from the sender's
 * side, directly from the SDK's exported `PrivateKey`, `PublicKey` and `SymmetricKey`
 * primitives. Throws a clear error if `senderPrivateKeyHex` isn't the key this message
 * was sent from.
 */
export function decryptMessageAsSender(payload: MessagePayload, senderPrivateKeyHex: string): string {
  const sender = PrivateKey.fromHex(senderPrivateKeyHex);
  const encryptedBytes = Utils.toArray(payload.ct, 'base64');
  const reader = new Utils.Reader(encryptedBytes);

  const version = Utils.toHex(reader.read(4));
  if (version !== BRC78_VERSION) {
    throw new Error(`Message version mismatch: expected ${BRC78_VERSION}, received ${version}`);
  }
  const headerSenderHex = Utils.toHex(reader.read(33));
  const recipient = PublicKey.fromString(Utils.toHex(reader.read(33)));
  if (headerSenderHex !== sender.toPublicKey().toString()) {
    throw new Error('This key is not the sender this message was encrypted by.');
  }
  const keyID = Utils.toBase64(reader.read(32));
  const encrypted = reader.read(reader.bin.length - reader.pos);

  const invoiceNumber = `2-message encryption-${keyID}`;
  const signingPriv = sender.deriveChild(recipient, invoiceNumber);
  const recipientPub = recipient.deriveChild(sender, invoiceNumber);
  const sharedSecret = signingPriv.deriveSharedSecret(recipientPub);
  const symmetricKey = new SymmetricKey(sharedSecret.encode(true).slice(1));

  const plaintextBytes = symmetricKey.decrypt(encrypted) as number[];
  return Utils.toUTF8(plaintextBytes);
}

/** The same sender-side derivation as decryptMessageAsSender, over raw BRC-78
 * bytes rather than an envelope's base64 `ct`: an attachment this phone uploaded
 * (docs/protocol.md §8) is read back with the key that sent it. */
export function decryptBytesAsSender(ciphertext: number[], senderPrivateKeyHex: string): number[] {
  const payload: MessagePayload = { v: 1, kind: 'msg', class: 'message', to: '', from: '', ts: 0, ct: Utils.toBase64(ciphertext) };
  return Utils.toArray(decryptMessageAsSenderToBase64(payload, senderPrivateKeyHex), 'base64');
}

function decryptMessageAsSenderToBase64(payload: MessagePayload, senderPrivateKeyHex: string): string {
  const sender = PrivateKey.fromHex(senderPrivateKeyHex);
  const reader = new Utils.Reader(Utils.toArray(payload.ct, 'base64'));
  const version = Utils.toHex(reader.read(4));
  if (version !== BRC78_VERSION) throw new Error(`Message version mismatch: expected ${BRC78_VERSION}, received ${version}`);
  const headerSenderHex = Utils.toHex(reader.read(33));
  const recipient = PublicKey.fromString(Utils.toHex(reader.read(33)));
  if (headerSenderHex !== sender.toPublicKey().toString()) throw new Error('This key is not the sender this was encrypted by.');
  const keyID = Utils.toBase64(reader.read(32));
  const encrypted = reader.read(reader.bin.length - reader.pos);
  const invoiceNumber = `2-message encryption-${keyID}`;
  const signingPriv = sender.deriveChild(recipient, invoiceNumber);
  const recipientPub = recipient.deriveChild(sender, invoiceNumber);
  const symmetricKey = new SymmetricKey(signingPriv.deriveSharedSecret(recipientPub).encode(true).slice(1));
  return Utils.toBase64(symmetricKey.decrypt(encrypted) as number[]);
}

/** Decrypts the raw BRC-78 ciphertext GET /snapshot returns (docs/protocol.md §7):
 * base64 text on its own, not wrapped in a `{v, kind, ...}` envelope like a message,
 * since there is exactly one recipient and one purpose. */
export function decryptSnapshotCiphertext(base64Ciphertext: string, recipientPrivateKeyHex: string): string {
  const recipient = PrivateKey.fromHex(recipientPrivateKeyHex);
  const encryptedBytes = Utils.toArray(base64Ciphertext, 'base64');
  const plaintextBytes = EncryptedMessage.decrypt(encryptedBytes, recipient);
  return Utils.toUTF8(plaintextBytes);
}

const MAYOR_PUBLIC_KEY_SETTING_KEY = 'mayor-public-key';

/** The Mayor's public key, pasted once and kept in Dexie — the recipient every
 * message from this phone is encrypted to. */
export async function getMayorPublicKey(accountId?: string): Promise<string | undefined> {
  return (await settingsRepo.get(MAYOR_PUBLIC_KEY_SETTING_KEY, accountId)) as string | undefined;
}

export async function setMayorPublicKey(publicKeyHex: string, accountId?: string): Promise<void> {
  await settingsRepo.set(MAYOR_PUBLIC_KEY_SETTING_KEY, publicKeyHex, accountId);
}
