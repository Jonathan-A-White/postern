// src/cockpit/OutboxMark.tsx — what a card, bubble or turn wears for what he did on it that has not
// gone: the pending mark while it waits its turn (a tap on it says why it waits, with Retry now and
// Discard, mw-o14xubc), and once the backend has refused it for good (mw-jrx0s.21) what the backend
// said, with Retry and Discard. The queue has moved on either way. A tap the phone cannot write is said
// under the mark, which stays as it was (mw-06ggew.127).
import { useState, type ReactNode } from 'react';
import { useAlive } from 'pwa-kit/alive';
import { discardRow, retryRow } from '../services/outbox';
import type { OutboxRow } from '../data/db';
import { Button } from '../ui';
import { NOT_SAVED, sayWriteFailed } from '../ui/writeFailed';
import { PendingMark } from './PendingMark';

/** What a pending row says it is waiting on when no try has failed yet. */
export const WAITING_TO_SEND = 'Waiting to send.';

/** One tap handler for the mark's buttons: a write the phone refuses is said under them, or in a toast once they are gone. */
function useOutboxTap(): { tap: (write: () => Promise<void>) => void; notSaved: ReactNode } {
  const [notSaved, setNotSaved] = useState<string>();
  const alive = useAlive();
  const tap = (write: () => Promise<void>) => {
    setNotSaved(undefined);
    void write().catch(() => sayWriteFailed(alive(), NOT_SAVED, setNotSaved, 'Unsent item'));
  };
  return {
    tap,
    notSaved: notSaved && (
      <span role="alert" className="basis-full wrap-anywhere text-danger">
        {notSaved}
      </span>
    ),
  };
}

/** Why a pending row waits (its last try's failure, or that none has failed yet), with Retry now and Discard (mw-o14xubc). */
export function PendingWhy({ id, note, className }: { id: number; note: string | undefined; className?: string }) {
  const { tap, notSaved } = useOutboxTap();
  return (
    <span data-testid="pending-why" role="status" className={className ?? 'inline-flex flex-wrap items-center gap-1.5 text-[12.5px] text-muted'}>
      <span className="min-w-0 wrap-anywhere">{note ?? WAITING_TO_SEND}</span>
      <Button size="sm" variant="secondary" onClick={() => tap(() => retryRow(id))}>
        Retry now
      </Button>
      <Button size="sm" variant="ghost" onClick={() => tap(() => discardRow(id))}>
        Discard
      </Button>
      {notSaved}
    </span>
  );
}

/** The pending mark that opens its why on a tap (mw-o14xubc). */
export function TappablePendingMark({ id, note, className }: { id: number; note: string | undefined; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PendingMark className={className} onClick={() => setOpen((shown) => !shown)} />
      {open && <PendingWhy id={id} note={note} />}
    </>
  );
}

export function FailedNote({ id, failure, className }: { id: number; failure: string; className?: string }) {
  const { tap, notSaved } = useOutboxTap();
  return (
    <span data-testid="failed-note" role="alert" className={className ?? 'inline-flex flex-wrap items-center gap-1.5 text-[12.5px] text-danger'}>
      <span className="min-w-0 wrap-anywhere">Not sent: {failure}</span>
      <Button size="sm" variant="secondary" onClick={() => tap(() => retryRow(id))}>
        Retry
      </Button>
      <Button size="sm" variant="ghost" onClick={() => tap(() => discardRow(id))}>
        Discard
      </Button>
      {notSaved}
    </span>
  );
}

/** The one plain line under something that waits to be sent again (OutboxRow.note); it wraps inside the screen. */
export function WaitLine({ note, className }: { note: string; className?: string }) {
  return (
    <span data-testid="outbox-note" className={className ?? 'block min-w-0 wrap-anywhere text-[12.5px] text-muted'}>
      {note}
    </span>
  );
}

/** The pending mark for a row that waits to go (with its plain line, when it has one; a tap on the mark says why, with Retry now and Discard), or the refusal with Retry and Discard for one the backend refused. */
export function OutboxMark({ row, className }: { row: Pick<OutboxRow, 'id' | 'state' | 'failure' | 'note'>; className?: string }) {
  if (row.state === 'failed') return <FailedNote id={row.id as number} failure={row.failure ?? 'The backend refused it.'} />;
  return (
    <>
      <TappablePendingMark id={row.id as number} note={row.note} className={className} />
      {row.note && <WaitLine note={row.note} />}
    </>
  );
}
