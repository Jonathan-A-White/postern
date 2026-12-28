// src/model/talkScreen.ts — what the Talk line screen keeps besides the line's own
// state machine (src/model/talkLine.ts): the turns of this talk as he sees them,
// each with his words, the Mayor's answer and how soon the first words of it came.
// Pure: the screen feeds it events with the time they happened.
import type { Attachment } from '../services/threads';
import { isLateAnswer, talkLine, TALK_AWAY_TIMEOUT_MS, type TalkLineEvent, type TalkLineState, type TalkPicture, type TalkTurn } from './talkLine';

export interface TalkLogEntry {
  turn: number;
  /** His words, as the recogniser heard them. */
  said: string;
  /** His previous answer was cut off before this turn. */
  cut: boolean;
  /** The model he asked for on this turn. */
  asked?: string;
  /** Ideas only was on when the turn went out: 'Recorded for after 21:00', shown under it (not a received turn). */
  recorded?: string;
  /** The pictures and files that went with the turn, in order: a local preview of each picture while this phone holds it. */
  sentFiles?: { name: string; preview?: string }[];
  /** The files a stored turn names (§8's shape), for the bubble to load when there is no local copy. */
  attachments?: Attachment[];
  /** When he let go of the button (ms). */
  releasedAt: number;
  /** The Mayor's latest words for this turn: a holding answer until the real one comes. */
  answer?: string;
  /** The Mayor's real answer has come (a holding answer does not count). */
  answered?: boolean;
  /** Bead ids the latest answer points at, shown as chips and never spoken. */
  links?: string[];
  /** The model the answer says it came from. */
  answeredBy?: string;
  /** From his release to the first of the Mayor's words reaching the phone (ms). */
  firstWordsMs?: number;
  /** From his release to the Mayor's real answer reaching the phone (ms). */
  tookMs?: number;
  /** False while the real answer has not been played to its end or stopped by him; true once it has; unknown (absent) for an answer spoken as it came. */
  heard?: boolean;
}

export interface TalkScreenState {
  line: TalkLineState;
  log: TalkLogEntry[];
}

export interface TalkScreenAction {
  event: TalkLineEvent;
  /** When it happened (ms). */
  at: number;
}

/** The open talk read back from the stored rows (src/model/talkLog.ts), to start the screen from. */
export interface TalkSeed {
  seed: { line: TalkLineState; log: TalkLogEntry[] };
}

export const initialTalkScreen = (line: TalkLineState): TalkScreenState => ({ line, log: [] });

/** "2.4 s": seconds to one decimal. */
export function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

/** The 'cut the last answer' tag stays on a turn that cut an answer only until the Mayor's next answer arrives. */
export function showsCutTag(entry: Pick<TalkLogEntry, 'cut' | 'answered'>): boolean {
  return entry.cut && entry.answered !== true;
}

function withAnswer(log: TalkLogEntry[], turn: number, speaking: { text: string; holding: boolean; links?: string[] }, answeredBy: string | undefined, at: number, extra: Partial<TalkLogEntry> = {}): TalkLogEntry[] {
  return log.map((entry) =>
    entry.turn === turn
      ? {
          ...entry,
          answer: speaking.text,
          links: speaking.links,
          answered: entry.answered === true || !speaking.holding,
          answeredBy: answeredBy ?? entry.answeredBy,
          firstWordsMs: entry.firstWordsMs ?? at - entry.releasedAt,
          ...(speaking.holding ? {} : { tookMs: at - entry.releasedAt }),
          ...extra,
        }
      : entry,
  );
}

/** The answer came after the line's wait window: the screen then says how long it took instead of how soon the first words came (mw-am3yjh.5). */
export const tookLong = (entry: Pick<TalkLogEntry, 'tookMs'>): boolean => entry.tookMs !== undefined && entry.tookMs >= TALK_AWAY_TIMEOUT_MS;

/** True while the line is speaking a real answer (a holding one is followed by the real one). */
const speakingAnswer = (line: TalkLineState): boolean => line.phase === 'speaking' && line.speaking?.holding === false;

/** An answer he is hearing: being spoken now, or paused by a hold with Resume still to come (mw-q6n8m0.9). */
const answerOpen = (line: TalkLineState): boolean => (speakingAnswer(line) && !line.speaking?.unspoken) || line.paused !== undefined;

/** What the screen's reducer takes: an event of the line, or the open talk to start from. */
export function talkScreenReducer(state: TalkScreenState, action: TalkScreenAction | TalkSeed): TalkScreenState {
  if (!('seed' in action)) return talkScreen(state, action);
  // Only a screen that has no talk yet starts from one; a talk he already began wins.
  if (state.line.talk || state.line.phase !== 'idle') return state;
  const { line, log } = action.seed;
  return { line: { ...line, about: state.line.about, model: state.line.model ?? line.model }, log };
}

export function talkScreen(state: TalkScreenState, { event, at }: TalkScreenAction): TalkScreenState {
  const line = talkLine(state.line, event);
  if (line === state.line) {
    // The line is busy with a newer turn: the late answer waits on its own turn in the log, not heard yet.
    if (event.type === 'incoming' && isLateAnswer(state.line, event.turn)) {
      const { talk, text, links, model } = event.turn;
      return { line: state.line, log: withAnswer(state.log, talk.turn, { text, holding: false, links }, model, at, { heard: false }) };
    }
    return state;
  }
  let log = state.log;
  // The answer being spoken is heard once the line moves off it: it finished, or he stopped it.
  const turn = state.line.speaking?.turn ?? state.line.paused?.turn ?? state.line.talk?.turn;
  const played = answerOpen(state.line) && !answerOpen(line);
  if (played && turn !== undefined) log = log.map((entry) => (entry.turn === turn && entry.heard === false ? { ...entry, heard: true } : entry));
  // His words and files as the log shows them under the turn.
  const entryOf = ({ talk, text, cut, model }: TalkTurn, files: TalkPicture[]): TalkLogEntry => ({
    turn: talk.turn,
    said: text,
    cut: cut === true,
    asked: model,
    releasedAt: at,
    ...(files.length ? { sentFiles: files.map(({ name, preview }) => ({ name, ...(preview ? { preview } : {}) })) } : {}),
  });
  switch (event.type) {
    case 'left':
      if (!state.line.talk) log = [];
      // released when he let go of the button on the line he left, not now
      log = [...log, { ...entryOf(event.turn, event.pictures), releasedAt: event.at, ...(event.recorded !== undefined ? { recorded: event.recorded } : {}) }];
      break;
    case 'hold':
      // A new talk starts with a clean page; speaking over a turn that failed to send gives that turn up.
      if (!state.line.talk) log = [];
      else if (state.line.unsent) log = log.slice(0, -1);
      // An answer a hold paused is not heard yet: the log says so until it finishes or he stops it.
      if (line.paused && !state.line.paused) log = log.map((entry) => (entry.turn === turn && entry.answered === true ? { ...entry, heard: false } : entry));
      break;
    case 'release':
      if (line.outgoing) log = [...log, entryOf(line.outgoing, line.outgoingPictures ?? [])];
      break;
    case 'sent':
      if (event.recorded !== undefined && state.line.talk) {
        const sentTurn = state.line.talk.turn;
        log = log.map((entry) => (entry.turn === sentTurn ? { ...entry, recorded: event.recorded } : entry));
      }
      break;
    case 'incoming':
      if (line.phase === 'speaking' && line.speaking && line.talk) log = withAnswer(log, line.speaking.turn ?? line.talk.turn, line.speaking, line.answeredBy, at);
      break;
  }
  return { line, log };
}
