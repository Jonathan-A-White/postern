// src/cockpit/useLateWords.ts — what a hold hands a composer that has gone (mw-06ggew.157). With Send by button, or while
// sending is blocked, the kit keeps a hold's words in the box, and its recogniser can answer after he has left the screen:
// what is new in the box then goes into the draft, and its voice note, which no draft holds, is said to be lost.
// A hold still held when the screen goes (Back, the key lock) comes the same way (mw-06ggew.173): the kit keeps its words
// and drops its recording, so whatever Me says about Send, they wait in the draft unsent and no line about a note is said.
import { useRef } from 'react';
import { DEFAULT_LABELS } from 'voice-kit/composer';
import { useAlive } from 'pwa-kit/alive';
import { toast } from '../ui/toastStore';
import { keepLateWords } from './useDraft';

export const NOTE_NOT_KEPT = 'Your words are kept in the message box. The voice recording was not kept.';

export function useLateWords({ draftKey, accountId, text, setText, prefill }: { draftKey: string; accountId: string; text: string; setText: (next: string) => void; prefill?: string }) {
  const alive = useAlive();
  // The box as the kit left it after he had gone, and whether it holds a recording it has not put anywhere yet.
  const leftBox = useRef<string>(undefined);
  const noted = useRef(false);

  return {
    /** The kit's words, the whole box each time. */
    changeText(next: string): void {
      if (alive()) {
        noted.current = false;
        return setText(next);
      }
      const held = (leftBox.current ?? text).trim();
      leftBox.current = next;
      // an untouched prefill is not in the draft: it goes there with the words said over it
      const added = held && held !== prefill?.trim() && next.startsWith(`${held} `) ? next.slice(held.length + 1) : next;
      if (!added.trim()) return;
      // once React is done: a box put up on this draft in the same commit that took this one away is then open to take them
      queueMicrotask(() => keepLateWords(draftKey, added, accountId));
      if (noted.current) toast(NOTE_NOT_KEPT, 'error', 10_000);
      noted.current = false;
    },
    /** A file the composer takes. The kit asks this of a hold's recording, under this name, before it puts it anywhere. */
    takes(name: string): void {
      if (name === DEFAULT_LABELS.voiceNote) noted.current = true;
    },
    /** A message went, and any recording with it. */
    sent(): void {
      noted.current = false;
    },
  };
}
