// features/steps/spoken-send-draft.steps.tsx — runs features/spoken-send-draft.feature (mw-06ggew.31): since voice-kit
// composer 0.9.2 a spoken send leaves what is in the box (a later hold's words, mw-06ggew.28), so Postern's own draft
// of those words must stay too. The kit's Composer is a double that hands the test its props, since when an older
// hold's send lands after a newer hold's words is the kit's own timing, proven by the kit's tests.
// A send the phone fails to keep puts its words back above the box's (mw-06ggew.39).
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import type { ComposerMessage } from 'voice-kit/composer';
import { Composer } from '../../src/cockpit/Composer';
import { db } from '../../src/data/db';
import { draftsRepo } from '../../src/data/repositories';

const doubles = vi.hoisted(() => ({
  kit: undefined as undefined | { text: string; onTextChange: (text: string) => void; onSend: (message: ComposerMessage) => unknown },
  sent: [] as string[],
  fail: false,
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
    await db.settings.clear();
  });

  async function composerHolding(words: string): Promise<void> {
    render(<Composer thread={undefined} />);
    act(() => doubles.kit!.onTextChange(words));
    await waitFor(async () => expect(await draftsRepo.get(KEY)).toBe(words));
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
});
