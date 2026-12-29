// features/steps/kept-hold.steps.tsx — runs features/kept-hold.feature (mw-06ggew.173): he is holding the mic in a
// thread's box and the screen goes away (Back, the key lock). The Composer is the real one over voice-kit's and the
// honest microphone, so what the kit does with the words heard so far is the pinned commit's own.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { installMic } from 'voice-kit/testing/mic';
import { Composer } from '../../src/cockpit/Composer';
import { keepFailedWords } from '../../src/cockpit/useDraft';
import { activeAccountDbId, db } from '../../src/data/db';
import { draftsRepo } from '../../src/data/repositories';

const doubles = vi.hoisted(() => ({ sent: [] as string[] }));

vi.mock('../../src/cockpit/send', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/cockpit/send')>()),
  sendToThread: async (_thread: unknown, body: string) => {
    doubles.sent.push(body);
    return true;
  },
}));

const keyOf = (bead: string) => draftsRepo.keyFor({ bead }, undefined);
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox');

let mic: ReturnType<typeof installMic>;
let heard = '';
let view: ReturnType<typeof render>;

afterAll(() => {
  cleanup();
  mic?.uninstall();
});

const feature = await loadFeature('features/kept-hold.feature');

describeFeature(feature, ({ Scenario, BeforeEachScenario }) => {
  BeforeEachScenario(async () => {
    cleanup();
    mic?.uninstall();
    mic = installMic(window);
    doubles.sent = [];
    heard = '';
    await db.settings.clear();
  });

  async function open(bead: string): Promise<void> {
    view = render(<Composer key="first" thread={{ bead }} />);
    await act(async () => void (await draftsRepo.get(keyOf(bead))));
  }

  /** The bar out and held, its recogniser open. */
  async function hold(): Promise<void> {
    fireEvent.click(screen.getByRole('button', { name: 'Speak a message' }));
    fireEvent.pointerDown(await screen.findByRole('button', { name: 'Hold to talk' }));
    await waitFor(() => expect(mic.recognitions).toHaveLength(1));
    await screen.findByRole('button', { name: 'Release to send' });
  }

  async function holdUntilHeard(): Promise<void> {
    await hold();
    await waitFor(() => {
      const live = screen.getByTestId('live-transcript').textContent ?? '';
      expect(live).not.toBe('Listening…');
      heard = live.trim();
    });
  }

  const goAway = () => cleanup();
  const wordsIn = (text: string) => expect(text.split(heard)).toHaveLength(2);
  const draftIs = async (bead: string, words: string) => waitFor(async () => expect(await draftsRepo.get(keyOf(bead))).toBe(words));
  const nothingSent = () => expect(doubles.sent).toEqual([]);
  const openOne = async (_c: unknown, bead: string) => open(bead);
  const holdSilent = async () => {
    mic.options.silent = Infinity;
    await hold();
  };
  const earlierFails = async (_c: unknown, words: string) => {
    await act(async () => keepFailedWords(keyOf('mw-a'), { body: words, words }, activeAccountDbId()));
  };
  const boxReads = async (_c: unknown, words: string) => waitFor(() => expect(box().value).toBe(words));

  Scenario("mw-06ggew.173 AC-2: words heard in a hold cut off when the screen goes are in that thread's draft, once, and not sent", ({ Given, And, When, Then }) => {
    Given('the composer of thread {string} is open, and thread {string} has the draft {string}', async (_c, bead: string, other: string, words: string) => {
      await draftsRepo.save(keyOf(other), words);
      await open(bead);
    });
    And('he holds the bar until some words are heard', holdUntilHeard);
    When('the screen goes away while he is still holding', goAway);
    And('he opens thread {string} again', openOne);
    Then('the box reads the words he said, once', async () => {
      expect(heard).not.toBe('');
      await waitFor(() => wordsIn(box().value));
      expect(box().value.startsWith(heard)).toBe(true);
    });
    And('the draft of thread {string} is those words', async (_c, bead: string) => {
      expect(box().value).not.toBe('');
      await draftIs(bead, box().value);
    });
    And('nothing was sent', nothingSent);
    And('the draft of thread {string} still reads {string}', async (_c, bead: string, words: string) => draftIs(bead, words));
  });

  Scenario('mw-06ggew.173: words of a cut-off hold go after the words the box was given mid-hold', ({ Given, And, When, Then }) => {
    Given('the composer of thread {string} is open', openOne);
    And('he holds the bar until some words are heard', holdUntilHeard);
    And('an earlier send of {string} fails while he holds', earlierFails);
    When('the screen goes away while he is still holding', goAway);
    And('he opens thread {string} again', openOne);
    Then('the box reads {string} and then the words he said, once', async (_c, before: string) => {
      await waitFor(() => wordsIn(box().value));
      expect(box().value.startsWith(`${before} ${heard}`)).toBe(true);
      expect(box().value.split(before)).toHaveLength(2);
    });
    And('nothing was sent', nothingSent);
  });

  Scenario("mw-06ggew.173: the same thread's box put up again mid-hold shows the words", ({ Given, And, When, Then }) => {
    Given('the composer of thread {string} is open', openOne);
    And('he holds the bar until some words are heard', holdUntilHeard);
    When('the screen is put up again on the same thread while he is still holding', async () => {
      // as App's and Talk's keys do for another message of the same thread: the old box goes and the new one comes in one commit
      await act(async () => view.rerender(<Composer key="second" thread={{ bead: 'mw-a' }} />));
    });
    Then('the box reads the words he said, once', async () => {
      await waitFor(() => wordsIn(box().value));
      expect(box().value.startsWith(heard)).toBe(true);
    });
    And('the draft of thread {string} is those words', async (_c, bead: string) => {
      expect(box().value).not.toBe('');
      await draftIs(bead, box().value);
    });
    And('nothing was sent', nothingSent);
  });

  Scenario('mw-06ggew.173 AC-3: a hold cut off with no words heard leaves no draft where there was none', ({ Given, And, When, Then }) => {
    Given('the composer of thread {string} is open', openOne);
    And('he holds the bar and nothing is heard yet', holdSilent);
    When('the screen goes away while he is still holding', goAway);
    And('he opens thread {string} again', openOne);
    Then('the box is empty', async () => boxReads(undefined, ''));
    And('thread {string} has no draft', async (_c, bead: string) => {
      expect(await draftsRepo.get(keyOf(bead))).toBeFalsy();
    });
    And('nothing was sent', nothingSent);
  });

  Scenario('mw-06ggew.173 AC-3: a hold cut off with no words heard leaves the draft as it was', ({ Given, And, When, Then }) => {
    Given('the composer of thread {string} is open', openOne);
    And('he holds the bar and nothing is heard yet', holdSilent);
    And('an earlier send of {string} fails while he holds', earlierFails);
    When('the screen goes away while he is still holding', goAway);
    And('he opens thread {string} again', openOne);
    Then('the box reads {string}', boxReads);
    And('the draft of thread {string} is {string}', async (_c, bead: string, words: string) => draftIs(bead, words));
    And('nothing was sent', nothingSent);
  });
});
