// src/cockpit/useDraft.ts — what he is typing in a composer survives the lock screen and a reload
// (mw-gq6.250). The door replaces the whole Shell when the key locks, so the composer is unmounted
// and its state is gone: the words are kept on the phone (src/data/repositories/drafts-repo.ts),
// written once he stops typing, and put back when a composer opens on the same channel.
// Words that come from elsewhere (the saved draft, a share, a send that failed) are stacked with
// what the box holds, never dropped for it (mw-06ggew.49).
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { draftsRepo } from '../data/repositories';
import { activeAccountDbId } from '../data/db';

/** How long after the last keystroke the draft is written. */
export const DRAFT_SAVE_MS = 500;

/** `above`, a blank line, then `below`; only one of them when the other is empty or says the same. */
export function stackWords(above: string, below: string): string {
  if (!below.trim() || below.trim() === above.trim()) return above;
  return above.trim() ? `${above.trimEnd()}\n\n${below}` : below;
}

/** A send the phone could not keep: the `body` that was going (his quote and words) and the `words` as he wrote them. */
export interface FailedWords {
  body: string;
  words: string;
}

/** The failed words go above what is `kept` since; the same words still there are not doubled. */
export function putAbove({ body, words }: FailedWords, kept: string): string {
  return stackWords(body, kept.trim() === words.trim() ? '' : kept);
}

/** The composers open now, by account and draft key: each takes failed words into its own box. */
const boxes = new Map<string, (failed: FailedWords) => void>();
const boxKey = (accountId: string, key: string) => `${accountId} ${key}`;

/**
 * For a send that failed after its screen had gone: the words go into the box now open on that draft,
 * or into the draft itself. `accountId` is the account he sent from, noted when he sent.
 */
export function keepFailedWords(key: string, failed: FailedWords, accountId: string): void {
  const box = boxes.get(boxKey(accountId, key));
  if (box) box(failed);
  else void draftsRepo.change(key, (kept) => putAbove(failed, kept), accountId);
}

/**
 * Keeps `text` as the draft under `key`. The saved words are put into the box (`setText`) when the
 * composer opens, above whatever is in it by then. A `prefill` (Run on a prompt) is his choice of the moment and is not kept,
 * and it keeps the saved draft off the screen: an empty box or the untouched prefill never removes a draft he was not shown
 * (mw-06ggew.68). Words of his own typed over the prefill are the draft from then on.
 * Every write goes to the account that was active when the composer opened.
 * `discard` removes the draft at once: call it when the words have been sent. `resave` writes what the box
 * holds again if the stored draft differs from it: call it when a send failed after a `discard`.
 */
export function useDraft(key: string, text: string, setText: Dispatch<SetStateAction<string>>, prefill?: string): { discard: () => void; resave: () => void } {
  const [loaded, setLoaded] = useState(false);
  const [resaves, setResaves] = useState(0);
  // the account he types in, noted when the composer opens: a switch changes the active one before this composer goes
  const [accountId] = useState(activeAccountDbId);
  // what is stored now, so an unchanged text writes nothing
  const stored = useRef('');
  const latest = useRef(text);
  // a prefill keeps the saved draft off the screen until words of his are written over it
  const unseen = useRef(!!prefill);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let current = true;
    let read = false;
    // failed words that arrive before the draft is read wait, so that they still land above it
    const waiting: FailedWords[] = [];
    const at = boxKey(accountId, key);
    const show = (failed: FailedWords) => setText((held) => putAbove(failed, held));
    const box = (failed: FailedWords) => (read ? show(failed) : void waiting.push(failed));
    boxes.set(at, box);
    void draftsRepo.get(key).then((saved) => {
      if (!current) return;
      stored.current = saved ?? '';
      if (saved && !prefill) setText((held) => stackWords(saved, held));
      waiting.splice(0).forEach(show);
      read = true;
      setLoaded(true);
    });
    return () => {
      current = false;
      if (boxes.get(at) === box) boxes.delete(at);
      // gone before the draft was read: what was waiting goes into it
      for (const failed of waiting.splice(0)) keepFailedWords(key, failed, accountId);
    };
    // only when it opens: the caller keys the composer by its channel
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // nothing of his is in the box: it is empty, or holds the prefill as it came
  const noneOfHis = useCallback((words: string) => !words || words === prefill, [prefill]);

  // The one rule for what is written and where, for the timed save and the save on leaving: words already stored and an
  // untouched prefill are left alone, and so is a draft he has not seen when the box holds nothing of his.
  const save = useCallback(
    (words: string) => {
      if (words === stored.current || (prefill && words === prefill) || (unseen.current && noneOfHis(words))) return;
      unseen.current = false;
      stored.current = words;
      void draftsRepo.save(key, words, accountId);
    },
    [key, prefill, accountId, noneOfHis],
  );

  useEffect(() => {
    latest.current = text;
    if (!loaded) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      save(text);
    }, DRAFT_SAVE_MS);
    return () => clearTimeout(timer.current);
  }, [text, loaded, save, resaves]);

  // leaving inside the window (the lock screen comes up) keeps the words too
  useEffect(
    () => () => {
      if (loaded) save(latest.current);
    },
    [loaded, save],
  );

  function discard() {
    clearTimeout(timer.current);
    timer.current = undefined;
    // sent from a box that never held his draft: it stays
    if (unseen.current && noneOfHis(latest.current)) return;
    unseen.current = false;
    stored.current = '';
    void draftsRepo.save(key, '', accountId);
  }

  function resave() {
    setResaves((count) => count + 1);
  }

  return { discard, resave };
}
