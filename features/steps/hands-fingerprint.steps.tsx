// features/steps/hands-fingerprint.steps.tsx — runs features/hands-fingerprint.feature (mw-ev7oyy.41, mw-06ggew.143).
import '@testing-library/react/dont-cleanup-after-each';
import { act, render, screen, cleanup, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { PrivateKey, Signature, Utils } from '@bsv/sdk';
import { HandsSteps, StepRun, StepUnderComment } from '../../src/cockpit/HandsSteps';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { db } from '../../src/data/db';
import { vaultRepo } from '../../src/data/repositories';
import { setKey, lock } from '../../src/services/keySession';
import { deriveAesKeyFromPrf, wrapKey } from '../../src/services/vault';
import { approvalMessage } from '../../src/model/hands';
import { handsStep } from '../../tests/support/cockpit-fixture';
import { installMockAuthenticator, removeMockAuthenticator, type MockAuthenticator } from '../../tests/support/webauthn-mock';
import type { HandsStep } from '../../src/model/hands';

const delivered: string[] = [];
/** Set, a send waits here: resolved to let it through, rejected to fail it. */
let held: { promise: Promise<void>; resolve: () => void; reject: (err: Error) => void } | undefined;

vi.mock('../../src/services/live', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/live')>()),
  deliverOptions: (key: Uint8Array | null) => (key ? { key, mayorKey: 'mayor', direct: true } : null),
}));
vi.mock('../../src/services/deliver', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/deliver')>()),
  deliverAction: vi.fn(async (action: unknown) => {
    delivered.push(JSON.stringify(action));
    await held?.promise;
    return { txid: 'direct:' + '1'.repeat(64), channel: 'direct' as const };
  }),
}));

const BEAD = 'mw-h';
const HIM = PrivateKey.fromRandom();
const KEY = new Uint8Array(Utils.toArray(HIM.toHex(), 'hex'));
let step: HandsStep;
let authenticator: MockAuthenticator | undefined;
/** Each scenario's step runs different text, so has its own sha256: what one scenario approved is not another's. */
let steps = 0;

afterAll(() => {
  vi.useRealTimers();
  cleanup();
  removeMockAuthenticator();
  lock();
});

async function startedWith(mode: 'prf' | 'phrase', ran?: HandsStep['ran']): Promise<void> {
  cleanup();
  vi.useRealTimers();
  dismissAllToasts();
  held = undefined;
  delivered.length = 0;
  removeMockAuthenticator();
  await db.vault.clear();
  if (mode === 'prf') {
    authenticator = installMockAuthenticator({ prfSupported: true });
    const assertion = (await (authenticator.get as unknown as () => Promise<unknown>)()) as { getClientExtensionResults: () => { prf: { results: { first: ArrayBuffer } } } };
    authenticator.get.mockClear();
    const { ciphertext, iv } = await wrapKey(KEY, await deriveAesKeyFromPrf(assertion.getClientExtensionResults().prf.results.first));
    await vaultRepo.save({ mode: 'prf', ciphertext, iv, credentialId: new Uint8Array(16).buffer, publicKeyHex: HIM.toPublicKey().toString() });
  } else {
    authenticator = undefined;
    await vaultRepo.save({ mode: 'phrase', ciphertext: new ArrayBuffer(48), iv: new Uint8Array(12), salt: new Uint8Array(16), publicKeyHex: HIM.toPublicKey().toString() });
  }
  setKey(KEY);
  step = { ...handsStep(BEAD, { id: 'linger', host: 'desktop', as: 'user', run: `echo hi ${++steps}`, way_back: '' }), ...(ran ? { ran } : {}) };
  render(<StepRun bead={BEAD} step={step} />);
}

const RUNNING = 'approved, running…';
const RUN_BUTTON = /^(Approve and run|Approve and run again|Confirm and run)$/;

const needsCard = (shown: HandsStep = step) => <HandsSteps bead={BEAD} title="A step" steps={[shown]} />;
let card: ReturnType<typeof render>;

function openNeedsCard(): void {
  cleanup();
  card = render(needsCard());
}

async function approveOnNeedsCard(): Promise<void> {
  openNeedsCard();
  await userEvent.click(screen.getByRole('button', { name: /^Approve and run/ }));
  await screen.findByText(RUNNING);
}

async function tapWithTheSendHeld(name: string): Promise<void> {
  let resolve!: () => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  held = { promise, resolve, reject };
  openNeedsCard();
  await userEvent.click(screen.getByRole('button', { name }));
  await waitFor(() => expect(delivered).toHaveLength(1));
}

function saysRunningAndOffersNothing(words: string = RUNNING): void {
  expect(screen.getByText(words)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: RUN_BUTTON })).toBeNull();
}

async function noRunButtonCanBeTapped(): Promise<void> {
  for (const button of screen.queryAllByRole('button', { name: RUN_BUTTON })) {
    expect(button).toBeDisabled();
    await userEvent.click(button);
  }
  // a real-time wait: a window in which a second send must not happen
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(delivered).toHaveLength(1);
}

async function isOffered(name: string): Promise<void> {
  await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
  expect(screen.queryByText(RUNNING)).toBeNull();
}

function isSignedByHim(raw: string): void {
  const action = JSON.parse(raw) as { action: string; bead: string; step: string; sha256: string; approved_at: number; sig: string };
  expect(action).toMatchObject({ action: 'run', bead: BEAD, step: 'linger', sha256: step.sha256 });
  expect(HIM.toPublicKey().verify(approvalMessage(action.sha256, action.approved_at), Signature.fromDER(action.sig, 'hex'))).toBe(true);
}

const feature = await loadFeature('features/hands-fingerprint.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('mw-ev7oyy.41 AC-1: one tap on Approve and run asks for the fingerprint, and a good one sends the signed approval', ({ Given, When, Then, And }) => {
    Given('a passkey-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('prf'));
    When('{string} is tapped', async (_c, name: string) => {
      await userEvent.click(screen.getByRole('button', { name }));
    });
    Then('the fingerprint is asked for once and there is no {string} box', async (_c, name: string) => {
      await waitFor(() => expect(delivered).toHaveLength(1));
      expect(authenticator?.get).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name })).toBeNull();
    });
    And('a run action for the step is delivered, signed by his key', () => {
      isSignedByHim(delivered[0]);
    });
  });

  Scenario('mw-ev7oyy.41 AC-2: a cancelled fingerprint sends nothing and says so on the step', ({ Given, And, When, Then }) => {
    Given('a passkey-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('prf'));
    And('the fingerprint will be cancelled', () => {
      authenticator?.get.mockRejectedValueOnce(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'));
    });
    When('{string} is tapped', async (_c, name: string) => {
      await userEvent.click(screen.getByRole('button', { name }));
    });
    Then('nothing is delivered', async () => {
      await waitFor(() => expect(authenticator?.get).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(delivered).toHaveLength(0);
    });
    And('the step says {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(words));
    });
    And('the step still offers {string}', async (_c, name: string) => {
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
    });
  });

  Scenario('mw-ev7oyy.41 AC-3: a phrase-wrapped key still shows the Confirm and run box', ({ Given, When, Then, And }) => {
    Given('a phrase-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('phrase'));
    When('{string} is tapped', async (_c, name: string) => {
      await userEvent.click(screen.getByRole('button', { name }));
    });
    Then('the step offers {string} and nothing is delivered yet', async (_c, name: string) => {
      const box = await screen.findByRole('group', { name: 'Confirm' });
      expect(within(box).getByRole('button', { name })).toBeInTheDocument();
      expect(delivered).toHaveLength(0);
    });
    And('tapping {string} delivers a run action for the step', async (_c, name: string) => {
      await userEvent.click(screen.getByRole('button', { name }));
      await waitFor(() => expect(delivered).toHaveLength(1));
      isSignedByHim(delivered[0]);
    });
  });

  Scenario('mw-06ggew.143 AC-1: a step approved still says so when its screen is left and opened again', ({ Given, And, When, Then }) => {
    Given('a passkey-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('prf'));
    And('he has approved the step from the Needs card', approveOnNeedsCard);
    When('he leaves the Needs card and opens it again', openNeedsCard);
    Then('the step says {string} and offers no run button', (_c, words: string) => saysRunningAndOffersNothing(words));
  });

  Scenario("mw-06ggew.143 AC-1: the bead's page knows of a tap on the Needs card", ({ Given, And, When, Then }) => {
    Given('a passkey-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('prf'));
    And('he has approved the step from the Needs card', approveOnNeedsCard);
    When("he opens the step on the bead's page", () => {
      cleanup();
      render(<StepUnderComment bead={BEAD} step={step} />);
    });
    Then('the step says {string} and offers no run button', (_c, words: string) => saysRunningAndOffersNothing(words));
  });

  Scenario('mw-06ggew.143 AC-1: an approval still being sent cannot be sent twice', ({ Given, And, When, Then }) => {
    Given('a passkey-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('prf'));
    And('he has tapped {string} and the approval is still being sent', (_c, name: string) => tapWithTheSendHeld(name));
    When('he leaves the Needs card and opens it again', openNeedsCard);
    Then('no run button can be tapped and one approval has been sent', async () => {
      expect(screen.getByRole('button', { name: 'Approve and run' })).toBeDisabled();
      await noRunButtonCanBeTapped();
    });
    And('when the send is through the step says {string}', async (_c, words: string) => {
      act(() => held?.resolve());
      await screen.findByText(words);
      saysRunningAndOffersNothing(words);
    });
  });

  Scenario('mw-06ggew.143 AC-2: a failed run newer than the approval offers the step again', ({ Given, And, When, Then }) => {
    Given('a passkey-wrapped key, unlocked, and a step that failed before', () => startedWith('prf', { at: new Date(Date.now() - 3_600_000).toISOString(), exit: 1, host: 'desktop' }));
    And('he has approved the step from the Needs card', approveOnNeedsCard);
    And('he leaves the Needs card and opens it again, where it says {string}', (_c, words: string) => {
      openNeedsCard();
      saysRunningAndOffersNothing(words);
    });
    When('a newer run of the step is told, failed', () => {
      card.rerender(needsCard({ ...step, ran: { at: new Date().toISOString(), exit: 1, host: 'desktop' } }));
    });
    Then('{string} is offered', (_c, name: string) => isOffered(name));
  });

  Scenario('mw-06ggew.143 AC-2: a send that failed after he left offers the step again', ({ Given, And, When, Then }) => {
    Given('a passkey-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('prf'));
    And('he has tapped {string} and the approval is still being sent', (_c, name: string) => tapWithTheSendHeld(name));
    And('he leaves the Needs card and opens it again, where no run button can be tapped', async () => {
      openNeedsCard();
      await noRunButtonCanBeTapped();
    });
    When('the send fails', () => {
      act(() => held?.reject(new Error('The backend said no.')));
    });
    Then('{string} is offered', (_c, name: string) => isOffered(name));
    And('a toast says the send failed', () => {
      expect(currentToasts().map((t) => t.text)).toContain('The backend said no.');
    });
  });

  Scenario('mw-06ggew.143 AC-2: an approval with no answer is offered again once mw would refuse it', ({ Given, And, When, Then }) => {
    Given('a passkey-wrapped key, unlocked, and a step for his hands not yet run', () => startedWith('prf'));
    And("the clock is the test's", () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    });
    And('he has approved the step from the Needs card', approveOnNeedsCard);
    And('he leaves the Needs card and opens it again, where it says {string}', (_c, words: string) => {
      openNeedsCard();
      saysRunningAndOffersNothing(words);
    });
    When('5 minutes pass with no answer', async () => {
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 + 1000));
    });
    Then('{string} is offered', async (_c, name: string) => {
      await isOffered(name);
      vi.useRealTimers();
    });
  });
});
