// Workbox's own precache fetches have a time limit too (mw-mr4xgrw.139): at install, and for a precached
// file (the app page included) that is missing from its cache. A half-dead mobile line neither answers nor
// fails, and an open request keeps the worker busy, so a new version waits behind it. Unlike the other worker
// tests this one runs src/sw.ts over the real workbox-precaching, since the limit is on Workbox's own fetch.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = window.location.origin;
const MANIFEST = [
  { url: 'index.html', revision: '1' },
  { url: 'assets/app-1a2b.js', revision: null },
];
const FILES = [`${ORIGIN}/index.html`, `${ORIGIN}/assets/app-1a2b.js`];

/** What each cache holds, by URL (the revision's query string and all). */
let stored: Map<string, Response>;

const urlOf = (request: Request | string) => (typeof request === 'string' ? request : request.url);
const matched = async (request: Request | string) => stored.get(urlOf(request))?.clone();
const cache = {
  match: matched,
  put: async (request: Request | string, response: Response) => void stored.set(urlOf(request), response),
  keys: async () => [...stored.keys()].map((url) => new Request(url)),
  delete: async (request: Request | string) => stored.delete(urlOf(request)),
};
const cacheStorage = { open: async () => cache, match: matched, keys: async () => [] as string[] };

const listeners = new Map<string, Array<(event: unknown) => void>>();

/** The events Workbox asks `instanceof` of. */
class FakeExtendableEvent {
  private waits: Promise<unknown>[] = [];
  readonly type: string;
  constructor(type: string) {
    this.type = type;
  }
  waitUntil(promise: Promise<unknown>): void {
    this.waits.push(promise);
  }
  settled(): Promise<unknown> {
    return Promise.all(this.waits);
  }
}

class FakeFetchEvent extends FakeExtendableEvent {
  answer: Promise<Response> | undefined;
  readonly request: Request;
  constructor(request: Request) {
    super('fetch');
    this.request = request;
  }
  respondWith(answer: Promise<Response>): void {
    this.answer ??= answer;
  }
}

function fetchFromWorker(url: string): Promise<Response> {
  const event = new FakeFetchEvent(new Request(url));
  for (const listener of listeners.get('fetch') ?? []) listener(event);
  if (!event.answer) throw new Error(`the worker did not answer ${url}`);
  return event.answer;
}

function install(): Promise<unknown> {
  const event = new FakeExtendableEvent('install');
  for (const listener of listeners.get('install') ?? []) listener(event);
  return event.settled();
}

/** A network whose answer never begins: like the real fetch, it settles only when the request's signal is aborted. */
const silence = (input: Request | string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    const signal = init?.signal ?? (input as Request).signal;
    signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  });

const answers = async (input: Request | string) => new Response(`body of ${urlOf(input)}`, { status: 200 });

/** 'waiting' until the promise settles. */
function watch(promise: Promise<unknown>): () => string {
  let outcome = 'waiting';
  void promise.then(
    () => (outcome = 'done'),
    () => (outcome = 'failed'),
  );
  return () => outcome;
}

beforeAll(async () => {
  vi.stubGlobal('ExtendableEvent', FakeExtendableEvent);
  vi.stubGlobal('FetchEvent', FakeFetchEvent);
  vi.stubGlobal('registration', { scope: `${ORIGIN}/` });
  vi.stubGlobal('__WB_MANIFEST', MANIFEST);
  const realAdd = window.addEventListener.bind(window) as (...args: unknown[]) => void;
  const spy = vi.spyOn(window, 'addEventListener').mockImplementation(((type: string, listener: (event: unknown) => void, ...rest: unknown[]) => {
    if (type === 'install' || type === 'activate' || type === 'fetch') listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    else realAdd(type, listener, ...rest);
  }) as typeof window.addEventListener);
  await import('../../src/sw');
  spy.mockRestore();
});

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal('caches', cacheStorage);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('a precached page that is missing from the cache (mw-mr4xgrw.139)', () => {
  it('is given up after 30 s when the network never answers', async () => {
    const fetchImpl = vi.fn(silence);
    vi.stubGlobal('fetch', fetchImpl);

    const outcome = watch(fetchFromWorker(`${ORIGIN}/`));
    await vi.advanceTimersByTimeAsync(29_999);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toBe('failed');
  });

  it('is the network answer when that comes in time, and no limit is left running', async () => {
    vi.stubGlobal('fetch', vi.fn(answers));

    const answer = await fetchFromWorker(`${ORIGIN}/`);

    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe(`body of ${ORIGIN}/`);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the precache at install (mw-mr4xgrw.139)', () => {
  it('holds every file when every file answers', async () => {
    const fetchImpl = vi.fn(answers);
    vi.stubGlobal('fetch', fetchImpl);

    const installed = install();
    // Workbox puts each file in the cache after a setTimeout(0) of its own.
    await vi.advanceTimersByTimeAsync(100);
    await installed;

    expect(fetchImpl).toHaveBeenCalledTimes(MANIFEST.length);
    expect([...stored.keys()].map((url) => url.split('?')[0]).sort()).toEqual([...FILES].sort());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is given up after 30 s when a file never answers', async () => {
    vi.stubGlobal('fetch', vi.fn(silence));

    const outcome = watch(install());
    await vi.advanceTimersByTimeAsync(29_999);
    expect(outcome()).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome()).toBe('failed');
  });
});
