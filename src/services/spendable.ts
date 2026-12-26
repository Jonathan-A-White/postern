// src/services/spendable.ts — the two backend round-trips every transaction this app
// builds from its own key shares: which coins of that key are safe to spend (the backend's
// /api/utxos list, less what a still-unconfirmed send of ours already spent), and the
// broadcast through the backend's /api/broadcast. Lifted out of send.ts unchanged so a
// mint or a revoke funds and broadcasts exactly as a message does (mw-yjxcw.3).
import { outpointKey, filterUtxosExcludingPending, reconcilePendingSpends, type Utxo } from 'spell-forge-bsv';
import { apiFetch, RefusedError, type ApiFetchOptions } from './apiAuth';
import { readErrorMessage } from './errorMessage';
import { fetchUtxosFromWhatsOnChain } from './whatsonchain';
import { pendingSpendsRepo } from '../data/repositories';
import { activeAccountDbId } from '../data/db';

/** Where coins are listed and a transaction broadcast: the backend's /api routes, or WhatsOnChain itself when the backend cannot be reached (docs/protocol.md §21). */
export type ChainVia = 'backend' | 'whatsonchain';

async function listUtxosThroughBackend(address: string, apiOptions: ApiFetchOptions): Promise<Utxo[]> {
  const utxosResponse = await apiFetch(`/utxos/${address}`, undefined, apiOptions);
  if (!utxosResponse.ok) {
    throw new RefusedError(await readErrorMessage(utxosResponse, 'Could not fetch spendable coins.'), utxosResponse.status);
  }
  return ((await utxosResponse.json()) as { utxos: Utxo[] }).utxos;
}

/**
 * The address's coins the backend lists, less what our pending sends spent (withPendingSpends).
 * `now` stamps the pending-spend reconciliation. `via` says who lists the coins: the backend by
 * default, WhatsOnChain when the backend is out of reach. The pending sends are those of
 * `accountId`, the active account when the read begins unless named, whichever is active when
 * the list arrives (mw-06ggew.132).
 */
export async function loadSpendableUtxos(address: string, apiOptions: ApiFetchOptions, now = new Date(), via: ChainVia = 'backend', accountId = activeAccountDbId()): Promise<Utxo[]> {
  const rawUtxos = via === 'whatsonchain' ? await fetchUtxosFromWhatsOnChain(address, apiOptions.fetchImpl) : await listUtxosThroughBackend(address, apiOptions);
  return withPendingSpends(rawUtxos, now, accountId);
}

/**
 * A list of an address's coins, less those a pending send of ours already spent, plus the change
 * those sends produced even when the list omits it, without duplicates. For a spend that lists
 * its coins by some other way than loadSpendableUtxos (the self-mint).
 */
export async function withPendingSpends(rawUtxos: Utxo[], now: Date, accountId: string): Promise<Utxo[]> {
  // WhatsOnChain keeps listing an outpoint as unspent for a while after a mempool
  // transaction of ours has already spent it (mw-1589l.28): exclude what we remember
  // spending, and spend the change it produced even when the list omits that too.
  const pendingEntries = await pendingSpendsRepo.getAll(accountId);
  // A chained pending entry's own spent outpoint is an earlier entry's change output,
  // which the backend may not list at all until the earlier send confirms: reconcile
  // would otherwise read that silence as "caught up, drop it" and forget the chained
  // entry after a single send, letting its input be spent again once the backend
  // finally lists it (mw-tfne4.33). Feed it every pending entry's change outpoint too,
  // so a chained entry stays until it truly expires or is confirmed spent-and-gone.
  const chainedChangeOutpoints = pendingEntries
    .map((entry) => entry.changeOutpoint)
    .filter((outpoint): outpoint is NonNullable<typeof outpoint> => outpoint != null);
  const { remaining, dropped } = reconcilePendingSpends(
    pendingEntries,
    [...rawUtxos, ...chainedChangeOutpoints],
    now,
  );
  if (dropped.length > 0) {
    await pendingSpendsRepo.removeMany(dropped, accountId);
  }
  // reconcilePendingSpends is typed against the library's PendingSpendEntry, which
  // narrows away our changeOutpoint field: look the surviving entries back up by
  // txid to keep it.
  const remainingTxids = new Set(remaining.map((entry) => entry.txid));
  const pendingSpends = pendingEntries.filter((entry) => remainingTxids.has(entry.txid));
  const { utxos: unspentUtxos } = filterUtxosExcludingPending(rawUtxos, pendingSpends);
  const excludedOutpoints = new Set(pendingSpends.flatMap((entry) => entry.outpoints));
  const candidateUtxos = [...unspentUtxos];
  for (const entry of pendingSpends) {
    const change = entry.changeOutpoint;
    if (!change || excludedOutpoints.has(outpointKey(change))) continue;
    candidateUtxos.push({ txid: change.txid, vout: change.vout, satoshis: change.satoshis });
  }
  // The backend can list the same outpoint twice, or list a pending entry's change
  // outpoint that the entry above already contributed — de-duplicate by one canonical
  // outpoint key once, rather than building the transaction with the same input twice
  // (mw-tfne4.33).
  const seenOutpoints = new Set<string>();
  const utxos: Utxo[] = [];
  for (const utxo of candidateUtxos) {
    const key = outpointKey(utxo);
    if (seenOutpoints.has(key)) continue;
    seenOutpoints.add(key);
    utxos.push(utxo);
  }
  return utxos;
}

/** The longest a spend waits for the one before it: then it goes on whether or not that one has ended. */
export const SPEND_TURN_LIMIT_MS = 30_000;

/** Per address, settled when the last spend to ask for a turn ends. */
const turns = new Map<string, Promise<void>>();

/**
 * Runs `spend` once the spend of `address` asked for before it has ended, so two do not pick the same coins
 * (mw-06ggew.108). `spend` holds the coin read, the broadcast and the note of what was spent. One that fails ends its
 * turn at once. The wait is never longer than SPEND_TURN_LIMIT_MS from the asking, however many are ahead: a message
 * must never be kept in by a hung issue. A read that only shows a balance takes no turn.
 */
export async function inSpendTurn<T>(address: string, spend: () => Promise<T>): Promise<T> {
  const before = turns.get(address);
  let end!: () => void;
  turns.set(address, new Promise<void>((resolve) => (end = resolve)));
  try {
    if (before) {
      let limit: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([before, new Promise<void>((resolve) => (limit = setTimeout(resolve, SPEND_TURN_LIMIT_MS)))]);
      clearTimeout(limit);
    }
    return await spend();
  } finally {
    end();
  }
}

/** POSTs the signed transaction to the backend's /api/broadcast; resolves with its txid. */
export async function broadcastThroughBackend(rawtx: string, apiOptions: ApiFetchOptions): Promise<string> {
  const broadcastResponse = await apiFetch(
    '/broadcast',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawtx }),
    },
    apiOptions,
  );
  if (!broadcastResponse.ok) {
    throw new RefusedError(await readErrorMessage(broadcastResponse, 'The backend rejected the broadcast.'), broadcastResponse.status);
  }
  const broadcastBody = (await broadcastResponse.json()) as { txid?: unknown };
  if (typeof broadcastBody.txid !== 'string') {
    throw new Error('The broadcast succeeded but returned no transaction id.');
  }
  return broadcastBody.txid;
}
