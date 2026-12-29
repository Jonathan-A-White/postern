// features/steps/send-read-refused.steps.tsx — runs features/send-read-refused.feature (mw-06ggew.168): the real Needs
// card over the real outbox. Only the one read the send makes on its way is refused, from just before his tap.
import '@testing-library/react/dont-cleanup-after-each';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { NeedCard } from '../../src/cockpit/NeedCard';
import { forgetTaps } from '../../src/cockpit/oneTap';
import { accountsRepo, messagesRepo, outboxRepo, viewRepo } from '../../src/data/repositories';
import type { Need } from '../../src/model/view';
import { resetAccounts } from '../../src/services/accounts';
import { lock, setKey } from '../../src/services/keySession';
import { forgetOutboxState } from '../../src/services/outbox';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { emptyPhone } from '../../tests/support/empty-phone';
import { ISSUER_MASTER } from '../../tests/support/issue-burst';

const feature = await loadFeature('features/send-read-refused.feature');

const DATABASE_WORDS = 'DatabaseClosedError: the database connection is closing';
const refused = () => Promise.reject(new Error(DATABASE_WORDS));

function need(overrides: Partial<Need>): Need {
  return { kind: 'alarm', bead: '', epic: '', title: 'Doctor: disk almost full', since: new Date().toISOString(), text: '', recommended: '', options: [], blocks: 0, steps: [], ...overrides } as Need;
}

describeFeature(feature, ({ Scenario, AfterEachScenario }) => {
  let logged: ReturnType<typeof vi.spyOn<Console, 'error'>>;

  AfterEachScenario(async () => {
    cleanup();
    vi.restoreAllMocks();
    dismissAllToasts();
    forgetTaps();
    lock();
    await emptyPhone();
    forgetOutboxState();
    await resetAccounts();
  });

  function open(n: Need): void {
    setKey(ISSUER_MASTER);
    logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<NeedCard need={n} />);
  }

  const toldSo = (words: string) => async () => {
    await waitFor(() => expect(currentToasts()).not.toHaveLength(0));
    expect(currentToasts().map((t) => t.text)).toEqual([words]);
    expect(document.body.textContent).not.toContain(DATABASE_WORDS);
  };

  const loggedWithout = (his: string) => () => {
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0].map(String).join(' ')).toContain(DATABASE_WORDS);
    expect(logged.mock.calls[0].map(String).join(' ')).not.toContain(his);
  };

  const onlyRow = async () => {
    await waitFor(async () => expect(await outboxRepo.all()).not.toHaveLength(0));
    const rows = await outboxRepo.all();
    expect(rows).toHaveLength(1);
    return rows[0];
  };

  Scenario('mw-06ggew.168 AC-1: a refused read of the Ideas only note does not stop a message', ({ Given, When, Then, And }) => {
    Given('a Needs you card on an unlocked phone that cannot read its accounts', () => {
      open(need({}));
    });
    When('he replies "On it" from the card', async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Reply' }));
      await userEvent.type(screen.getByRole('textbox', { name: 'Your reply' }), 'On it');
      vi.spyOn(accountsRepo, 'list').mockImplementation(refused);
      await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    Then("he is told it was sent to the Mayor, with none of the database's words", toldSo('Sent to the Mayor in Factory'));
    And('the message "On it" is queued once, with no recorded note', async () => {
      const row = await onlyRow();
      expect(row.kind).toBe('message');
      expect(row.payload.text).toBe('On it');
      expect(row.recorded).toBeUndefined();
    });
    And('the refusal is logged without his words', loggedWithout('On it'));
  });

  Scenario("mw-06ggew.168 AC-2: a refused read of the thread does not stop an answer", ({ Given, When, Then, And }) => {
    Given("a question card on an unlocked phone that cannot read the card's thread", () => {
      open(need({ kind: 'question', bead: 'mw-1', title: 'Ship it?', text: 'Ship it?', options: ['A: Ship it', 'B: Hold it'] }));
    });
    When('he taps the answer "A: Ship it"', async () => {
      vi.spyOn(messagesRepo, 'inThread').mockImplementation(refused);
      await userEvent.click(screen.getByRole('button', { name: 'A: Ship it' }));
    });
    Then("he is told it was answered, with none of the database's words", toldSo('Answered mw-1: A: Ship it'));
    And('the answer "A: Ship it" is queued once, naming no card', async () => {
      const row = await onlyRow();
      expect(row.kind).toBe('answer');
      expect(row.bead).toBe('mw-1');
      expect(row.payload).toEqual({ answer: 'A: Ship it' });
    });
    And('the refusal is logged without his words', loggedWithout('Ship it'));
  });

  Scenario('mw-06ggew.168 AC-3: a refused read of the view does not stop an action', ({ Given, When, Then, And }) => {
    Given('an approval card on an unlocked phone that cannot read its view', () => {
      open(need({ kind: 'approve', bead: 'mw-2', title: 'Release the story', options: ['A: Release it'] }));
    });
    When('he taps "A: Release it" on the card', async () => {
      vi.spyOn(viewRepo, 'get').mockImplementation(refused);
      await userEvent.click(screen.getByRole('button', { name: 'A: Release it' }));
    });
    Then("he is told it was released, with none of the database's words", toldSo('Released mw-2'));
    And('the release is queued once, with no view seq', async () => {
      const row = await onlyRow();
      expect(row.kind).toBe('action');
      expect(row.payload).toEqual({ action: { action: 'release', bead: 'mw-2' } });
    });
  });
});
