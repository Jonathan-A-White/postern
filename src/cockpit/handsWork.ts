// src/cockpit/handsWork.ts — the hands steps this page load has approved, by bead, step id and sha256 (mw-06ggew.143).
// Kept outside HandsSteps, which is unmounted when he leaves the screen and drawn twice (the Needs card, the bead's
// page): each must know an approval is being sent or was sent, or a second tap signs a second one. A step the Mayor
// replaced has another sha256, so it starts clean. Nothing is stored: a new page load remembers nothing.
import { useCallback, useSyncExternalStore } from 'react';
import type { HandsStep } from '../model/hands';

/** How old an approval may be before mw refuses it (millwright, domain.HandsApprovalMaxAge): then the step is offered again. */
const MAX_AGE_MS = 5 * 60_000;
/** How far ahead of the factory host's clock this phone's may be (domain.HandsApprovalMaxAhead). */
const CLOCK_SLACK_MS = 2 * 60_000;

export interface HandsApproval {
  /** False while it is being sent. */
  sent: boolean;
  /** When he tapped, and when its age is counted from: the tap, then the moment it had gone. */
  tappedAt: number;
  since: number;
  /** When the run the step already showed at the tap was told; 0 when it had not run. */
  ranBefore: number;
}

const approvals = new Map<string, HandsApproval>();
const listeners = new Set<() => void>();

const keyOf = (bead: string, step: HandsStep): string => `${bead}\n${step.id}\n${step.sha256}`;
const ranAt = (step: HandsStep): number => (step.ran && Date.parse(step.ran.at)) || 0;

/** The approval still standing for `step`: none once mw would refuse it, or once a run newer than it is told. */
function approvalOf(key: string, run: number): HandsApproval | undefined {
  const approval = approvals.get(key);
  if (!approval || Date.now() - approval.since >= MAX_AGE_MS) return undefined;
  // Newer than the run he approved over, and not from before the tap: an older record read late is not its answer.
  if (run > approval.ranBefore && run >= approval.tappedAt - CLOCK_SLACK_MS) return undefined;
  return approval;
}

function keep(key: string, approval: HandsApproval | undefined): void {
  if (approval) {
    approvals.set(key, approval);
    // Draws the button again when the age is up, on whichever screen is open then.
    // A little over: a timer may fire a moment before the clock says so.
    setTimeout(tell, MAX_AGE_MS + 1000);
  } else approvals.delete(key);
  tell();
}

function tell(): void {
  for (const listener of listeners) listener();
}

/** Undefined when an approval of this step is already standing: the caller must not send another. Else what to call
 * with how the send went. */
export function beginApproval(bead: string, step: HandsStep): ((sent: boolean) => void) | undefined {
  const key = keyOf(bead, step);
  if (approvalOf(key, ranAt(step))) return undefined;
  const now = Date.now();
  const begun: HandsApproval = { sent: false, tappedAt: now, since: now, ranBefore: ranAt(step) };
  keep(key, begun);
  return (sent) => {
    // A later tap, made once this one was too old, is not this send's to end.
    if (approvals.get(key) !== begun) return;
    keep(key, sent ? { ...begun, sent: true, since: Date.now() } : undefined);
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useHandsApproval(bead: string, step: HandsStep): HandsApproval | undefined {
  const key = keyOf(bead, step);
  const run = ranAt(step);
  const snapshot = useCallback(() => approvalOf(key, run), [key, run]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** For tests: a new page load remembers nothing. */
export function forgetHandsWork(): void {
  approvals.clear();
}
