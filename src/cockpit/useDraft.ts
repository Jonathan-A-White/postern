// src/cockpit/useDraft.ts — what he is typing in a composer survives the lock screen and a reload
// (mw-gq6.250). The door replaces the whole Shell when the key locks, so the composer is unmounted
// and its state is gone: the words are kept on the phone (src/data/repositories/drafts-repo.ts),
// written once he stops typing, and put back when a composer opens on the same channel.
// Words that come from elsewhere (the saved draft, a share, a send that failed) are stacked with
// what the box holds, never dropped for it (mw-06ggew.49). A write the phone refuses is said (mw-06ggew.97).
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { draftsRepo } from '../data/repositories';
import { activeAccountDbId } from '../data/db';
import { currentToasts, toast } from '../ui/toastStore';
import { NOT_SAVED } from '../ui/writeFailed';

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

const DRAFT_NOT_SAVED = `Your draft: ${NOT_SAVED}`;

/** A draft write sent off: a refusal is said in one toast, however many writes are refused while it shows. */
function keeping(write: Promise<unknown>): void {
  void write.catch(() => {
    if (!currentToasts().some((shown) => shown.text === DRAFT_NOT_SAVED)) toast(DRAFT_NOT_SAVED, 'error', 10_000);
  });
}

/** `words` after what is `held`, one space on, as the kit's box takes a later hold's. */
const addWords = (held: string, words: string) => (held.trim() ? `${held.trimEnd()} ${words}` : words);

/** What comes into an open box from elsewhere: a send that failed, words a hold handed back once its own box had gone,
 * or words shared in from another app. */
type Arrival = { failed: FailedWords } | { late: string } | { shared: string };

/** The composers open now, by account and draft key: each takes what arrives into its own box. */
const boxes = new Map<string, (arrival: Arrival) => void>();
const boxKey = (accountId: string, key: string) => `${accountId} ${key}`;

/**
 * For a send that failed after its screen had gone: the words go into the box now open on that draft,
 * or into the draft itself. `accountId` is the account he sent from, noted when he sent.
 */
export function keepFailedWords(key: string, failed: FailedWords, accountId: string): void {
  const box = boxes.get(boxKey(accountId, key));
  if (box) box({ failed });
  else keeping(draftsRepo.change(key, (kept) => putAbove(failed, kept), accountId));
}

/** For words a hold hands back once its composer has gone (mw-06ggew.157): after what is in the box now open on that
 * draft, or in the draft itself. `accountId` is the account he spoke in. */
export function keepLateWords(key: string, words: string, accountId: string): void {
  const box = boxes.get(boxKey(accountId, key));
  if (box) box({ late: words });
  else keeping(draftsRepo.change(key, (kept) => addWords(kept, words), accountId));
}

/** For a spoken send that goes once its composer has gone: the box was saved as he left, so the draft is dropped only
 * while it is still just the words that went. Words put there since stay. */
export function dropSentWords(key: string, words: string, accountId: string): void {
  keeping(draftsRepo.change(key, (kept) => (kept.trim() === words ? '' : kept), accountId));
}

/**
 * Keeps `text` as the draft under `key`. The saved words are put into the box (`setText`) when the
 * composer opens, above whatever is in it by then. A `prefill` (Run on a prompt) is his choice of the moment and is not kept,
 * and it keeps the saved draft off the screen: an empty box or the untouched prefill never removes a draft he was not shown
 * (mw-06ggew.68). Words of his own typed over the prefill are the draft from then on; words the app brings (a failed
 * send, a share) are not his, and go into the hidden draft instead of over it. Once the prefill has been sent untouched,
 * the hidden draft comes into the box, as when the channel opens (mw-06ggew.82).
 * Every write goes to the account that was active when the composer opened.
 * `discard` removes the draft at once: call it when the words have been sent. `resave` writes what the box
 * holds again if the stored draft differs from it: call it when a send failed after a `discard`.
 * `takeShared` puts words shared in from another app under what the box holds.
 */
export function useDraft(
  key: string,
  text: string,
  setText: Dispatch<SetStateAction<string>>,
  prefill?: string,
): { discard: () => void; resave: () => void; takeShared: (words: string) => void } {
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
  // the box as the app left it, with shared words under the prefill: no words of his
  const composed = useRef<string>(undefined);
  // shared words put under the hidden draft: they leave it again if that box is sent
  const lent = useRef('');
  // the prefill has been sent, and the hidden draft is due in the box as soon as that is empty
  const due = useRef(false);
  const [dues, setDues] = useState(0);
  const arrive = useRef<(arrival: Arrival) => void>(() => {});

  // nothing of his is in the box: it is empty, or holds what the app put there
  const noneOfHis = useCallback((words: string) => !words || words === prefill || words === composed.current, [prefill]);

  // changes the draft he has not been shown, without putting it in the box
  const keepHidden = useCallback(
    (next: (kept: string) => string) => {
      stored.current = next(stored.current);
      keeping(draftsRepo.change(key, next, accountId));
    },
    [key, accountId],
  );

  // the hidden draft comes into the box, above what is there by then, and `onto` adds to the two
  const reveal = useCallback(
    (onto: (held: string) => string = (held) => held) => {
      due.current = false;
      unseen.current = false;
      const kept = stored.current;
      // what the box is about to hold: leaving before it is drawn must not save the empty box over the draft
      latest.current = onto(kept);
      setText((held) => onto(stackWords(kept, held)));
    },
    [setText],
  );

  useEffect(() => {
    let current = true;
    let read = false;
    // what arrives before the draft is read waits, so that failed words still land above it
    const waiting: Arrival[] = [];
    const at = boxKey(accountId, key);
    const take = (arrival: Arrival) => {
      const hidden = unseen.current && noneOfHis(latest.current);
      if (!('shared' in arrival)) {
        const onto = (held: string) => ('late' in arrival ? addWords(held, arrival.late) : putAbove(arrival.failed, held));
        if (due.current) reveal(onto);
        else if (hidden) keepHidden(onto);
        else setText(onto);
      } else if (hidden) {
        const { shared } = arrival;
        if (stackWords(stored.current, shared) !== stored.current) lent.current = shared;
        keepHidden((kept) => stackWords(kept, shared));
        composed.current = latest.current = stackWords(latest.current, shared);
        setText(composed.current);
      } else setText((held) => stackWords(held, arrival.shared));
    };
    const receive = (arrival: Arrival) => (read ? take(arrival) : void waiting.push(arrival));
    arrive.current = receive;
    boxes.set(at, receive);
    void draftsRepo.get(key).then((saved) => {
      if (!current) return;
      stored.current = saved ?? '';
      // with no draft there is nothing to hide
      if (!saved) unseen.current = false;
      if (saved && !prefill) setText((held) => stackWords(saved, held));
      read = true;
      waiting.splice(0).forEach(take);
      setLoaded(true);
    });
    return () => {
      current = false;
      if (boxes.get(at) === receive) boxes.delete(at);
      // gone before the draft was read: what was waiting goes into it
      for (const arrival of waiting.splice(0)) {
        if ('failed' in arrival) keepFailedWords(key, arrival.failed, accountId);
        else if ('late' in arrival) keepLateWords(key, arrival.late, accountId);
        else keeping(draftsRepo.change(key, (kept) => stackWords(kept, arrival.shared), accountId));
      }
    };
    // only when it opens: the caller keys the composer by its channel
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // The one rule for what is written and where, for the timed save and the save on leaving: words already stored and an
  // untouched prefill are left alone, and so is a draft he has not seen when the box holds nothing of his.
  const save = useCallback(
    (words: string) => {
      if (words === stored.current || (prefill && words === prefill) || (unseen.current && noneOfHis(words))) return;
      unseen.current = false;
      stored.current = words;
      keeping(draftsRepo.save(key, words, accountId));
    },
    [key, prefill, accountId, noneOfHis],
  );

  useEffect(() => {
    latest.current = text;
    if (!loaded) return;
    // the send empties the box after `discard`: only then does the hidden draft come into it
    if (due.current && !text) return reveal();
    timer.current = setTimeout(() => {
      timer.current = undefined;
      save(text);
    }, DRAFT_SAVE_MS);
    return () => clearTimeout(timer.current);
  }, [text, loaded, save, resaves, reveal, dues]);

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
    // sent from a box that never held his draft: it stays, and comes into the box now that the prefill has gone
    if (unseen.current && noneOfHis(latest.current)) {
      const sent = lent.current;
      if (sent && latest.current === composed.current) {
        lent.current = '';
        keepHidden((kept) => (kept === sent ? '' : kept.endsWith(`\n\n${sent}`) ? kept.slice(0, -(sent.length + 2)) : kept));
      }
      due.current = true;
      setDues((count) => count + 1);
      return;
    }
    unseen.current = false;
    stored.current = '';
    keeping(draftsRepo.save(key, '', accountId));
  }

  function resave() {
    setResaves((count) => count + 1);
  }

  // with no prefill there is no hidden draft, and the words go straight in, before the draft is read too
  const takeShared = useCallback(
    (words: string) => {
      if (prefill) arrive.current({ shared: words });
      else setText((held) => stackWords(held, words));
    },
    [prefill, setText],
  );

  return { discard, resave, takeShared };
}
