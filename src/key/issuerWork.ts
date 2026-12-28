// src/key/issuerWork.ts — the writes this page load has started from the Key screen, by the unlocked key:
// issues and revokes (mw-06ggew.109), the self-mint and the API only marks (mw-06ggew.123). Kept outside
// KeyVault and IssueLicences, which are unmounted when he leaves the Key screen: coming back, the screen must
// still know that a write is in flight, or a second spend is confirmed and pays twice. The same for the key
// work (storing or unlocking the key), before there is a key to file it under (mw-06ggew.152).
import { useCallback, useSyncExternalStore } from 'react';
import type { IssuedLicence } from '../chain';

export interface IssuerWork {
  issuing: boolean;
  /** The origin being revoked. One at a time: revokes spend the same coins. */
  revoking: string | null;
  /** What has gone through, which the chain may not list yet. */
  issued: readonly IssuedLicence[];
  revoked: readonly string[];
  /** Counts what has gone through: the list and the balance are read again when it moves. */
  done: number;
  minting: boolean;
  /** The txid of the self-mint that has gone through, which the chain may not show yet. */
  minted: string | null;
  /** The holders whose API only mark is being saved. */
  marking: ReadonlySet<string>;
  /** The marks saved, by holder, and `saves` as it stood with that one: it beats a list of marks read before it. */
  marked: ReadonlyMap<string, { apiOnly: boolean; at: number }>;
  saves: number;
}

const IDLE: IssuerWork = {
  issuing: false,
  revoking: null,
  issued: [],
  revoked: [],
  done: 0,
  minting: false,
  minted: null,
  marking: new Set(),
  marked: new Map(),
  saves: 0,
};

const works = new Map<string, IssuerWork>();
const listeners = new Set<() => void>();

export const issuerWorkOf = (issuer: string): IssuerWork => works.get(issuer) ?? IDLE;

function tell(): void {
  for (const listener of listeners) listener();
}

function change(issuer: string, to: Partial<IssuerWork>): void {
  works.set(issuer, { ...issuerWorkOf(issuer), ...to });
  tell();
}

/** One slow piece of key work at a time: storing the key (which asks the phone for a new passkey) or unlocking it. */
let keyWork = false;

/** False when key work is already in flight: the caller must not start another. */
export function beginKeyWork(): boolean {
  if (keyWork) return false;
  keyWork = true;
  tell();
  return true;
}

export function endKeyWork(): void {
  keyWork = false;
  tell();
}

/** False when an issue is already in flight: the caller must not start another. */
export function beginIssue(issuer: string): boolean {
  if (issuerWorkOf(issuer).issuing) return false;
  change(issuer, { issuing: true });
  return true;
}

/** `issued` is left out when the issue failed. */
export function endIssue(issuer: string, issued?: IssuedLicence): void {
  const work = issuerWorkOf(issuer);
  change(issuer, issued ? { issuing: false, issued: [...work.issued, issued], done: work.done + 1 } : { issuing: false });
}

/** False when a revoke is already in flight: the caller must not start another. */
export function beginRevoke(issuer: string, origin: string): boolean {
  if (issuerWorkOf(issuer).revoking !== null) return false;
  change(issuer, { revoking: origin });
  return true;
}

export function endRevoke(issuer: string, origin: string, revoked: boolean): void {
  const work = issuerWorkOf(issuer);
  change(issuer, revoked ? { revoking: null, revoked: [...work.revoked, origin], done: work.done + 1 } : { revoking: null });
}

/** False when a mint is already in flight: the caller must not start another. */
export function beginMint(issuer: string): boolean {
  if (issuerWorkOf(issuer).minting) return false;
  change(issuer, { minting: true });
  return true;
}

/** `txid` is left out when the mint failed. */
export function endMint(issuer: string, txid?: string): void {
  change(issuer, txid ? { minting: false, minted: txid } : { minting: false });
}

/** The chain has shown the licence: the next read of it is the truth, a later revoke and all. */
export function mintShown(issuer: string): void {
  if (issuerWorkOf(issuer).minted !== null) change(issuer, { minted: null });
}

/** False when that holder's mark is already being saved: the caller must not start another. */
export function beginMark(issuer: string, holder: string): boolean {
  const { marking } = issuerWorkOf(issuer);
  if (marking.has(holder)) return false;
  change(issuer, { marking: new Set(marking).add(holder) });
  return true;
}

/** `apiOnly` is left out when the save failed. */
export function endMark(issuer: string, holder: string, apiOnly?: boolean): void {
  const work = issuerWorkOf(issuer);
  const marking = new Set(work.marking);
  marking.delete(holder);
  if (apiOnly === undefined) {
    change(issuer, { marking });
    return;
  }
  const saves = work.saves + 1;
  change(issuer, { marking, saves, marked: new Map(work.marked).set(holder, { apiOnly, at: saves }) });
}

/** For tests: a new page load remembers nothing. */
export function forgetIssuerWork(): void {
  works.clear();
  keyWork = false;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIssuerWork(issuer: string): IssuerWork {
  const snapshot = useCallback(() => issuerWorkOf(issuer), [issuer]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const keyWorkNow = (): boolean => keyWork;

export function useKeyWork(): boolean {
  return useSyncExternalStore(subscribe, keyWorkNow, keyWorkNow);
}
