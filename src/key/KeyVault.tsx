import { Fragment, useEffect, useState } from 'react';
import { vaultRepo } from '../data/repositories';
import type { PrfFallbackReason, VaultRow } from '../data/db';
import { isWebAuthnAvailable, createPrfPasskey, getPrfSecret, describeUnlockError } from '../services/webauthnPrf';
import { LOCK_NOT_FORGOTTEN, getKey, setKeyFor, lock as lockSession } from '../services/keySession';
import { getActiveAccount } from '../services/accounts';
import { useLockRefused } from '../cockpit/hooks';
import {
  createMnemonic,
  isValidMnemonic,
  findInvalidWords,
  deriveMasterKey,
  deriveAesKeyFromPrf,
  deriveAesKeyFromPhrase,
  publicKeyHexFromMasterKey,
  wrapKey,
  unwrapKey,
} from '../services/vault';
import { chain, type LicenceStatus } from '../chain';
import { COCKPIT_COLLECTION, LEGACY_LICENCE_COLLECTION } from '../services/collections';
import { plainMessage } from '../services/chainBusy';
import { MyPublicKey } from './KeyQr';
import { useAlive } from 'pwa-kit/alive';
import { sayWriteFailed } from '../ui/writeFailed';
import { beginKeyWork, beginMint, endKeyWork, endMint, mintShown, useIssuerWork, useKeyWork } from './issuerWork';

type CopyStatus = 'idle' | 'copied' | 'unavailable';

const WHATSONCHAIN_TESTNET_TX_URL = 'https://test.whatsonchain.com/tx/';

type BalanceState =
  | { name: 'loading' }
  | { name: 'loaded'; satoshis: number }
  | { name: 'error'; message: string };

type LicenceState =
  | { name: 'checking' }
  | { name: 'not-licensed' }
  | { name: 'licensed'; txid: string }
  | { name: 'licensed-legacy'; txid: string }
  | { name: 'mint-pending'; txid: string }
  | { name: 'unreachable' };

// What the licence block shows. A licence the cache holds in postern's own collection is taken
// as it is; any other cache (not held, an old row with no collection, the old collection, or
// nothing yet) is checked afresh before a mint is offered, because the cache is only as new as
// the gate's last check (mw-7ijx65). A mint this phone broadcast that the chain has not shown
// yet shows as waiting, never as a key without a licence. When the chain cannot be reached the
// cached held row stands, and with none the screen says so and offers no mint. Called as
// `void determineLicenceState(hex).then(setLicenceState)` so the setter is applied at the
// call site (see the balance effect for the same pattern).
async function determineLicenceState(publicKeyHex: string): Promise<LicenceState> {
  const cached: LicenceStatus | undefined = await chain.cachedLicenceStatus();
  if (cached?.held && cached.collection === COCKPIT_COLLECTION) {
    return { name: 'licensed', txid: cached.outpoint.txid };
  }
  let status: LicenceStatus | undefined = cached;
  let reached = true;
  try {
    status = await chain.checkLicence(publicKeyHex);
  } catch {
    reached = false;
  }
  if (status?.held && status.collection === COCKPIT_COLLECTION) {
    return { name: 'licensed', txid: status.outpoint.txid };
  }
  const pending = await chain.mintPending();
  if (pending) return { name: 'mint-pending', txid: pending.txid };
  if (status?.held) {
    const txid = status.outpoint.txid;
    return status.collection === LEGACY_LICENCE_COLLECTION
      ? { name: 'licensed-legacy', txid }
      : { name: 'licensed', txid };
  }
  return reached ? { name: 'not-licensed' } : { name: 'unreachable' };
}

type Screen =
  | { name: 'loading' }
  | { name: 'empty' }
  | { name: 'reveal'; mnemonic: string; key: Uint8Array }
  | { name: 'restore' }
  | { name: 'locked'; vault: VaultRow }
  | { name: 'unlocked'; key: Uint8Array };

// One clause per PrfFallbackReason, worded to read naturally both as the tail
// of "Fingerprint unlock was not used: ..." (the reveal step's confirmation)
// and inside "...wrapped by the recovery phrase (...)" (the locked screen) —
// the same case named in two places (mw-f758y.16).
const PRF_FALLBACK_CLAUSES: Record<PrfFallbackReason, string> = {
  'webauthn-unavailable': 'fingerprint unlock is not available on this phone or browser',
  'passkey-created-without-prf': 'the passkey was created but reports no PRF support',
  'prf-secret-empty': 'the passkey did not return a usable fingerprint secret',
};

function describeFallbackClause(reason: PrfFallbackReason | undefined): string {
  return reason ? PRF_FALLBACK_CLAUSES[reason] : 'fingerprint unlock was not available when it was created';
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function describeInvalidWords(words: string[]): string {
  const quoted = words.map((word) => `'${word}'`).join(', ');
  return words.length === 1
    ? `${quoted} is not a word of the recovery list.`
    : `${quoted} are not words of the recovery list.`;
}

/** The account a key is being made, restored or unlocked for: the one this screen was mounted under. */
type Holder = ReturnType<typeof getActiveAccount>;

async function storePhraseWrapped(
  account: Holder,
  mnemonic: string,
  key: Uint8Array,
  prfFallbackReason: PrfFallbackReason,
): Promise<void> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const aesKey = await deriveAesKeyFromPhrase(mnemonic, salt);
  const wrapped = await wrapKey(key, aesKey);
  await vaultRepo.save({
    mode: 'phrase',
    ciphertext: wrapped.ciphertext,
    iv: wrapped.iv,
    salt,
    prfFallbackReason,
    publicKeyHex: publicKeyHexFromMasterKey(key),
  }, account);
}

// Stores the key, wrapped by a fingerprint passkey when one is usable and by
// the recovery phrase otherwise, with the reason for the fallback on the row.
//
// create()'s prf.enabled is not trusted on its own — some authenticators only
// report PRF support once it's actually evaluated in a get() ceremony (MDN;
// see the comment on createPrfPasskey) — so a get() is always attempted once
// WebAuthn is available, regardless of what create() reported.
async function storeKey(account: Holder, mnemonic: string, key: Uint8Array): Promise<void> {
  if (!isWebAuthnAvailable()) {
    await storePhraseWrapped(account, mnemonic, key, 'webauthn-unavailable');
    return;
  }

  const passkey = await createPrfPasskey('postern-governor', 'The Governor');
  let prfSecret: ArrayBuffer | null = null;
  try {
    prfSecret = await getPrfSecret(passkey.credentialId);
  } catch {
    prfSecret = null;
  }

  if (prfSecret) {
    const aesKey = await deriveAesKeyFromPrf(prfSecret);
    const wrapped = await wrapKey(key, aesKey);
    await vaultRepo.save({
      mode: 'prf',
      ciphertext: wrapped.ciphertext,
      iv: wrapped.iv,
      credentialId: passkey.credentialId,
      publicKeyHex: publicKeyHexFromMasterKey(key),
    }, account);
    return;
  }

  const reason: PrfFallbackReason = passkey.prfSupported ? 'prf-secret-empty' : 'passkey-created-without-prf';
  await storePhraseWrapped(account, mnemonic, key, reason);
}

export function KeyVault() {
  // The account this screen is for, whichever is active when the passkey or a derivation answers: what it makes,
  // restores or unlocks is written there and held for it (mw-06ggew.158). App mounts the screen again under another.
  const [account] = useState(getActiveAccount);
  const [screen, setScreen] = useState<Screen>({ name: 'loading' });
  const [error, setError] = useState<string | null>(null);
  const [phraseInput, setPhraseInput] = useState('');
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const [addressCopyStatus, setAddressCopyStatus] = useState<CopyStatus>('idle');
  const [balanceState, setBalanceState] = useState<BalanceState>({ name: 'loading' });
  const [balanceRefreshToken, setBalanceRefreshToken] = useState(0);
  const [mintError, setMintError] = useState<string | null>(null);
  const [licenceState, setLicenceState] = useState<LicenceState>({ name: 'checking' });
  const [licenceRefreshToken, setLicenceRefreshToken] = useState(0);
  const alive = useAlive();
  // A Lock the phone would not write. Held by the session, because this screen is mounted again as the key drops.
  const notForgotten = useLockRefused();
  // Key work in flight disables the buttons and the phrase box, and outlives this screen (issuerWork.ts).
  const busy = useKeyWork();
  // Set when the saved row keeps the key by the phrase and not by the fingerprint. The row is the one source: this
  // screen is mounted again the moment the key is set (src/App.tsx draws it inside the shell).
  const [keptByPhrase, setKeptByPhrase] = useState<{ reason?: PrfFallbackReason }>();
  // A mint in flight, or gone through, which outlives this screen (issuerWork.ts).
  const work = useIssuerWork(screen.name === 'unlocked' ? publicKeyHexFromMasterKey(screen.key) : '');
  // A mint that has gone through shows as waiting until the chain shows its licence, whichever
  // screen it was tapped on.
  const licence: LicenceState =
    work.minted && licenceState.name !== 'licensed' ? { name: 'mint-pending', txid: work.minted } : licenceState;

  // Each read below drops its answer once the screen has closed or the read is replaced (mw-ev7oyy.21).
  useEffect(() => {
    let cancelled = false;
    void vaultRepo.get(account).then((vault) => {
      if (cancelled) return;
      if (!vault) {
        setScreen({ name: 'empty' });
        return;
      }
      const cachedKey = getKey();
      setScreen(cachedKey ? { name: 'unlocked', key: cachedKey } : { name: 'locked', vault });
    });
    return () => {
      cancelled = true;
    };
  }, [account]);

  useEffect(() => {
    if (screen.name !== 'unlocked') return;
    let cancelled = false;
    void vaultRepo.get(account).then((vault) => {
      if (!cancelled) setKeptByPhrase(vault?.mode === 'phrase' ? { reason: vault.prfFallbackReason } : undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [screen, account]);

  useEffect(() => {
    if (screen.name !== 'unlocked') return;
    const publicKeyHex = publicKeyHexFromMasterKey(screen.key);
    let cancelled = false;
    void chain
      .balance(publicKeyHex)
      .then(
        (satoshis): BalanceState => ({ name: 'loaded', satoshis }),
        (err): BalanceState => ({ name: 'error', message: plainMessage(err) }),
      )
      .then((next) => {
        if (!cancelled) setBalanceState(next);
      });
    return () => {
      cancelled = true;
    };
  }, [screen, balanceRefreshToken]);

  useEffect(() => {
    if (screen.name !== 'unlocked') return;
    const publicKeyHex = publicKeyHexFromMasterKey(screen.key);
    let cancelled = false;
    void determineLicenceState(publicKeyHex).then((next) => {
      if (next.name === 'licensed') mintShown(publicKeyHex);
      if (!cancelled) setLicenceState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [screen, licenceRefreshToken]);

  function handleCheckLicenceAgain() {
    setLicenceState({ name: 'checking' });
    setLicenceRefreshToken((token) => token + 1);
  }

  function handleRefreshBalance() {
    setBalanceState({ name: 'loading' });
    setBalanceRefreshToken((token) => token + 1);
    if (licenceState.name === 'unreachable') handleCheckLicenceAgain();
  }

  async function handleMint(key: Uint8Array) {
    const publicKeyHex = publicKeyHexFromMasterKey(key);
    // Refused too in the tick before the first tap's re-render: a second tap must not pay for a second licence.
    if (!beginMint(publicKeyHex)) return;
    setMintError(null);
    let txid: string | undefined;
    try {
      ({ txid } = await chain.mint(key));
    } catch (err) {
      sayWriteFailed(alive(), plainMessage(err), setMintError, 'Licence mint failed');
    } finally {
      endMint(publicKeyHex, txid);
    }
  }

  // The one mint button, labelled for the state it is shown in: the balance rules and the
  // pending marker (mint.ts) are the same whichever collection the old licence is in.
  function renderMintButton(label: string, key: Uint8Array) {
    return (
      <>
        <button
          className="inline-flex h-11 items-center justify-center rounded-xl bg-accent px-4 font-semibold text-accent-fg disabled:opacity-45"
          disabled={balanceState.name !== 'loaded' || balanceState.satoshis < chain.mintCost() || work.minting}
          onClick={() => void handleMint(key)}
        >
          {label}
        </button>
        {work.minting && (
          <p role="status" className="text-sm text-muted">
            Minting your licence…
          </p>
        )}
      </>
    );
  }

  async function handleGenerate() {
    const mnemonic = createMnemonic();
    const key = await deriveMasterKey(mnemonic);
    if (!alive()) return;
    setCopyStatus('idle');
    setScreen({ name: 'reveal', mnemonic, key });
  }

  async function handleCopyWords(mnemonic: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API not available');
      await navigator.clipboard.writeText(mnemonic);
      if (!alive()) return;
      setCopyStatus('copied');
      setTimeout(() => {
        if (alive()) setCopyStatus('idle');
      }, 3000);
    } catch {
      if (alive()) setCopyStatus('unavailable');
    }
  }

  async function handleCopyAddress(address: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API not available');
      await navigator.clipboard.writeText(address);
      if (!alive()) return;
      setAddressCopyStatus('copied');
      setTimeout(() => {
        if (alive()) setAddressCopyStatus('idle');
      }, 3000);
    } catch {
      if (alive()) setAddressCopyStatus('unavailable');
    }
  }

  async function oneAtATime(task: () => Promise<void>) {
    // Refused too in the tick before the first tap's re-render, and by a screen opened while the work runs.
    if (!beginKeyWork()) return;
    try {
      await task();
    } finally {
      endKeyWork();
    }
  }

  async function handleConfirmWritten(mnemonic: string, key: Uint8Array) {
    setError(null);
    try {
      await storeKey(account, mnemonic, key);
      setKeyFor(account.id, key);
      if (!alive()) return;
      setScreen({ name: 'unlocked', key });
    } catch (err) {
      sayWriteFailed(alive(), (err as Error).message, setError, 'Saving the key failed');
    }
  }

  async function handleRestore() {
    setError(null);
    const invalidWords = findInvalidWords(phraseInput);
    if (invalidWords.length > 0) {
      setError(describeInvalidWords(invalidWords));
      return;
    }
    if (!isValidMnemonic(phraseInput)) {
      setError('That is not a valid recovery phrase.');
      return;
    }
    try {
      const key = await deriveMasterKey(phraseInput);
      await storeKey(account, phraseInput, key);
      setKeyFor(account.id, key);
      if (!alive()) return;
      setPhraseInput('');
      setScreen({ name: 'unlocked', key });
    } catch (err) {
      sayWriteFailed(alive(), (err as Error).message, setError, 'Saving the key failed');
    }
  }

  async function handleUnlockWithFingerprint(vault: VaultRow) {
    setError(null);
    try {
      if (!vault.credentialId) throw new Error('No passkey is registered for this key.');
      const prfSecret = await getPrfSecret(vault.credentialId);
      if (!prfSecret) throw new Error('The passkey did not return a PRF secret.');
      const aesKey = await deriveAesKeyFromPrf(prfSecret);
      const key = await unwrapKey({ ciphertext: vault.ciphertext, iv: vault.iv }, aesKey);
      setKeyFor(account.id, key);
      if (!alive()) return;
      setScreen({ name: 'unlocked', key });
    } catch (err) {
      if (alive()) setError(describeUnlockError(err));
    }
  }

  async function handleUnlockWithPhrase(vault: VaultRow) {
    setError(null);
    const invalidWords = findInvalidWords(phraseInput);
    if (invalidWords.length > 0) {
      setError(describeInvalidWords(invalidWords));
      return;
    }
    try {
      if (!vault.salt) throw new Error('No recovery salt is stored for this key.');
      const aesKey = await deriveAesKeyFromPhrase(phraseInput, vault.salt);
      const key = await unwrapKey({ ciphertext: vault.ciphertext, iv: vault.iv }, aesKey);
      setKeyFor(account.id, key);
      if (!alive()) return;
      setPhraseInput('');
      setScreen({ name: 'unlocked', key });
    } catch {
      if (alive()) setError('That recovery phrase did not unlock the key.');
    }
  }

  async function handleLock(): Promise<void> {
    lockSession();
    const vault = await vaultRepo.get(account);
    if (alive()) setScreen(vault ? { name: 'locked', vault } : { name: 'empty' });
  }

  return (
    <main className="flex w-full max-w-md flex-col gap-4 px-5 py-8 text-fg">
      <h1 className="text-2xl font-semibold">The key vault</h1>

      {error && (
        <p role="alert" className="text-danger [overflow-wrap:anywhere]">
          {error}
        </p>
      )}

      {notForgotten && (
        <p role="alert" className="text-danger [overflow-wrap:anywhere]">
          {LOCK_NOT_FORGOTTEN}
        </p>
      )}

      {screen.name === 'loading' && <p>Checking for a saved key…</p>}

      {screen.name === 'empty' && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted">
            Fingerprint unlock on this device: {isWebAuthnAvailable() ? 'available' : 'not available'}
          </p>
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong"
            onClick={() => void handleGenerate()}
          >
            Generate a new key
          </button>
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong"
            onClick={() => setScreen({ name: 'restore' })}
          >
            Restore from a phrase
          </button>
        </div>
      )}

      {screen.name === 'reveal' && (
        <div className="flex flex-col gap-2">
          <p>Write down these 12 words. This is the only time they will be shown.</p>
          <p data-testid="mnemonic-words" className="select-all rounded-xl border border-line bg-sunken p-3 font-mono text-[14px] leading-relaxed">
            {screen.mnemonic.split(' ').map((word, i, words) => (
              <Fragment key={i}>
                <span data-testid="mnemonic-word">{word}</span>
                {i < words.length - 1 ? ' ' : ''}
              </Fragment>
            ))}
          </p>
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong"
            onClick={() => void handleCopyWords(screen.mnemonic)}
          >
            {copyStatus === 'copied' ? 'Copied' : 'Copy the twelve words'}
          </button>
          {copyStatus === 'unavailable' && <p>Copy is not available here: select the words by hand</p>}
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong disabled:opacity-45"
            disabled={busy}
            onClick={() => void oneAtATime(() => handleConfirmWritten(screen.mnemonic, screen.key))}
          >
            I&apos;ve written it down
          </button>
        </div>
      )}

      {screen.name === 'restore' && (
        <div className="flex flex-col gap-2">
          <label htmlFor="recovery-phrase">Recovery phrase</label>
          <textarea
            id="recovery-phrase"
            value={phraseInput}
            disabled={busy}
            onChange={(e) => setPhraseInput(e.target.value)}
          />
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong disabled:opacity-45"
            disabled={busy}
            onClick={() => void oneAtATime(handleRestore)}
          >
            Restore
          </button>
        </div>
      )}

      {screen.name === 'locked' && screen.vault.mode === 'prf' && (
        <div className="flex flex-col gap-2">
          <p>The key is locked.</p>
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong disabled:opacity-45"
            disabled={busy}
            onClick={() => void oneAtATime(() => handleUnlockWithFingerprint(screen.vault))}
          >
            Unlock with your fingerprint
          </button>
        </div>
      )}

      {screen.name === 'locked' && screen.vault.mode === 'phrase' && (
        <div className="flex flex-col gap-2">
          <p>The key is locked.</p>
          <p>
            This phone holds your key wrapped by the recovery phrase (
            {describeFallbackClause(screen.vault.prfFallbackReason)}): type the twelve words
          </p>
          <label htmlFor="recovery-phrase">Recovery phrase</label>
          <textarea
            id="recovery-phrase"
            value={phraseInput}
            disabled={busy}
            onChange={(e) => setPhraseInput(e.target.value)}
          />
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong disabled:opacity-45"
            disabled={busy}
            onClick={() => void oneAtATime(() => handleUnlockWithPhrase(screen.vault))}
          >
            Unlock
          </button>
        </div>
      )}

      {screen.name === 'unlocked' && (
        <div className="flex flex-col gap-2">
          <p>Key unlocked</p>
          <button className="inline-flex h-8 items-center self-start rounded-lg border border-line bg-raised px-3 text-sm" onClick={() => void handleLock()}>
            Lock
          </button>
          {keptByPhrase && <p>Fingerprint unlock was not used: {describeFallbackClause(keptByPhrase.reason)}.</p>}
          <p>Key fingerprint: {toHex(screen.key.slice(0, 4))}</p>

          <p className="text-sm text-muted">
            Testnet address:{' '}
            <span data-testid="testnet-address" className="break-all font-mono">
              {chain.addressFor(publicKeyHexFromMasterKey(screen.key))}
            </span>
          </p>
          <button
            className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong"
            onClick={() => void handleCopyAddress(chain.addressFor(publicKeyHexFromMasterKey(screen.key)))}
          >
            {addressCopyStatus === 'copied' ? 'Copied' : 'Copy address'}
          </button>

          <MyPublicKey publicKeyHex={publicKeyHexFromMasterKey(screen.key)} />

          {balanceState.name === 'loading' && <p>Checking balance…</p>}

          {balanceState.name === 'loaded' && (
            <>
              <p>Balance: {balanceState.satoshis} sats</p>
              {(licence.name === 'not-licensed' || licence.name === 'licensed-legacy') &&
                balanceState.satoshis < chain.mintCost() && (
                <p>
                  Needs {chain.mintCost().toLocaleString('en-US')} testnet sats; this key holds{' '}
                  {balanceState.satoshis}. Send testnet sats to{' '}
                  <span className="break-all font-mono">
                    {chain.addressFor(publicKeyHexFromMasterKey(screen.key))}
                  </span>
                  .
                </p>
              )}
              <button className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong" onClick={handleRefreshBalance}>
                Refresh balance
              </button>
            </>
          )}

          {balanceState.name === 'error' && (
            <>
              <p className="[overflow-wrap:anywhere]">Balance unavailable (WhatsOnChain): {balanceState.message}</p>
              <button className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong" onClick={handleRefreshBalance}>
                Retry
              </button>
            </>
          )}

          {licence.name === 'licensed' || licence.name === 'licensed-legacy' ? (
            <>
              <p>Licensed</p>
              <p>
                Minted:{' '}
                <a className="break-all font-mono underline" href={`${WHATSONCHAIN_TESTNET_TX_URL}${licence.txid}`}>
                  {licence.txid}
                </a>
              </p>
              {licence.name === 'licensed-legacy' && (
                <>
                  <p>This licence is in the old collection (spell-forge's). Mint one in postern.</p>
                  {renderMintButton('Mint my licence in postern', screen.key)}
                </>
              )}
            </>
          ) : licence.name === 'mint-pending' ? (
            <p>
              Minted:{' '}
              <a className="break-all font-mono underline" href={`${WHATSONCHAIN_TESTNET_TX_URL}${licence.txid}`}>
                {licence.txid}
              </a>
              , waiting for the chain
            </p>
          ) : licence.name === 'unreachable' ? (
            <>
              <p role="alert">
                Could not reach WhatsOnChain to check the licence, so no mint is offered until it can be checked.
              </p>
              <button
                className="inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong"
                onClick={handleCheckLicenceAgain}
              >
                Check the licence again
              </button>
            </>
          ) : licence.name === 'checking' ? (
            <p>Checking the licence…</p>
          ) : (
            <>
              {renderMintButton('Mint my licence (testnet)', screen.key)}
              {chain.screens.LicenceExplainer && <chain.screens.LicenceExplainer />}
            </>
          )}

          {mintError && <p className="[overflow-wrap:anywhere]">{mintError}</p>}

          {chain.screens.IssueLicences && <chain.screens.IssueLicences issuerKey={screen.key} />}
        </div>
      )}
    </main>
  );
}
