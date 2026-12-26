// src/key/IssueLicences.tsx — the issuer's half of the Key screen (docs/protocol.md §16, §19):
// Issue a licence (a holder's key scanned or pasted, a collection from /api/me, the cost against
// the balance) and Issued licences per collection with Revoke. Shown only for a cockpit key: an
// app key's /api/me names no collections, and then this renders nothing.
import { useCallback, useEffect, useRef, useState } from 'react';
import { plainMessage } from '../services/chainBusy';
import { readApiOnly, setApiOnly } from '../services/billing';
import { fetchMe, type MeCollection } from '../services/me';
import { chain, type IssuedLicenceEntry } from '../chain';
import { publicKeyHexFromMasterKey } from '../services/vault';
import { issuedTimes, rememberIssuedAt } from './issuedDates';
import { beginIssue, beginMark, beginRevoke, endIssue, endMark, endRevoke, issuerWorkOf, useIssuerWork } from './issuerWork';
import { hasBarcodeDetector } from './barcode';
import { Scanner } from './Scanner';
import { useAlive } from 'pwa-kit/alive';
import { sayWriteFailed } from '../ui/writeFailed';
import { noteAfterBroadcast } from '../services/noteAfterBroadcast';
import { getActiveAccount } from '../services/accounts';

const WHATSONCHAIN_TESTNET_TX_URL = 'https://test.whatsonchain.com/tx/';

const BUTTON =
  'inline-flex h-11 items-center justify-center rounded-xl border border-line bg-raised px-4 text-[15px] hover:border-line-strong disabled:opacity-45';
const PRIMARY_BUTTON =
  'inline-flex h-11 items-center justify-center rounded-xl bg-accent px-4 font-semibold text-accent-fg disabled:opacity-45';
const SMALL_BUTTON = 'inline-flex h-8 items-center rounded-lg border border-line bg-raised px-3 text-sm disabled:opacity-45';
/** Every error text wraps anywhere: a transaction id or a provider's words are one long word and would run off the edge. */
const WRAP = '[overflow-wrap:anywhere]';
const FIELD = 'h-11 rounded-xl border border-line bg-sunken px-3 text-[15px] disabled:opacity-45';

type RowStatus = 'pending' | 'held' | 'revoked';

interface Row extends IssuedLicenceEntry {
  status: RowStatus;
}

/** A listing that failed while the rows are known (read before, or issued here) is 'retrying': the rows stay and it reads again by itself. */
type Listing =
  | { name: 'loading' }
  | { name: 'loaded'; entries: IssuedLicenceEntry[] }
  | { name: 'retrying'; entries: IssuedLicenceEntry[] }
  | { name: 'error'; message: string };

/** The wait before the first automatic re-read of a list that failed; it doubles each time. */
const LISTING_RETRY_MS = 2000;
const LISTING_RETRIES = 5;
/** The same for the balance: the first wait, doubling, and how many automatic re-reads before the Retry button is all there is. */
const BALANCE_RETRY_MS = 2000;
const BALANCE_RETRIES = 5;

/** The issuer's balance: loading, read, or refused with the reason (shown as the Key screen shows it). */
type Balance = { name: 'loading' } | { name: 'loaded'; satoshis: number } | { name: 'error'; message: string; failures: number };

/** Which holders the backend bills API only (the Governor's 'API only' switch); a holder not in it is billed Max. */
type BillingMarks =
  | { name: 'loading' }
  /** `since` is the saves that had landed when the read began: a later one is newer than what it read. */
  | { name: 'loaded'; apiOnly: Set<string>; since: number }
  | { name: 'error'; message: string };

type IssueOutcome = { name: 'idle' } | { name: 'issuing'; busy?: boolean } | { name: 'issued'; txid: string } | { name: 'error'; message: string };


const shorten = (text: string, head: number, tail: number) => (text.length > head + tail + 1 ? `${text.slice(0, head)}…${text.slice(-tail)}` : text);

const collectionLabel = (collection: MeCollection) => (collection.app ? `${collection.name} (${collection.app})` : collection.name);

/** A failure's name in the toast, with the holder as the screen shortens it. Words typed into the holder field that are
 * not a public key may be a phrase or a private key, so no part of them is named. */
const namedFor = (what: string, holder: string | undefined) => (holder ? `${what} ${holder} failed` : `${what.replace(/ (to|for)$/, '')} failed`);
const issueName = (typed: string) => namedFor('Issue to', /^0[23][0-9a-f]{64}$/i.test(typed.trim()) ? shorten(typed.trim(), 8, 6) : undefined);

const sats = (amount: number) => `${amount.toLocaleString('en-US')} sats`;

type Collections = { name: 'loading' } | { name: 'loaded'; collections: MeCollection[] } | { name: 'error' };

// Async loaders are kept free of setters and applied at the call site (.then(setter)).
const loadCollections = (key: Uint8Array): Promise<Collections> =>
  fetchMe({ key }).then(
    (me): Collections => ({ name: 'loaded', collections: me.collections ?? [] }),
    (): Collections => ({ name: 'error' }),
  );

const loadBalance = (key: Uint8Array): Promise<Balance> =>
  chain.issuerBalance({ issuerKey: key }).then(
    (satoshis): Balance => ({ name: 'loaded', satoshis }),
    (error): Balance => ({ name: 'error', message: plainMessage(error), failures: 1 }),
  );

const loadListing = (issuerPublicKeyHex: string): Promise<Listing> =>
  chain.issuedLicences({ issuerPublicKeyHex }).then(
    (entries): Listing => ({ name: 'loaded', entries }),
    (error): Listing => ({ name: 'error', message: plainMessage(error) }),
  );

function dateOf(row: Row, times: Record<string, number>): string {
  const at = times[row.txid];
  if (at) return `Issued ${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return row.height === null ? 'Not in a block yet' : `Block ${row.height}`;
}

/** What a row shows of its holder's billing: unread until the backend has said. */
type RowBilling = { state: 'unread' } | { state: 'max' | 'api'; saving: boolean; error: string | null; onChange: (apiOnly: boolean) => void };

function IssuedRow({
  row,
  times,
  billing,
  confirming,
  revoking,
  waiting,
  busy,
  error,
  onAskRevoke,
  onCancel,
  onConfirm,
}: {
  row: Row;
  times: Record<string, number>;
  billing: RowBilling;
  confirming: boolean;
  revoking: boolean;
  /** Another row's revoke is in flight: they spend the same coins, so this one waits for it. */
  waiting: boolean;
  /** WhatsOnChain was busy and the revoke is being tried again. */
  busy: boolean;
  error: string | null;
  onAskRevoke: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <li data-testid="issued-row" className="flex flex-col gap-1 rounded-xl border border-line bg-raised p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span data-testid="issued-holder" className="font-mono" title={row.holder}>
          {shorten(row.holder, 6, 6)}
        </span>
        <span className={row.status === 'revoked' ? 'text-danger' : 'text-muted'}>{row.status}</span>
      </div>
      <div className="flex items-center justify-between gap-2 text-muted">
        <span>{dateOf(row, times)}</span>
        <a className="font-mono underline" href={`${WHATSONCHAIN_TESTNET_TX_URL}${row.txid}`}>
          {shorten(row.txid, 8, 6)}
        </a>
      </div>
      {row.status === 'held' && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <span data-testid="issued-billing" className="text-muted">
              {billing.state === 'unread' ? '' : billing.state === 'api' ? 'Billing: API only' : 'Billing: Max'}
            </span>
            <label className="inline-flex min-h-8 items-center gap-2">
              <input
                type="checkbox"
                role="switch"
                aria-label="API only"
                className="size-5"
                checked={billing.state === 'api'}
                disabled={billing.state === 'unread' || billing.saving}
                onChange={(e) => billing.state !== 'unread' && billing.onChange(e.target.checked)}
              />
              <span aria-hidden="true">{billing.state !== 'unread' && billing.saving ? 'Saving…' : 'API only'}</span>
            </label>
          </div>
          {billing.state !== 'unread' && billing.error && (
            <p role="alert" className={`text-danger ${WRAP}`}>
              Could not save: {billing.error}
            </p>
          )}
        </div>
      )}
      {row.status === 'held' && !confirming && (
        <button className={`${SMALL_BUTTON} self-start`} disabled={waiting || revoking} onClick={onAskRevoke}>
          Revoke
        </button>
      )}
      {revoking && !confirming && (
        <p role="status" className="text-muted">
          Revoking…
        </p>
      )}
      {confirming && (
        <div className="flex flex-col gap-2">
          <p>Revoke this licence?</p>
          <div className="flex gap-2">
            <button className={`${SMALL_BUTTON} text-danger`} disabled={revoking} onClick={onConfirm}>
              {revoking ? 'Revoking…' : 'Confirm revoke'}
            </button>
            <button className={SMALL_BUTTON} disabled={revoking} onClick={onCancel}>
              Cancel
            </button>
          </div>
          {revoking && busy && (
            <p role="status" className="text-muted">
              WhatsOnChain is busy, trying again…
            </p>
          )}
          {error && (
            <p role="alert" className={`text-danger ${WRAP}`}>
              {error}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

export function IssueLicences({ issuerKey }: { issuerKey: Uint8Array }) {
  const issuerPublicKeyHex = publicKeyHexFromMasterKey(issuerKey);
  const [collectionsState, setCollectionsState] = useState<Collections>({ name: 'loading' });
  const [collectionsToken, setCollectionsToken] = useState(0);
  const [balance, setBalance] = useState<Balance>({ name: 'loading' });
  const [balanceToken, setBalanceToken] = useState(0);
  const failedBalanceReads = useRef(0);
  const [listing, setListing] = useState<Listing>({ name: 'loading' });
  const [times, setTimes] = useState<Record<string, number>>({});
  const [marks, setMarks] = useState<BillingMarks>({ name: 'loading' });
  const [marksToken, setMarksToken] = useState(0);
  // By holder: the billing marks may be saved side by side, so each row has its own error.
  const [billingErrors, setBillingErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const [refreshToken, setRefreshToken] = useState(0);
  // What is in flight and what has gone through, which outlive this screen (issuerWork.ts).
  const work = useIssuerWork(issuerPublicKeyHex);
  // What the list last read, and how many reads in a row failed since: a failed re-read keeps the rows.
  const knownEntries = useRef<IssuedLicenceEntry[]>([]);
  const failedReads = useRef(0);

  const [holder, setHolder] = useState('');
  const [chosen, setChosen] = useState('');
  const [needsCollection, setNeedsCollection] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [confirmingIssue, setConfirmingIssue] = useState(false);
  const [outcome, setOutcome] = useState<IssueOutcome>({ name: 'idle' });
  // One revoke at a time (the other rows' Revoke waits), so one of each of these is enough.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<{ origin: string; message: string } | null>(null);
  const [addressCopied, setAddressCopied] = useState<'idle' | 'copied' | 'unavailable'>('idle');
  const alive = useAlive();

  useEffect(() => {
    let current = true;
    void loadCollections(issuerKey).then((next) => {
      if (current) setCollectionsState(next);
    });
    return () => {
      current = false;
    };
  }, [issuerKey, collectionsToken]);

  const collections = collectionsState.name === 'loaded' ? collectionsState.collections : [];
  const enabled = collections.length > 0;

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void loadListing(issuerPublicKeyHex).then((next) => {
      // A read that a newer one has replaced says nothing more.
      if (!current) return;
      if (next.name === 'loaded') {
        knownEntries.current = next.entries;
        failedReads.current = 0;
        setListing(next);
        return;
      }
      failedReads.current += 1;
      const rowsKnown = knownEntries.current.length > 0 || issuerWorkOf(issuerPublicKeyHex).issued.length > 0;
      setListing(rowsKnown && failedReads.current <= LISTING_RETRIES ? { name: 'retrying', entries: knownEntries.current } : next);
    });
    void issuedTimes().then((next) => {
      if (current) setTimes(next);
    });
    return () => {
      current = false;
    };
  }, [enabled, issuerKey, issuerPublicKeyHex, refreshToken, work.done]);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const since = issuerWorkOf(issuerPublicKeyHex).saves;
    void readApiOnly(issuerKey).then(
      (apiOnly) => {
        if (current) setMarks({ name: 'loaded', apiOnly, since });
      },
      (error) => {
        if (current) setMarks({ name: 'error', message: plainMessage(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [enabled, issuerKey, issuerPublicKeyHex, marksToken]);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void loadBalance(issuerKey).then((next) => {
      if (!current) return;
      failedBalanceReads.current = next.name === 'error' ? failedBalanceReads.current + 1 : 0;
      setBalance(next.name === 'error' ? { ...next, failures: failedBalanceReads.current } : next);
    });
    return () => {
      current = false;
    };
  }, [enabled, issuerKey, balanceToken, work.done]);

  useEffect(() => {
    if (balance.name !== 'error' || balance.failures > BALANCE_RETRIES) return;
    const timer = setTimeout(() => setBalanceToken((token) => token + 1), BALANCE_RETRY_MS * 2 ** (balance.failures - 1));
    return () => clearTimeout(timer);
  }, [balance]);

  useEffect(() => {
    if (listing.name !== 'retrying') return;
    const timer = setTimeout(() => setRefreshToken((token) => token + 1), LISTING_RETRY_MS * 2 ** (failedReads.current - 1));
    return () => clearTimeout(timer);
  }, [listing]);

  const handleRead = useCallback((text: string) => {
    setHolder(text.trim());
    setScanning(false);
  }, []);
  const handleCancelScan = useCallback(() => setScanning(false), []);

  if (collectionsState.name === 'error') {
    return (
      <section className="flex flex-col gap-2 border-t border-line pt-4">
        <p role="alert" className={`text-danger ${WRAP}`}>
          Could not read the collections.
        </p>
        <button
          className={`${BUTTON} self-start`}
          onClick={() => {
            setCollectionsState({ name: 'loading' });
            setCollectionsToken((token) => token + 1);
          }}
        >
          Retry
        </button>
      </section>
    );
  }
  if (!enabled) return null;

  const cost = chain.issueCost();
  // No collection is picked for him: a postern licence is a cockpit key, so the picker starts on none,
  // unless the holder is his own key, which is the one place the cockpit collection is the usual answer.
  const holderIsIssuer = holder.trim().toLowerCase() === issuerPublicKeyHex.toLowerCase();
  const ownCollection = holderIsIssuer ? collections.find((c) => !c.app) : undefined;
  const collection = collections.some((c) => c.name === chosen) ? chosen : (ownCollection?.name ?? '');
  // A holder edited after Issue was tapped can leave no collection: then nothing is asked to be confirmed.
  const confirmOpen = confirmingIssue && collection !== '';
  const grantsCockpit = collections.some((c) => c.name === collection && !c.app);

  const balanceSatoshis = balance.name === 'loaded' ? balance.satoshis : null;
  const short = balanceSatoshis !== null && balanceSatoshis < cost.totalSatoshis;
  const fundingAddress = chain.addressFor(issuerPublicKeyHex);

  async function handleCopyAddress() {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard API not available');
      await navigator.clipboard.writeText(fundingAddress);
      if (!alive()) return;
      setAddressCopied('copied');
      setTimeout(() => {
        if (alive()) setAddressCopied('idle');
      }, 3000);
    } catch {
      if (alive()) setAddressCopied('unavailable');
    }
  }

  function handleAskToIssue() {
    if (!collection) {
      setNeedsCollection(true);
      return;
    }
    setConfirmingIssue(true);
  }

  async function handleIssue() {
    // Refused too in the tick before the first tap's re-render: a second tap must not build a second mint.
    if (!beginIssue(issuerPublicKeyHex)) return;
    setOutcome({ name: 'issuing' });
    // A camera left open would write the holder field while it is disabled.
    setScanning(false);
    let issued: Awaited<ReturnType<typeof chain.issueLicence>> | undefined;
    const accountId = getActiveAccount().id;
    try {
      issued = await chain.issueLicence({
        issuerKey,
        holderPublicKeyHex: holder,
        collection,
        onBusy: () => {
          if (alive()) setOutcome({ name: 'issuing', busy: true });
        },
      });
      await noteAfterBroadcast(rememberIssuedAt(issued.txid, accountId), 'the date of the issue');
      if (!alive()) return;
      setOutcome({ name: 'issued', txid: issued.txid });
      setHolder('');
    } catch (error) {
      sayWriteFailed(alive(), plainMessage(error), (message) => setOutcome({ name: 'error', message }), issueName(holder));
    } finally {
      endIssue(issuerPublicKeyHex, issued);
      if (alive()) setConfirmingIssue(false);
    }
  }

  async function handleRevoke({ origin, holder }: Row) {
    if (!beginRevoke(issuerPublicKeyHex, origin)) return;
    setRevokeBusy(false);
    setRevokeError(null);
    let revoked = false;
    try {
      await chain.revokeLicence({
        issuerKey,
        origin,
        onBusy: () => {
          if (alive()) setRevokeBusy(true);
        },
      });
      revoked = true;
      if (alive()) setConfirming(null);
    } catch (error) {
      sayWriteFailed(alive(), plainMessage(error), (message) => setRevokeError({ origin, message }), namedFor('Revoke for', shorten(holder, 6, 6)));
    } finally {
      endRevoke(issuerPublicKeyHex, origin, revoked);
    }
  }

  async function handleBilling(holder: string, apiOnly: boolean) {
    if (marks.name !== 'loaded' || !beginMark(issuerPublicKeyHex, holder)) return;
    setBillingErrors((previous) => new Map([...previous].filter(([other]) => other !== holder)));
    let saved: boolean | undefined;
    try {
      await setApiOnly(issuerKey, holder, apiOnly);
      saved = apiOnly;
    } catch (error) {
      sayWriteFailed(alive(), plainMessage(error), (message) => setBillingErrors((previous) => new Map(previous).set(holder, message)), namedFor('Billing mark for', shorten(holder, 6, 6)));
    } finally {
      endMark(issuerPublicKeyHex, holder, saved);
    }
  }

  const apiOnlyOf = (holder: string, read: Extract<BillingMarks, { name: 'loaded' }>) => {
    const saved = work.marked.get(holder);
    return saved && saved.at > read.since ? saved.apiOnly : read.apiOnly.has(holder);
  };

  const billingOf = (holder: string): RowBilling =>
    marks.name !== 'loaded'
      ? { state: 'unread' }
      : {
          state: apiOnlyOf(holder, marks) ? 'api' : 'max',
          saving: work.marking.has(holder),
          error: billingErrors.get(holder) ?? null,
          onChange: (apiOnly) => void handleBilling(holder, apiOnly),
        };

  const entries = listing.name === 'loaded' || listing.name === 'retrying' ? listing.entries : [];
  const listed = new Set(entries.map((entry) => entry.origin));
  const pendingRows: IssuedLicenceEntry[] = work.issued
    .filter((issued) => !listed.has(issued.origin))
    .map((issued) => ({ ...issued, height: null, revoked: false }));
  const rows: Row[] = [...pendingRows, ...entries].map((entry) => ({
    ...entry,
    status: entry.revoked || work.revoked.includes(entry.origin) ? 'revoked' : pendingRows.includes(entry) ? 'pending' : 'held',
  }));
  const groups = [...new Set(rows.map((row) => row.collection))].map((name) => ({
    name,
    rows: rows.filter((row) => row.collection === name),
  }));

  return (
    <>
      <section aria-label="Issue a licence" className="flex flex-col gap-2 border-t border-line pt-4">
        <h2 className="text-lg font-semibold">Issue a licence</h2>
        <label htmlFor="holder-key">Holder&apos;s public key</label>
        <input
          id="holder-key"
          className={`${FIELD} font-mono`}
          value={holder}
          disabled={work.issuing}
          autoComplete="off"
          spellCheck={false}
          placeholder="02… or 03… (66 hex characters)"
          onChange={(e) => setHolder(e.target.value)}
        />
        {hasBarcodeDetector() && !scanning && (
          <button className={`${BUTTON} self-start`} disabled={work.issuing} onClick={() => setScanning(true)}>
            Scan
          </button>
        )}
        {scanning && <Scanner onRead={handleRead} onCancel={handleCancelScan} />}

        <label htmlFor="issue-collection">Collection</label>
        <select
          id="issue-collection"
          className={FIELD}
          value={collection}
          disabled={work.issuing}
          onChange={(e) => {
            setChosen(e.target.value);
            setNeedsCollection(false);
          }}
        >
          {!collection && <option value="">Choose a collection</option>}
          {collections.map((c) => (
            <option key={c.name} value={c.name}>
              {collectionLabel(c)}
            </option>
          ))}
        </select>

        <p data-testid="issue-cost" className="text-sm text-muted">
          Cost: {sats(cost.fuelSatoshis)} mint fuel + about {sats(cost.feeEstimateSatoshis)} fee.{' '}
          {balance.name === 'loading' && 'Checking balance…'}
          {balance.name === 'loaded' && `Balance: ${sats(balance.satoshis)}.`}
          {balance.name === 'error' && <span className={WRAP}>Balance unavailable (WhatsOnChain): {balance.message}</span>}
        </p>
        {balance.name === 'error' && balance.failures > BALANCE_RETRIES && (
          <button
            className={`${BUTTON} self-start`}
            onClick={() => {
              failedBalanceReads.current = 0;
              setBalance({ name: 'loading' });
              setBalanceToken((token) => token + 1);
            }}
          >
            Check balance again
          </button>
        )}
        {short && (
          <div className="flex flex-col gap-2">
            <p role="alert" className={`text-danger ${WRAP}`}>
              Not enough sats: this needs {cost.totalSatoshis.toLocaleString('en-US')}, you have {(balanceSatoshis ?? 0).toLocaleString('en-US')}.
            </p>
            <p className="text-sm text-muted">
              Send testnet sats to this key&apos;s address:{' '}
              <span data-testid="fund-address" className="break-all font-mono">
                {fundingAddress}
              </span>
            </p>
            <button className={`${BUTTON} self-start`} onClick={() => void handleCopyAddress()}>
              {addressCopied === 'copied' ? 'Copied' : 'Copy funding address'}
            </button>
            {addressCopied === 'unavailable' && <p className="text-sm">Copy is not available here: select the address by hand</p>}
          </div>
        )}
        {!confirmOpen && (
          <button className={PRIMARY_BUTTON} disabled={!holder.trim() || short || work.issuing} onClick={handleAskToIssue}>
            {work.issuing ? 'Issuing…' : 'Issue'}
          </button>
        )}
        {needsCollection && !collection && (
          <p role="alert" className="text-danger">
            Choose a collection to issue in.
          </p>
        )}
        {confirmOpen && !short && (
          <div className="flex flex-col gap-2">
            <p>
              Issue a licence to {shorten(holder.trim(), 8, 6)} in {collection}? Cost about {sats(cost.totalSatoshis)}.
            </p>
            {grantsCockpit && (
              <p role="note" className="font-semibold text-danger">
                This key will get full access to Postern, not just one app.
              </p>
            )}
            <div className="flex gap-2">
              <button className={PRIMARY_BUTTON} disabled={work.issuing} onClick={() => void handleIssue()}>
                {work.issuing ? 'Issuing…' : 'Confirm issue'}
              </button>
              <button className={BUTTON} disabled={work.issuing} onClick={() => setConfirmingIssue(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {outcome.name === 'issuing' && outcome.busy && (
          <p role="status" className="text-sm text-muted">
            WhatsOnChain is busy, trying again…
          </p>
        )}
        {outcome.name === 'issued' && (
          <p>
            Issued:{' '}
            <a className="break-all font-mono underline" href={`${WHATSONCHAIN_TESTNET_TX_URL}${outcome.txid}`}>
              {outcome.txid}
            </a>
          </p>
        )}
        {outcome.name === 'error' && (
          <p role="alert" className={`text-danger ${WRAP}`}>
            {outcome.message}
          </p>
        )}
      </section>

      <section aria-label="Issued licences" className="flex flex-col gap-2 border-t border-line pt-4">
        <h2 className="text-lg font-semibold">Issued licences</h2>
        {listing.name === 'loading' && <p className="text-sm text-muted">Reading the chain…</p>}
        {listing.name === 'retrying' && <p className="text-sm text-muted">Could not reach the chain just now. Reading again…</p>}
        {listing.name === 'error' && (
          <div className="flex flex-col gap-2">
            <p role="alert" className={`text-danger ${WRAP}`}>
              The issued licences could not be read. Check the connection and try again.
            </p>
            <p className={`text-sm text-muted ${WRAP}`}>{listing.message}</p>
            <button
              className={`${BUTTON} self-start`}
              onClick={() => {
                failedReads.current = 0;
                setListing({ name: 'loading' });
                setRefreshToken((token) => token + 1);
              }}
            >
              Retry
            </button>
          </div>
        )}
        {marks.name === 'error' && (
          <div role="status" className="flex flex-col gap-2">
            <p className={`text-sm text-muted ${WRAP}`}>Billing is not loaded, so the API only switches are off: {marks.message}</p>
            <button
              className={`${BUTTON} self-start`}
              onClick={() => {
                setMarks({ name: 'loading' });
                setMarksToken((token) => token + 1);
              }}
            >
              Read billing again
            </button>
          </div>
        )}
        {listing.name === 'loaded' && rows.length === 0 && <p className="text-sm text-muted">No licence issued from this key yet.</p>}
        {groups.map((group) => (
          <div key={group.name} data-testid="issued-group" className="flex flex-col gap-2">
            <h3 className="font-semibold">{group.name}</h3>
            <ul className="flex flex-col gap-2">
              {group.rows.map((row) => (
                <IssuedRow
                  key={row.origin}
                  row={row}
                  times={times}
                  billing={billingOf(row.holder)}
                  confirming={confirming === row.origin}
                  revoking={work.revoking === row.origin}
                  waiting={work.revoking !== null && work.revoking !== row.origin}
                  busy={revokeBusy}
                  error={revokeError?.origin === row.origin ? revokeError.message : null}
                  onAskRevoke={() => {
                    setRevokeError(null);
                    setConfirming(row.origin);
                  }}
                  onCancel={() => setConfirming(null)}
                  onConfirm={() => void handleRevoke(row)}
                />
              ))}
            </ul>
          </div>
        ))}
      </section>
    </>
  );
}
