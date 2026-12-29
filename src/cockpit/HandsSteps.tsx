// src/cockpit/HandsSteps.tsx — the steps only his hands could take, and now his
// thumb can (docs/protocol.md §17): each shown exactly as it will run — where, as
// whom, the commands and the way back — with "Approve and run" asking for his
// fingerprint again before his key signs it (on a passkey phone that one tap is
// all; a phrase-wrapped key adds "Confirm and run"), or "I did it myself" to tell the
// Mayor. What ran says so, with its exit code. A step whose bead waits on an open
// bead offers neither: it says what it waits on, each a link to that bead.
import { useState } from 'react';
import { Button, Chip, CodeBlock, Icon, IconButton, TimeAgo, cx, useAlive } from '../ui';
import { navigate } from '../router';
import type { HandsStep } from '../model/hands';
import type { WaitsOn } from '../model/needs';
import { usesPasskey } from '../services/hands';
import { approveHandsStep, describeSendError, sendToThread, useSend } from './send';
import { beginApproval, useHandsApproval } from './handsWork';

/**
 * What a step offers under its commands: what it waits on, or Approve and run and "I did it myself".
 * The same control on the Needs card and under the step's comment on the bead's page.
 */
export function StepRun({ bead, step, waitsOn }: { bead: string; step: HandsStep; waitsOn?: WaitsOn[] }) {
  const { busy, run } = useSend();
  const [confirming, setConfirming] = useState(false);
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string>();
  const alive = useAlive();
  const approval = useHandsApproval(bead, step);
  const sending = approval !== undefined && !approval.sent;
  const approved = approval?.sent === true;
  const root = step.as === 'root';
  const ranOk = step.ran && step.ran.exit === 0;
  const where = `${root ? 'as root' : 'as you'} on ${step.host}`;

  async function approve() {
    const done = beginApproval(bead, step);
    if (!done) return;
    setFailure(undefined);
    await run(
      () =>
        approveHandsStep(bead, step).then(
          (delivered) => {
            done(true);
            return delivered;
          },
          (err: unknown) => {
            done(false);
            if (alive()) setFailure(describeSendError(err));
            throw err;
          },
        ),
      `Approved — ${step.id} runs ${where}`,
    );
    if (alive()) setConfirming(false);
  }

  /** A passkey phone's one tap: the fingerprint is the confirmation. A phrase-wrapped key asks him to confirm first. */
  async function tapApprove() {
    setAsking(true);
    try {
      const passkey = await usesPasskey();
      if (!alive()) return;
      if (passkey) await approve();
      else setConfirming(true);
    } finally {
      if (alive()) setAsking(false);
    }
  }

  return (
    <>
      {!ranOk && !approved && waitsOn && (
        <p className="text-[13px] text-muted">
          Waits on:{' '}
          {waitsOn.map((item, i) => (
            <span key={`${i}:${item.title}`}>
              {i > 0 && ', '}
              {item.href ? (
                <a href={item.href} className="text-fg hover:underline">
                  {item.title}
                </a>
              ) : (
                item.title
              )}
            </span>
          ))}
        </p>
      )}
      {!ranOk && !approved && !waitsOn && (
        confirming ? (
          <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-2.5" role="group" aria-label="Confirm">
            <p className="text-[13px]">
              Run <span className="font-mono font-semibold">{step.id}</span> {where}? It runs exactly the text above.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={root ? 'danger' : 'primary'} icon="fingerprint" busy={busy || sending} onClick={() => void approve()}>
                Confirm and run
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon="play" busy={asking || busy || sending} onClick={() => void tapApprove()}>
              {step.ran ? 'Approve and run again' : 'Approve and run'}
            </Button>
            <Button size="sm" variant="ghost" icon="hand" disabled={busy || asking || sending} onClick={() => void run(() => sendToThread({ bead }, `I ran step ${step.id} myself.`), 'Told the Mayor')}>
              I did it myself
            </Button>
            {failure && (
              <p role="alert" className="basis-full text-[13px] text-danger">
                {failure}
              </p>
            )}
          </div>
        )
      )}
    </>
  );
}

/** His approval has gone and no run has been told yet: said on the Needs card and on the bead's page alike. */
function ApprovedChip({ bead, step }: { bead: string; step: HandsStep }) {
  const approval = useHandsApproval(bead, step);
  if (!approval?.sent || step.ran?.exit === 0) return null;
  return (
    <Chip tone="working" icon="clock">
      approved, running…
    </Chip>
  );
}

function StepCard({ bead, title, step, waitsOn }: { bead: string; title: string; step: HandsStep; waitsOn?: WaitsOn[] }) {
  const [showWayBack, setShowWayBack] = useState(false);
  const root = step.as === 'root';
  const ranOk = step.ran && step.ran.exit === 0;

  return (
    <li className={cx('flex flex-col gap-2.5 rounded-xl border bg-sunken p-3', root ? 'border-danger/30' : 'border-line')} data-testid="hands-step" aria-label={`Step ${step.id}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-mono text-[13px] font-semibold">{step.id}</span>
        <Chip icon="host">{step.host}</Chip>
        <Chip tone={root ? 'danger' : 'neutral'}>{root ? 'as root' : 'as you'}</Chip>
        {step.ran &&
          (ranOk ? (
            <Chip tone="done" icon="check">
              ran <TimeAgo at={step.ran.at} />
            </Chip>
          ) : (
            <Chip tone="blocked" icon="alarm">
              failed, exit {step.ran.exit}
            </Chip>
          ))}
        <ApprovedChip bead={bead} step={step} />
        <IconButton icon="mic" label="Talk" size="sm" className="ml-auto" onClick={() => navigate({ view: 'line', about: { kind: 'bead', id: bead, title } })} />
      </div>
      {step.ran && !ranOk && step.ran.why && (
        <div className="flex flex-col gap-0.5" role="alert">
          <span className="text-[14px] font-semibold text-danger">Failed</span>
          <span className="text-[13px] whitespace-pre-wrap wrap-anywhere">{step.ran.why}</span>
        </div>
      )}
      <CodeBlock text={step.run} className="overflow-x-auto rounded-lg bg-canvas p-2.5 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap break-all" />
      {step.way_back && (
        <div>
          <button type="button" onClick={() => setShowWayBack((v) => !v)} aria-expanded={showWayBack} className="inline-flex items-center gap-1 text-[12.5px] text-muted hover:text-fg">
            <Icon name="down" size={14} className={cx('transition-transform', showWayBack && 'rotate-180')} />
            Way back
          </button>
          {showWayBack && <div className="mt-1.5"><CodeBlock text={step.way_back} className="overflow-x-auto rounded-lg bg-canvas p-2.5 font-mono text-[12px] whitespace-pre-wrap break-all text-muted" /></div>}
        </div>
      )}
      <StepRun bead={bead} step={step} waitsOn={waitsOn} />
    </li>
  );
}

/** `waitsOn` set (even empty) means the bead cannot be acted on yet: the steps show, nothing to tap. */
/** `title` is the bead's, for the line a step's Talk opens (it is about the bead). */
export function HandsSteps({ bead, title, steps, waitsOn }: { bead: string; title?: string; steps: HandsStep[]; waitsOn?: WaitsOn[] }) {
  if (steps.length === 0) return null;
  return (
    <ol className="flex flex-col gap-2" aria-label="Steps for your hands">
      {steps.map((step) => (
        <StepCard key={`${step.id}:${step.sha256}`} bead={bead} title={title || bead} step={step} waitsOn={waitsOn} />
      ))}
    </ol>
  );
}

/** Under a step's own comment on the bead's page: its result when it ran, else the same Run the Needs card has. */
export function StepUnderComment({ bead, step, waitsOn }: { bead: string; step: HandsStep; waitsOn?: WaitsOn[] }) {
  const ok = step.ran?.exit === 0;
  return (
    <div className="mt-2 flex flex-col gap-2.5" data-testid="step-under-comment" aria-label={`Run ${step.id}`}>
      {step.ran && (
        <p role="status" className="text-[13px] text-muted">
          {ok ? (
            <>Ran <TimeAgo at={step.ran.at} />, exit 0.</>
          ) : (
            <>Failed, exit {step.ran.exit}.{step.ran.why ? ` ${step.ran.why}` : ''}</>
          )}
        </p>
      )}
      <div className="flex flex-wrap empty:hidden">
        <ApprovedChip bead={bead} step={step} />
      </div>
      <StepRun bead={bead} step={step} waitsOn={waitsOn} />
    </div>
  );
}
