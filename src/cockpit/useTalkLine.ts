// src/cockpit/useTalkLine.ts — everything the Talk line screen does, so the screen
// itself only draws. It runs the pure line (src/model/talkLine.ts) and does what the
// line asks: listen while the button is held, send the turn, take the Mayor's
// answers from the stored `talk` records, speak them, count the wait, and keep the
// screen awake while a talk is open.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { initialTalkLine, busyWords, endTurn, MAX_TALK_FILES, isLateAnswer, talkLine, turnRecords, NO_ANSWER_IN_TIME, type TalkAbout, type TalkLineEvent, type TalkTurn } from '../model/talkLine';
import { initialTalkScreen, talkScreenReducer } from '../model/talkScreen';
import { earlierTalks, openTalk } from '../model/talkLog';
import { activeAccountDbId } from '../data/db';
import { messagesRepo } from '../data/repositories';
import { onAccountLeaving } from '../services/accounts';
import { writeBehind } from '../services/deliver';
import { isPausedOn, isSpeaking, isSupported as canSpeak, pause as pauseSpeaking, restart as restartSpeaking, resume as resumeSpeaking, speak, stop as stopSpeaking, TALK_ANSWER_KEY, whenDone } from '../services/speech';
import { decodeTurn, newTalkId } from '../services/talk';
import { chime } from '../services/chime';
import { now } from '../services/clock';
import { holdAwake } from '../services/wakeLock';
import { holdVoiceAlive } from '../services/silentLoop';
import { holdWhileActive, type IdleHold } from '../services/idleHold';
import { announceAnswer, clearAnnouncement } from '../services/talkAnswerNotice';
import { refuseFile, sendTurn, toastWordsNotSent, type OutgoingFile } from './send';
import { sayWriteFailed } from '../ui/writeFailed';
import { toPicked } from './pickedFile';
import { toast } from '../ui/toastStore';
import { useAlive } from 'pwa-kit/alive';
import { useBeadTitles, useTalkTurns } from './hooks';
import { useMayorHere } from './useMayorHere';
import { useRecordedWords } from './useIdeasOnly';
import { useHold } from 'voice-kit/composer';
import { APP_NAME } from './holdBar';

function pageHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

const NO_ROWS: never[] = [];

/** The speech key of 'Recorded for after 21:00' said over a turn, apart from the Mayor's answer's. */
const RECORDED_KEY = 'talk-recorded';

/** A turn too long for one record goes as its parts, queued in order; the files go with part 1 (docs/protocol.md §20).
 * Every part is the account's he spoke in, though he switches while an earlier one is written (mw-06ggew.136). */
async function queueTurn(turn: TalkTurn, files: OutgoingFile[], accountId: string): Promise<void> {
  const records = turnRecords(turn, files.length);
  for (const [index, record] of records.entries()) await sendTurn(record, index === 0 ? files : undefined, accountId);
}

/** The lines open now: each is offered a turn made on a line of its account that he has left (mw-06ggew.157). */
const openLines = new Set<(accountId: string, left: Extract<TalkLineEvent, { type: 'left' }>) => void>();

/** What begin() says: the line took the turn, or did not and says why in the words the screen shows. */
export type WordsBegin = { taken: true } | { taken: false; status: string };

/** A turn made from words with no hold of the button and no microphone: for whatever hears or reads the words itself. */
export interface TalkWords {
  begin(): WordsBegin;
  heard(text: string): void;
  send(text: string): void;
  cancel(): void;
}

/**
 * `fresh`: the screen was opened to start a new talk (a Talk button says what it is about), so the open one is left as it is.
 * `onAnswerSpoken`: called once each time a real answer has been spoken to its end (not a holding reply, not one cut or paused, not one kept unspoken).
 */
export function useTalkLine({ fresh = false, onAnswerSpoken }: { fresh?: boolean; onAnswerSpoken?: () => void } = {}) {
  const [{ line, log }, dispatch] = useReducer(talkScreenReducer, initialTalkLine, initialTalkScreen);
  // What keeps the phone awake for the open talk; any event but the wait's own tick (a hold, an answer, a tap) re-arms it (mw-1ox07o.1).
  const holds = useRef(new Set<IdleHold>());
  // A send, a picture read or a recogniser that answers after the line has closed feeds it nothing (mw-ev7oyy.21).
  const alive = useAlive();
  const feed = useCallback(
    (event: TalkLineEvent) => {
      if (!alive()) return;
      if (event.type !== 'tick') for (const held of holds.current) held.rearm();
      dispatch({ event, at: now() });
    },
    [alive],
  );
  const answerSpoken = useRef(onAnswerSpoken);
  useEffect(() => {
    answerSpoken.current = onAnswerSpoken;
  }, [onAnswerSpoken]);
  const setAbout = useCallback((about?: TalkAbout) => feed({ type: 'setAbout', about }), [feed]);
  const stored = useTalkTurns();
  const turns = stored ?? NO_ROWS;
  // Listening while the button is held is the hold's (useHold, shared with the composer); a recogniser that fails mid-hold ends the turn.
  const hold = useHold({ appName: APP_NAME, onFailed: () => feed({ type: 'cancel' }) });
  // Whether the open turn came from words (not a hold), and the words heard so far.
  const [wordsOn, setWordsOn] = useState(false);
  const [wordsHeard, setWordsHeard] = useState('');
  const handled = useRef(new Set<string>());
  const sending = useRef<TalkTurn | undefined>(undefined);
  // Bead titles for the voice (mw-gq6.224): read through a ref so a view refresh never restarts speech.
  const titles = useRef<ReadonlyMap<string, string>>(new Map());
  const beadTitles = useBeadTitles();
  useEffect(() => {
    titles.current = beadTitles;
  }, [beadTitles]);
  // Whether the Mayor's wait is connected, as the last poll said; the wait's timing reads it each tick.
  const here = useMayorHere(line.phase === 'waiting');
  const hereNow = useRef(here);
  useEffect(() => {
    hereNow.current = here;
  }, [here]);

  // While Ideas only is on a turn is recorded for later: the line says so, aloud, and does not wait. Read at the moment of sending.
  const recordedWords = useRecordedWords();
  const recordedNow = useRef(recordedWords);
  useEffect(() => {
    recordedNow.current = recordedWords;
  }, [recordedWords]);

  // The open talk is read back from its stored rows once they are read, so leaving the screen or
  // reloading the app loses nothing: his turns and the Mayor's answers are on the screen again, the next
  // hold continues the same talk, and an answer he never heard waits to be played.
  const seeded = useRef(fresh);
  // The row of the Mayor's answer the line is speaking, so that playing it can be written down.
  const speakingRow = useRef<string | undefined>(undefined);
  // The account the line was opened under, where that row is: an answer left paused may end after a switch.
  const [accountId] = useState(activeAccountDbId);
  useEffect(() => {
    if (stored === undefined || seeded.current) return;
    seeded.current = true;
    const open = openTalk(stored, now());
    if (!open) return;
    for (const id of open.rows) handled.current.add(id);
    speakingRow.current = open.unheardRow;
    // An answer he left while it was speaking waits paused in the speech: the line shows it paused, for him to Resume.
    const speaking = open.line.speaking;
    const waitsPaused = open.unheardRow !== undefined && speaking !== undefined && isPausedOn(TALK_ANSWER_KEY, speaking.text);
    dispatch({ seed: waitsPaused ? { ...open, line: { ...open.line, phase: 'idle', speaking: undefined, paused: speaking } } : open });
  }, [stored]);

  // The talks before this one are listed above it. The talk the screen shows as its own (its id is kept after
  // End, while its turns stay on the page) is left out, and so is the open talk until it has been read back.
  const [shownId, setShownId] = useState<string | undefined>();
  if (line.talk && line.talk.id !== shownId) setShownId(line.talk.id);
  const earlier = useMemo(() => {
    if (!stored) return [];
    return earlierTalks(stored, shownId ?? (fresh ? undefined : openTalk(stored, now())?.id));
  }, [stored, shownId, fresh]);

  // His turn goes out once, whenever the line asks for it.
  const outgoing = line.outgoing;
  const outgoingPictures = line.outgoingPictures;
  useEffect(() => {
    if (!outgoing || sending.current === outgoing) return;
    sending.current = outgoing;
    queueTurn(outgoing, outgoingPictures ?? [], accountId).then(
      () => {
        const recorded = recordedNow.current;
        feed({ type: 'sent', at: now(), here: hereNow.current, ...(recorded !== undefined ? { recorded } : {}) });
        if (recorded !== undefined && canSpeak()) speak(recorded, { key: RECORDED_KEY });
      },
      () => {
        // A closed line takes no feed, so a failure after he has left is said where he is now (mw-06ggew.57).
        if (alive()) feed({ type: 'sendFailed' });
        else toastWordsNotSent(outgoing.text);
      },
    );
  }, [outgoing, outgoingPictures, accountId, feed, alive]);

  // The line as last drawn, for words that come back once the screen has gone.
  const lineNow = useRef(line);
  useEffect(() => {
    lineNow.current = line;
  }, [line]);

  useEffect(() => {
    const take = (from: string, left: Extract<TalkLineEvent, { type: 'left' }>) => {
      // a line opened to start a new talk, holding none yet, is not on the talk he left
      if (from === accountId && (lineNow.current.talk || !fresh)) feed(left);
    };
    openLines.add(take);
    return () => void openLines.delete(take);
  }, [accountId, fresh, feed]);

  /** Words that come back once the line has gone (he left the screen, or switched account): it takes no feed, so the turn
   * it would have made is queued as the account it was spoken in (mw-ncb3zqc, mw-06ggew.157), and a line open on the
   * same talk by then is shown it. True when that was so. */
  function sendLeftTurn(text: string): boolean {
    if (alive()) return false;
    const { outgoing, outgoingPictures = [] } = talkLine(lineNow.current, { type: 'release', text });
    if (outgoing) {
      const left = { type: 'left' as const, turn: outgoing, pictures: outgoingPictures, at: now(), here: hereNow.current, recorded: recordedNow.current };
      queueTurn(outgoing, outgoingPictures, accountId).then(
        () => openLines.forEach((take) => take(accountId, left)),
        () => toastWordsNotSent(outgoing.text),
      );
    }
    return true;
  }

  // The Mayor's answers arrive as stored records. An answer that comes before the
  // line knows his turn went out waits until it does.
  useEffect(() => {
    for (const row of turns) {
      if (row.direction !== 'received' || handled.current.has(row.id)) continue;
      const turn = decodeTurn(row.plaintext);
      if (!turn) {
        handled.current.add(row.id);
        continue;
      }
      // A late answer (to a turn before the one he is on) is always fed: the line plays it when free, the log shows it otherwise.
      if (talkLine(line, { type: 'incoming', turn }) !== line || isLateAnswer(line, turn)) {
        handled.current.add(row.id);
        if (turn.role === 'answer') speakingRow.current = row.id;
        feed({ type: 'incoming', turn, hidden: pageHidden() });
        return;
      }
      if (!(line.phase === 'sending' && line.talk?.id === turn.talk.id)) handled.current.add(row.id);
    }
  }, [turns, line, feed]);

  // What is being said is spoken; the line moves on when the voice finishes. Leaving
  // the speaking state (a tap, the button, an end) silences it.
  // An answer that came while he was away is not spoken until he returns (see below).
  const unspoken = line.phase === 'speaking' && line.speaking?.unspoken === true;
  const spoken = line.phase === 'speaking' && !unspoken ? line.speaking?.text : undefined;
  // A hold over the answer pauses it instead of stopping it, so its speech keeps the sentence reached (mw-q6n8m0.9);
  // Restart is a Resume that speaks from the top.
  const keepForResume = useRef(false);
  const fromTheTop = useRef(false);
  // Leaving the screen pauses the answer instead of stopping it (his words, mw-q6n8m0.10). This cleanup is declared before
  // the speech effect's, so on unmount it has already run when that one does.
  const leaving = useRef(false);
  const holdingSpeech = line.phase === 'speaking' && line.speaking?.holding === true;
  const holdingRef = useRef(holdingSpeech);
  useEffect(() => {
    holdingRef.current = holdingSpeech;
  }, [holdingSpeech]);
  useEffect(() => {
    leaving.current = false;
    return () => {
      leaving.current = true;
      // Whatever ends the answer on another screen (played out, or Stop in the bar) is written on its row, which this screen can no longer do.
      const row = speakingRow.current;
      if (row !== undefined && !holdingRef.current) whenDone(TALK_ANSWER_KEY, () => writeBehind(messagesRepo.markHeard(row, accountId), 'that the answer was heard'));
    };
  }, [accountId]);
  useEffect(() => {
    if (spoken === undefined) return;
    let current = true;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const again = fromTheTop.current;
    fromTheTop.current = false;
    const real = !holdingSpeech;
    if (canSpeak())
      speak(spoken, {
        titles: titles.current,
        key: TALK_ANSWER_KEY,
        resumeIfPaused: !again,
        onEnd: () => {
          if (!current) return;
          feed({ type: 'spoken' });
          if (real) answerSpoken.current?.();
        },
      });
    else fallback = setTimeout(() => feed({ type: 'spoken' }), 0);
    return () => {
      current = false;
      clearTimeout(fallback);
      if (leaving.current && !holdingSpeech) pauseSpeaking();
      else if (keepForResume.current) {
        keepForResume.current = false;
        pauseSpeaking();
      } else stopSpeaking();
    };
  }, [spoken, holdingSpeech, feed]);
  // The speech under the Talk line's key does not outlive what the line holds: nothing playing or paused for Resume means it is stopped
  // (a new question, Stop, End). Leaving the screen only pauses it, so it can be Resumed from the next screen or when he comes back.
  // A screen that has just opened holds nothing yet but may find an answer paused from the last visit, so only a line that let go of one stops it.
  const answerKept = line.phase === 'speaking' || line.paused !== undefined;
  const wasKept = useRef(false);
  useEffect(() => {
    const letGo = wasKept.current && !answerKept;
    wasKept.current = answerKept;
    if (letGo && isSpeaking(TALK_ANSWER_KEY)) stopSpeaking();
  }, [answerKept]);

  // An answer is heard once it has been played to its end or he has stopped it: that is written on its row,
  // so it never plays by itself again. One he left the screen on while it played is not heard.
  const playingNow = (line.phase === 'speaking' && line.speaking?.holding === false && line.speaking.unspoken !== true) || line.paused !== undefined;
  const wasPlaying = useRef<string | undefined>(undefined);
  useEffect(() => {
    const playing = playingNow ? speakingRow.current : undefined;
    const before = wasPlaying.current;
    wasPlaying.current = playing;
    if (before !== undefined && before !== playing) writeBehind(messagesRepo.markHeard(before, accountId), 'that the answer was heard');
  }, [playingNow, accountId]);
  // A switch of account stops the reading (services/speech.ts), which counts as his Stop (mw-06ggew.85). It is written as the
  // account is left, since the switch takes this screen with it and the effect above never sees the answer end. A switch the
  // phone refuses leaves the screen where it is, so the line is told of the Stop too (mw-06ggew.101).
  useEffect(
    () =>
      onAccountLeaving(() => {
        const row = wasPlaying.current;
        if (row !== undefined) writeBehind(messagesRepo.markHeard(row, accountId), 'that the answer was heard');
        const { phase, speaking } = lineNow.current;
        if (phase === 'speaking' && !speaking?.unspoken) feed({ type: 'cut' });
      }),
    [accountId, feed],
  );

  // An answer that came while he had left the app (Android suspends the voice of a page that is
  // not showing) is told by a notification with no words, and spoken the moment he returns.
  useEffect(() => {
    if (unspoken) void announceAnswer();
  }, [unspoken]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      feed({ type: 'visible' });
      void clearAnnouncement();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [feed]);

  // Waiting for the Mayor is counted; the line gives up after its timeout (longer while he is here).
  const waiting = line.phase === 'waiting';
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => feed({ type: 'tick', now: now(), here: hereNow.current }), 1000);
    return () => clearInterval(timer);
  }, [waiting, feed]);

  // The Mayor turning from away to here, after the line gave up on his answer, is told once
  // (a buzz and a note); turning to here at any other time is silent.
  const wasHere = useRef<boolean | undefined>(undefined);
  const missed = line.error === NO_ANSWER_IN_TIME;
  useEffect(() => {
    if (here === undefined) return;
    if (wasHere.current === false && here && missed) chime();
    wasHere.current = here;
  }, [here, missed]);

  // The screen stays awake while a talk is open, and a silent loop plays to try to keep
  // the voice alive with the screen off; but never while he holds the button, where a page playing
  // audio can take the phone's microphone from the recogniser and end it over and over (mw-j0f2d.37).
  // Both let go after 5 minutes with no hold, answer or tap, and come back with the next one (mw-1ox07o.1).
  const open = line.talk !== undefined;
  const holding = line.phase === 'listening';
  useEffect(() => {
    if (!open) return;
    const all = holds.current;
    const held = holdWhileActive(holdAwake);
    all.add(held);
    return () => {
      all.delete(held);
      held.release();
    };
  }, [open]);
  useEffect(() => {
    if (!open || holding) return;
    const all = holds.current;
    const held = holdWhileActive(holdVoiceAlive);
    all.add(held);
    return () => {
      all.delete(held);
      held.release();
    };
  }, [open, holding]);

  /** The speech is paused at once, so its sound is not in the way of the microphone (or of a turn he sends); the line keeps the answer for Resume. */
  function pauseAnswer(): void {
    if (line.phase === 'speaking' && line.speaking?.holding === false && !line.speaking.unspoken) {
      keepForResume.current = true;
      pauseSpeaking();
    }
  }

  function press(): void {
    if (!hold.supported || line.phase === 'listening' || line.phase === 'sending' || line.phase === 'waiting') return;
    if (!hold.begin()) return;
    setWordsOn(false);
    pauseAnswer();
    feed({ type: 'hold', talkId: line.talk?.id ?? newTalkId() });
  }

  // A turn from words (no hold, no microphone): opened through the reducer's own 'hold', shown where a hold's live transcript shows,
  // and sent through its own 'release', so the turn is the same record a hold of the same words sends.
  const wordsOpen = wordsOn && line.phase === 'listening';
  const words: TalkWords = {
    begin() {
      const busy = busyWords(line.phase);
      if (busy !== undefined) return { taken: false, status: busy };
      hold.setNotice(undefined);
      pauseAnswer();
      setWordsOn(true);
      setWordsHeard('');
      feed({ type: 'hold', talkId: line.talk?.id ?? newTalkId() });
      return { taken: true };
    },
    heard: (text) => setWordsHeard(text),
    send(text) {
      setWordsOn(false);
      setWordsHeard('');
      if (text.trim() && sendLeftTurn(text)) return;
      feed(text.trim() ? { type: 'release', text } : { type: 'cancel' });
    },
    cancel() {
      setWordsOn(false);
      setWordsHeard('');
      feed({ type: 'cancel' });
    },
  };

  // The pictures and files for his next turn (mw-q6n8m0.14, mw-6j8xmr): a picture is cut to 2400 px and JPEG as a message's is, any other
  // file goes as it is. Each choice joins the ones already chosen, up to MAX_TALK_FILES; one over 8 MB is refused and the others stay.
  async function attach(files: File[]): Promise<void> {
    let room = MAX_TALK_FILES - line.pictures.length;
    for (const file of files) {
      const refusal = refuseFile(file);
      if (refusal) {
        toast(refusal, 'error');
        continue;
      }
      if (room <= 0) {
        toast(`A turn takes up to ${MAX_TALK_FILES} files.`, 'error');
        break;
      }
      try {
        const picked = await toPicked(file, file.name);
        room -= 1;
        feed({ type: 'attach', picture: picked });
      } catch {
        toast(`Could not read ${file.name}.`, 'error');
      }
    }
  }

  function removePicture(index: number): void {
    feed({ type: 'detach', index });
  }

  /** Files are chosen and he says nothing: they go as a turn of their own. */
  function sendPicture(): void {
    if (line.pictures.length === 0 || line.phase === 'listening' || line.phase === 'sending' || line.phase === 'waiting') return;
    pauseAnswer();
    hold.setNotice(undefined);
    feed({ type: 'sendPicture', talkId: line.talk?.id ?? newTalkId() });
  }

  async function release(): Promise<void> {
    const released = await hold.finish();
    if (released.status === 'idle') return;
    if (released.status === 'empty') {
      feed({ type: 'cancel' });
      return;
    }
    // a stretch that could not be made out is told by the hold's notice, which a line he has left no longer shows
    if (released.status === 'heard' && released.missed && !alive()) toast(released.missed, 'error');
    // words the recogniser showed but did not settle ('kept') still go: the line has no box to keep them in
    if (sendLeftTurn(released.text)) return;
    feed({ type: 'release', text: released.text });
  }

  function abort(): void {
    if (hold.drop() !== undefined) feed({ type: 'cancel' });
  }

  function retry(): void {
    hold.setNotice(undefined);
    feed({ type: 'retry' });
  }

  function cut(): void {
    feed({ type: 'cut' });
  }

  // The speaking bar over the Mayor's answer (mw-q6n8m0.9). A pause by the bar leaves the line speaking; a pause by a hold
  // left the answer paused in the line, so Resume and Restart bring the line back to speaking.
  function resume(): void {
    if (line.paused) feed({ type: 'resume' });
    else resumeSpeaking();
  }

  function restart(): void {
    if (line.paused) {
      fromTheTop.current = true;
      feed({ type: 'resume' });
    } else restartSpeaking();
  }

  function end(): void {
    hold.setNotice(undefined);
    const turn = endTurn(line);
    hold.drop();
    feed({ type: 'end' });
    if (turn && turn.talk.turn > 0)
      sendTurn(turn).catch(() => sayWriteFailed(alive(), 'Could not tell the Mayor the talk is over.', hold.setNotice));
  }

  return {
    line,
    log,
    earlier,
    transcript: wordsOpen ? wordsHeard : hold.transcript,
    wordsOpen,
    words,
    notice: hold.notice ?? line.error,
    // a hold ended with a notice and nothing heard: the button says Try again, and a hold on it is a fresh one (mw-hgtlf5.2)
    holdFailed: hold.notice !== undefined,
    canEnd: line.phase !== 'sending' && (line.talk !== undefined || hold.notice !== undefined || line.error !== undefined),
    mode: hold.mode,
    mic: hold.mic,
    fellBack: hold.fellBack,
    input: hold.input,
    here,
    supported: hold.supported,
    press,
    attach,
    removePicture,
    sendPicture,
    release,
    abort,
    cut,
    pause: pauseSpeaking,
    resume,
    restart,
    retry,
    end,
    setModel: (model?: string) => feed({ type: 'setModel', model }),
    setAbout,
  };
}
