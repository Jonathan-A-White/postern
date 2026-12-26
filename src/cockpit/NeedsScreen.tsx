// src/cockpit/NeedsScreen.tsx — where the cockpit opens (plans/0021 decision 8):
// the factory's pulse, then everything waiting on the Governor in one queue,
// most blocking first, then anything new from the Mayor he has not read. This
// replaces the old Inbox and Projects' "Needs you" (decision 10).
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Banner, Button, EmptyState, Icon, IconButton, SectionTitle, Segmented, Spinner, TimeAgo, useAlive } from '../ui';
import { useNow } from '../ui/useNow';
import { Screen } from './Shell';
import { FactoryPulse } from './FactoryPulse';
import { OpenLists } from './OpenLists';
import { NeedCard } from './NeedCard';
import { LiveCard } from './LiveCard';
import { ArchivedCardsLink } from './ArchiveScreen';
import { JobsChip } from './JobsScreen';
import { useAnswers, useCardArchiveRead, useEmergencyCount, useMessages, useUnlockedKey, useViewIndex } from './hooks';
import type { MessageRow } from '../data/db';
import { refreshNow, useLive } from '../services/live';
import { fingerprint } from '../services/me';
import { useTrustMayorKey } from './useTrustMayorKey';
import { isPushSubscribed, pushSupported, rememberPushSubscribed, subscribeToPush } from '../services/push';
import { publicKeyHexFromMasterKey } from '../services/vault';
import { beadHref, formatRoute, threadHrefFor } from '../nav/route';
import { previewText } from '../model/conversation';
import { listedAsUnread } from '../model/threads';
import { markThreadSeen } from '../services/seen';
import { needsByWaiter, splitFolded, unsettledNeeds } from '../model/needs';
import type { ViewIndex } from '../model/tree';
import type { Need, WaitsFor } from '../model/view';
import type { LiveCard as LiveCardData } from '../model/cards';
import { navigate } from '../router';
import { toast } from '../ui/toastStore';
import { noteAfterBroadcast } from '../services/noteAfterBroadcast';
import { NOT_SAVED, sayWriteFailed } from '../ui/writeFailed';
import { getActiveAccount } from '../services/accounts';

function UnreadThreads({ index }: { index?: ViewIndex }) {
  const messages = useMessages();
  const now = useNow(60_000);
  const threads = useMemo(() => {
    const latest = new Map<string, { row: MessageRow; count: number }>();
    const newest = new Map<string, number>();
    for (const row of messages) {
      const key = row.thread ?? 'general';
      newest.set(key, Math.max(newest.get(key) ?? 0, row.ts));
      if (row.direction !== 'received' || row.read) continue;
      const entry = latest.get(key);
      latest.set(key, { row: !entry || row.ts > entry.row.ts ? row : entry.row, count: (entry?.count ?? 0) + 1 });
    }
    return [...latest.entries()]
      .filter(([key]) => listedAsUnread(key, newest.get(key) ?? 0, index, now))
      .sort((a, b) => b[1].row.ts - a[1].row.ts);
  }, [messages, index, now]);
  const [notSaved, setNotSaved] = useState<string>();
  const alive = useAlive();
  if (threads.length === 0) return null;
  const markAll = () => {
    setNotSaved(undefined);
    void Promise.all(threads.map(([key]) => markThreadSeen(key === 'general' ? undefined : key))).catch(() => sayWriteFailed(alive(), NOT_SAVED, setNotSaved, 'Mark all read'));
  };
  return (
    <section className="flex flex-col gap-2" aria-label="Unread from the Mayor">
      <SectionTitle
        action={
          <Button size="sm" variant="ghost" onClick={markAll}>
            Mark all read
          </Button>
        }
      >
        Unread from the Mayor
      </SectionTitle>
      {notSaved && (
        <p role="alert" className="text-[13px] text-danger">
          {notSaved}
        </p>
      )}
      <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
        {threads.map(([key, { row, count }]) => {
          const bead = key.startsWith('bead:') ? key.slice(5) : undefined;
          const title = bead ? (index?.byId.get(bead)?.title ?? bead) : key.startsWith('topic:') ? key.slice(6) : 'Factory';
          return (
            <li key={key}>
              <a href={threadHrefFor(key)} className="flex items-start gap-3 px-4 py-3 hover:bg-raised">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-[14.5px] font-semibold">{title}</span>
                    <TimeAgo at={row.ts} className="ml-auto shrink-0 text-[12px] text-faint" />
                  </span>
                  <span className="line-clamp-2 text-[13.5px] text-muted">{previewText(row)}</span>
                </span>
                {count > 1 && <span className="mt-0.5 rounded-full bg-raised px-2 text-[11px] text-muted">{count}</span>}
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The way in to the Emergency screen from the app (mw-gq6.285): shown while any emergency is open (above the cleared mark; mw-mr4xgrw.54). */
function EmergenciesRow() {
  const count = useEmergencyCount();
  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={() => navigate({ view: 'emergency' })}
      className="flex h-11 w-full items-center gap-2.5 rounded-2xl border border-blocked/40 bg-surface px-4 text-left text-[14.5px] font-semibold text-blocked hover:bg-raised"
    >
      <Icon name="alarm" size={18} />
      Emergencies · {count}
      <Icon name="forward" size={14} className="ml-auto" />
    </button>
  );
}

function NotifyPrompt() {
  const key = useUnlockedKey();
  const [state, setState] = useState<'unknown' | 'on' | 'off' | 'busy'>('unknown');
  const alive = useAlive();
  useEffect(() => {
    let cancelled = false;
    void isPushSubscribed().then((on) => {
      if (!cancelled) setState(on ? 'on' : 'off');
    });
    return () => {
      cancelled = true;
    };
  }, []);
  if (!pushSupported() || state !== 'off' || !key) return null;
  async function enable() {
    if (!key) return;
    setState('busy');
    try {
      const accountId = getActiveAccount().id;
      await subscribeToPush({ publicKeyHex: publicKeyHexFromMasterKey(key), unlockedKey: key });
      // The phone is subscribed now: a refused note of it must not tell him it failed.
      await noteAfterBroadcast(rememberPushSubscribed(accountId), 'that notifications are on');
      if (alive()) setState('on');
      toast('Notifications are on');
    } catch (err) {
      if (alive()) setState('off');
      toast(err instanceof Error ? err.message : String(err), 'error');
    }
  }
  return (
    <Banner tone="ready" icon="bell" action={<Button size="sm" variant="primary" busy={false} onClick={() => void enable()}>Turn on</Button>}>
      Get a notification the moment the Mayor needs you.
    </Banner>
  );
}

/** The live cards (mw-nqur1n.11): those with an item still open under You, and the finished ones under 'Done · N'. */
function LiveCards({ open, finished, titleOf }: { open: LiveCardData[]; finished: LiveCardData[]; titleOf: (bead: string) => string | undefined }) {
  const [showDone, setShowDone] = useState(false);
  return (
    <>
      {open.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="Cards">
          <SectionTitle>Cards · {open.length}</SectionTitle>
          <div className="grid gap-3 xl:grid-cols-2">
            {open.map((card) => (
              <LiveCard key={card.id} card={card} titleOf={titleOf} />
            ))}
          </div>
        </section>
      )}
      {finished.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="Done cards">
          <button
            type="button"
            aria-expanded={showDone}
            onClick={() => setShowDone((was) => !was)}
            className="inline-flex h-9 w-fit items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-[13px] font-medium text-muted hover:border-line-strong"
          >
            Done · {finished.length}
            <Icon name={showDone ? 'down' : 'forward'} size={13} />
          </button>
          {showDone && (
            <div className="grid gap-3 xl:grid-cols-2">
              {finished.map((card) => (
                <LiveCard key={card.id} card={card} titleOf={titleOf} />
              ))}
            </div>
          )}
        </section>
      )}
    </>
  );
}

/** The beads the factory asked somebody else about (docs/protocol.md §11, `waiting`): who and since when, in the host's words. Nothing to tap. */
function WaitingOnOthers({ needs }: { needs: Need[] }) {
  if (needs.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Waiting on others">
      <SectionTitle>{`Waiting on others · ${needs.length}`}</SectionTitle>
      <ul className="flex flex-col divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
        {needs.map((need) => (
          <li key={`${need.bead}:${need.since}`} className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
            <span className="flex items-baseline gap-2">
              <a href={beadHref(need.bead)} className="min-w-0 truncate text-[14.5px] font-semibold hover:underline">
                {need.title || need.bead}
              </a>
              <TimeAgo at={need.since} className="ml-auto shrink-0 text-[12px] text-faint" />
            </span>
            <span className="text-[13.5px] text-muted">{need.text}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** How many cards paint at once, and how many more each pass after (mw-ev7oyy.43). */
const FIRST_CARDS = 12;
const MORE_CARDS = 8;

/** A list of need cards that never holds the phone, however long (his were 264 and 359 on 2026-10-17, and
 * drawing them all at once froze it for good): the first FIRST_CARDS paint at once and the rest follow
 * MORE_CARDS at a time, a tap landing between; a changed list is drawn deferred, the one shown kept meanwhile. */
function NeedCards({ needs, index }: { needs: Need[]; index: ViewIndex }) {
  const list = useDeferredValue(needs);
  const [count, setCount] = useState(FIRST_CARDS);
  useEffect(() => {
    if (count >= list.length) return;
    const more = setTimeout(() => setCount((was) => was + MORE_CARDS), 0);
    return () => clearTimeout(more);
  }, [count, list.length]);
  return (
    <div className="grid gap-3 xl:grid-cols-2">
      {list.slice(0, count).map((need) => (
        <NeedCard key={`${need.kind}:${need.bead}:${need.since}`} need={need} epicTitle={index.byId.get(need.epic)?.title} index={index} />
      ))}
    </div>
  );
}

/** The verify cards the Mayor folded (§11, `folded`): one closed line at the foot; a tap opens them as the same cards. */
function FoldedNeeds({ needs, index }: { needs: Need[]; index: ViewIndex }) {
  const [open, setOpen] = useState(false);
  if (needs.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-label="Waiting on your use">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        className="inline-flex h-9 w-fit items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 text-[13px] font-medium text-muted hover:border-line-strong"
      >
        {`Waiting on your use (${needs.length})`}
        <Icon name={open ? 'down' : 'forward'} size={13} />
      </button>
      {open && <NeedCards needs={needs} index={index} />}
    </section>
  );
}

const EMPTY: Record<WaitsFor, { title: string; text: string }> = {
  you: { title: 'Nothing needs you', text: 'The factory is working on its own. You will get a notification when the Mayor needs a decision.' },
  mayor: { title: 'Nothing waits on the Mayor', text: 'Every card he owes you something on has been dealt with.' },
  factory: { title: 'Nothing waits on the factory', text: 'No card is held back by work still to be done.' },
  others: { title: 'Nothing waits on others', text: 'Nobody outside the factory owes you an answer.' },
};

export function NeedsScreen({ who = 'you' }: { who?: WaitsFor }) {
  const view = useViewIndex();
  const live = useLive();
  const mayorKey = useTrustMayorKey();
  const answers = useAnswers();
  const messages = useMessages();
  const [refreshing, setRefreshing] = useState(false);
  const alive = useAlive();
  const index = view?.index;
  const apart = useMemo(() => splitFolded(index ? unsettledNeeds(index.view.needs, answers, messages) : []), [index, answers, messages]);
  const split = useMemo(() => needsByWaiter(apart.open), [apart]);
  const needs = split[who];
  const folded = useMemo(() => needsByWaiter(apart.folded)[who], [apart, who]);
  const { fresh: cards, answered: cardsRead } = useCardArchiveRead();
  const openCards = useMemo(() => cards.filter((card) => !card.done), [cards]);
  const doneCards = useMemo(() => cards.filter((card) => card.done), [cards]);
  const youCount = split.you.length + openCards.length;
  const choose = (next: WaitsFor) => navigate(formatRoute({ view: 'needs', who: next }), { replace: true });

  async function refresh() {
    setRefreshing(true);
    await refreshNow({ force: true });
    if (alive()) setRefreshing(false);
  }

  return (
    <Screen
      title="Needs you"
      subtitle={index ? <span>View <TimeAgo at={index.view.written_at} /></span> : undefined}
      actions={<IconButton icon="refresh" label="Refresh" onClick={() => void refresh()} disabled={refreshing} />}
    >
      <div className="flex flex-col gap-5">
        {live.status === 'unlicensed' && (
          <Banner tone="blocked" icon="lock" action={<a className="text-sm font-semibold underline" href={formatRoute({ view: 'key' })}>Open key</a>}>
            This key holds no Postern licence yet.
          </Banner>
        )}
        {live.offeredMayorKey && (
          <Banner
            tone="needs"
            icon="key"
            action={
              <Button size="sm" onClick={mayorKey.trust}>
                Trust it
              </Button>
            }
          >
            The backend names a different Mayor key: {fingerprint(live.offeredMayorKey)}. Messages still go to the one you trusted.
            {mayorKey.notSaved && (
              <p role="alert" className="text-[13px] text-danger">
                {mayorKey.notSaved}
              </p>
            )}
          </Banner>
        )}
        <NotifyPrompt />
        <EmergenciesRow />

        {index && <FactoryPulse index={index} />}
        {index && <OpenLists index={index} />}

        {view === undefined && (
          <div className="flex justify-center py-16 text-muted">
            <Spinner size={22} />
          </div>
        )}

        {view === null && (
          <EmptyState icon="map" title="No view of the factory yet">
            {live.status === 'connecting' ? 'Connecting to the desktop…' : 'It arrives once the backend answers. Pull to refresh or check Me for the connection.'}
          </EmptyState>
        )}

        {who === 'you' && <LiveCards open={openCards} finished={doneCards} titleOf={(bead) => index?.byId.get(bead)?.title} />}

        {index && (
          <section className="flex flex-col gap-3" aria-label="Waiting on you">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionTitle>{who === 'you' && youCount ? `Waiting on you · ${youCount}` : 'Waiting on you'}</SectionTitle>
              <Segmented<WaitsFor>
                label="Who the cards wait on"
                value={who}
                onChange={choose}
                options={[
                  { value: 'you', label: `You · ${youCount}` },
                  { value: 'mayor', label: `Mayor · ${split.mayor.length}` },
                  { value: 'factory', label: `Factory · ${split.factory.length}` },
                ]}
              />
            </div>
            {needs.length === 0 && who === 'you' && openCards.length === 0 && !cardsRead ? (
              // The "You" line is empty only once the phone has read its cards and messages; until then they may still be there (mw-gq6.909).
              <p role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-muted">
                <Spinner size={14} />
                Reading your cards…
              </p>
            ) : needs.length === 0 && (who !== 'you' || openCards.length === 0) ? (
              <div className="rounded-2xl border border-dashed border-line">
                <EmptyState icon="check" title={EMPTY[who].title}>
                  {EMPTY[who].text}
                </EmptyState>
              </div>
            ) : needs.length > 0 ? (
              <NeedCards needs={needs} index={index} />
            ) : null}
          </section>
        )}

        <WaitingOnOthers needs={split.others} />

        <UnreadThreads index={index} />
        {index && <FoldedNeeds key={who} needs={folded} index={index} />}
        {who === 'you' && <JobsChip />}
        {who === 'you' && <ArchivedCardsLink />}
      </div>
    </Screen>
  );
}
