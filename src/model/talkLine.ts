// src/model/talkLine.ts — the Talk line (docs/protocol.md §20) as a pure state
// machine: idle, listening (the button is held), sending, waiting (his turn is
// sent, the Mayor has not answered), speaking, then idle again. A screen feeds it
// events and does what the state asks (record, send `outgoing`, speak
// `speaking`); the machine itself touches nothing. A talk is one run of turns under
// one id; the model he picked lasts as long as the talk does.

import type { Attachment } from '../services/threads';

/** The turn plaintext of §20: what `ct` seals. */
export type TalkRole = 'turn' | 'answer' | 'holding' | 'end';

export interface TalkTurn {
  talk: { id: string; turn: number };
  text: string;
  role: TalkRole;
  /** The model the Mayor's answers should use from this turn on, or the one that answered. */
  model?: string;
  /** True on a turn whose previous answer he cut off before it finished speaking. */
  cut?: boolean;
  /** Bead ids an answer points at: shown as chips under its text, never spoken. */
  links?: string[];
  /** What the talk is about: carried on the first turn only. */
  about?: TalkAbout;
  /** The files that go with a turn of his, in §8's shape and the order he chose them: one is `attachment`, two or more `attachments`, never both. Uploaded before the turn is delivered. */
  attachment?: Attachment;
  attachments?: Attachment[];
  /** On a turn of his too long for one record: this record is part `part` of `parts` (1-based), the words in order; absent on a turn sent whole. */
  part?: number;
  parts?: number;
}

/** A picture or file chosen for the next turn, on the phone: the bytes to upload (a picture as JPEG), and a local preview of a picture to show in the thumbnail and the bubble. */
export interface TalkPicture {
  name: string;
  type: string;
  bytes: Uint8Array;
  preview?: string;
}

/** What a talk is about (§20): a bead, a channel (its thread key) or a saved prompt (its name), with a title to show and say. */
export interface TalkAbout {
  kind: 'bead' | 'channel' | 'prompt';
  id: string;
  title: string;
}

export const ABOUT_KINDS: TalkAbout['kind'][] = ['bead', 'channel', 'prompt'];

/** What the line says aloud. */
export interface Speaking {
  text: string;
  holding: boolean;
  links?: string[];
  unspoken?: boolean;
  turn?: number;
}

export type TalkPhase = 'idle' | 'listening' | 'sending' | 'waiting' | 'speaking';

export interface TalkLineState {
  phase: TalkPhase;
  /** The current talk: its id and the number of the last turn he made (or is making). */
  talk?: { id: string; turn: number };
  /** What the talk is about, until he clears it: the talk's first turn carries it. */
  about?: TalkAbout;
  /** The model chosen for this talk; absent means the Mayor's own choice. */
  model?: string;
  /** The model the last answer says it came from. */
  answeredBy?: string;
  /** His last answer was cut off: the next turn says so. */
  cutPending: boolean;
  /** The pictures and files chosen for his next turn, in the order chosen, until they go with a turn or he removes them (at most MAX_TALK_FILES). */
  pictures: TalkPicture[];
  /** The turn waiting to be sent, while `sending`, and the files that go with it. */
  outgoing?: TalkTurn;
  outgoingPictures?: TalkPicture[];
  /** When his turn went out (ms), while `waiting`; a holding answer does not reset it. */
  sentAt?: number;
  /** The wait has gone on past TALK_THINKING_MS with the Mayor here, so the screen says he is thinking. */
  thinking?: boolean;
  /** The Mayor was here (his wait connected) when the turn went out or at any tick since; away it waits only TALK_AWAY_TIMEOUT_MS. */
  mayorHere?: boolean;
  /** What is being spoken; `holding` ones are followed by the real answer. */
  speaking?: Speaking;
  /**
   * A real answer a hold paused (mw-q6n8m0.9): not heard until it plays to its end or he stops it. The speech keeps the
   * sentence reached; `resume` speaks on from it. A new question, Stop, End or a newer answer ends it.
   */
  paused?: Speaking;
  /** Why the line went back to idle without an answer. */
  error?: string;
  /** The turn that failed to send, kept with his words so `retry` can send it again. */
  unsent?: TalkTurn;
  unsentPictures?: TalkPicture[];
}

export type TalkLineEvent =
  | { type: 'hold'; talkId: string }
  | { type: 'release'; text: string }
  /** He chose a picture or file (it joins the ones already chosen) or took the `index`th one away. */
  | { type: 'attach'; picture: TalkPicture }
  | { type: 'detach'; index: number }
  /** Send with files chosen and nothing said: a turn with empty text and the files. */
  | { type: 'sendPicture'; talkId: string }
  | { type: 'cancel' }
  /** `recorded`: Ideas only is on, so the turn is kept for later and the line does not wait for an answer (words as shown under the turn). */
  | { type: 'sent'; at: number; here?: boolean; recorded?: string }
  | { type: 'sendFailed'; message?: string }
  /** A turn he made on a line he had left is in the outbox: the line now open on that talk takes it in, once (mw-06ggew.157). */
  | { type: 'left'; turn: TalkTurn; pictures: TalkPicture[]; at: number; here?: boolean; recorded?: string }
  | { type: 'retry' }
  | { type: 'incoming'; turn: TalkTurn; hidden?: boolean }
  | { type: 'visible' }
  | { type: 'spoken' }
  | { type: 'cut' }
  | { type: 'resume' }
  | { type: 'tick'; now: number; here?: boolean }
  | { type: 'setModel'; model?: string }
  | { type: 'setAbout'; about?: TalkAbout }
  | { type: 'end' };

/** What the Talk line's button says while his turn goes out, and while it waits for the Mayor's answer (the screen's words, so a caller can say them too). */
export const TALK_SENDING_WORDS = 'Sending…';
export const TALK_WAITING_WORDS = 'Waiting for the Mayor…';
/** What a new turn is told while the line cannot take it (the screen's words), or undefined when it can. */
export function busyWords(phase: TalkPhase): string | undefined {
  if (phase === 'sending') return TALK_SENDING_WORDS;
  if (phase === 'waiting') return TALK_WAITING_WORDS;
  if (phase === 'listening') return 'Listening…';
  return undefined;
}

/** How long a wait goes on before the screen says 'The Mayor is thinking…'. */
export const TALK_THINKING_MS = 8_000;
/** How long the line waits for an answer while the Mayor is here; his answers take 20-40 s (mw-j0f2d.30), so this is generous. */
export const TALK_TIMEOUT_MS = 90_000;
/** How long it waits while he is away (or not known to be here): nobody is reading, so it says so sooner; never under a minute, since an answer 12 s after a turn was lost to a 30 s window (mw-am3yjh.5). */
export const TALK_AWAY_TIMEOUT_MS = 60_000;
/** A talk whose newest row is older than this is over, even if he never tapped End: it is not reopened as the open talk (mw-1ox07o.1). */
export const TALK_STALE_MS = 30 * 60_000;
/** What the line says once its wait window is over: the Mayor's answer may still be on its way, and plays when it lands. */
export const NO_ANSWER_IN_TIME = 'The Mayor has not answered yet. If it lands, it will play.';
/** A turn is queued on the phone and sent when a backend answers; this is what he is told only if the phone itself cannot keep it. */
export const NOT_KEPT = 'Could not keep that on this phone. Try again.';

/**
 * The most of one turn's words the line sends, as the bytes the text takes inside the turn's
 * JSON (an escaped quote counts two). A record's payload may be at most 10,240 bytes
 * (spell-forge-bsv's encodeRecordScript throws past it, which was the send failure of
 * mw-j0f2d.15): the envelope, the BRC-78 header and base64 leave room for about 7,250 bytes
 * of turn JSON, whose own fields take a hundred and some. 7,000 keeps a margin; it is about
 * 1,100 spoken words, several minutes of talk. A turn over it goes as several records (turnRecords), none cut.
 */
export const TURN_TEXT_MAX_BYTES = 7_000;

/** What one file takes inside the turn's JSON (the `attachment` object: a 64-character hash, a size, a type and a name), with room for a long name: part 1 of his words is cut this much sooner for each file that goes with them. */
export const ATTACHMENT_ROOM_BYTES = 600;

/** The most files one turn carries: past this many the sealed record would have no room left for his words. */
export const MAX_TALK_FILES = 10;

const CUT_MARK = '...';

/** The bytes `ch` takes inside a JSON string. */
function jsonBytes(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (ch === '"' || ch === '\\') return 2;
  if (code < 0x20) return code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code >= 0xd800 && code <= 0xdfff) return 6; // a lone surrogate is written \uXXXX
  return code < 0x10000 ? 3 : 4;
}

/** `text` as it is when it fits `maxBytes` (as JSON writes it), otherwise cut there, on a whole character, and ended with "...". */
export function capText(text: string, maxBytes: number): string {
  let size = 0;
  for (const ch of text) size += jsonBytes(ch);
  if (size <= maxBytes) return text;
  const room = maxBytes - CUT_MARK.length;
  let kept = '';
  size = 0;
  for (const ch of text) {
    size += jsonBytes(ch);
    if (size > room) break;
    kept += ch;
  }
  return kept.trimEnd() + CUT_MARK;
}

/** How far back from a part's end its break may move to land after a space, so a part does not end mid-word. */
const BREAK_LOOKBACK = 200;

/**
 * `text` as pieces that each fit their cap (as JSON writes them; the first piece's is `firstMax`, the rest's `max`),
 * cut on whole characters, after a space where one is near the end of a piece. The pieces joined are `text`.
 */
export function splitText(text: string, firstMax: number, max: number): string[] {
  const chars = [...text];
  const pieces: string[] = [];
  let start = 0;
  while (start < chars.length) {
    const room = pieces.length === 0 ? firstMax : max;
    let size = 0;
    let end = start;
    while (end < chars.length && size + jsonBytes(chars[end]) <= room) size += jsonBytes(chars[end++]);
    if (end < chars.length) {
      // Cut after the last space or newline within the lookback, when there is one.
      for (let at = end; at > Math.max(start, end - BREAK_LOOKBACK); at--) {
        if (/\s/.test(chars[at - 1])) {
          end = at;
          break;
        }
      }
    }
    if (end === start) end = start + 1; // a cap smaller than one character cannot happen; never loop on it
    pieces.push(chars.slice(start, end).join(''));
    start = end;
  }
  return pieces.length ? pieces : [''];
}

/**
 * The records a turn of his goes as (docs/protocol.md §20): one when its words fit the cap, otherwise several of the same
 * talk and turn, `part` k of `parts` n, in order, each within the cap and none cut. The files, model, cut mark and about
 * go on part 1 only, so part 1's words are ATTACHMENT_ROOM_BYTES shorter for each of the `files` that go with the turn.
 */
export function turnRecords(turn: TalkTurn, files: number): TalkTurn[] {
  const firstMax = TURN_TEXT_MAX_BYTES - ATTACHMENT_ROOM_BYTES * files;
  const pieces = splitText(turn.text, firstMax, TURN_TEXT_MAX_BYTES);
  if (pieces.length === 1) return [turn];
  return pieces.map((text, index) => {
    const { model, cut, about, links, attachment, attachments, ...rest } = turn;
    const first = index === 0 ? { ...(model ? { model } : {}), ...(cut ? { cut } : {}), ...(about ? { about } : {}), ...(links ? { links } : {}), ...(attachment ? { attachment } : {}), ...(attachments ? { attachments } : {}) } : {};
    return { ...rest, ...first, text, part: index + 1, parts: pieces.length };
  });
}

export const initialTalkLine: TalkLineState = { phase: 'idle', cutPending: false, pictures: [] };

function idle(state: TalkLineState, patch: Partial<TalkLineState> = {}): TalkLineState {
  return {
    phase: 'idle',
    talk: state.talk,
    model: state.model,
    about: state.about,
    answeredBy: state.answeredBy,
    cutPending: state.cutPending,
    paused: state.paused,
    pictures: state.pictures,
    ...patch,
  };
}

const linksOf = (turn: TalkTurn): { links?: string[] } => (turn.links?.length ? { links: turn.links } : {});

/**
 * The Mayor's real answer to a turn of this talk that the line is not waiting on: one to a turn before the one the
 * line is on (it came after he went on, mw-am3yjh.5), or to the line's own turn when that wait is over: he held the
 * button again after the give-up, or let go with no words, or cut the wait (mw-am3yjh.6). The line plays it when it
 * is free and the screen's log shows it otherwise; neither drops it. An answer to the turn being sent is not late: it
 * comes before the line knows his turn went out, and waits for that.
 */
export function isLateAnswer(state: TalkLineState, turn: TalkTurn): boolean {
  if (turn.role !== 'answer' || state.talk === undefined || turn.talk.id !== state.talk.id) return false;
  if (turn.talk.turn < state.talk.turn) return true;
  return turn.talk.turn === state.talk.turn && !isAnswering(state) && state.phase !== 'sending';
}

/** Whether the line is in a state that an answer to its own turn is the answer it wants: waiting, having just given up, or on a holding answer. */
function isAnswering(state: TalkLineState): boolean {
  return state.phase === 'waiting' || (state.phase === 'idle' && state.error === NO_ANSWER_IN_TIME) || (state.phase === 'speaking' && state.speaking?.holding === true);
}

function incoming(state: TalkLineState, turn: TalkTurn, hidden: boolean): TalkLineState {
  if (!state.talk || turn.talk.id !== state.talk.id) return state;
  if (turn.role === 'end') return talkLine(state, { type: 'end' });
  // A late answer is played at once when the line is free; while he is holding the button, sending or waiting on a newer turn it is left to the screen's log (marked not heard).
  if (isLateAnswer(state, turn)) {
    if (state.phase !== 'idle') return state;
    return { ...state, phase: 'speaking', speaking: { text: turn.text, holding: false, turn: turn.talk.turn, ...linksOf(turn), ...(hidden ? { unspoken: true } : {}) }, paused: undefined, answeredBy: turn.model ?? state.answeredBy, error: undefined, thinking: undefined };
  }
  if (turn.talk.turn !== state.talk.turn) return state;
  // An answer that comes after the line gave up still replaces the give-up line.
  const gaveUp = state.phase === 'idle' && state.error === NO_ANSWER_IN_TIME;
  const answering = state.phase === 'waiting' || gaveUp || (state.phase === 'speaking' && state.speaking?.holding === true);
  // Android suspends the voice of a page he has left: an answer that comes then waits, unspoken, for him to return.
  if (turn.role === 'answer' && answering) {
    return { ...state, phase: 'speaking', speaking: { text: turn.text, holding: false, ...linksOf(turn), ...(hidden ? { unspoken: true } : {}) }, answeredBy: turn.model ?? state.answeredBy, error: undefined, thinking: undefined };
  }
  if (turn.role === 'holding' && state.phase === 'waiting' && !hidden) {
    return { ...state, phase: 'speaking', speaking: { text: turn.text, holding: true, ...linksOf(turn) }, answeredBy: turn.model ?? state.answeredBy };
  }
  return state;
}

/** The next state for `event`; an event that means nothing in `state` returns `state` itself. */
export function talkLine(state: TalkLineState, event: TalkLineEvent): TalkLineState {
  switch (event.type) {
    case 'hold': {
      if (state.phase === 'waiting' || state.phase === 'sending' || state.phase === 'listening') return state;
      // Holding the button over a real answer being spoken pauses it, for Resume; over a holding answer or one
      // not yet spoken it cuts it off.
      const pausing = state.phase === 'speaking' && state.speaking !== undefined && !state.speaking.holding && !state.speaking.unspoken;
      const cutPending = state.cutPending || (state.phase === 'speaking' && !pausing);
      // Speaking again gives up the turn that failed: its number goes back to him.
      const base = state.unsent ? { ...state, talk: state.unsent.talk.turn > 1 ? { id: state.unsent.talk.id, turn: state.unsent.talk.turn - 1 } : undefined, unsent: undefined, unsentPictures: undefined, pictures: [...(state.unsentPictures ?? []), ...state.pictures].slice(0, MAX_TALK_FILES) } : state;
      return { ...base, phase: 'listening', talk: base.talk ?? { id: event.talkId, turn: 0 }, cutPending, speaking: undefined, paused: pausing ? state.speaking : state.paused, error: undefined };
    }
    case 'release': {
      if (state.phase !== 'listening' || !state.talk) return state;
      const text = event.text.trim();
      if (!text && state.pictures.length === 0) return idle(state, { talk: state.talk.turn > 0 ? state.talk : undefined });
      const talk = { id: state.talk.id, turn: state.talk.turn + 1 };
      const about = talk.turn === 1 ? state.about : undefined;
      const outgoing: TalkTurn = { talk, text, role: 'turn', ...(state.model ? { model: state.model } : {}), ...(state.cutPending || state.paused ? { cut: true } : {}), ...(about ? { about } : {}) };
      return { ...state, phase: 'sending', talk, outgoing, outgoingPictures: state.pictures, pictures: [], paused: undefined };
    }
    case 'attach':
      return state.pictures.length >= MAX_TALK_FILES ? state : { ...state, pictures: [...state.pictures, event.picture] };
    case 'detach':
      return event.index >= 0 && event.index < state.pictures.length ? { ...state, pictures: state.pictures.filter((_, at) => at !== event.index) } : state;
    case 'sendPicture': {
      if (state.pictures.length === 0 || state.phase === 'listening') return state;
      const held = talkLine(state, { type: 'hold', talkId: event.talkId });
      return held.phase === 'listening' ? talkLine(held, { type: 'release', text: '' }) : state;
    }
    case 'cancel':
      if (state.phase !== 'listening') return state;
      return idle(state, { talk: state.talk && state.talk.turn > 0 ? state.talk : undefined });
    case 'sent':
      if (state.phase !== 'sending') return state;
      // Ideas only: the turn is recorded for after the mode ends, so there is no answer to wait for; the line is free for the next one.
      if (event.recorded !== undefined) return idle(state, { cutPending: false });
      return { ...state, phase: 'waiting', outgoing: undefined, outgoingPictures: undefined, unsent: undefined, unsentPictures: undefined, sentAt: event.at, thinking: false, mayorHere: event.here === true, cutPending: false };
    case 'sendFailed': {
      // His words stay: `retry` sends this very turn again, under the same number.
      if (state.phase !== 'sending' || !state.talk || !state.outgoing) return state;
      return idle(state, { unsent: state.outgoing, unsentPictures: state.outgoingPictures, error: event.message ?? NOT_KEPT });
    }
    case 'left': {
      const { talk } = event.turn;
      // Another talk, or a turn the line already has (read back from the stored rows): not taken.
      if (state.talk ? state.talk.id !== talk.id || state.talk.turn >= talk.turn : talk.turn !== 1) return state;
      // A line at something else (an answer being spoken, a hold) goes on; it only learns that the number is used.
      // An answer it holds keeps its own turn.
      const own = (speaking?: Speaking) => speaking && { ...speaking, turn: speaking.turn ?? state.talk?.turn };
      if (state.phase !== 'idle' || event.recorded !== undefined) return { ...state, talk, speaking: own(state.speaking), paused: own(state.paused) };
      return { ...state, talk, phase: 'waiting', sentAt: event.at, thinking: false, mayorHere: event.here === true, paused: undefined, error: undefined, unsent: undefined, unsentPictures: undefined, cutPending: false };
    }
    case 'retry':
      if (state.phase !== 'idle' || !state.unsent) return state;
      return { ...state, phase: 'sending', outgoing: { ...state.unsent }, outgoingPictures: state.unsentPictures, unsent: undefined, unsentPictures: undefined, error: undefined };
    case 'incoming':
      return incoming(state, event.turn, event.hidden === true);
    case 'visible':
      if (state.phase !== 'speaking' || !state.speaking?.unspoken) return state;
      return { ...state, speaking: { ...state.speaking, unspoken: undefined } };
    case 'spoken':
      if (state.phase !== 'speaking') return state;
      return state.speaking?.holding ? { ...state, phase: 'waiting', speaking: undefined } : idle(state);
    case 'cut':
      if (state.phase === 'speaking') return idle(state, { cutPending: true });
      if (state.phase === 'waiting') return idle(state);
      // Stop over an answer a hold paused ends it, as having cut it.
      if (state.phase === 'idle' && state.paused) return idle(state, { cutPending: true, paused: undefined });
      return state;
    case 'resume':
      if (state.phase !== 'idle' || !state.paused) return state;
      return { ...state, phase: 'speaking', speaking: state.paused, paused: undefined };
    case 'tick': {
      if (state.phase !== 'waiting' || state.sentAt === undefined) return state;
      const waited = event.now - state.sentAt;
      // Once seen here during the wait, he stays counted: his own wait is not connected while he thinks.
      const here = state.mayorHere === true || event.here === true;
      if (waited >= (here ? TALK_TIMEOUT_MS : TALK_AWAY_TIMEOUT_MS)) return idle(state, { error: NO_ANSWER_IN_TIME });
      const thinking = here && waited >= TALK_THINKING_MS;
      if (here === state.mayorHere && thinking === (state.thinking === true)) return state;
      return { ...state, mayorHere: here, thinking };
    }
    case 'setModel':
      return { ...state, model: event.model };
    case 'setAbout':
      return { ...state, about: event.about };
    case 'end':
      return { phase: 'idle', cutPending: false, pictures: [] };
  }
}

/** The turn that ends the talk, for him to send; `undefined` when there is no talk. */
export function endTurn(state: TalkLineState): TalkTurn | undefined {
  return state.talk ? { talk: state.talk, text: '', role: 'end' } : undefined;
}
