// src/cockpit/Conversation.tsx — a thread as a conversation (plans/0021 decision
// 10): his words on the right, the Mayor's on the left, Builders' comments
// marked as theirs; each with who and when, Markdown rendered, a question with
// its answers tappable in place, a voice note playable with what was heard in
// it, an image shown, a file openable, and the Mayor's words readable aloud.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, Icon, IconButton, cx, useAlive } from '../ui';
import { Markdown } from '../markdown';
import { answersGiven, askedAgainAt, attachmentLabel, type ConversationItem, type GivenAnswer, sentWords } from '../model/conversation';
import { answeredQuestion, needOfQuestion } from '../model/needs';
import { clockTime } from '../services/age';
import { openAttachment } from '../services/blobs';
import { toast } from '../ui/toastStore';
import { useLive } from '../services/live';
import { isSupported as canSpeak, speak, stop as stopSpeaking, useSpeechFailure } from '../services/speech';
import { useSpeaking } from './useSpeaking';
import { useAnswers, useBeadTitles, useOutbox, useRecordedNotes, useStoredComments, useThreadMessages, useUnlockedKey, useViewIndex } from './hooks';
import { pendingAnswer } from '../model/outbox';
import { FailedNote, OutboxMark, TappablePendingMark, WaitLine } from './OutboxMark';
import { PendingMark } from './PendingMark';
import { ShareButton } from './ShareButton';
import { VoicePlayer } from './VoicePlayer';
import { usePictureViewer } from 'pwa-kit/picture-viewer';
import { PosternPictureViewer } from './PosternPictureViewer';
import { hasSave, openFile, saveFile } from './openFile';
import { messageShareText } from '../model/shareText';
import { sendAnswer } from './send';
import { sayWriteFailed } from '../ui/writeFailed';
import { useOneTap } from './oneTap';
import { threadKey, type Attachment } from '../services/threads';
import { markSend } from '../services/sendTiming';

function dayLabel(at: number): string {
  const date = new Date(at);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}

/** How far outside the scroll box (or the screen) a file may be and still load: about a screen ahead. */
const LOAD_AHEAD = '600px 0px';

/** Whether `ref`'s element has come near the viewport (its scroll box, or the screen), and stays so once it has.
 * Where the browser has no IntersectionObserver every file counts as near and loads at once. */
function useNearViewport(): [React.RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (near || !el) return;
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setNear(true), { root: scrollBoxOf(el), rootMargin: LOAD_AHEAD });
    observer.observe(el);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near];
}

/** One file: loaded only once it nears the viewport (mw-gq6.284), a placeholder until then. */
export function AttachmentView({ attachment, direction }: { attachment: Attachment; direction: 'sent' | 'received' }) {
  const [ref, near] = useNearViewport();
  return (
    <div ref={ref}>
      <AttachmentBody attachment={attachment} direction={direction} near={near} />
    </div>
  );
}

function fileSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function AttachmentBody({ attachment, direction, near }: { attachment: Attachment; direction: 'sent' | 'received'; near: boolean }) {
  const key = useUnlockedKey();
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const inline = attachment.mime.startsWith('image/') || attachment.mime.startsWith('audio/');
  const viewer = usePictureViewer();
  const { reconnects } = useLive();
  // A failed load is tried again by itself once, when the stream reconnects or
  // the app returns to the foreground; after that it waits for a tap on Retry.
  const autoRetried = useRef(false);
  const failed = useRef(false);
  const seenReconnects = useRef(reconnects);
  const alive = useAlive();

  useEffect(() => {
    if (!key || !inline || !near) return;
    let cancelled = false;
    openAttachment(attachment, { key, direction })
      .then((opened) => {
        if (cancelled) return;
        failed.current = false;
        setUrl(opened);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        failed.current = true;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [attachment, direction, key, inline, near, attempt]);

  function retry(automatic: boolean) {
    if (automatic) {
      if (!failed.current || autoRetried.current) return;
      autoRetried.current = true;
    } else {
      autoRetried.current = false;
    }
    failed.current = false;
    setError(undefined);
    setAttempt((n) => n + 1);
  }

  useEffect(() => {
    if (seenReconnects.current === reconnects) return;
    seenReconnects.current = reconnects;
    retry(true);
  }, [reconnects]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') retry(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  async function open() {
    if (!key) return;
    try {
      const opened = url ?? (await openAttachment(attachment, { key, direction }));
      // a picture opens full screen; a PDF or text in a new tab; any other file downloads
      if (attachment.mime.startsWith('image/')) viewer.open({ src: opened, name: attachment.name, type: attachment.mime });
      else openFile(opened, attachment.mime, attachment.name);
    } catch (err) {
      failed.current = true;
      if (alive()) setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function save() {
    if (!key) return;
    try {
      saveFile(url ?? (await openAttachment(attachment, { key, direction })), attachment.name);
      toast(`Saved ${attachment.name ?? 'file'} to Downloads`);
    } catch (err) {
      failed.current = true;
      sayWriteFailed(alive(), err instanceof Error ? err.message : String(err), setError, `Saving ${attachment.name ?? 'file'} failed`);
    }
  }

  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-danger">
        <span>Could not load this file: {error}</span>
        <Button size="sm" variant="secondary" onClick={() => retry(false)}>
          Retry
        </Button>
      </div>
    );
  }
  if (attachment.mime.startsWith('image/')) {
    return url ? (
      <>
        <button type="button" aria-label="View picture" onClick={() => void open()} className="block overflow-hidden rounded-xl">
          <img src={url} alt="Attached image" className="max-h-80 w-auto max-w-full object-contain" />
        </button>
        {viewer.shown && <PosternPictureViewer picture={viewer.shown} onClose={viewer.close} />}
      </>
    ) : (
      <div className="flex h-40 w-56 max-w-full items-center justify-center rounded-xl bg-sunken text-faint">
        <Icon name="image" size={24} />
      </div>
    );
  }
  if (attachment.mime.startsWith('audio/')) {
    return url ? <VoicePlayer src={url} /> : <div className="h-10 w-64 animate-pulse rounded-full bg-sunken" />;
  }
  const chip = (
    <button type="button" onClick={() => void open()} className="inline-flex min-w-0 items-center gap-2 rounded-xl border border-line bg-sunken px-3 py-2 text-sm hover:border-line-strong">
      <Icon name="file" size={18} />
      <span className="min-w-0 truncate">{attachment.name ?? attachmentLabel(attachment)}</span> · {fileSize(attachment.size)}
    </button>
  );
  // A PDF or text file opens in a tab on the tap, so a Save sits beside it: nothing else would keep it under its name.
  if (!hasSave(attachment.mime)) return chip;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {chip}
      <Button size="sm" variant="secondary" aria-label={`Save ${attachment.name ?? 'file'}`} onClick={() => void save()}>
        <Icon name="save" size={15} />
        Save
      </Button>
    </div>
  );
}

/** Every file of one message: a lone file as it always was; several, images two to a row. */
export function AttachmentList({ attachments, direction }: { attachments: Attachment[]; direction: 'sent' | 'received' }) {
  if (attachments.length === 1) {
    return (
      <div className="mb-1.5">
        <AttachmentView attachment={attachments[0]} direction={direction} />
      </div>
    );
  }
  return (
    <div className="mb-1.5 grid grid-cols-2 gap-1.5" data-testid="attachment-list">
      {attachments.map((file, i) => (
        <div key={`${file.hash}:${i}`} className={file.mime.startsWith('image/') ? 'min-w-0' : 'col-span-2'}>
          <AttachmentView attachment={file} direction={direction} />
        </div>
      ))}
    </div>
  );
}

/** Options this short stay a row of pills; any longer one stacks them all as full-width wrapped buttons. */
const SHORT_OPTION = 40;

/** 'A: words' as a bold 'A:' and the words; any other option is its own text. */
function OptionLabel({ option }: { option: string }) {
  const lettered = /^([A-Za-z0-9]{1,2}:)\s+([\s\S]*)$/.exec(option);
  if (!lettered) return <>{option}</>;
  return (
    <>
      <strong className="font-bold">{lettered[1]}</strong> {lettered[2]}
    </>
  );
}

/** A question is answered once: his tap sends one answer, then the options go dead and the card says what he
 * answered and when. The answer he sent (the app's own record of it) is the truth, so it reads the same after a
 * reload; a send that failed leaves the options tappable and says so. His words naming an option and the
 * factory's ANSWER comment count too (mw-gq6.214), as on Needs you, whether or not they sit in this thread.
 * `until` is when the bead asked again (ms), where the words for this question end. */
function QuestionBlock({ item, given, until }: { item: ConversationItem; given?: GivenAnswer; until?: number }) {
  const question = item.question;
  const tapped = useOneTap(question?.bead ?? '', `answer:${item.id}`);
  const alive = useAlive();
  const [failed, setFailed] = useState(false);
  const outbox = useOutbox();
  const asks = question !== undefined && question.bead !== '';
  const inBeadThread = useThreadMessages(asks ? threadKey({ bead: question.bead }) : undefined);
  const inFactory = useThreadMessages(undefined);
  const comments = useStoredComments(asks ? question.bead : '');
  const sent = useAnswers();
  const view = useViewIndex();
  // Words in Factory that name no bead answer this card only when it is the one question open.
  const open = view?.index.view.needs.filter((need) => need.kind === 'question' && need.bead !== '') ?? [];
  const soleQuestion = open.length === 1 && open[0].bead === question?.bead;
  const inWords = useMemo(
    () => (question && asks ? answeredQuestion(needOfQuestion(question, item.at), { sent, comments, messages: [...inBeadThread, ...inFactory], outbox, soleQuestion, txid: item.txid }, until) : undefined),
    [question, asks, item.at, item.txid, sent, comments, inBeadThread, inFactory, outbox, soleQuestion, until],
  );
  if (!question) return null;
  // An answer still in the outbox (mw-jrx0s.10) is dead and says so too: it is marked pending until it has gone.
  const queued = pendingAnswer(outbox, question.bead, item.at, item.txid);
  const answered = given ?? (tapped.said ? { answer: tapped.said.label, at: tapped.said.at } : queued ? { answer: queued.label ?? '', at: queued.created } : inWords ? { answer: inWords.label, at: inWords.at } : undefined);
  const dead = answered !== undefined || tapped.waiting;
  const stacked = question.options.some((option) => option.length >= SHORT_OPTION);

  async function choose(option: string) {
    if (dead) return;
    setFailed(false);
    const sent = await tapped.tap(() => sendAnswer(question!.bead, option, ...(item.txid !== undefined ? [item.txid] : [])), `Answered: ${option}`, option);
    if (sent === undefined && alive()) setFailed(true);
  }

  return (
    <>
      <div className={cx('mt-2 flex gap-2', stacked ? 'flex-col' : 'flex-wrap')}>
        {question.options.map((option) => (
          <Button
            key={option}
            size="sm"
            wrap={stacked}
            variant={option === question.rec ? 'primary' : 'secondary'}
            disabled={dead}
            onClick={() => void choose(option)}
          >
            {stacked ? (
              <span className="min-w-0">
                <OptionLabel option={option} />
                {option === question.rec && <span className="ml-1.5 text-[10.5px] font-normal opacity-75">rec.</span>}
              </span>
            ) : (
              <>
                {option}
                {option === question.rec && <span className="text-[10.5px] opacity-75">rec.</span>}
              </>
            )}
          </Button>
        ))}
      </div>
      {answered && (
        <p role="status" className="mt-2 flex min-w-0 items-start gap-1.5 text-[13px] text-muted">
          <Icon name="check" size={15} className="mt-0.5 shrink-0" />
          <span className="min-w-0 wrap-anywhere">
            Answered: {answered.answer} {clockTime(new Date(answered.at))}
          </span>
          {queued && <OutboxMark row={queued} />}
        </p>
      )}
      {failed && !dead && (
        <p role="alert" className="mt-2 text-[13px] text-danger">
          Your answer did not send. Tap an option to try again.
        </p>
      )}
    </>
  );
}

/** What the Mayor's host heard in a voice note (docs/protocol.md §14), under its player: two lines, with
 * 'more' only when the words run past them, so the tap always has something to open. */
function Transcript({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [runsLong, setRunsLong] = useState(false);
  // Measured on the clamped paragraph; where nothing is laid out (clientHeight 0) the length stands in.
  const measure = useCallback(
    (el: HTMLElement | null) => {
      if (el && !open) setRunsLong(el.clientHeight > 0 ? el.scrollHeight > el.clientHeight + 1 : text.length > 120);
    },
    [open, text],
  );
  return (
    <div className="mt-1.5 border-l-2 border-line-strong pl-2 text-[13px] text-muted" data-testid="transcript">
      <p ref={measure} data-testid="transcript-text" className={cx('wrap-anywhere', !open && 'line-clamp-2')}>
        <span className="font-semibold">Heard:</span> {text}
      </p>
      {runsLong && (
        <button type="button" aria-expanded={open} className="font-semibold text-accent hover:underline" onClick={() => setOpen((was) => !was)}>
          {open ? 'less' : 'more'}
        </button>
      )}
    </div>
  );
}

interface BubbleProps {
  item: ConversationItem;
  given?: GivenAnswer;
  until?: number;
  shareTitle: string;
  /** The bead titles the speaker says in place of ids, read when it speaks (so a new view redraws no bubble). */
  titles: () => ReadonlyMap<string, string>;
  onQuote?: (item: ConversationItem) => void;
  onReply?: (item: ConversationItem) => void;
  /** This is the item the conversation was opened at (a Search result): drawn marked. */
  found?: boolean;
}

/** Whether two items read the same. Every change to the database rebuilds every item as a new object, so the
 * bubble is kept on what the item says, not on which object it is (mw-q6n8m0.6). */
function sameItem(a: ConversationItem, b: ConversationItem): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof ConversationItem)[];
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const x = a[key];
    const y = b[key];
    return x === y || (typeof x === 'object' && x !== null && typeof y === 'object' && y !== null && JSON.stringify(x) === JSON.stringify(y));
  });
}

function sameBubble(a: BubbleProps, b: BubbleProps): boolean {
  return (
    a.shareTitle === b.shareTitle &&
    a.until === b.until &&
    a.titles === b.titles &&
    a.onQuote === b.onQuote &&
    a.onReply === b.onReply &&
    a.found === b.found &&
    a.given?.answer === b.given?.answer &&
    a.given?.at === b.given?.at &&
    sameItem(a.item, b.item)
  );
}

const Bubble = memo(function Bubble({ item, given, until, shareTitle, titles, onQuote, onReply, found }: BubbleProps) {
  const speakKey = `message:${item.id}`;
  const reading = useSpeaking(speakKey);
  const voiceFailure = useSpeechFailure(speakKey);
  // A message of his own drawn in its thread before it has gone: the 'shown' stage of a send (mw-8xe671n).
  const queuedId = item.pending ? item.outboxId : undefined;
  useEffect(() => {
    if (queuedId !== undefined) markSend('shown');
  }, [queuedId]);
  const mine = item.speaker === 'you';
  const shared = messageShareText(item);
  const builder = item.speaker === 'builder' || item.speaker === 'factory' || item.speaker === 'other';
  if (item.kind === 'action' || item.kind === 'answer') {
    return (
      <div className={cx('flex', mine ? 'justify-end' : 'justify-start')}>
        <Chip wrap tone={item.kind === 'answer' ? 'needs' : 'done'} icon={item.kind === 'answer' ? 'check' : 'release'}>
          {item.kind === 'answer' ? `${item.speakerLabel} answered: ${item.text}` : item.text}
        </Chip>
      </div>
    );
  }
  return (
    <div className={cx('group flex flex-col', mine ? 'items-end' : 'items-start')} data-testid="message">
      <div
        className={cx(
          'relative max-w-[88%] rounded-2xl px-3.5 py-2.5 lg:max-w-[75%]',
          mine ? 'rounded-br-md bg-mine' : 'rounded-bl-md border border-line bg-theirs',
          builder && 'border-dashed',
          item.pending && 'opacity-60',
          found && 'ring-2 ring-accent ring-offset-2 ring-offset-canvas',
        )}
      >
        {!mine && <p className={cx('mb-0.5 text-[11.5px] font-semibold', item.speaker === 'mayor' ? 'text-accent' : 'text-muted')}>{item.speakerLabel}</p>}
        {item.attachments && item.attachments.length > 0 && <AttachmentList attachments={item.attachments} direction={mine ? 'sent' : 'received'} />}
        {item.text && <Markdown text={item.text} wrap />}
        {item.transcript !== undefined && item.transcript.trim() !== '' && <Transcript text={item.transcript} />}
        {item.kind === 'question' && <QuestionBlock item={item} given={given} until={until} />}
      </div>
      <div className="mt-0.5 flex items-center gap-1 px-1 text-[11px] text-faint">
        <span>{sentWords(item, clockTime(new Date(item.at)))}</span>
        {item.pending && item.outboxId !== undefined && (item.failure !== undefined ? <FailedNote id={item.outboxId} failure={item.failure} /> : <TappablePendingMark id={item.outboxId} note={item.note} />)}
        {item.pending && item.outboxId === undefined && <PendingMark />}
        {item.unread && <span className="font-semibold text-accent">· new</span>}
        {item.speaker !== 'you' && item.text && canSpeak() && (
          <button
            type="button"
            aria-label={reading ? 'Stop reading' : 'Read aloud'}
            className="rounded p-0.5 hover:text-fg"
            onClick={() => (reading ? stopSpeaking() : speak(item.text, { titles: titles(), key: speakKey }))}
          >
            <Icon name={reading ? 'stop' : 'speaker'} size={13} />
          </button>
        )}
        {onReply && item.txid && (item.kind === 'text' || item.kind === 'attachment') && (
          <button type="button" className="rounded px-1 font-semibold text-muted hover:text-fg" onClick={() => onReply(item)}>
            Reply
          </button>
        )}
        {shared && <ShareButton title={shareTitle} text={shared} />}
        {onQuote && item.text && (
          <button type="button" aria-label="Quote this" className="rounded p-0.5 opacity-0 group-hover:opacity-100 hover:text-fg focus:opacity-100" onClick={() => onQuote(item)}>
            <Icon name="quote" size={13} />
          </button>
        )}
      </div>
      {mine && item.recorded && (
        <p data-testid="recorded-note" className="px-1 text-[11.5px] wrap-anywhere text-muted">
          {item.recorded}
        </p>
      )}
      {item.pending && item.failure === undefined && item.note && <WaitLine note={item.note} className="block max-w-[88%] min-w-0 px-1 text-right text-[11.5px] wrap-anywhere text-muted lg:max-w-[75%]" />}
      {voiceFailure !== null && (
        <p role="status" className="px-1 text-[11px] text-danger">
          Voice failed: {voiceFailure}
        </p>
      )}
    </div>
  );
}, sameBubble);

/** The nearest ancestor that scrolls on its own, or null when only the page does. The page is never
 * one: html and body are overflow:hidden but can still be moved by a script, and on a phone with its
 * keyboard open that leaves the screen pushed up (mw-jkrnxu.1). */
function scrollBoxOf(el: HTMLElement): HTMLElement | null {
  for (let up = el.parentElement; up && up !== document.body && up !== document.documentElement; up = up.parentElement) {
    const { overflowY } = getComputedStyle(up);
    if (overflowY === 'auto' || overflowY === 'scroll') return up;
  }
  return null;
}

/** How many of a channel's newest messages are drawn, and how many more each 'Show earlier' adds: a channel of
 * hundreds is never all in the page at once (mw-q6n8m0.6). */
export const CHANNEL_WINDOW = 60;

/** How many messages before the one a Search result opens at are drawn with it, when it is further back than the window. */
const FOUND_CONTEXT = 3;

export function Conversation({
  items,
  windowed = true,
  onQuote,
  onReply,
  footer,
  empty,
  className,
  scrollOnOpen = true,
  shareTitle = 'Postern',
  focus,
}: {
  items: ConversationItem[];
  /** Draw only the newest CHANNEL_WINDOW items, with 'Show earlier' above them. Off for one post and its replies. */
  windowed?: boolean;
  onQuote?: (item: ConversationItem) => void;
  /** Shows a Reply button on a message that can be answered in a thread of its own (General). */
  onReply?: (item: ConversationItem) => void;
  /** What sits under an item's bubble: General's 'N replies' row. */
  footer?: (item: ConversationItem) => React.ReactNode;
  empty?: React.ReactNode;
  className?: string;
  /** Scroll to the newest message when first shown; always scroll on a new one.
   * Off where the conversation sits under other content (a bead on a phone). */
  scrollOnOpen?: boolean;
  /** The title Share gives the phone's share sheet: shareTitle() of the channel this conversation is in. */
  shareTitle?: string;
  /** Open at this item instead of the newest, however far back it is, and mark it: the txid of a message, or
   * the id of a comment (a Search result's target, route's `msg`). Nothing happens when no item is it. */
  focus?: string;
}) {
  const end = useRef<HTMLDivElement>(null);
  const seen = useRef<number | null>(null);
  const count = items.length;
  const titles = useBeadTitles();
  const recordedNotes = useRecordedNotes();
  // The item asked for, its place among the items, and (once it is drawn) the element that holds it.
  const wanted = focus?.toLowerCase();
  const foundAt = wanted === undefined ? -1 : items.findIndex((item) => item.id.toLowerCase() === wanted || item.txid?.toLowerCase() === wanted);
  const foundBox = useRef<HTMLDivElement>(null);
  const landedOn = useRef<string | undefined>(undefined);
  const present = foundAt >= 0;
  useLayoutEffect(() => {
    const first = seen.current === null;
    if ((first && scrollOnOpen) || (!first && count > (seen.current ?? 0))) {
      // Move the conversation's own scroll box, never an ancestor outside it (what scrollIntoView does).
      const box = end.current && scrollBoxOf(end.current);
      // Not while it is yet to land on the item it was asked to open at: that is the landing's to do, just below.
      if (box && !(present && landedOn.current !== wanted)) box.scrollTop = box.scrollHeight;
    }
    seen.current = count;
  }, [count, scrollOnOpen, present, wanted]);

  useLayoutEffect(() => {
    const target = foundBox.current;
    const box = target && scrollBoxOf(target);
    if (!target || !box || landedOn.current === wanted) return;
    // Centre it in the conversation's own scroll box (never an ancestor outside it); the box clamps at its ends.
    const [at, within] = [target.getBoundingClientRect(), box.getBoundingClientRect()];
    box.scrollTop += at.top - within.top - Math.max(0, (box.clientHeight - at.height) / 2);
    landedOn.current = wanted;
  }, [wanted, present]);

  const given = useMemo(() => answersGiven(items), [items]);
  const askedAgain = useMemo(() => askedAgainAt(items), [items]);

  // The handlers and titles a parent hands in are new on every render of the parent; the bubbles get ones that
  // stay the same and call the latest, so typing or a database change redraws no bubble that did not change.
  const latest = useRef({ onQuote, onReply, titles });
  useLayoutEffect(() => {
    latest.current = { onQuote, onReply, titles };
  });
  const quote = useCallback((item: ConversationItem) => latest.current.onQuote?.(item), []);
  const reply = useCallback((item: ConversationItem) => latest.current.onReply?.(item), []);
  const titlesNow = useCallback(() => latest.current.titles, []);

  // The window: the newest `shown` items. 'Show earlier' adds a page above and keeps the screen where it was.
  // An item asked for that is further back than that is drawn too, with a few before it, whatever the window.
  const [shown, setShown] = useState(CHANNEL_WINDOW);
  const reach = Math.max(shown, foundAt >= 0 ? count - foundAt + FOUND_CONTEXT : 0);
  const anchor = useRef<{ box: HTMLElement; height: number; top: number } | null>(null);
  const hidden = windowed ? Math.max(0, count - reach) : 0;
  useLayoutEffect(() => {
    const kept = anchor.current;
    if (!kept) return;
    anchor.current = null;
    kept.box.scrollTop = kept.top + (kept.box.scrollHeight - kept.height);
  }, [shown]);
  function showEarlier() {
    const box = end.current && scrollBoxOf(end.current);
    anchor.current = box ? { box, height: box.scrollHeight, top: box.scrollTop } : null;
    setShown(reach + CHANNEL_WINDOW);
  }

  if (count === 0) return <div className={className}>{empty}</div>;
  const visible = hidden > 0 ? items.slice(hidden) : items;
  const days = visible.map((item) => dayLabel(item.at));
  return (
    // overflow-anchor off: the browser must not also move the screen when 'Show earlier' adds messages above
    <div className={cx('message-list flex flex-col gap-3 [overflow-anchor:none]', className)} data-testid="conversation">
      {hidden > 0 && (
        <Button size="sm" variant="secondary" className="self-center" onClick={showEarlier}>
          Show earlier ({hidden} more)
        </Button>
      )}
      {visible.map((item, i) => {
        const day = days[i];
        const showDay = i === 0 || day !== days[i - 1];
        const isFound = hidden + i === foundAt;
        return (
          <div key={item.id} className="flex flex-col gap-3" {...(isFound ? { ref: foundBox, 'data-found': true } : {})}>
            {showDay && (
              <div className="flex items-center gap-3 py-1 text-[11px] font-semibold tracking-wide text-faint uppercase">
                <span className="h-px flex-1 bg-line" />
                {day}
                <span className="h-px flex-1 bg-line" />
              </div>
            )}
            <Bubble item={item.recorded === undefined && item.txid && recordedNotes[item.txid] ? { ...item, recorded: recordedNotes[item.txid] } : item} given={given.get(item.id)} until={askedAgain.get(item.id)} shareTitle={shareTitle} titles={titlesNow} onQuote={onQuote && quote} onReply={onReply && reply} found={isFound} />
            {footer?.(item)}
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}

export function SpeakAll({ items }: { items: ConversationItem[] }) {
  const titles = useBeadTitles();
  const reading = useSpeaking('last-mayor-message');
  const last = [...items].reverse().find((item) => item.speaker === 'mayor' && item.text);
  if (!last || !canSpeak()) return null;
  return (
    <IconButton
      icon={reading ? 'stop' : 'speaker'}
      label={reading ? 'Stop reading' : "Read the Mayor's last message aloud"}
      onClick={() => (reading ? stopSpeaking() : speak(last.text, { titles, key: 'last-mayor-message' }))}
    />
  );
}
