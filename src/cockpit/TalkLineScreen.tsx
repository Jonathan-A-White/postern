// src/cockpit/TalkLineScreen.tsx — the Talk line (?v=line, docs/protocol.md §20):
// he holds a big button and speaks, the phone buzzes, he lets go, the Mayor's short
// answer shows and is spoken, and a tap cuts it off. The model for the talk is a chip
// (Opus, Sonnet or Fable) and each answered turn says how soon its first words came.
// What the screen does is in useTalkLine; this only draws it.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { Button, Chip, Icon, IconButton, LengthNote, cx, isTooLong, useAlive } from '../ui';
import type { IconName } from '../ui';
import { focusOnMount } from '../ui/focus';
import { Screen } from './Shell';
import { useTalkLine, type TalkWords } from './useTalkLine';
import { HoldToTalkBar, micName } from 'voice-kit/composer';
import { HOLD_BAR_CLASS } from './holdBar';
import { useComposerSettings } from './talkSettings';
import { useLiveRoom } from './useLiveRoom';
import { useSpeech } from './useSpeaking';
import { useAnsweredRing, useBeadTitles, useCallLine, useOutbox } from './hooks';
import { useRecordedWords } from './useIdeasOnly';
import { sendCallRequest, toastWordsNotSent } from './send';
import { useRoute } from '../router';
import { settingsRepo } from '../data/repositories';
import { now } from '../services/clock';
import { getSpeech, isSupported as canSpeak, pause as pauseSpeaking, speak, stop as stopSpeaking, TALK_ANSWER_KEY } from '../services/speech';
import { callSent as waitingCall, clockHHMM, ringNote } from '../model/call';
import { beadHref, formatRoute } from '../nav/route';
import { formatSeconds, showsCutTag, tookLong } from '../model/talkScreen';
import { isUnsent, pendingTurn } from '../model/outbox';
import type { OutboxRow } from '../data/db';
import { OutboxMark } from './OutboxMark';
import { AttachmentList } from './Conversation';
import type { Attachment } from '../services/threads';
import { ShareButton } from './ShareButton';
import { shareTitle } from '../model/shareText';
import { NOT_KEPT, TALK_SENDING_WORDS, TALK_WAITING_WORDS, type TalkPhase } from '../model/talkLine';
import { EARLIER_PAGE, talkDividerLabel, type EarlierTalk } from '../model/talkLog';
import type { TalkLogEntry } from '../model/talkScreen';

/** How far from the end of the list still counts as reading the end. */
const NEAR_END_PX = 48;

/** Names the newest answer on the page, so a holding reply and the real one after it each count as new. */
function answerKey(log: TalkLogEntry[]): string {
  for (let i = log.length - 1; i >= 0; i--) {
    const answer = log[i].answer;
    if (answer !== undefined) return `${log[i].turn}:${answer}`;
  }
  return '';
}

/**
 * Keeps the newest turn in view. His own turn always takes him to the end. The
 * Mayor's answer takes him there too while he is reading the end; if he has
 * scrolled up to read older turns it leaves him where he is and raises a pill.
 */
function useFollowEnd(log: TalkLogEntry[]) {
  const scroller = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const [atEnd, setAtEnd] = useState(true);
  const [pill, setPill] = useState(false);
  const turns = log.length;
  const answer = answerKey(log);
  // Set while rendering, from what changed since the last render (the pill is state of the page, not an effect).
  const [seen, setSeen] = useState({ turns, answer });
  if (seen.turns !== turns || seen.answer !== answer) {
    setSeen({ turns, answer });
    if (turns > seen.turns) setPill(false);
    else if (answer !== seen.answer && !atEnd) setPill(true);
  }

  // True from a smooth scroll to the end until it arrives, he touches the list or the list
  // moves up (a glide only goes down), so the scroll events on the way do not read as him
  // leaving the end.
  const gliding = useRef(false);
  const lastTop = useRef(0);
  const toEnd = () => {
    const el = scroller.current;
    gliding.current = true;
    el?.scrollTo?.({ top: el.scrollHeight, behavior: 'smooth' });
  };
  const last = useRef({ turns, answer });
  useLayoutEffect(() => {
    const grew = turns > last.current.turns;
    const answered = answer !== last.current.answer;
    last.current = { turns, answer };
    if (grew || (answered && nearEnd.current)) {
      toEnd();
      nearEnd.current = true;
    }
  }, [turns, answer]);

  // The list changes height under the end when the controls below it grow or shrink (the
  // status line wraps, a button appears) and when an answer's text settles: stay on the end.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (nearEnd.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END_PX;
    if (near || el.scrollTop < lastTop.current) gliding.current = false;
    lastTop.current = el.scrollTop;
    if (!near && gliding.current) return;
    nearEnd.current = near;
    setAtEnd(near);
    if (near) setPill(false);
  };
  const showNew = () => {
    toEnd();
    nearEnd.current = true;
    setAtEnd(true);
    setPill(false);
  };
  const onTouch = () => {
    gliding.current = false;
  };
  return { scroller, onScroll, onTouch, pill, showNew };
}

/** Puts a scrolling list at `top`. */
function scrollTo(el: HTMLElement, top: number): void {
  el.scrollTop = top;
}

/** How far from the top of the list still counts as reaching it, so the next page of talks is loaded before he gets there. */
const NEAR_TOP_PX = 120;

/**
 * Shows the earlier talks a page at a time, the newest first, and adds a page when he scrolls to the top of
 * the list (or taps "Show earlier talks"). The page he was reading stays where it was under his thumb.
 */
function useEarlierTalks(earlier: EarlierTalk[], scroller: RefObject<HTMLDivElement | null>) {
  const [pages, setPages] = useState(1);
  const count = Math.min(earlier.length, pages * EARLIER_PAGE);
  const shown = earlier.slice(earlier.length - count);
  const hidden = earlier.length - count;
  // How far from the end of the list he was when a page was added: the list is put back that far from the end.
  const fromEnd = useRef<number | undefined>(undefined);
  const loadEarlier = () => {
    const el = scroller.current;
    if (hidden <= 0) return;
    if (el) fromEnd.current = el.scrollHeight - el.scrollTop;
    setPages((n) => n + 1);
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    if (fromEnd.current === undefined || !el) return;
    scrollTo(el, el.scrollHeight - fromEnd.current);
    fromEnd.current = undefined;
  }, [count, scroller]);
  const onScrolled = () => {
    const el = scroller.current;
    if (el && el.scrollTop <= NEAR_TOP_PX) loadEarlier();
  };
  return { shown, hidden, loadEarlier, onScrolled };
}

const MODELS = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'fable', label: 'Fable' },
];

const STATUS: Partial<Record<TalkPhase, string>> = {
  sending: TALK_SENDING_WORDS,
  waiting: 'Sent.',
  speaking: 'The Mayor is speaking…',
};

/** Said once a wait has gone on past TALK_THINKING_MS. */
const THINKING = 'The Mayor is thinking…';

/** Said while the Mayor's answer waits paused (by Pause, a hold or the page going hidden) for Resume. */
const PAUSED = 'The answer is paused.';

/** What the big button says a hold will do (or why it cannot be held now); after a hold that ended with a message it says Try again. */
function buttonLabel(phase: TalkPhase, supported: boolean, micOpen: boolean, holdFailed: boolean): string {
  if (!supported) return 'Hold to talk';
  switch (phase) {
    case 'listening':
      return micOpen ? 'Release to send' : 'Starting the mic…';
    case 'sending':
      return TALK_SENDING_WORDS;
    case 'waiting':
      return TALK_WAITING_WORDS;
    default:
      return holdFailed ? 'Try again' : 'Hold to talk';
  }
}

/** A turn of his that has not gone wears the pending mark, or what the backend said and Retry / Discard (mw-jrx0s.21). */
function TurnMark({ row }: { row: OutboxRow | undefined }) {
  return row ? <OutboxMark row={row} /> : null;
}

/** The small mark of whether the Mayor is here: a coloured dot, or a grey one while no wait of his is connected. Nothing until the backend has said. */
function PresenceMark({ here }: { here: boolean | undefined }) {
  if (here === undefined) return null;
  return (
    <p data-testid="mayor-presence" data-here={here} className="flex items-center justify-center gap-1.5 text-[11.5px] text-faint">
      <span aria-hidden className={cx('inline-block h-2 w-2 rounded-full', here ? 'bg-done' : 'bg-faint/50')} />
      {here ? 'Mayor here' : 'Mayor away'}
    </p>
  );
}

const CALL_ME = 'Call me';
/** The most a call request's words may be (mw-gq6.464): past it the field keeps them, counts them in red and Send is off; nothing is cut. Well inside the record's CALL_TEXT_MAX_BYTES. */
const CALL_TEXT_MAX = 500;
const CALL_LENGTH_ID = 'call-length';

/**
 * Leaves the Mayor a note to call him back (docs/protocol.md §21): a tap opens a short
 * field, prefilled "Call me", and Send delivers it as a call record. Under the presence mark
 * it says "Call sent HH:MM" until the Mayor rings or answers; a request that went on chain, with the
 * backend out of reach, says "On chain, not yet received HH:MM, txid <short>" instead (§21).
 */
function CallMe({ open, onClose, onRecorded }: { open: boolean; onClose: () => void; onRecorded: (words: string | undefined) => void }) {
  const recorded = useRecordedWords();
  const [text, setText] = useState(CALL_ME);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const alive = useAlive();
  if (!open) return null;
  const tooLong = isTooLong(text, CALL_TEXT_MAX);
  const send = () => {
    const words = text.trim();
    if (words === '' || sending || isTooLong(words, CALL_TEXT_MAX)) return;
    setSending(true);
    setFailed(false);
    sendCallRequest(words, Math.floor(now() / 1000)).then(
      () => {
        if (!alive()) return;
        setSending(false);
        setText(CALL_ME);
        onRecorded(recorded);
        onClose();
      },
      () => {
        if (!alive()) return toastWordsNotSent(words);
        setSending(false);
        setFailed(true);
      },
    );
  };
  return (
    <form
      data-testid="call-me-form"
      className="flex w-full max-w-xl flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <input
        aria-label="What to tell the Mayor"
        aria-describedby={tooLong ? CALL_LENGTH_ID : undefined}
        aria-invalid={tooLong || undefined}
        value={text}
        ref={focusOnMount}
        disabled={sending}
        onChange={(event) => setText(event.target.value)}
        className="min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-[15px]"
      />
      <LengthNote id={CALL_LENGTH_ID} testId="call-length" text={text} max={CALL_TEXT_MAX} what="call request" />
      {failed && <p className="text-[12.5px] text-danger">{NOT_KEPT}</p>}
      <span className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={sending} onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={sending || text.trim() === '' || tooLong} aria-describedby={tooLong ? CALL_LENGTH_ID : undefined}>
          {sending ? 'Sending…' : 'Send'}
        </Button>
      </span>
    </form>
  );
}

const READ_PREFIX = 'talk-read:';

/** Reads an answer aloud, and stops it when tapped again: one answer at a time, so starting another replaces the first. The Shell's speaking bar steers it, also after the screen is left. */
function useReadAloud() {
  const titles = useBeadTitles();
  const speech = useSpeech();
  const playing = speech.key?.startsWith(READ_PREFIX) ? speech.key.slice(READ_PREFIX.length) : undefined;
  useEffect(
    () => () => {
      const key = getSpeech().key;
      if (key?.startsWith(READ_PREFIX)) pauseSpeaking(); // leaving pauses it: the Shell's bar offers Resume (mw-q6n8m0.10)
    },
    [],
  );
  const toggle = (key: string, text: string) => {
    if (playing === key) stopSpeaking();
    else speak(text, { titles, key: READ_PREFIX + key });
  };
  return { playing, toggle, supported: canSpeak() };
}
type ReadAloud = ReturnType<typeof useReadAloud>;

/** What the Talk line's own answer is doing under TALK_ANSWER_KEY, and what its buttons steer (mw-q6n8m0.11). */
interface AnswerSpeech {
  /** The turn whose answer the line speaks, or waits paused on. */
  turn: number | undefined;
  status: 'idle' | 'playing' | 'paused';
  onStop: () => void;
  onPause: () => void;
  onResume: () => void;
  onRestart: () => void;
}

/** A 44 px icon-only button beside an answer's speaker. */
function AnswerButton({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex h-11 min-w-11 shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-raised hover:text-fg"
    >
      <Icon name={icon} size={18} />
    </button>
  );
}

/** The line between talks, saying the day and time the talk below it began. */
function TalkDivider({ at }: { at: number }) {
  return (
    <div data-testid="talk-divider" className="flex items-center gap-3 text-[11.5px] text-faint">
      <span aria-hidden className="h-px flex-1 bg-line" />
      {talkDividerLabel(at)}
      <span aria-hidden className="h-px flex-1 bg-line" />
    </div>
  );
}

/** The pictures and files he sent with a turn, as this phone still holds them: a picture as itself, any other file by its name. */
function SentFiles({ files, id }: { files: { name: string; preview?: string }[]; id: (name: string) => string }) {
  const pictures = files.filter((file) => file.preview);
  const others = files.filter((file) => !file.preview);
  return (
    <div data-testid={id('picture')} className="flex max-w-full flex-col items-end gap-1">
      {pictures.length > 0 && (
        <div className={cx('grid max-w-full gap-1', pictures.length > 1 && 'grid-cols-2')}>
          {pictures.map((file, index) => (
            <img key={`${index}:${file.name}`} src={file.preview} alt="Attached picture" className="max-h-60 min-h-12 min-w-12 w-auto max-w-full rounded-2xl object-contain" />
          ))}
        </div>
      )}
      {others.map((file, index) => (
        <span key={`${index}:${file.name}`} data-testid={id('file')} className="inline-flex max-w-full items-center gap-2 rounded-xl border border-line bg-sunken px-3 py-2 text-sm">
          <Icon name="file" size={18} />
          <span className="min-w-0 truncate">{file.name}</span>
        </span>
      ))}
    </div>
  );
}

/** The files a stored turn names, loaded the way a message's are. */
function StoredFiles({ files, id }: { files: Attachment[]; id: (name: string) => string }) {
  return (
    <div data-testid={id('picture')} className="max-w-full">
      <AttachmentList attachments={files} direction="sent" />
    </div>
  );
}

/** The channel name the share sheet's title carries for a turn of the Talk line. */
const TALK_SHARE_CHANNEL = 'Talk';

/** One turn of a talk: his words, and the Mayor's answer with its speaker button. `earlier` turns belong to a talk before the open one. */
function TalkTurnItem({ entry, talkId, marks, earlier, reader, answerSpeech }: { entry: TalkLogEntry; talkId: string; marks?: ReactNode; earlier?: boolean; reader: ReadAloud; answerSpeech?: AnswerSpeech }) {
  const title = shareTitle(TALK_SHARE_CHANNEL);
  const id = (name: string) => (earlier ? `talk-earlier-${name}` : `talk-${name}`);
  const key = `${talkId}:${entry.turn}`;
  const reading = reader.playing === key;
  // The answer the line speaks (or holds paused) steers its own speech from here, and its speaker button says what a tap will do.
  const own = !earlier && answerSpeech !== undefined && answerSpeech.status !== 'idle' && answerSpeech.turn === entry.turn ? answerSpeech : undefined;
  const speaking = own?.status === 'playing';
  return (
    <li className="flex flex-col gap-2" data-testid={id('turn')}>
      <div className="ml-auto flex max-w-[88%] flex-col items-end gap-1">
        {entry.sentFiles ? <SentFiles files={entry.sentFiles} id={id} /> : entry.attachments && <StoredFiles files={entry.attachments} id={id} />}
        {entry.said !== '' && (
          <p data-testid={id('said')} className="rounded-2xl bg-accent/15 px-3.5 py-2 text-[15px] wrap-anywhere">
            {entry.said}
          </p>
        )}
        {entry.said !== '' && <ShareButton title={title} text={entry.said} className="h-11 min-w-11 justify-center text-[11.5px]" />}
        <span className="flex gap-1.5">
          {marks}
          {showsCutTag(entry) && <Chip>cut the last answer</Chip>}
          {entry.asked && <Chip>asked for {entry.asked}</Chip>}
        </span>
        {entry.recorded && (
          <span data-testid={id('recorded')} className="text-[12.5px] text-muted">
            {entry.recorded}
          </span>
        )}
      </div>
      {entry.answer !== undefined && (
        <div data-testid={id('answer')} className="mr-auto flex max-w-[88%] flex-col gap-1">
          <p className="rounded-2xl border border-line bg-surface px-3.5 py-2 text-[15px] wrap-anywhere">{entry.answer}</p>
          {speaking ? (
            <span data-testid="talk-speaking" className="text-[11.5px] text-muted">
              Speaking…
            </span>
          ) : (
            (entry.heard === false || own?.status === 'paused') &&
            !earlier && (
              <span data-testid="talk-unheard" className="text-[11.5px] text-needs">
                Not heard yet
              </span>
            )
          )}
          {entry.links && entry.links.length > 0 && (
            <span className="flex flex-wrap gap-1.5" data-testid="talk-links">
              {entry.links.map((bead) => (
                <a
                  key={bead}
                  href={beadHref(bead)}
                  className="inline-flex min-h-8 max-w-full items-center rounded-lg border border-line bg-surface px-2.5 py-1 font-mono text-[12.5px] text-fg hover:border-line-strong"
                >
                  <span className="truncate">{bead}</span>
                </a>
              ))}
            </span>
          )}
          <span className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted">
            {own ? (
              <>
                {speaking ? (
                  <AnswerButton icon="stop" label="Stop reading" onClick={own.onStop} />
                ) : (
                  <AnswerButton icon="play" label="Resume reading" onClick={own.onResume} />
                )}
                {speaking ? <AnswerButton icon="pause" label="Pause" onClick={own.onPause} /> : <AnswerButton icon="play" label="Resume" onClick={own.onResume} />}
                {!speaking && <AnswerButton icon="refresh" label="Restart" onClick={own.onRestart} />}
              </>
            ) : (
              reader.supported && (
                <AnswerButton icon={reading ? 'stop' : 'speaker'} label={reading ? 'Stop reading' : 'Read the answer aloud'} onClick={() => reader.toggle(key, entry.answer ?? '')} />
              )
            )}
            <ShareButton title={title} text={entry.answer} className="h-11 min-w-11 justify-center" />
            {entry.answeredBy && <Chip tone="working">{entry.answeredBy}</Chip>}
            {tookLong(entry) ? (
              <span className="tabular-nums">answer took {formatSeconds(entry.tookMs ?? 0)}</span>
            ) : (
              entry.firstWordsMs !== undefined && <span className="tabular-nums">first words in {formatSeconds(entry.firstWordsMs)}</span>
            )}
          </span>
        </div>
      )}
    </li>
  );
}

/**
 * The pictures and files for his next turn (mw-q6n8m0.14, mw-6j8xmr): Attach (any number of files, of any kind) and Take a photo
 * (each photo joins the ones chosen) beside the hold button, every chosen file a chip with its own Remove, and Send when something is
 * chosen and nothing said. One send carries all of them.
 */
function PictureRow({ talk }: { talk: ReturnType<typeof useTalkLine> }) {
  const { line } = talk;
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const chosen = line.pictures;
  const busy = line.phase === 'listening' || line.phase === 'sending' || line.phase === 'waiting';
  const onChosen = (event: React.ChangeEvent<HTMLInputElement>) => {
    void talk.attach([...(event.target.files ?? [])]);
    event.target.value = '';
  };
  return (
    <div data-testid="talk-picture-row" className="flex w-full max-w-xl flex-col gap-1">
      {chosen.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Chosen for your next turn">
          {chosen.map((file, index) => (
            <li key={`${index}:${file.name}`} data-testid="talk-attached" className="flex max-w-full min-w-0 items-center gap-1.5 rounded-xl border border-line bg-surface py-1 pr-1 pl-1">
              {file.preview ? <img src={file.preview} alt="Attached picture" className="h-10 w-10 shrink-0 rounded-lg object-cover" /> : <Icon name="file" size={18} className="ml-1 shrink-0 text-muted" />}
              <span className="min-w-0 truncate text-[12.5px] text-muted">{file.name}</span>
              <IconButton icon="x" label={`Remove ${file.name}`} size="sm" onClick={() => talk.removePicture(index)} />
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-1">
        <IconButton icon="attach" label="Attach" onClick={() => picker.current?.click()} />
        <IconButton icon="camera" label="Take a photo" onClick={() => camera.current?.click()} />
        {chosen.length > 0 && (
          <Button
            variant="primary"
            className="ml-auto shrink-0"
            disabled={busy}
            title={busy ? 'What you chose goes with your next turn' : chosen.length === 1 ? 'Send it as a turn' : `Send all ${chosen.length} as a turn`}
            onClick={talk.sendPicture}
          >
            Send
          </Button>
        )}
      </div>
      <input ref={picker} type="file" hidden multiple onChange={onChosen} />
      <input ref={camera} type="file" hidden multiple accept="image/*" capture="environment" onChange={onChosen} />
    </div>
  );
}

/** `wordsRef`: where the screen leaves the line's words group (begin, heard, send, cancel) for whatever drives a turn from words with no hold of the button. */
export function TalkLineScreen({ wordsRef }: { wordsRef?: { current: TalkWords | undefined } } = {}) {
  const route = useRoute();
  // A Talk button elsewhere says what a new talk is about; the open talk is left as it is.
  const talk = useTalkLine({ fresh: route.view === 'line' && route.about !== undefined });
  useEffect(() => {
    if (wordsRef) wordsRef.current = talk.words;
  });
  const composerSettings = useComposerSettings();
  const { line } = talk;
  const reader = useReadAloud();
  const speech = useSpeech();
  const answerPaused = speech.key === TALK_ANSWER_KEY && speech.status === 'paused';
  const answerSpeech: AnswerSpeech = {
    turn: line.speaking?.turn ?? line.paused?.turn ?? line.talk?.turn,
    status: speech.key === TALK_ANSWER_KEY ? speech.status : 'idle',
    onStop: talk.cut,
    onPause: talk.pause,
    onResume: talk.resume,
    onRestart: talk.restart,
  };
  const controls = useRef<HTMLDivElement>(null);
  useLiveRoom(controls);
  const { scroller, onScroll, onTouch, pill, showNew } = useFollowEnd(talk.log);
  const { shown, hidden, loadEarlier, onScrolled } = useEarlierTalks(talk.earlier, scroller);
  const listening = line.phase === 'listening';
  const dead = !talk.supported || line.phase === 'sending' || line.phase === 'waiting';
  const micOpen = talk.mic === 'ready';
  const label = talk.wordsOpen ? 'Listening…' : buttonLabel(line.phase, talk.supported, micOpen, talk.holdFailed);
  const [calling, setCalling] = useState(false);
  // Ideas only was on when the request went: 'Recorded for after 21:00', shown and said (the turns do the same).
  const [callRecorded, setCallRecorded] = useState<string>();
  const onCallRecorded = (words: string | undefined) => {
    setCallRecorded(words);
    if (words !== undefined && canSpeak()) speak(words, { key: 'talk-recorded' });
  };
  const callRows = useCallLine();
  const callSent = waitingCall(callRows);
  const outbox = useOutbox();
  const callWaiting = outbox.find((row) => row.kind === 'call' && isUnsent(row));
  const calledFrom = route.view === 'line' ? route.call : undefined;
  const answered = useAnsweredRing();
  const ring = ringNote(callRows, calledFrom ?? answered);

  // A Talk button elsewhere says what this talk is about; the first turn carries it until he clears it.
  const routeAbout = route.view === 'line' ? route.about : undefined;
  const aboutKey = routeAbout ? `${routeAbout.kind}\n${routeAbout.id}\n${routeAbout.title}` : '';
  const { setAbout } = talk;
  useEffect(() => {
    setAbout(aboutKey ? routeAbout : undefined);
    // keyed on the address's words, not the object parseRoute makes each time
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aboutKey, setAbout]);

  // Opening the line from a ring's Answer is answering that ring: it stays answered when he comes back.
  useEffect(() => {
    if (calledFrom) void settingsRepo.setAnsweredRing(calledFrom);
  }, [calledFrom]);

  return (
    <Screen
      title="Talk"
      subtitle="A voice line to the Mayor"
      back={{ view: 'talk' }}
      actions={
        <a href={formatRoute({ view: 'prompts' })} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-raised hover:text-fg">
          <Icon name="sparkle" size={16} />
          Prompts
        </a>
      }
      bare
    >
      {line.about && (
        <div data-testid="talk-about" className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-2 text-[13px]">
          <span className="min-w-0 flex-1 truncate text-muted">About: {line.about.title}</span>
          <Button variant="ghost" size="sm" onClick={() => talk.setAbout(undefined)}>
            Clear
          </Button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scroller}
          onScroll={() => {
            onScroll();
            onScrolled();
          }} onWheel={onTouch} onTouchStart={onTouch} onPointerDown={onTouch} data-testid="talk-scroll" className="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <div className="mx-auto flex max-w-xl flex-col gap-4">
            {hidden > 0 && (
              <Button variant="ghost" size="sm" className="self-center" onClick={loadEarlier}>
                Show earlier talks
              </Button>
            )}
            {shown.map((earlier) => (
              <section key={earlier.id} data-testid="talk-earlier" className="flex flex-col gap-4">
                <TalkDivider at={earlier.startedAt} />
                <ol className="flex flex-col gap-4">
                  {earlier.log.map((entry) => (
                    <TalkTurnItem key={entry.turn} entry={entry} talkId={earlier.id} earlier reader={reader} />
                  ))}
                </ol>
              </section>
            ))}
            {shown.length > 0 && talk.log.length > 0 && <TalkDivider at={talk.log[0].releasedAt} />}
            <ol className="flex flex-col gap-4" data-testid="talk-log">
              {talk.log.map((entry) => (
                <TalkTurnItem
                  key={entry.turn}
                  entry={entry}
                  talkId={line.talk?.id ?? ''}
                  marks={line.talk && <TurnMark row={pendingTurn(outbox, line.talk.id, entry.turn)} />}
                  reader={reader}
                  answerSpeech={answerSpeech}
                />
              ))}
            </ol>
          </div>
        </div>
        {pill && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
            <Button size="sm" icon="down" className="pointer-events-auto shadow-lg" onClick={showNew}>
              New answer
            </Button>
          </div>
        )}
      </div>

      <div ref={controls} data-testid="talk-controls" className="flex shrink-0 flex-col items-center gap-3 border-t border-line bg-canvas px-4 pt-3 pb-4">
        <div role="status" aria-live="polite" className="pc-hold-status min-h-[2.75rem] w-full max-w-xl text-center text-[14px]">
          {listening ? (
            <p data-testid="live-transcript" className="pc-live-words bg-canvas text-fg">
              {micOpen || talk.wordsOpen ? talk.transcript || 'Listening…' : 'Starting the mic…'}
            </p>
          ) : (
            <p className={cx(talk.notice ? 'text-danger' : 'text-muted')}>
              {talk.notice ?? (answerPaused ? PAUSED : undefined) ?? (line.phase === 'waiting' && line.thinking ? THINKING : STATUS[line.phase]) ?? (talk.supported ? 'Hold the button and speak.' : '')}
            </p>
          )}
          {!talk.supported && <p className="text-danger">This browser cannot turn speech into text.</p>}
          {listening && micOpen && talk.mode === 'cloud' && (
            <p className="text-[11.5px] text-faint">
              {talk.fellBack
                ? 'Speech on this phone is not available, so your browser sends the audio to its speech service.'
                : 'Your browser sends the audio to its speech service.'}
            </p>
          )}
          {listening && micOpen && (
            <p data-testid="mic-name" className="text-[11.5px] text-faint">
              {micName(talk.input)}
            </p>
          )}
          {listening && micOpen && talk.mode === 'on-device' && <p className="text-[11.5px] text-faint">Speech is recognised on this phone.</p>}
        </div>
        <PresenceMark here={talk.here} />
        {callWaiting && (
          <p data-testid="call-pending" className="flex items-center justify-center gap-1.5 text-center text-[11.5px] text-faint">
            Call request <OutboxMark row={callWaiting} />
          </p>
        )}
        {callRecorded !== undefined && (
          <p data-testid="call-recorded" className="text-center text-[11.5px] text-muted">
            {callRecorded}
          </p>
        )}
        {callSent !== undefined && (
          <p data-testid="call-sent" className="text-center text-[11.5px] text-faint">
            {callSent.onChain
              ? `${callSent.received ? 'Received on chain' : 'On chain, not yet received'} ${clockHHMM(callSent.at)}, txid ${callSent.txid.slice(0, 8)}…`
              : `Call sent ${clockHHMM(callSent.at)}`}
          </p>
        )}

        {ring !== undefined && (
          <p data-testid="ring-note" className="text-center text-[13px] wrap-anywhere">
            {ring.missed ? 'Missed call' : 'The Mayor called'} {clockHHMM(ring.at)}: {ring.text}
          </p>
        )}

        <div role="group" aria-label="Model for this talk" className="flex items-center gap-2">
          {MODELS.map((model) => (
            <Button
              key={model.id}
              size="sm"
              variant={line.model === model.id ? 'primary' : 'secondary'}
              aria-pressed={line.model === model.id}
              disabled={line.phase !== 'idle'}
              onClick={() => talk.setModel(line.model === model.id ? undefined : model.id)}
            >
              {model.label}
            </Button>
          ))}
        </div>

        <CallMe open={calling} onClose={() => setCalling(false)} onRecorded={onCallRecorded} />

        <PictureRow talk={talk} />

        <HoldToTalkBar settings={composerSettings} label={label} listening={listening} disabled={dead} onPress={talk.press} onRelease={() => void talk.release()} onAbort={talk.abort} className={cx(HOLD_BAR_CLASS, 'flex-none')} />

        <div className="flex h-10 items-center gap-2">
          {line.phase === 'waiting' && <Button onClick={talk.cut}>Stop waiting</Button>}
          {line.phase === 'idle' && line.unsent && (
            <Button variant="primary" onClick={talk.retry}>
              Try again
            </Button>
          )}
          <Button variant="ghost" disabled={calling} onClick={() => setCalling(true)}>
            {CALL_ME}
          </Button>
          <Button variant="ghost" disabled={!talk.canEnd} onClick={talk.end}>
            End talk
          </Button>
        </div>
      </div>
    </Screen>
  );
}
