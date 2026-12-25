// src/cockpit/TalkScreen.tsx — every channel with the Mayor (plans/0021
// decision 10): the factory-wide thread first, then each bead and named channel he has
// talked about, most recent first, with what was said last and what is unread.
// Opening one shows it as a conversation with the composer; a bead's thread
// links through to the bead. Two panes on a wide screen. A thread of a finished
// bead, quiet for 3 days, or one he put away, sits under one Archived row
// (mw-2y46l.6); search looks through both. In every channel a post with replies
// shows one 'N replies' row; tapping it (or Reply on any post) opens that post's
// own thread with a Reply… composer (mw-hkg17.2, mw-909ci.2).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, EmptyState, Icon, IconButton, TimeAgo, cx, useAlive } from '../ui';
import { NOT_SAVED, sayWriteFailed } from '../ui/writeFailed';
import { Screen } from './Shell';
import { Conversation, SpeakAll } from './Conversation';
import { LiveCard, ThreadCards } from './LiveCard';
import { Composer } from './Composer';
import { TopicForm } from './TopicForm';
import { topicKey } from './topicKey';
import type { MessageRow } from '../data/db';
import type { LiveCard as LiveCardData } from '../model/cards';
import { useBeadComments, useBeadDetail, useCardRoot, useMessages, useOutbox, useStoredMessages, useThreadArchive, useThreadMessages, useThreadRead, useViewIndex, useWide } from './hooks';
import { pendingMessageItems } from '../model/outbox';
import { mergeConversation, type ConversationItem } from '../model/conversation';
import { groupPosts } from '../model/postThreads';
import { RepliesRow } from './RepliesRow';
import { beadHref, formatRoute } from '../nav/route';
import { navigate } from '../router';
import { useScrollMemory } from '../nav/scrollMemory';
import { messagesRepo, settingsRepo } from '../data/repositories';
import { parseThreadKey, type ThreadRef } from '../services/threads';
import { promptOfChannel } from '../services/prompts';
import { NoPosts } from './NoPosts';
import { PromptNote } from './PromptNote';
import { announceSeen, markThreadSeen } from '../services/seen';
import type { TalkAbout } from '../model/talkLine';
import { GENERAL, summariseThreads, titleFor, type ThreadSummary } from '../model/threads';
import { shareTitle } from '../model/shareText';

function ThreadRow({ thread, active, onToggleArchive }: { thread: ThreadSummary; active: boolean; onToggleArchive: (thread: ThreadSummary) => void }) {
  return (
    <li className="flex items-center">
      <a
        href={formatRoute({ view: 'talk', thread: thread.key })}
        aria-current={active ? 'true' : undefined}
        className={cx('flex min-w-0 flex-1 items-start gap-3 px-4 py-3 transition-colors', active ? 'bg-raised' : 'hover:bg-raised/60')}
      >
        <span className={cx('mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', thread.key === GENERAL ? 'bg-accent/15 text-accent' : 'bg-raised text-muted')}>
          <Icon name={thread.key === GENERAL ? 'layers' : thread.key.startsWith('bead:') ? 'check' : 'talk'} size={17} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className={cx('truncate text-[14.5px]', thread.unread ? 'font-semibold' : 'font-medium')}>{thread.title}</span>
            {thread.latest && <TimeAgo at={thread.latest.at} className="ml-auto shrink-0 text-[11.5px] text-faint" />}
          </span>
          <span className="flex items-center gap-2">
            <span className="line-clamp-1 flex-1 text-[13px] text-muted">
              {thread.latest ? `${thread.latest.sent ? 'You: ' : ''}${thread.latest.preview}` : thread.subtitle}
            </span>
            {thread.unread > 0 && (
              <span className="rounded-full bg-accent px-1.5 text-[11px] leading-[18px] font-semibold text-accent-fg">{thread.unread}</span>
            )}
          </span>
        </span>
      </a>
      {thread.key !== GENERAL &&
        (thread.archived ? (
          <Button size="sm" variant="ghost" className="mr-2" aria-label={`Unarchive ${thread.title}`} onClick={() => onToggleArchive(thread)}>
            Unarchive
          </Button>
        ) : (
          <IconButton icon="archive" size="sm" className="mr-2" label={`Archive ${thread.title}`} onClick={() => onToggleArchive(thread)} />
        ))}
    </li>
  );
}

function ThreadList({ threads, current, filter, onToggleArchive }: { threads: ThreadSummary[]; current?: string; filter: string; onToggleArchive: (thread: ThreadSummary) => void }) {
  const [showArchived, setShowArchived] = useState(false);
  const words = filter.trim().toLowerCase();
  const matching = words ? threads.filter((t) => `${t.title} ${t.subtitle}`.toLowerCase().includes(words)) : threads;
  const live = matching.filter((t) => !t.archived);
  const archived = matching.filter((t) => t.archived);
  const rows = (list: ThreadSummary[], testId: string) => (
    <ul className="divide-y divide-line" data-testid={testId}>
      {list.map((thread) => (
        <ThreadRow key={thread.key} thread={thread} active={thread.key === current} onToggleArchive={onToggleArchive} />
      ))}
    </ul>
  );

  // Searching looks through both: what matches, live first, then what matches among the archived.
  if (words) {
    return (
      <>
        {rows(live, 'thread-list')}
        {archived.length > 0 && (
          <>
            <div className="border-y border-line px-4 py-1.5 text-[12px] font-semibold tracking-[0.08em] text-faint uppercase">Archived</div>
            {rows(archived, 'archived-list')}
          </>
        )}
      </>
    );
  }
  if (showArchived && archived.length > 0) {
    return (
      <>
        <button type="button" onClick={() => setShowArchived(false)} className="flex w-full items-center gap-2 border-b border-line px-4 py-3 text-left text-sm text-muted hover:bg-raised/60">
          <Icon name="back" size={15} />
          Archived ({archived.length})
        </button>
        {rows(archived, 'archived-list')}
      </>
    );
  }
  return (
    <>
      {rows(live, 'thread-list')}
      {archived.length > 0 && (
        <button type="button" onClick={() => setShowArchived(true)} className="flex w-full items-center gap-3 border-t border-line px-4 py-3 text-left text-sm text-muted hover:bg-raised/60">
          <Icon name="archive" size={16} />
          <span className="flex-1">Archived ({archived.length})</span>
          <Icon name="forward" size={15} />
        </button>
      )}
    </>
  );
}

function NewChannel() {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button size="sm" icon="plus" onClick={() => setOpen(true)}>
        New channel
      </Button>
    );
  }
  return (
    <TopicForm
      onStart={(name) => {
        navigate({ view: 'talk', thread: topicKey(name) });
        setOpen(false);
      }}
    />
  );
}

function openReplies(channel: string, rootTxid: string) {
  navigate({ view: 'talk', thread: channel, root: rootTxid });
}

/** One channel: each post once, with one row for its replies. A bead's channel
 * merges the bead's own comments, which are always posts. */
function ChannelPane({ threadKey, prefill, held, msg }: { threadKey: string; prefill?: string; held: readonly MessageRow[]; msg?: string }) {
  const ref: ThreadRef | undefined = parseThreadKey(threadKey);
  const storeKey = threadKey === GENERAL ? undefined : threadKey;
  const { rows, read } = useThreadRead(storeKey, held);
  const bead = ref && 'bead' in ref ? ref.bead : undefined;
  const { detail } = useBeadDetail(bead);
  const outbox = useOutbox();
  const view = useViewIndex();
  const sharedAs = shareTitle(titleFor(threadKey, view?.index).title);
  // His messages still on their way (mw-jrx0s.10) read as his own, marked pending.
  const threads = useMemo(
    () => groupPosts([...mergeConversation(rows, detail?.comments ?? []), ...pendingMessageItems(outbox, rows, (thread) => thread === storeKey)]),
    [rows, detail, outbox, storeKey],
  );
  const posts = useMemo(() => threads.map((thread) => thread.root), [threads]);
  const byRoot = useMemo(() => new Map(threads.map((thread) => [thread.root.id, thread])), [threads]);
  const remember = useScrollMemory('channel');
  const [quote, setQuote] = useState<{ speaker: string; text: string } | null>(null);
  const promptName = ref && 'topic' in ref ? promptOfChannel(ref.topic) : undefined;

  useEffect(() => {
    void markThreadSeen(storeKey);
  }, [storeKey, rows.length]);

  return (
    <>
      <div ref={remember} className="scroll-thin min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl">
          <ThreadCards threadKey={storeKey} shareTitle={sharedAs} />
          <Conversation
            items={posts}
            focus={msg}
            shareTitle={sharedAs}
            onQuote={(item: ConversationItem) => setQuote({ speaker: item.speakerLabel, text: item.text })}
            onReply={(item) => {
              if (item.txid) openReplies(threadKey, item.txid);
            }}
            footer={(item) => {
              const thread = byRoot.get(item.id);
              return thread && thread.replyCount > 0 ? <RepliesRow channel={threadKey} thread={thread} /> : null;
            }}
            empty={promptName ? <PromptNote name={promptName} read={read} /> : <NoPosts read={read} />}
          />
        </div>
      </div>
      <Composer thread={ref} quote={quote} onClearQuote={() => setQuote(null)} prefill={prefill} autoFocus={!!prefill} />
    </>
  );
}

/** A live card as the post a thread is rooted at: only its txid, time and title, for groupPosts to hang replies on. */
function cardRoot(card: LiveCardData): ConversationItem {
  return { id: card.id, at: card.sentAt, speaker: 'mayor', speakerLabel: 'Mayor', kind: 'text', text: card.title, txid: card.id, source: 'message' };
}

/** One post with its replies in time order, and a composer that answers it. The
 * replies are found across every channel: one sent with no channel to a post of a
 * bead's or a named channel sits in Factory but belongs under its post (mw-gq6.170).
 * A live card is a post like any other: the card itself heads the thread, and a reply
 * to one of its updates is a reply to the card (mw-q6n8m0.13).
 * `threadKey` is the post's own channel. */
function RepliesPane({ threadKey, rootTxid, msg }: { threadKey: string; rootTxid: string; msg?: string }) {
  const ref: ThreadRef | undefined = parseThreadKey(threadKey);
  const storeKey = threadKey === GENERAL ? undefined : threadKey;
  const { rows, read } = useThreadRead(storeKey);
  const all = useMessages();
  const outbox = useOutbox();
  const bead = ref && 'bead' in ref ? ref.bead : undefined;
  const { detail } = useBeadDetail(bead);
  const view = useViewIndex();
  const card = useCardRoot(rootTxid);
  const thread = useMemo(() => {
    const wanted = rootTxid.toLowerCase();
    const waiting = pendingMessageItems(outbox, all, () => true);
    const posts = [...mergeConversation(all, detail?.comments ?? []), ...waiting];
    if (!card) return groupPosts(posts).find((candidate) => candidate.root.txid?.toLowerCase() === wanted);
    const updates = new Set(card.updates.map((txid) => txid.toLowerCase()));
    const answers = posts.map((post) => (post.re !== undefined && updates.has(post.re.toLowerCase()) ? { ...post, re: card.card.id } : post));
    return groupPosts([cardRoot(card.card), ...answers]).find((candidate) => candidate.root.txid?.toLowerCase() === wanted);
  }, [all, detail, rootTxid, outbox, card]);
  const items = useMemo(() => (thread ? [thread.root, ...thread.replies] : []), [thread]);
  // The card is drawn as the channel draws it, so the conversation under it holds the replies alone.
  const shown = card && thread ? thread.replies : items;
  const remember = useScrollMemory('replies');
  const [quote, setQuote] = useState<{ speaker: string; text: string } | null>(null);

  useEffect(() => {
    void markThreadSeen(storeKey);
  }, [storeKey, rows.length]);

  // A reply from another channel is read once its thread is open.
  useEffect(() => {
    for (const item of items) {
      if (item.unread) void messagesRepo.markRead(item.id).then(() => (item.txid ? announceSeen([item.txid]) : undefined));
    }
  }, [items]);

  return (
    <>
      <div ref={remember} className="scroll-thin min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-3xl">
          {card && (
            <div className="mb-3" data-testid="thread-root-card">
              <LiveCard card={card.card} titleOf={(bead) => view?.index.byId.get(bead)?.title} shareTitle={shareTitle(titleFor(threadKey, view?.index).title)} />
            </div>
          )}
          {(!card || shown.length > 0) && (
            <Conversation
              items={shown}
              focus={msg}
              windowed={false}
              shareTitle={shareTitle(titleFor(threadKey, view?.index).title)}
              onQuote={(item: ConversationItem) => setQuote({ speaker: item.speakerLabel, text: item.text })}
              empty={
                read === 'empty' ? <EmptyState icon="talk" title="That post is not on this phone">It may still be arriving; Back returns to the channel.</EmptyState> : <NoPosts read={read} />
              }
            />
          )}
        </div>
      </div>
      {thread && <Composer thread={ref} re={thread.root.txid} placeholder="Reply…" quote={quote} onClearQuote={() => setQuote(null)} />}
    </>
  );
}

function PaneFor({ threadKey, root, prefill, held, msg }: { threadKey: string; root?: string; prefill?: string; held: readonly MessageRow[]; msg?: string }) {
  return root ? (
    <RepliesPane key={`${threadKey}:${root}|${msg ?? ''}`} threadKey={threadKey} rootTxid={root} msg={msg} />
  ) : (
    <ChannelPane key={`${threadKey}|${prefill ?? ''}|${msg ?? ''}`} threadKey={threadKey} prefill={prefill} held={held} msg={msg} />
  );
}

/** What a Talk from a thread's header is about: the bead of a bead thread, else the channel (its key and name). */
function aboutThread(key: string, title: string): TalkAbout {
  return key.startsWith('bead:') ? { kind: 'bead', id: key.slice(5), title } : { kind: 'channel', id: key, title };
}

export function TalkScreen({ thread, root: linkedRoot, prefill, msg }: { thread?: string; root?: string; prefill?: string; msg?: string }) {
  const wide = useWide();
  // The channel list keeps its place whatever address opens beside it.
  const rememberList = useScrollMemory('channels', false);
  const view = useViewIndex();
  const [filter, setFilter] = useState('');
  const messages = useMessages();
  // A reply thread opens in the channel its post lives in, whatever channel the link names.
  const stored = useStoredMessages();
  const linkedRow = linkedRoot ? stored.find((row) => row.txid.toLowerCase() === linkedRoot.toLowerCase()) : undefined;
  // A Talk turn or a call record is no channel's post (§20, §21), so a root= naming one (a notification an older
  // build stored) has no thread to draw: the channel opens instead of the empty "not on this phone" state (mw-ev7oyy.63).
  const notAPost = linkedRow !== undefined && (linkedRow.class === 'talk' || linkedRow.class === 'call');
  const root = notAPost ? undefined : linkedRoot;
  const rootRow = root ? messages.find((row) => row.txid.toLowerCase() === root.toLowerCase()) : undefined;
  const current = thread !== undefined && rootRow ? (rootRow.thread ?? GENERAL) : thread;
  const inReplies = current !== undefined && root !== undefined;
  const channel = current ? titleFor(current, view?.index) : undefined;
  const { title, subtitle } = inReplies && channel ? { title: 'Thread', subtitle: `A post in ${channel.title} and its replies` } : (channel ?? { title: 'Channels', subtitle: '' });
  const bead = current?.startsWith('bead:') ? current.slice(5) : undefined;
  const rows = useThreadMessages(current === GENERAL ? undefined : current, messages);
  const speakItems = useMemo(() => mergeConversation(rows), [rows]);
  const choices = useThreadArchive();
  const comments = useBeadComments();
  const threads = useMemo(() => summariseThreads(messages, view?.index, choices, undefined, comments), [messages, view, choices, comments]);
  const currentThread = threads.find((t) => t.key === current);
  // An archive the phone refused to keep, said in the view he tapped it in.
  const [notSaved, setNotSaved] = useState<{ at?: string; said: string } | null>(null);
  const shown = useRef(current);
  useEffect(() => {
    shown.current = current;
  }, [current]);
  const alive = useAlive();
  const toggleArchive = (thread: ThreadSummary) => {
    const at = current;
    // Archiving the channel he is in leaves it at once, so there only a toast can say it was refused.
    const leaves = thread.key === current && !thread.archived;
    setNotSaved(null);
    void settingsRepo.setThreadArchived(thread.key, !thread.archived).catch(() => {
      sayWriteFailed(alive() && !leaves && shown.current === at, NOT_SAVED, (said) => setNotSaved({ at, said }), thread.title);
    });
    if (leaves) navigate({ view: 'talk' });
  };
  const archiveRefused = notSaved && notSaved.at === current && (
    <p role="alert" className="border-b border-line px-4 py-2 text-[13px] text-danger">
      {notSaved.said}
    </p>
  );

  const threadActions = (
    <>
      <SpeakAll items={speakItems} />
      {currentThread && currentThread.key !== GENERAL && (
        <IconButton icon="archive" label={currentThread.archived ? 'Unarchive channel' : 'Archive channel'} onClick={() => toggleArchive(currentThread)} />
      )}
      {bead && <IconButton icon="forward" label="Open the bead" onClick={() => navigate(beadHref(bead))} />}
      {current && <IconButton icon="mic" label="Talk" onClick={() => navigate({ view: 'line', about: aboutThread(current, channel?.title ?? current) })} />}
    </>
  );

  const list = (
    <>
      <div className="flex items-center gap-2 border-b border-line px-4 py-2.5">
        <label className="relative flex-1">
          <span className="sr-only">Find a channel</span>
          <Icon name="search" size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Find a channel" className="h-9 w-full pl-8 text-sm" />
        </label>
        <NewChannel />
      </div>
      {archiveRefused}
      <div ref={rememberList} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <ThreadList threads={threads} current={current} filter={filter} onToggleArchive={toggleArchive} />
      </div>
      <div className="shrink-0 border-t border-line px-4 py-2.5">
        <Button icon="mic" variant="primary" className="w-full" onClick={() => navigate({ view: 'line' })}>
          Talk to the Mayor
        </Button>
      </div>
    </>
  );

  if (wide) {
    return (
      <Screen title={current ? title : 'Channels'} subtitle={current ? subtitle : 'Every channel with the Mayor'} actions={current ? threadActions : undefined} bare>
        <div className="flex min-h-0 flex-1">
          <div className="flex w-[360px] shrink-0 flex-col border-r border-line">{list}</div>
          <div className="flex min-w-0 flex-1 flex-col">
            {current ? <PaneFor threadKey={current} root={root} prefill={prefill} held={messages} msg={msg} /> : <EmptyState icon="talk" title="Pick a channel">Or start with Factory.</EmptyState>}
          </div>
        </div>
      </Screen>
    );
  }

  if (current) {
    return (
      <Screen title={title} subtitle={subtitle} back={inReplies ? { view: 'talk', thread: current } : { view: 'talk' }} actions={threadActions} bare>
        {archiveRefused}
        <PaneFor threadKey={current} root={root} prefill={prefill} held={messages} msg={msg} />
      </Screen>
    );
  }

  return (
    <Screen title="Channels" subtitle="Every channel with the Mayor" bare>
      {list}
    </Screen>
  );
}
