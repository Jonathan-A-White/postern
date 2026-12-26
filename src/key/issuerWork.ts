// src/key/issuerWork.ts — the issues and revokes this page load has started, by issuer key (mw-06ggew.109).
// Kept outside IssueLicences, which is unmounted when he leaves the Key screen: coming back, it must still
// know that a spend is in flight, or a second one is confirmed and pays twice.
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
}

const IDLE: IssuerWork = { issuing: false, revoking: null, issued: [], revoked: [], done: 0 };

const works = new Map<string, IssuerWork>();
const listeners = new Set<() => void>();

export const issuerWorkOf = (issuer: string): IssuerWork => works.get(issuer) ?? IDLE;

function change(issuer: string, to: Partial<IssuerWork>): void {
  works.set(issuer, { ...issuerWorkOf(issuer), ...to });
  for (const listener of listeners) listener();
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

/** For tests: a new page load remembers nothing. */
export function forgetIssuerWork(): void {
  works.clear();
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
