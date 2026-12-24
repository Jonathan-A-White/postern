// features/steps/composer-draft.steps.tsx — runs features/composer-draft.feature (mw-gq6.250):
// the real Composer over fake-indexeddb, timers faked, sendToThread a stub. The draft is read
// straight from the settings row the Composer's repository writes.
import '@testing-library/react/dont-cleanup-after-each';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import { Fragment } from 'react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { Utils } from '@bsv/sdk';
import { Composer } from '../../src/cockpit/Composer';
import { setKey, lock } from '../../src/services/keySession';
import { accountDb, activeAccountDbId, db, FIRST_ACCOUNT_ID } from '../../src/data/db';
import { keepFailedWords } from '../../src/cockpit/useDraft';
import { addAccount, loadAccounts, resetAccounts, switchAccount } from '../../src/services/accounts';
import { useActiveAccountId } from '../../src/cockpit/useAccounts';
import { draftsRepo } from '../../src/data/repositories';
import { parseThreadKey } from '../../src/services/threads';
import { setPendingShare } from '../../src/cockpit/shareInbox';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';

// a scenario that has a send fail holds it here, to reject when the screen has settled; every other send goes
const sending = vi.hoisted(() => ({ held: false, fail: () => {} }));

vi.mock('../../src/cockpit/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/cockpit/send')>()),
  sendToThread: () =>
    sending.held ? new Promise((_resolve, reject) => (sending.fail = () => reject(new Error('the phone is full')))) : Promise.resolve([{ id: 1 }]),
}));

const HIM_KEY = new Uint8Array(Utils.toArray('45'.repeat(32), 'hex'));

function channel(name: string) {
  return name === 'general' ? undefined : parseThreadKey(name);
}

async function fresh(): Promise<void> {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sending.held = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request) => (isChallengeRequest(String(url)) ? challengeResponse() : new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }))),
  );
  await Promise.all([db.settings.clear(), db.messages.clear(), db.view.clear(), db.outbox.clear()]);
  setKey(HIM_KEY);
}

afterAll(() => {
  cleanup();
  vi.useRealTimers();
  lock();
  vi.unstubAllGlobals();
});

const feature = await loadFeature('features/composer-draft.feature');

describeFeature(feature, ({ Scenario, BeforeEachScenario }) => {
  BeforeEachScenario(fresh);

  let open: { name: string; re?: string } = { name: 'general' };
  const puts = vi.spyOn(db.settings, 'put');
  const box = () => screen.getByRole('textbox', { name: 'Message' });
  const mount = async (name: string, re?: string) => {
    open = { name, re };
    render(<Composer thread={channel(name)} re={re} />);
    await act(async () => {
      await draftsRepo.get(draftsRepo.keyFor(channel(name), re));
    });
  };
  const typeInto = (text: string) => act(() => void fireEvent.change(box(), { target: { value: text } }));
  const pause = async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await act(async () => {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    });
  };
  const stored = () => draftsRepo.get(draftsRepo.keyFor(channel(open.name), open.re));
  const closed = async () => {
    cleanup();
    vi.useRealTimers();
    // the draft is written when the composer goes, not only after the pause
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  const emptyAndOpen = async (_c: unknown, name: string) => {
    puts.mockClear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await mount(name);
  };
  const typesAndPauses = async (_c: unknown, text: string) => {
    await typeInto(text);
    await pause();
  };

  Scenario('mw-gq6.250: typing saves a draft once he pauses', ({ Given, When, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and pauses for 500 ms', typesAndPauses);
    Then('the draft stored for {string} is {string}', async (_c, _name: string, text: string) => {
      expect(await stored()).toBe(text);
    });
  });

  Scenario('mw-gq6.250: a second keystroke inside the window saves once', ({ Given, When, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and then {string} within the window and pauses', async (_c, first: string, second: string) => {
      await typeInto(first);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      await typeInto(second);
      await pause();
    });
    Then('the draft was written once and holds {string}', async (_c, text: string) => {
      expect(puts.mock.calls.filter(([row]) => String(row.key).startsWith('draft:'))).toHaveLength(1);
      expect(await stored()).toBe(text);
    });
  });

  Scenario('mw-gq6.250: the draft comes back when the composer opens again', ({ Given, When, And, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and pauses for 500 ms', typesAndPauses);
    And('the composer is closed and opened again', async () => {
      await closed();
      await mount(open.name);
    });
    Then('the composer holds {string}', async (_c, text: string) => {
      await waitFor(() => expect(box()).toHaveValue(text));
    });
  });

  Scenario('mw-gq6.250: leaving inside the window still keeps the words', ({ Given, When, And, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and the composer is closed at once', async (_c, text: string) => {
      await typeInto(text);
      await closed();
    });
    And('the composer is opened again', async () => {
      await mount(open.name);
    });
    Then('the composer holds {string}', async (_c, text: string) => {
      await waitFor(() => expect(box()).toHaveValue(text));
    });
  });

  Scenario('mw-gq6.250: Send clears the draft', ({ Given, When, And, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and pauses for 500 ms', typesAndPauses);
    And('he taps Send', async () => {
      vi.useRealTimers();
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(box()).toHaveValue(''));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    Then('no draft is stored for {string}', async () => {
      expect(await stored()).toBeUndefined();
    });
    And('the composer is empty', () => {
      expect(box()).toHaveValue('');
    });
  });

  Scenario('mw-gq6.250: an empty composer removes the draft', ({ Given, When, And, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and pauses for 500 ms', typesAndPauses);
    And('he clears the box and pauses for 500 ms', async () => {
      await typeInto('');
      await pause();
    });
    Then('no draft is stored for {string}', async () => {
      expect(await stored()).toBeUndefined();
    });
  });

  Scenario('mw-gq6.250: a draft for one channel does not show in another', ({ Given, When, And, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and pauses for 500 ms', typesAndPauses);
    And('the composer is closed and the {string} composer is opened', async (_c, name: string) => {
      await closed();
      await mount(name);
    });
    Then('the composer is empty', () => {
      expect(box()).toHaveValue('');
    });
  });

  Scenario('mw-gq6.250: a reply has its own draft apart from its channel', ({ Given, When, And, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and pauses for 500 ms', typesAndPauses);
    And('the composer is closed and a reply composer under {string} is opened', async (_c, txid: string) => {
      await closed();
      await mount('general', txid);
    });
    Then('the composer is empty', () => {
      expect(box()).toHaveValue('');
    });
  });

  Scenario('mw-f758y.41 AC-2: two channels keep two unsent texts across a close and reopen', ({ Given, When, And, Then }) => {
    Given('the {string} composer is open and empty', emptyAndOpen);
    When('he types {string} and pauses for 500 ms', typesAndPauses);
    And('the composer is closed and the {string} composer is opened', async (_c, name: string) => {
      await closed();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      await mount(name);
    });
    And('he then types {string} and pauses for 500 ms', typesAndPauses);
    And('the app is closed and opened again on the {string} channel', async (_c, name: string) => {
      await closed();
      await mount(name);
    });
    Then('the composer holds {string}', async (_c, text: string) => {
      await waitFor(() => expect(box()).toHaveValue(text));
    });
    When('the composer is closed and the {string} channel is opened again', async (_c, name: string) => {
      await closed();
      await mount(name);
    });
    Then('the composer then holds {string}', async (_c, text: string) => {
      await waitFor(() => expect(box()).toHaveValue(text));
    });
  });

  // the fake clock holds setTimeout, so waitFor cannot poll here: the store and the renders are flushed by hand
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    });
  const givenDraftAndShare = async (_c: unknown, saved: string, name: string, shared: string) => {
    await draftsRepo.save(draftsRepo.keyFor(channel(name), undefined), saved);
    setPendingShare({ text: shared, files: [] });
    open = { name };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  };
  const holdsBoth = async (_c: unknown, above: string, below: string) => {
    await settle();
    expect(box()).toHaveValue(`${above}\n\n${below}`);
  };
  const storedHoldsBoth = async (_c: unknown, _name: string, above: string, below: string) => {
    await pause();
    expect(await stored()).toBe(`${above}\n\n${below}`);
  };
  // the read of the draft is held back until the share is in the box, or answered before the share's own turn
  const shareBeforeDraft = async () => {
    const saved = await stored();
    let release = () => {};
    const get = vi.spyOn(draftsRepo, 'get').mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(saved))));
    render(<Composer thread={channel(open.name)} />);
    await act(async () => {});
    expect(box()).not.toHaveValue('');
    await act(async () => release());
    await settle();
    get.mockRestore();
  };
  const draftBeforeShare = async () => {
    const saved = await stored();
    const get = vi.spyOn(draftsRepo, 'get').mockReturnValueOnce(Promise.resolve(saved));
    render(<Composer thread={channel(open.name)} />);
    await act(async () => {});
    get.mockRestore();
  };

  Scenario('mw-06ggew.49 AC-1: shared text that arrives before the saved draft is read goes under it', ({ Given, When, Then, And }) => {
    Given('a draft {string} saved for {string} and {string} shared in', givenDraftAndShare);
    When('the composer opens and the share arrives before the draft is read', shareBeforeDraft);
    Then('the composer holds {string}, a blank line, then {string}', holdsBoth);
    And('the draft stored for {string} holds {string}, a blank line, then {string}', storedHoldsBoth);
  });

  Scenario('mw-06ggew.49 AC-1: shared text that arrives after the saved draft goes under it', ({ Given, When, Then, And }) => {
    Given('a draft {string} saved for {string} and {string} shared in', givenDraftAndShare);
    When('the composer opens and the draft is read before the share arrives', draftBeforeShare);
    Then('the composer holds {string}, a blank line, then {string}', holdsBoth);
    And('the draft stored for {string} holds {string}, a blank line, then {string}', storedHoldsBoth);
  });

  Scenario('mw-06ggew.49 AC-1: shared text that is the saved draft already is there once', ({ Given, When, Then }) => {
    Given('a draft {string} saved for {string} and {string} shared in', givenDraftAndShare);
    When('the composer opens and the share arrives before the draft is read', shareBeforeDraft);
    Then('the composer holds {string}', async (_c, text: string) => {
      await settle();
      expect(box()).toHaveValue(text);
    });
  });

  const givenSavedDraft = async (_c: unknown, saved: string, name: string) => {
    open = { name };
    await draftsRepo.save(draftsRepo.keyFor(channel(name), undefined), saved);
  };
  // settled before he does anything: a composer whose draft is not read yet writes nothing when it goes
  const opensWithPrefill = async (_c: unknown, prefill: string) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<Composer thread={undefined} prefill={prefill} />);
    await settle();
  };
  const storedIsStill = async (_c: unknown, _name: string, text: string) => {
    expect(await stored()).toBe(text);
  };

  Scenario('mw-06ggew.56 AC-1: an untouched prefill leaves the saved draft as it was', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('he touches nothing and leaves', closed);
    Then('the draft stored for {string} is still {string}', storedIsStill);
  });

  Scenario('mw-06ggew.56 AC-2: a changed prefill is kept when he leaves inside the half second', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('he changes it to {string} and leaves at once', async (_c, text: string) => {
      await typeInto(text);
      await closed();
    });
    Then('the draft stored for {string} is still {string}', storedIsStill);
  });

  // as App does it: every screen starts again under another account
  function ByAccount() {
    return (
      <Fragment key={useActiveAccountId()}>
        <Composer thread={undefined} />
      </Fragment>
    );
  }
  const draftIn = async (accountId: string, name: string) =>
    (await accountDb(accountId).settings.get(draftsRepo.keyFor(channel(name), undefined)))?.value;

  Scenario('mw-06ggew.56 AC-3: words typed just before an account switch stay in the account they were typed in', ({ Given, When, Then, And }) => {
    let second = '';
    Given('the composer of account 1 is open and a second account is on the phone', async () => {
      await loadAccounts();
      second = (await addAccount({ name: 'The second', backendUrl: 'https://second.example/api' })).id;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      render(<ByAccount />);
      await settle();
    });
    When('he types {string} and switches account inside the half second', async (_c, text: string) => {
      await typeInto(text);
      await act(async () => {
        await switchAccount(second);
      });
      await settle();
    });
    Then('the draft stored for {string} in account 1 is {string}', async (_c, name: string, text: string) => {
      expect(await draftIn(FIRST_ACCOUNT_ID, name)).toBe(text);
    });
    And('the second account has no draft for {string}', async (_c, name: string) => {
      expect(await draftIn(second, name)).toBeUndefined();
      cleanup();
      await resetAccounts();
    });
  });

  const emptiesAndLeaves = async () => {
    await typeInto('');
    await closed();
  };
  // Send as he taps it, with the real clock so that waitFor can poll; a later read of the store comes after the write
  const tapSend = async () => {
    vi.useRealTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(box()).toHaveValue(''));
  };

  Scenario('mw-06ggew.68 AC-1: emptying a prefilled box leaves the saved draft he was never shown', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('he empties the box and leaves', emptiesAndLeaves);
    Then('the draft stored for {string} is still {string}', storedIsStill);
    When('the composer is opened again with no prefill', async () => {
      await mount(open.name);
    });
    Then('the composer holds {string}', async (_c, text: string) => {
      await waitFor(() => expect(box()).toHaveValue(text));
    });
  });

  Scenario('mw-06ggew.68 AC-2: his own words over a prefill are his draft, and emptying them removes it', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('he types {string} over it and pauses for 500 ms', typesAndPauses);
    Then('the draft stored for {string} is still {string}', storedIsStill);
    When('he empties the box and leaves', emptiesAndLeaves);
    Then('no draft is stored for {string}', async () => {
      expect(await stored()).toBeUndefined();
    });
  });

  Scenario('mw-06ggew.68: sending an untouched prefill leaves the saved draft he was never shown', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('he sends it as it is and leaves', async () => {
      await tapSend();
      await closed();
    });
    Then('the draft stored for {string} is still {string}', storedIsStill);
  });

  Scenario('mw-06ggew.68 AC-3: a send after an account switch clears the draft of the account the composer was opened in', ({ Given, And, When, Then }) => {
    let second = '';
    const key = draftsRepo.keyFor(undefined, undefined);
    Given('the composer of account 1 holds the draft {string}', async (_c, text: string) => {
      await loadAccounts();
      second = (await addAccount({ name: 'The second', backendUrl: 'https://second.example/api' })).id;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      // no key by account: the composer is still the one opened in account 1 when Send is tapped
      render(<Composer thread={undefined} />);
      await settle();
      await typeInto(text);
      await pause();
      expect(await draftIn(FIRST_ACCOUNT_ID, 'general')).toBe(text);
    });
    And('the second account has a draft {string} for {string}', async (_c, text: string) => {
      await draftsRepo.save(key, text, second);
    });
    When('he switches to the second account and taps Send in the same composer', async () => {
      await act(async () => {
        await switchAccount(second);
      });
      await settle();
      await tapSend();
    });
    Then('account 1 has no draft for {string}', async (_c, name: string) => {
      expect(await draftIn(FIRST_ACCOUNT_ID, name)).toBeUndefined();
    });
    And('the draft stored for {string} in the second account is {string}', async (_c, name: string, text: string) => {
      expect(await draftIn(second, name)).toBe(text);
      cleanup();
      await resetAccounts();
    });
  });

  // Send with the fake clock still on: the store and the renders are flushed by hand
  const sendPrompt = async () => {
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Send' })));
    await settle();
  };
  const holds = async (_c: unknown, text: string) => {
    await settle();
    expect(box()).toHaveValue(text);
  };
  const typesAfter = async (_c: unknown, more: string) => {
    await typeInto(`${(box() as HTMLTextAreaElement).value}${more}`);
    await pause();
    await closed();
  };
  const leavesAndStored = async (_c: unknown, _name: string, above: string, below: string) => {
    await closed();
    expect(await stored()).toBe(`${above}\n\n${below}`);
  };

  Scenario('mw-06ggew.82 AC-1: after an untouched prompt is sent the saved draft comes into the box', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('he sends the prompt as it is', sendPrompt);
    Then('the composer holds {string}', holds);
    When('he types {string} after it, pauses for 500 ms and leaves', typesAfter);
    Then('the draft stored for {string} is still {string}', storedIsStill);
  });

  Scenario('mw-06ggew.82 AC-2: an untouched prompt that fails to send comes back above the saved draft', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('he sends the prompt as it is and the send fails', async () => {
      sending.held = true;
      await sendPrompt();
      await act(async () => sending.fail());
      await settle();
    });
    Then('the composer holds {string}, a blank line, then {string}', holdsBoth);
    And('he leaves and the draft stored for {string} holds {string}, a blank line, then {string}', leavesAndStored);
  });

  Scenario('mw-06ggew.82 AC-3: an earlier send that fails goes into the saved draft, not onto the untouched prompt', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', opensWithPrefill);
    And('a send of {string} from before fails', async (_c, words: string) => {
      await act(async () => keepFailedWords(draftsRepo.keyFor(undefined, undefined), { body: words, words }, activeAccountDbId()));
      await pause();
    });
    Then('the composer holds {string}', holds);
    And('he leaves and the draft stored for {string} holds {string}, a blank line, then {string}', leavesAndStored);
  });

  const sharesIntoPrompt = async (_c: unknown, shared: string, prefill: string) => {
    setPendingShare({ text: shared, files: [] });
    await opensWithPrefill(_c, prefill);
  };

  Scenario('mw-06ggew.82 AC-4: words shared into a prompt leave the saved draft stored', ({ Given, When, Then, And }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('{string} is shared into a composer opening with {string} already in the box', sharesIntoPrompt);
    Then('the composer holds {string}, a blank line, then {string}', holdsBoth);
    And('he leaves and the draft stored for {string} holds {string}, a blank line, then {string}', leavesAndStored);
  });

  Scenario('mw-06ggew.82: sending a prompt with shared words leaves the saved draft without them', ({ Given, When, And, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('{string} is shared into a composer opening with {string} already in the box', sharesIntoPrompt);
    // the words under the '/name' fail the prompt's check, so he holds the grey Send to send them anyway
    And('he pauses and then sends the prompt as it is', async () => {
      await pause();
      await act(async () => void fireEvent.pointerDown(screen.getByTestId('send-force')));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
      await settle();
    });
    Then('the composer holds {string}', holds);
    When('he leaves', closed);
    Then('the draft stored for {string} is still {string}', storedIsStill);
  });

  Scenario('mw-06ggew.49 AC-3: a prefill still wins over the saved draft', ({ Given, When, Then }) => {
    Given('a draft {string} saved for {string}', givenSavedDraft);
    When('the composer opens with {string} already in the box', async (_c, prefill: string) => {
      render(<Composer thread={undefined} prefill={prefill} />);
      await act(async () => {
        await draftsRepo.get(draftsRepo.keyFor(undefined, undefined));
      });
    });
    Then('the composer holds {string}', async (_c, text: string) => {
      await settle();
      expect(box()).toHaveValue(text);
    });
  });
});
