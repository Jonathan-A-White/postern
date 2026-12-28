// src/cockpit/Composer.tsx — how he talks to the Mayor anywhere in the tree (plans/0021 decisions 10–12). The bar is
// voice-kit's Composer (mw-06ggew.5), set by POSTERN_COMPOSER_SETTINGS with his Talk and Send choices from Me over it
// (talkSettings.ts, mw-06ggew.6): by default hold to talk and let go to send (the words, the voice note and whatever is
// attached go as one message; a slide off keeps the words in the box, unsent), typing,
// any file from the picker, a paste or a drop, a photo from the camera, and the Send arrow beside the bar for files
// with no words. It opens on the text box, the mic standing in for Send until there is something to send.
// What is Postern's own rides on the kit's ways in: the words are this component's (a draft kept per channel, a
// saved prompt's '/name'), whatever he quotes sits on top and leads what he sends, files shared in from another app
// arrive after mount (and bring the bar out when they came with no words), a tap on a waiting picture opens the
// viewer and on any other file opens or downloads it, a picture is cut down by the outbox after Send, and the send is Postern's.
import { useEffect, useRef, useState } from 'react';
import { Composer as KitComposer, DEFAULT_LABELS, isListenSupported, type ComposerMessage, type ComposerOpen, type WaitingFile } from 'voice-kit/composer';
import { Icon, IconButton, cx, useAlive } from '../ui';
import { useWide } from './hooks';
import { refuseFile, sendToThread, useSend } from './send';
import { toast } from '../ui/toastStore';
import type { ThreadRef } from '../services/threads';
import { takePendingShare } from './shareInbox';
import { quoteBlock } from './quote';
import { usePromptCall } from './usePromptCall';
import { APP_NAME } from './holdBar';
import { useComposerSettings } from './talkSettings';
import { dropSentWords, keepFailedWords, keepLateWords, useDraft } from './useDraft';
import { useLiveRoom } from './useLiveRoom';
import { usePictureViewer } from 'pwa-kit/picture-viewer';
import { PosternPictureViewer } from './PosternPictureViewer';
import { openFile } from './openFile';
import { draftsRepo } from '../data/repositories';
import { activeAccountDbId } from '../data/db';
import { markSend } from '../services/sendTiming';

/** How long a file's object URL lives after a tap opened or downloaded it: the new tab or the save has read it by then. */
const OPENED_URL_MS = 60_000;

/** A tap on an attached file that is not a picture: the browser's own tab for a PDF or text, a download for any other. */
function openWaiting(blob: Blob, type: string, name: string): void {
  const url = URL.createObjectURL(blob);
  openFile(url, type, name);
  setTimeout(() => URL.revokeObjectURL(url), OPENED_URL_MS);
}

const NOTE_NOT_KEPT = 'Your words are kept in the message box. The voice recording was not kept.';

export interface ComposerProps {
  thread: ThreadRef | undefined;
  placeholder?: string;
  quote?: { speaker: string; text: string } | null;
  onClearQuote?: () => void;
  autoFocus?: boolean;
  /** The txid this message answers: it goes out as a reply in that message's thread (docs/protocol.md §14). */
  re?: string;
  /** Words already in the box when it opens (Run on a prompt opens it saying '/name '); the caret waits after them. */
  prefill?: string;
}

export function Composer({ thread, placeholder = 'Message the Mayor…', quote, onClearQuote, autoFocus, re, prefill }: ComposerProps) {
  const [text, setText] = useState(prefill ?? '');
  // The account he is speaking in. voice-kit hands a released hold's words over once the recogniser and the voice note are
  // done, which can be after a switch has taken this screen: they go as this account's all the same (mw-ncb3zqc).
  const [accountId] = useState(activeAccountDbId);
  // What he has typed and not sent waits on the phone, per channel (and per post for a reply), through a lock-out or a reload.
  const draftKey = draftsRepo.keyFor(thread, re);
  const draft = useDraft(draftKey, text, setText, prefill);
  const { takeShared } = draft;
  const prompt = usePromptCall(text, setText);
  const settings = useComposerSettings();
  const { run } = useSend();
  const alive = useAlive();
  const viewer = usePictureViewer();
  // On a phone the tab bar sits below the composer and keeps the bottom safe-area inset.
  const wide = useWide();
  const [shared, setShared] = useState<File[]>();
  const [open, setOpen] = useState<ComposerOpen>('box');
  // The kit goes back to `open` after a send: the bar stays out after a send from the bar, as it always has here, the box after one from the box.
  const root = useRef<HTMLDivElement>(null);
  useLiveRoom(root);
  // The files waiting to go that are not pictures, by name: the kit hands a tap back with a URL only for a picture or a voice note.
  const others = useRef(new Map<string, Blob>());
  // The box as the kit left it after he had gone, and whether it holds a recording it has not put anywhere yet.
  const leftBox = useRef<string>(undefined);
  const noted = useRef(false);

  // The kit's words, the whole box each time. A hold that keeps them (Send by button, sending blocked) can hand them back
  // once this screen has gone: what is new in them then goes into the draft (mw-06ggew.157).
  function changeText(next: string) {
    if (alive()) {
      noted.current = false;
      return setText(next);
    }
    const held = (leftBox.current ?? text).trim();
    leftBox.current = next;
    // an untouched prefill is not in the draft: it goes there with the words said over it
    const added = held && held !== prefill?.trim() && next.startsWith(`${held} `) ? next.slice(held.length + 1) : next;
    if (!added.trim()) return;
    keepLateWords(draftKey, added, accountId);
    // a draft holds no files
    if (noted.current) toast(NOTE_NOT_KEPT, 'error', 10_000);
    noted.current = false;
  }

  useEffect(() => {
    const share = takePendingShare();
    if (!share) return;
    // taken once: alive(), not a cancelled flag, so a StrictMode remount (which finds nothing left to take) still gets it
    void Promise.resolve().then(() => {
      if (!alive()) return;
      setShared(share.files.map((file) => new File([file.bytes as BlobPart], file.name, { type: file.type })));
      // under the saved draft, whichever of the two arrives first
      if (share.text) takeShared(share.text);
      // a file shared in with no words: the bar is ready, one hold sends the file with what he says
      else if (isListenSupported()) setOpen('bar');
    });
  }, [alive, takeShared]);

  function refuse(file: { name: string; type: string; size: number }): string | undefined {
    const refusal = refuseFile(file);
    if (!refusal && file instanceof Blob && !file.type.startsWith('image/')) others.current.set(file.name, file);
    // the kit asks this of a hold's recording, under this name, before it puts it anywhere
    if (!refusal && file.name === DEFAULT_LABELS.voiceNote) noted.current = true;
    return refusal;
  }

  function tap(file: WaitingFile) {
    const blob = others.current.get(file.name);
    if (file.type.startsWith('image/') && file.preview) viewer.open({ src: file.preview, name: file.name, type: file.type });
    else if (blob) openWaiting(blob, file.type, file.name);
    else if (file.preview) openFile(file.preview, file.type, file.name);
  }

  // Send is free at once (mw-8xe671n): a 2 MB photo held the box 3 s on a phone while it was cut down and written. The message
  // is handed to the outbox and the box empties now; its bubble shows in the thread, pending, once it is written, and the outbox
  // cuts a picture down before its upload. Should the phone fail to keep it, the toast says so and his words and files come back.
  function send({ text: words, files }: ComposerMessage): boolean {
    markSend('tap');
    noted.current = false;
    const body = `${quote ? quoteBlock(quote) : ''}${words}`;
    void run(() => sendToThread(thread, body, files, re, undefined, accountId)).then((queued) => {
      if (queued) return;
      // into the box now open on this channel's draft, or into the draft itself once he has left: words put there since (a
      // later hold's, or typed) stay, under the ones that failed
      keepFailedWords(draftKey, { body, words }, accountId);
      if (!alive()) return;
      // their draft may have been dropped at the tap, with the box unchanged since
      draft.resave();
      if (files.length > 0) setShared(files.map((file) => new File([file.bytes as BlobPart], file.name, { type: file.type })));
    });
    // A spoken send leaves the box as it is (voice-kit composer 0.9.2, mw-06ggew.28): words there that are not the ones
    // going are a later hold's, and their draft stays with them.
    const boxed = text.trim();
    if (alive()) {
      if (!boxed || boxed === words) draft.discard();
    } else if (boxed === words) dropSentWords(draftKey, words, accountId);
    others.current.clear();
    setOpen(root.current?.querySelector<HTMLElement>('[data-testid="composer"]')?.dataset.layout === 'bar' ? 'bar' : 'box');
    onClearQuote?.();
    markSend('free');
    return true;
  }

  return (
    <div ref={root} className="contents">
      <KitComposer
        settings={settings}
        open={open}
        appName={APP_NAME}
        text={text}
        onTextChange={changeText}
        onSend={send}
        refuseFile={refuse}
        onNotice={(message) => toast(message, 'error')}
        labels={{ placeholder, view: (name) => (others.current.has(name) ? `Open ${name}` : `View ${name}`) }}
        autoFocus={autoFocus || !!prefill}
        canSendEmpty={!!quote}
        incomingFiles={shared}
        onFileTap={tap}
        onKeyDown={prompt.onKeyDown}
        fieldOverlay={prompt.overlay}
        sendBlocked={prompt.blocked}
        renderSend={prompt.renderSend}
        className={cx(wide && 'pb-safe')}
        top={
          <>
            {quote && (
              <div className="flex items-start gap-2 border-b border-line px-3 py-2 text-[12.5px] text-muted">
                <Icon name="quote" size={14} className="mt-0.5 shrink-0" />
                <p className="line-clamp-2 flex-1">
                  <span className="font-semibold">{quote.speaker}:</span> {quote.text}
                </p>
                <IconButton icon="x" label="Remove quote" size="sm" onClick={onClearQuote} />
              </div>
            )}
            {prompt.top}
          </>
        }
      />
      {viewer.shown && <PosternPictureViewer picture={viewer.shown} onClose={viewer.close} />}
    </div>
  );
}
