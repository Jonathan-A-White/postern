// src/model/view.ts — the live view (docs/protocol.md §11) and one bead's
// detail (§12) as typed data: decoding what the Mayor's host wrote, and turning
// an old backend's §7 snapshot into the same shape so the cockpit has one model
// whichever backend it is talking to.
import type { Snapshot } from '../services/questions';
import { decodeHandsSteps, type HandsStep } from './hands';

export type NeedKind = 'question' | 'approve' | 'verify' | 'stale' | 'demo' | 'hands' | 'review' | 'decision' | 'waiting' | 'chase' | 'alarm';

export const NEED_KINDS: NeedKind[] = ['question', 'approve', 'verify', 'stale', 'demo', 'hands', 'review', 'decision', 'waiting', 'chase', 'alarm'];

/** docs/protocol.md §11: who a card waits on. Only `you` cards can be acted on now; `others` is somebody outside the factory
 * (a `waiting` need), listed apart as Waiting on others and never counted among the cards waiting on him. */
export type WaitsFor = 'you' | 'mayor' | 'factory' | 'others';

export const WAITS_FOR: WaitsFor[] = ['you', 'mayor', 'factory', 'others'];

export interface BeadPath {
  rig: string;
  branch: string;
  host: string;
  model: string;
  effort: string;
  formula: string;
  harness: string;
}

/**
 * Whether a bead can be dispatched: its keys name a rig and a target branch. Release un-holds a bead
 * so dispatch takes it; with no path there is nothing for dispatch to take, so Release has no meaning.
 */
export function hasDispatchPath(path: BeadPath | undefined): boolean {
  return !!path && path.rig !== '' && path.branch !== '';
}

export interface ViewBead {
  id: string;
  title: string;
  type: string;
  status: string;
  priority: number;
  parent?: string;
  labels: string[];
  assignee: string;
  waits: string[];
  created: string;
  updated: string;
  started: string;
  closed: string;
  path?: BeadPath;
  attempts: number;
  summary: string;
  comments: number;
  done_earlier: number;
  /** A hitl:todo bead's place on its list (mw-ev7oyy.6): a number or a sortable string; absent when it has none. */
  todo_rank?: number | string;
  /** A hitl:todo bead's due time (mw-ev7oyy.9), RFC 3339 UTC; absent when it has none. */
  todo_due?: string;
  /** A hitl:todo bead the Governor has starred (mw-ev7oyy.15); absent when it is not. */
  todo_important?: boolean;
  /** A hitl:todo bead's size (mw-ht6gsw.4): 'quick', 'hour' or 'half-day'; absent when it has none. */
  todo_size?: 'quick' | 'hour' | 'half-day';
  /** A hitl:todo bead's Then line (mw-ht6gsw.4): what must follow it, one line; absent when it has none. */
  todo_then?: string;
  /** The row the nightly ranking pass put a hitl:todo bead in (mw-ht6gsw.5): 'now', 'make-time', 'later' or 'let-go'; absent when the pass has not run on it. */
  todo_row?: 'now' | 'make-time' | 'later' | 'let-go';
  /** The pass's one line on why the bead is in its row (mw-ht6gsw.5); absent when it has none. */
  todo_row_why?: string;
  /** A hitl:todo epic's short name for its list's header (mw-ev7oyy.14); absent when it has none. */
  todo_name?: string;
}

export interface Need {
  kind: NeedKind;
  bead: string;
  epic: string;
  title: string;
  since: string;
  text: string;
  recommended: string;
  options: string[];
  blocks: number;
  /** docs/protocol.md §17: a `hands` need's steps he can approve and run from here. */
  steps: HandsStep[];
  /** §11: who the card waits on. An older mw sends none, and every card was his then. */
  waits_for?: WaitsFor;
  /** §11: a hands or demo card that cannot be acted on yet offers neither Approve nor Done. */
  not_ready?: boolean;
  /** §11: what a not_ready card waits on: its open blockers' titles, or the Mayor's own words. */
  waiting_on?: string[];
  /** §11: a verify card folded after the Mayor's verify_days; absent when not folded. The app lists it apart, closed, under 'Waiting on your use'. */
  folded?: boolean;
  /** mw-jrx0s.7: set on this phone's copy by a card_answered event (§22): what was answered, and when (RFC 3339). */
  answered?: { option: string; at: string };
}

export interface UpNextStory {
  id: string;
  title: string;
  /** mw-njb33n.7: why it cannot start yet (e.g. 'shares <file> with <a running story>'); absent when it can, and from an older mw. */
  waiting?: string;
}

export interface HostState {
  name: string;
  last_sync: string;
  /** mw-gq6.1962: why this host gives way to him at its screen (e.g. 'windows-unlock'); absent from an older mw's view or when it does not. */
  gives_way?: string;
  /** mw-gq6.1962: the chip's words for a host that gives way, 'gives way (<reason>)'; drawn in place of the age. */
  chip?: string;
  /** mw-gq6.1962: true only for a host silent past the stale limit that does not give way; absent from an older mw's view. */
  down?: boolean;
  /** §11: the first stories a dispatch on this host would start, in its start order; absent from an older mw's view or when none is ready. */
  up_next?: UpNextStory[];
}

export interface View {
  v: 2;
  written_at: string;
  /** The view's place in the factory's event order (§11); absent from an older mw's. */
  seq?: number;
  host: string;
  hosts: HostState[];
  needs: Need[];
  beads: ViewBead[];
}

export interface BeadComment {
  at: string;
  author: string;
  text: string;
}

export interface BeadDetail {
  v: 2;
  id: string;
  title: string;
  type: string;
  status: string;
  priority: number;
  parent?: string;
  labels: string[];
  assignee: string;
  waits: string[];
  blocks: string[];
  children: string[];
  created: string;
  updated: string;
  started: string;
  closed: string;
  path?: BeadPath;
  attempts: number;
  description: string;
  acceptance: string;
  comments: BeadComment[];
}

const EMPTY_VIEW: View = { v: 2, written_at: '', host: '', hosts: [], needs: [], beads: [] };

export function emptyView(): View {
  return { ...EMPTY_VIEW, hosts: [], needs: [], beads: [] };
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function decodePath(value: unknown): BeadPath | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const path: BeadPath = {
    rig: str(raw.rig),
    branch: str(raw.branch),
    host: str(raw.host),
    model: str(raw.model),
    effort: str(raw.effort),
    formula: str(raw.formula),
    harness: str(raw.harness),
  };
  return Object.values(path).some((field) => field !== '') ? path : undefined;
}

function priorityNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const match = value.match(/^P?(\d)$/i);
    if (match) return Number(match[1]);
  }
  return 2;
}

function rank(value: unknown): number | string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function decodeBead(value: unknown): ViewBead | undefined {
  const raw = record(value);
  if (!raw || typeof raw.id !== 'string' || raw.id === '') return undefined;
  const parent = str(raw.parent);
  const todoRank = rank(raw.todo_rank);
  const todoDue = typeof raw.todo_due === 'string' && !Number.isNaN(Date.parse(raw.todo_due)) ? raw.todo_due : undefined;
  const todoImportant = raw.todo_important === true;
  const todoSize = raw.todo_size === 'quick' || raw.todo_size === 'hour' || raw.todo_size === 'half-day' ? raw.todo_size : undefined;
  const todoThen = str(raw.todo_then).trim();
  const todoRow = raw.todo_row === 'now' || raw.todo_row === 'make-time' || raw.todo_row === 'later' || raw.todo_row === 'let-go' ? raw.todo_row : undefined;
  const todoRowWhy = str(raw.todo_row_why).trim();
  const todoName = str(raw.todo_name).trim();
  return {
    id: raw.id,
    title: str(raw.title) || raw.id,
    type: str(raw.type) || 'task',
    status: str(raw.status) || 'open',
    priority: priorityNumber(raw.priority),
    ...(parent ? { parent } : {}),
    labels: strings(raw.labels),
    assignee: str(raw.assignee),
    waits: strings(raw.waits),
    created: str(raw.created),
    updated: str(raw.updated),
    started: str(raw.started),
    closed: str(raw.closed),
    path: decodePath(raw.path),
    attempts: num(raw.attempts),
    summary: str(raw.summary),
    comments: num(raw.comments),
    done_earlier: num(raw.done_earlier),
    ...(todoRank !== undefined ? { todo_rank: todoRank } : {}),
    ...(todoDue !== undefined ? { todo_due: todoDue } : {}),
    ...(todoImportant ? { todo_important: true } : {}),
    ...(todoSize ? { todo_size: todoSize } : {}),
    ...(todoThen ? { todo_then: todoThen } : {}),
    ...(todoRow ? { todo_row: todoRow } : {}),
    ...(todoRowWhy ? { todo_row_why: todoRowWhy } : {}),
    ...(todoName ? { todo_name: todoName } : {}),
  };
}

function decodeNeed(value: unknown): Need | undefined {
  const raw = record(value);
  if (!raw) return undefined;
  const kind = str(raw.kind) as NeedKind;
  if (!NEED_KINDS.includes(kind)) return undefined;
  const answered = record(raw.answered);
  return {
    kind,
    bead: str(raw.bead),
    epic: str(raw.epic),
    title: str(raw.title),
    since: str(raw.since),
    text: str(raw.text),
    recommended: str(raw.recommended),
    options: strings(raw.options),
    blocks: num(raw.blocks),
    steps: decodeHandsSteps(raw.steps),
    // Absent: an older mw's not_ready card waits on the factory, any other card on him. An unknown word is his too, so a card is never hidden.
    waits_for: WAITS_FOR.includes(raw.waits_for as WaitsFor) ? (raw.waits_for as WaitsFor) : raw.waits_for === undefined && raw.not_ready === true ? 'factory' : 'you',
    not_ready: raw.not_ready === true,
    waiting_on: strings(raw.waiting_on),
    ...(raw.folded === true ? { folded: true } : {}),
    ...(answered ? { answered: { option: str(answered.option), at: str(answered.at) } } : {}),
  };
}

function decodeUpNext(raw: unknown): UpNextStory[] {
  if (!Array.isArray(raw)) return [];
  const stories: UpNextStory[] = [];
  for (const item of raw) {
    const story = record(item);
    if (!story || typeof story.id !== 'string' || !story.id) continue;
    const waiting = str(story.waiting);
    stories.push({ id: story.id, title: str(story.title) || story.id, ...(waiting ? { waiting } : {}) });
  }
  return stories;
}

export interface UpNextGroup {
  /** 'any' stories may run on any host; 'host' ones are pinned to an answering host; 'waiting' ones are pinned to a host that is not answering. */
  kind: 'any' | 'host' | 'waiting';
  host?: string;
  stories: UpNextStory[];
}

/** A bead's pinned host: a real host name, or undefined for 'auto' / none. */
function pinnedHost(host: string | undefined): string | undefined {
  return host && host !== 'auto' ? host : undefined;
}

/**
 * mw-njb33n.7: each host's up_next lists every story it could start, so a story that may run on any host
 * is in all of them. Gather them into distinct stories: a story pinned to a host (its bead's path.host)
 * stays with that host, or waits for it when it is not answering; any other story is one 'Any host' row.
 * A story the view has no bead for is pinned to its host only when one host lists it.
 */
export function groupUpNext(
  hosts: HostState[],
  pathHost: (id: string) => string | undefined,
  answering: (host: HostState) => boolean,
): UpNextGroup[] {
  const seen = new Map<string, { story: UpNextStory; listedBy: string[] }>();
  for (const host of hosts) {
    for (const story of host.up_next ?? []) {
      const known = seen.get(story.id);
      if (known) {
        known.listedBy.push(host.name);
        if (!known.story.waiting && story.waiting) known.story = story;
      } else {
        seen.set(story.id, { story, listedBy: [host.name] });
      }
    }
  }
  const state = new Map(hosts.map((host) => [host.name, answering(host)]));
  const any: UpNextStory[] = [];
  const byHost = new Map<string, UpNextStory[]>();
  const waitingFor = new Map<string, UpNextStory[]>();
  for (const { story, listedBy } of seen.values()) {
    const bead = pinnedHost(pathHost(story.id));
    const pinned = bead ?? (pathHost(story.id) === undefined && listedBy.length === 1 ? listedBy[0] : undefined);
    if (!pinned) {
      any.push(story);
      continue;
    }
    const target = state.get(pinned) === false ? waitingFor : byHost;
    target.set(pinned, [...(target.get(pinned) ?? []), story]);
  }
  const groups: UpNextGroup[] = [];
  if (any.length > 0) groups.push({ kind: 'any', stories: any });
  for (const host of hosts) {
    const stories = byHost.get(host.name);
    if (stories) groups.push({ kind: 'host', host: host.name, stories });
  }
  for (const [host, stories] of waitingFor) groups.push({ kind: 'waiting', host, stories });
  return groups;
}

/** Parses a decrypted §11 plaintext. Anything that is not a v2 view is refused
 * with an error saying so; unknown fields are ignored and missing ones take
 * safe empty values, so a slightly newer or older producer never blanks the app. */
export function decodeView(text: string): View {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The view is not JSON.');
  }
  const raw = record(parsed);
  if (!raw || raw.v !== 2) throw new Error('The view is not a version 2 view.');
  const hosts = Array.isArray(raw.hosts)
    ? raw.hosts
        .map((host) => record(host))
        .filter((host): host is Record<string, unknown> => host !== undefined && typeof host.name === 'string')
        .map((host) => {
          const upNext = decodeUpNext(host.up_next);
          const givesWay = str(host.gives_way);
          const chip = str(host.chip);
          return {
            name: str(host.name),
            last_sync: str(host.last_sync),
            ...(givesWay ? { gives_way: givesWay } : {}),
            ...(chip ? { chip } : {}),
            ...(typeof host.down === 'boolean' ? { down: host.down } : {}),
            ...(upNext.length > 0 ? { up_next: upNext } : {}),
          };
        })
    : [];
  const seq = typeof raw.seq === 'number' && Number.isFinite(raw.seq) ? raw.seq : undefined;
  return {
    v: 2,
    written_at: str(raw.written_at),
    ...(seq !== undefined ? { seq } : {}),
    host: str(raw.host),
    hosts,
    needs: Array.isArray(raw.needs) ? raw.needs.map(decodeNeed).filter((need): need is Need => need !== undefined) : [],
    beads: Array.isArray(raw.beads) ? raw.beads.map(decodeBead).filter((bead): bead is ViewBead => bead !== undefined) : [],
  };
}

/** Parses a decrypted §12 plaintext. */
export function decodeBeadDetail(text: string): BeadDetail {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('The bead detail is not JSON.');
  }
  const raw = record(parsed);
  const bead = decodeBead(parsed);
  if (!raw || !bead) throw new Error('The bead detail names no bead.');
  const comments = Array.isArray(raw.comments)
    ? raw.comments
        .map((comment) => record(comment))
        .filter((comment): comment is Record<string, unknown> => comment !== undefined)
        .map((comment) => ({ at: str(comment.at), author: str(comment.author), text: str(comment.text) }))
    : [];
  return {
    v: 2,
    id: bead.id,
    title: bead.title,
    type: bead.type,
    status: bead.status,
    priority: bead.priority,
    ...(bead.parent ? { parent: bead.parent } : {}),
    labels: bead.labels,
    assignee: bead.assignee,
    waits: bead.waits,
    blocks: strings(raw.blocks),
    children: strings(raw.children),
    created: bead.created,
    updated: bead.updated,
    started: bead.started,
    closed: bead.closed,
    path: bead.path,
    attempts: bead.attempts,
    description: str(raw.description),
    acceptance: str(raw.acceptance),
    comments,
  };
}

function blankBead(id: string, title: string): ViewBead {
  return {
    id,
    title,
    type: 'task',
    status: 'open',
    priority: 2,
    labels: [],
    assignee: '',
    waits: [],
    created: '',
    updated: '',
    started: '',
    closed: '',
    attempts: 0,
    summary: '',
    comments: 0,
    done_earlier: 0,
  };
}

function firstLine(text: string | undefined, limit = 280): string {
  if (!text) return '';
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

/** An old backend's §7 snapshot, as the same model: its epics as epic beads,
 * their three buckets as child beads, open questions as `question` needs and
 * the last day's landings as `verify` needs. What §7 never carried (held and
 * blocked beads, dependencies between epics, paths) is simply absent. */
export function viewFromSnapshot(snapshot: Snapshot): View {
  const beads: ViewBead[] = [];
  const needs: Need[] = [];
  const seen = new Set<string>();
  const add = (bead: ViewBead) => {
    if (seen.has(bead.id)) {
      const index = beads.findIndex((existing) => existing.id === bead.id);
      beads[index] = { ...beads[index], ...bead };
      return;
    }
    seen.add(bead.id);
    beads.push(bead);
  };

  for (const epic of snapshot.epics) {
    add({
      ...blankBead(epic.id, epic.title),
      type: 'epic',
      status: epic.status || 'open',
      priority: priorityNumber(epic.priority),
      done_earlier: Math.max(0, epic.closed_count - epic.landed.length),
    });
    for (const item of epic.working) {
      add({
        ...blankBead(item.id, item.title),
        parent: epic.id,
        status: item.status || 'open',
        priority: priorityNumber(item.priority),
        updated: item.updated_at,
        waits: item.waits ?? [],
        summary: firstLine(item.description),
        comments: item.comments?.length ?? 0,
      });
    }
    for (const item of epic.landed) {
      add({
        ...blankBead(item.id, item.title),
        parent: epic.id,
        status: 'closed',
        closed: item.landed_at,
        updated: item.landed_at,
        summary: firstLine(item.description),
        comments: item.comments?.length ?? 0,
      });
      needs.push({
        kind: 'verify',
        bead: item.id,
        epic: epic.id,
        title: item.title,
        since: item.landed_at,
        text: '',
        recommended: '',
        options: ['Verified'],
        blocks: 0,
        steps: [],
      });
    }
    for (const item of epic.needs_you) {
      if (!seen.has(item.id)) {
        add({
          ...blankBead(item.id, item.title),
          parent: epic.id,
          summary: firstLine(item.description),
          comments: item.comments?.length ?? 0,
        });
      }
      needs.push({
        kind: 'question',
        bead: item.id,
        epic: epic.id,
        title: item.title,
        since: item.asked_at,
        text: item.title,
        recommended: item.recommended,
        options: item.options,
        blocks: 0,
        steps: [],
      });
    }
  }

  needs.sort((a, b) => (a.kind === b.kind ? a.since.localeCompare(b.since) : a.kind === 'question' ? -1 : 1));
  return { v: 2, written_at: snapshot.written_at, host: '', hosts: [], needs, beads };
}
