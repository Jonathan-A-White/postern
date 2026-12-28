// features/steps/spoken-send-draft.steps.tsx — runs features/spoken-send-draft.feature (mw-06ggew.31): since voice-kit
// composer 0.9.2 a spoken send leaves what is in the box (a later hold's words, mw-06ggew.28), so Postern's own draft
// of those words must stay too. The kit's Composer is a double that hands the test its props, since when an older
// hold's send lands after a newer hold's words is the kit's own timing, proven by the kit's tests.
// A send the phone fails to keep puts its words back above the box's (mw-06ggew.39).
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import type { ComposerMessage } from 'voice-kit/composer';
import { Composer } from '../../src/cockpit/Composer';
import { NeedCard } from '../../src/cockpit/NeedCard';
import { accountDb, activateAccountDb, db, FIRST_ACCOUNT_ID } from '../../src/data/db';
import { draftsRepo } from '../../src/data/repositories';

const doubles = vi.hoisted(() => ({
  kit: undefined as undefined | { text: string; onTextChange: (text: string) => void; onSend: (message: ComposerMessage) => unknown },
  sent: [] as string[],
  fail: false,
  // a send that is still out: the test fails it when it likes
  later: false,
  failNow: undefined as undefined | (() => void),
}));

vi.mock('voice-kit/composer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('voice-kit/composer')>()),
  Composer: (props: NonNullable<typeof doubles.kit>) => {
    doubles.kit = props;
    return null;
  },
}));
vi.mock('../../src/cockpit/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/cockpit/send')>()),
  sendToThread: async (_thread: unknown, body: string) => {
    if (doubles.later) {
      await new Promise((_resolve, reject) => (doubles.failNow = () => reject(new Error('The phone could not keep the message.'))));
    }
    if (doubles.fail) throw new Error('The phone could not keep the message.');
    doubles.sent.push(body);
    return true;
  },
  // as the real run(): a send that throws is toasted and hands back nothing
  useSend: () => ({ run: async (send: () => Promise<unknown>) => send().catch(() => undefined) }),
}));

const KEY = draftsRepo.keyFor(undefined, undefined);

afterAll(cleanup);

const feature = await loadFeature('features/spoken-send-draft.feature');

describeFeature(feature, ({ Scenario, BeforeEachScenario }) => {
  BeforeEachScenario(async () => {
    cleanup();
    doubles.kit = undefined;
    doubles.sent = [];
    doubles.fail = false;
    doubles.later = false;
    doubles.failNow = undefined;
    activateAccountDb(FIRST_ACCOUNT_ID);
    await db.settings.clear();
    await accountDb('other').settings.clear();
  });

  async function composerHolding(words: string): Promise<void> {
    render(<Composer thread={undefined} />);
    act(() => doubles.kit!.onTextChange(words));
    await waitFor(async () => expect(await draftsRepo.get(KEY)).toBe(words));
  }

  async function sendAndLeave(words: string, emptiesBox: boolean): Promise<void> {
    doubles.later = true;
    await send(words);
    // the kit empties its box after a typed send; a spoken one leaves what is there (voice-kit composer 0.9.2)
    if (emptiesBox) act(() => doubles.kit!.onTextChange(''));
    cleanup();
  }

  async function failTheSend(): Promise<void> {
    await act(async () => {
      doubles.failNow!();
      for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    });
  }

  async function send(words: string): Promise<void> {
    await act(async () => {
      doubles.kit!.onSend({ text: words, files: [] });
    });
  }

  Scenario('AC-1: words a later hold left in the box stay there and stay saved when an earlier hold\'s spoken send goes', ({ Given, When, Then, And }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When("the first hold's spoken send of {string} goes", async (_c, words: string) => send(words));
    Then("the first hold's words are delivered", () => {
      expect(doubles.sent).toEqual(['words of the first hold']);
    });
    And('the box still reads {string}', (_c, words: string) => {
      expect(doubles.kit!.text).toBe(words);
    });
    And('the draft still holds {string}', async (_c, words: string) => {
      expect(await draftsRepo.get(KEY)).toBe(words);
    });
  });

  Scenario("AC-2: a send of the words in the box still drops their draft", ({ Given, When, Then }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When("the send of the box's words {string} goes", async (_c, words: string) => send(words));
    Then('the draft is gone', async () => {
      await waitFor(async () => expect(await draftsRepo.get(KEY)).toBeFalsy());
    });
  });

  Scenario('mw-06ggew.39 AC-1: a failed send puts its words above the other words in the box, and the draft follows', ({ Given, And, When, Then }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    And('the phone will fail to keep the next message', () => {
      doubles.fail = true;
    });
    When("the first hold's spoken send of {string} goes", async (_c, words: string) => send(words));
    Then('the box reads {string}, a blank line, then {string}', async (_c, failed: string, other: string) => {
      await waitFor(() => expect(doubles.kit!.text).toBe(`${failed}\n\n${other}`));
    });
    And('the draft reads the same as the box', async () => {
      await waitFor(async () => expect(await draftsRepo.get(KEY)).toBe(doubles.kit!.text));
    });
  });

  Scenario('mw-06ggew.39 AC-2: a failed send of the words still in the box leaves them there once', ({ Given, And, When, Then }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    And('the phone will fail to keep the next message', () => {
      doubles.fail = true;
    });
    When("the send of the box's words {string} goes", async (_c, words: string) => send(words));
    Then('the box still reads {string}', (_c, words: string) => {
      expect(doubles.kit!.text).toBe(words);
    });
    And('the draft reads the same as the box', async () => {
      await waitFor(async () => expect(await draftsRepo.get(KEY)).toBe(doubles.kit!.text));
    });
  });

  const leaveAndFail = async (_c: unknown, words: string) => {
    await sendAndLeave(words, doubles.kit!.text === words);
    await failTheSend();
  };
  const draftHolds = async (key: string, words: string) => {
    await waitFor(async () => expect(await draftsRepo.get(key)).toBe(words));
  };

  Scenario('mw-06ggew.50 AC-2: a send that fails after he has left the screen keeps its words in the draft', ({ Given, When, Then }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When('he sends {string} and leaves the screen before it fails', leaveAndFail);
    Then('the draft holds {string}', async (_c, words: string) => draftHolds(KEY, words));
  });

  Scenario('mw-06ggew.50 AC-2: its words go above the ones kept in the draft since', ({ Given, When, Then }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When('he sends {string} and leaves the screen before it fails', leaveAndFail);
    Then('the draft holds {string}, a blank line, then {string}', async (_c, failed: string, other: string) => draftHolds(KEY, `${failed}\n\n${other}`));
  });

  Scenario('mw-06ggew.50: a composer open on the channel again shows the words above its own', ({ Given, When, Then, And }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When('he sends {string}, leaves, opens the channel again, types {string} and then it fails', async (_c, words: string, typed: string) => {
      await sendAndLeave(words, true);
      render(<Composer thread={undefined} />);
      await act(async () => {
        await draftsRepo.get(KEY);
      });
      act(() => doubles.kit!.onTextChange(typed));
      await failTheSend();
    });
    Then('the box reads {string}, a blank line, then {string}', async (_c, failed: string, other: string) => {
      await waitFor(() => expect(doubles.kit!.text).toBe(`${failed}\n\n${other}`));
    });
    And('the draft reads the same as the box', async () => draftHolds(KEY, doubles.kit!.text));
  });

  Scenario('mw-06ggew.50: a composer opened again that has not read its draft yet keeps both', ({ Given, When, Then, And }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When('he sends {string}, leaves, and it fails while the channel is opening again', async (_c, words: string) => {
      await sendAndLeave(words, false);
      const saved = await draftsRepo.get(KEY);
      let release = () => {};
      const get = vi.spyOn(draftsRepo, 'get').mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve(saved))));
      render(<Composer thread={undefined} />);
      await failTheSend();
      await act(async () => release());
      get.mockRestore();
    });
    Then('the box reads {string}, a blank line, then {string}', async (_c, failed: string, other: string) => {
      await waitFor(() => expect(doubles.kit!.text).toBe(`${failed}\n\n${other}`));
    });
    And('the draft reads the same as the box', async () => draftHolds(KEY, doubles.kit!.text));
  });

  Scenario("mw-06ggew.50: a reply's words go into the reply's own draft", ({ Given, When, Then, And }) => {
    Given('a reply composer under {string} with {string} in the box, saved as its draft', async (_c, re: string, words: string) => {
      render(<Composer thread={undefined} re={re} />);
      act(() => doubles.kit!.onTextChange(words));
      await draftHolds(draftsRepo.keyFor(undefined, re), words);
    });
    When('he sends {string} and leaves the screen before it fails', leaveAndFail);
    Then('the draft of the reply under {string} holds {string}', async (_c, re: string, words: string) => draftHolds(draftsRepo.keyFor(undefined, re), words));
    And('the channel has no draft', async () => {
      expect(await draftsRepo.get(KEY)).toBeUndefined();
    });
  });

  Scenario('mw-06ggew.50: after he has switched account the words stay in the account he sent from', ({ Given, When, Then, And }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When('he sends {string}, leaves for another account, and then it fails', async (_c, words: string) => {
      await sendAndLeave(words, true);
      activateAccountDb('other');
      await failTheSend();
    });
    Then('the other account has no draft', async () => {
      expect(await draftsRepo.get(KEY)).toBeUndefined();
    });
    And("the first account's draft holds {string}", async (_c, words: string) => {
      activateAccountDb(FIRST_ACCOUNT_ID);
      await draftHolds(KEY, words);
    });
  });

  Scenario('mw-06ggew.157: words a hold hands back after he has left the screen go into the draft under what is there', ({ Given, When, Then }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When('he leaves the screen and then the hold hands the box back as {string}', (_c, box: string) => {
      const { onTextChange } = doubles.kit!;
      cleanup();
      act(() => onTextChange(box));
    });
    Then('the draft holds {string}', async (_c, words: string) => draftHolds(KEY, words));
  });

  Scenario('mw-06ggew.157: a spoken send that goes after he has left keeps what he typed there since', ({ Given, When, Then }) => {
    Given("a channel's composer with {string} in the box, saved as its draft", async (_c, words: string) => composerHolding(words));
    When('he leaves the screen, types {string} there, and then the spoken send of {string} goes', async (_c, typed: string, words: string) => {
      const { onSend } = doubles.kit!;
      cleanup();
      await draftsRepo.save(KEY, typed);
      await act(async () => void onSend({ text: words, files: [] }));
      expect(doubles.sent).toEqual([words]);
    });
    Then('the draft holds {string}', async (_c, words: string) => draftHolds(KEY, words));
  });

  Scenario("mw-06ggew.49: a reply from a Needs card that fails after he has left goes into the thread's draft", ({ Given, When, Then }) => {
    Given('a Needs card for bead {string} with {string} typed as his reply', async (_c, bead: string, words: string) => {
      render(<NeedCard need={{ kind: 'alarm', bead, epic: '', title: 'Something', since: new Date().toISOString(), text: 'It broke.', recommended: '', options: [], blocks: 0, steps: [] }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Your reply' }), { target: { value: words } });
    });
    When('he sends it and leaves the screen before it fails', async () => {
      doubles.later = true;
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Send' }));
      });
      cleanup();
      await failTheSend();
    });
    Then('the draft of the bead {string} holds {string}', async (_c, bead: string, words: string) => draftHolds(draftsRepo.keyFor({ bead }, undefined), words));
  });
});
