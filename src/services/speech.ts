// src/services/speech.ts — mw-tfne4.6's Play control: reads a message or question aloud with the phone's own
// speechSynthesis. The engine (sentence queue, Pause/Resume/Restart/Stop that keep the place, the language and voice of
// each utterance) is voice-kit's packages/speech (mw-m7v5kc.2); this file is what is Postern's own: the Talk line's key,
// a bead id said as its title and a range said with 'to' (spokenRange.ts). Nothing here reaches the network — the text is
// only ever spoken locally.
import { useSyncExternalStore } from 'react';
import { isSupported, speak as speakAloud, stop, type SpeakOptions as KitSpeakOptions } from 'voice-kit/speech';
import { BEAD_ID, WORD_CHAR } from '../markdown/beadLinks';
import { getActiveAccount, onAccountChange, onAccountLeaving } from './accounts';
import { sayRanges } from './spokenRange';

export {
  getSpeech,
  isPausedOn,
  isSpeaking,
  isSupported,
  pause,
  readingLang,
  restart,
  resume,
  sentencesOf,
  stop,
  subscribe,
  VOICES_WAIT_MS,
  whenDone,
  type SpeechState,
  type SpeechStatus,
} from 'voice-kit/speech';

// What is spoken is not what is shown (mw-gq6.223): a bead id reads aloud letter by letter
// and a bare URL is noise on a train, so both are changed before speaking; the screen keeps
// its chips. A bead id is spoken as its title's short form when a lookup knows the title
// (mw-gq6.224) and is dropped when it does not. The dash of a range is said as 'to', or the
// voice says 'minus' (mw-uwh2gc9). A text with none of these is returned as it came.
const URL_RE = /https?:\/\/[^\s<>()[\]]+/g;

/** Bead id -> full title, as a plain object or a Map. */
export type TitleLookup = Readonly<Record<string, string>> | ReadonlyMap<string, string>;

const SHORT_TITLE_WORDS = 8;
const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** A title as it is said: bracket tags dropped, cut at the first ': ' (when two words stay), else 8 words. */
export function shortTitle(title: string): string {
  const bare = title.replace(/^(?:\s*\[[^\]]*\])+/, '').trim();
  const colon = bare.indexOf(': ');
  const head = colon >= 0 ? bare.slice(0, colon) : '';
  const cut = wordCount(head) >= 2 ? head : bare.split(/\s+/).slice(0, SHORT_TITLE_WORDS).join(' ');
  return cut.replace(/[.,;:\s]+$/, '');
}

function titleOf(titles: TitleLookup | undefined, id: string): string {
  if (!titles) return '';
  const found = titles instanceof Map ? titles.get(id) : (titles as Readonly<Record<string, string>>)[id];
  return typeof found === 'string' ? shortTitle(found) : '';
}

export function speechText(text: string, titles?: TitleLookup): string {
  let changed = false;
  let out = text.replace(new RegExp(BEAD_ID.source, 'g'), (match: string, offset: number) => {
    if (offset > 0 && WORD_CHAR.test(text[offset - 1])) return match;
    changed = true;
    return titleOf(titles, match);
  });
  out = out.replace(URL_RE, (match: string) => {
    changed = true;
    return /[.,;:!?]+$/.exec(match)?.[0] ?? '';
  });
  if (!changed) return sayRanges(text);
  // Ranges after the ids, so one in a bead's title is said too.
  return sayRanges(out)
    .replace(/[([{][ \t]*[)\]}]/g, '') // brackets left empty
    .replace(/,[ \t]*(?:,[ \t]*)+/g, ', ') // 'a, , b' from two ids in a row
    .replace(/([:;(])[ \t]*,[ \t]*/g, '$1 ') // 'Running: , x' from a dropped first id
    .replace(/^[ \t]*,[ \t]*/gm, '') // a comma left at the start of a line
    .replace(/[ \t]+([,.;:!?])/g, '$1') // space left before punctuation
    .replace(/[:;,]+([ \t]*[.!?])/g, '$1') // 'Running now:.' -> 'Running now.'
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .trim();
}

export interface SpeakOptions extends Omit<KitSpeakOptions, 'prepare'> {
  /** Bead titles, so an id is said as its title (mw-gq6.224). */
  titles?: TitleLookup;
}

/** The key the Talk line speaks the Mayor's answer under: the Talk line draws that speech's bar itself, since its buttons also steer the line. */
export const TALK_ANSWER_KEY = 'talk-answer';

// Why a voice stayed silent (mw-lcirxg). The engine drops the error of an utterance the phone could not speak ('audio-busy',
// 'not-allowed', 'synthesis-failed'…), so a failed read looked like a spoken one. Each utterance is handed to the synthesiser
// through its speak(); that is wrapped here to listen for the utterance's error event and keep the name under the key of the
// speech that was started. 'interrupted' and 'canceled' are our own cancel() (a Stop, a newer speech), never a failure.
export interface SpeechFailure {
  key: string | null;
  error: string;
}

const NOT_FAILURES = new Set(['interrupted', 'canceled']);
const failureListeners = new Set<() => void>();
let failure: SpeechFailure | null = null;
let startedKey: string | null = null;
const wrapped = new WeakMap<object, unknown>();

function setFailure(next: SpeechFailure | null): void {
  if (failure === null && next === null) return;
  failure = next;
  for (const listener of [...failureListeners]) listener();
}

/** Wraps the synthesiser's speak() once (again if something replaced it), so an utterance's error is noticed. */
function watchErrors(synth: SpeechSynthesis): void {
  if (wrapped.get(synth) === synth.speak) return;
  const original = synth.speak;
  const watching = function (this: SpeechSynthesis, utterance: SpeechSynthesisUtterance): void {
    const key = startedKey;
    utterance.addEventListener('error', (event) => {
      const error = (event as SpeechSynthesisErrorEvent).error ?? 'unknown';
      if (!NOT_FAILURES.has(error) && key === startedKey) setFailure({ key, error });
    });
    original.call(this, utterance);
  };
  synth.speak = watching;
  wrapped.set(synth, watching);
}

/** The name of the error the phone's voice gave for the speech started under `key` ('audio-busy'), or null while it has not failed. */
export function speechFailure(key: string): string | null {
  return failure?.key === key ? failure.error : null;
}

/** speechFailure(key) for a component: re-reads when a speech fails or a new one starts. */
export function useSpeechFailure(key: string): string | null {
  return useSyncExternalStore(
    (listener) => {
      failureListeners.add(listener);
      return () => {
        failureListeners.delete(listener);
      };
    },
    () => speechFailure(key),
  );
}

// One account's words are never read out, or offered by the reading bar, under another (mw-06ggew.85): a switch stops the
// reading, playing or paused, as his Stop does. Stopped again once the account has changed, for what began to be read while
// the switch still waited for the old account's other work.
let readFor = getActiveAccount().id;
onAccountLeaving(() => stop());
onAccountChange(() => {
  if (getActiveAccount().id !== readFor) stop();
});

/** Cancels any speech, then speaks `text` in the phone's language, its bead ids, links and ranges changed into what is said. A voice that fails shows under `options.key` (useSpeechFailure). */
export function speak(text: string, options: SpeakOptions = {}): void {
  const { titles, ...rest } = options;
  startedKey = rest.key ?? null;
  readFor = getActiveAccount().id;
  setFailure(null);
  if (isSupported()) watchErrors(window.speechSynthesis);
  speakAloud(text, { ...rest, prepare: (shown) => speechText(shown, titles) });
}
