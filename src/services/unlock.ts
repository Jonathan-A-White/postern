// src/services/unlock.ts — the one way the cockpit opens the vault: with the
// passkey's PRF secret (a fingerprint) or, where the phone has no PRF, the
// recovery phrase. Either way the key is handed to keySession, which keeps it for
// the day (plans/0021 decision 14). The key is held for the account that was active when he asked, though the
// passkey or the derivation answers after a switch (mw-06ggew.158).
import type { VaultRow } from '../data/db';
import { getActiveAccount } from './accounts';
import { setKeyFor } from './keySession';
import { deriveAesKeyFromPhrase, deriveAesKeyFromPrf, findInvalidWords, unwrapKey } from './vault';
import { describeUnlockError, getPrfSecret } from './webauthnPrf';

export async function unlockWithPasskey(vault: VaultRow): Promise<Uint8Array> {
  const { id: accountId } = getActiveAccount();
  try {
    if (!vault.credentialId) throw new Error('No passkey is registered for this key.');
    const secret = await getPrfSecret(vault.credentialId);
    if (!secret) throw new Error('The passkey did not return a PRF secret.');
    const key = await unwrapKey({ ciphertext: vault.ciphertext, iv: vault.iv }, await deriveAesKeyFromPrf(secret));
    setKeyFor(accountId, key);
    return key;
  } catch (err) {
    throw new Error(describeUnlockError(err));
  }
}

export async function unlockWithPhrase(vault: VaultRow, phrase: string): Promise<Uint8Array> {
  const invalid = findInvalidWords(phrase);
  if (invalid.length > 0) {
    throw new Error(invalid.length === 1 ? `“${invalid[0]}” is not a recovery word.` : `These are not recovery words: ${invalid.join(', ')}.`);
  }
  if (!vault.salt) throw new Error('No recovery salt is stored for this key.');
  const { id: accountId } = getActiveAccount();
  try {
    const key = await unwrapKey({ ciphertext: vault.ciphertext, iv: vault.iv }, await deriveAesKeyFromPhrase(phrase, vault.salt));
    setKeyFor(accountId, key);
    return key;
  } catch {
    throw new Error('That recovery phrase did not unlock the key.');
  }
}
