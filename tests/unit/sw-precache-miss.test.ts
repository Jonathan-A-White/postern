// Workbox's own precache fetches have a time limit too (mw-mr4xgrw.139): at install, and for a precached
// file (the app page included) that is missing from its cache. A half-dead mobile line neither answers nor
// fails, and an open request keeps the worker busy, so a new version waits behind it. Unlike the other worker
// tests this one runs src/sw.ts over the real workbox-precaching, since the limit is on Workbox's own fetch.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = window.location.origin;
const MANIFEST = [
  { url: 'index.html', revision: '1' },
  { url: 'assets/app-1a2b.js', revision: null },
  { url: 'assets/app-3c4d.css', revision: null },
];
const STYLESHEET = `${ORIGIN}/assets/app-3c4d.css`;
const FILES = [`${ORIGIN}/index.html`, `${ORIGIN}/assets/app-1a2b.js`, STYLESHEET];

/** What each cache holds, by URL (the revision's query string and all). */
let stored: Map<string, Response>;

const urlOf = (request: Request | string) => (typeof request === 'string' ? request : request.url);
/** The stored URLs a request names, as CacheStorage reads it: with ignoreSearch the query strings do not count. */
function named(request: Request | string, options?: CacheQueryOptions): string[] {
  const plain = (url: string) => (options?.ignoreSearch ? url.split('?')[0] : url);
  return [...stored.keys()].filter((url) => plain(url) === plain(urlOf(request)));
}
const matched = async (request: Request | string, options?: CacheQueryOptions) => stored.get(named(request, options)[0])?.clone();
const cache = {
  match: matched,
  put: async (request: Request | string, response: Response) => void stored.set(urlOf(request), response),
  keys: async (request?: Request, options?: CacheQueryOptions) => (request ? named(request, options) : [...stored.keys()]).map((url) => new Request(url)),
  delete: async (request: Request | string, options?: CacheQueryOptions) => named(request, options).filter((url) => stored.delete(url)).length > 0,
};
const cacheStorage = { open: async () => cache, match: matched, keys: async () => [`workbox-precache-v2-${ORIGIN}/`] };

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
    // The first answer stands, as in a browser; a later one (Workbox's own, for a file the guard answers) is dropped.
    if (this.answer) void answer.catch(() => undefined);
    else this.answer = answer;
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

describe('a precached stylesheet that is really the app page (mw-mr4xgrw.275)', () => {
  it('is replaced by the good one once the network answers, after a try that failed, and then served offline', async () => {
    stored.set(STYLESHEET, new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }));
    let online = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (!online) throw new TypeError('Failed to fetch');
        return new Response('body{}', { headers: { 'Content-Type': 'text/css' } });
      }),
    );

    await expect(fetchFromWorker(STYLESHEET)).rejects.toThrow('Failed to fetch');
    online = true;
    expect(await (await fetchFromWorker(STYLESHEET)).text()).toBe('body{}');
    online = false;
    const third = await fetchFromWorker(STYLESHEET);

    expect(third.headers.get('Content-Type')).toBe('text/css');
    expect(await third.text()).toBe('body{}');
  });
});
