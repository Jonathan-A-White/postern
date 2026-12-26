// features/steps/talk-screen.steps.tsx — runs features/talk-screen.feature
// (mw-j0f2d.8): the Talk line screen with a fake speech recogniser, fake speech
// synthesis, vibration and wake lock, over a Dexie that holds the Mayor's answers;
// and the Channels tab and button that lead to it.
import '@testing-library/react/dont-cleanup-after-each';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, expect, vi, type MockInstance } from 'vitest';
import type { FakeUtterance as Utterance } from 'voice-kit/testing/speech';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { Shell } from '../../src/cockpit/Shell';
import { TalkLineScreen } from '../../src/cockpit/TalkLineScreen';
import { TalkScreen } from '../../src/cockpit/TalkScreen';
import { db } from '../../src/data/db';
import { messagesRepo } from '../../src/data/repositories';
import { formatRoute, parseRoute, topViewOf } from '../../src/nav/route';
import { navigate, useRoute } from '../../src/router';
import { lock, setKey } from '../../src/services/keySession';
import { getSpeech, stop as stopSpeaking, TALK_ANSWER_KEY } from '../../src/services/speech';
import { forgetSilentInputs } from 'voice-kit/composer';
import { encodeTurn } from '../../src/services/talk';
import { deliverCallRequest, encodeCall, type CallRecord } from '../../src/services/call';
import { PrivateKey, Utils } from '@bsv/sdk';
import { dismissAnswerWaiting } from '../../src/services/answerWaiting';
import { syncMessagesAndEvents } from '../../src/services/events';
import { encryptMessage } from '../../src/services/messages';
import { MAYOR } from '../../tests/support/cockpit-fixture';
import { installHonestSpeech, type HonestSpeech } from '../../tests/support/honest-speech';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';
import { backendDownWoc, type BackendDownWoc } from '../../tests/support/fake-woc';
import { TURN_TEXT_MAX_BYTES, type TalkTurn } from '../../src/model/talkLine';
import { TALK_IDLE_MS } from '../../src/services/idleHold';
import { forgetOutboxState, settledOutbox } from '../../src/services/outbox';
import { settlePhone } from '../../tests/support/empty-phone';
import { imageSeam } from '../../src/images/shrink';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';

const clock = vi.hoisted(() => ({ at: 1_000_000 }));
vi.mock('../../src/services/clock', () => ({ now: () => clock.at }));

// mw-1ox07o.1: the 5 minutes of quiet (src/services/idleHold.ts), run on a clock the steps move when a scenario says so, so a
// step a full host stalls does not let the hold go (mw-06ggew.92).
const quiet = vi.hoisted(() => {
  let at = 0;
  let handles = 0;
  const due = new Map<unknown, { at: number; run: () => void }>();
  return {
    byHand: false,
    timer: {
      set: (run: () => void, ms: number): unknown => {
        due.set(++handles, { at: at + ms, run });
        return handles;
      },
      clear: (handle: unknown) => void due.delete(handle),
    },
    pass(ms: number) {
      at += ms;
      for (const [handle, wait] of due) {
        if (wait.at > at) continue;
        due.delete(handle);
        wait.run();
      }
    },
    reset() {
      this.byHand = false;
      due.clear();
    },
  };
});
vi.mock('../../src/services/idleHold', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/services/idleHold')>();
  return { ...original, holdWhileActive: (acquire: () => () => void) => original.holdWhileActive(acquire, original.TALK_IDLE_MS, quiet.byHand ? quiet.timer : undefined) };
});

const sendTurn = vi.fn();
const sendCallRequest = vi.fn();
vi.mock('../../src/cockpit/send', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/cockpit/send')>();
  outbox.sendTurn = original.sendTurn as typeof outbox.sendTurn;
  return {
    ...original,
    sendTurn: (...args: unknown[]) => sendTurn(...args),
    sendCallRequest: (...args: unknown[]) => sendCallRequest(...args),
  };
});

// mw-q6n8m0.14: a scenario can let a turn go through the real outbox, which uploads the picture (a stubbed
// POST /api/blobs) and delivers the turn: only the delivery's last step, the sealed record, is a double.
const outbox = vi.hoisted(() => ({
  real: false,
  key: new Uint8Array(32).fill(7),
  mayorKey: '',
  sendTurn: undefined as undefined | ((...args: unknown[]) => Promise<unknown>),
  events: [] as string[],
  delivered: [] as string[],
}));
outbox.mayorKey = PrivateKey.fromRandom().toPublicKey().toString();
vi.mock('../../src/services/live', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/services/live')>();
  return { ...original, deliverOptions: (...args: Parameters<typeof original.deliverOptions>) => (outbox.real ? { key: outbox.key, mayorKey: outbox.mayorKey, direct: true } : original.deliverOptions(...args)) };
});
vi.mock('../../src/services/keySession', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/services/keySession')>();
  return { ...original, getKey: () => (outbox.real ? outbox.key : original.getKey()) };
});
vi.mock('../../src/services/deliver', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/services/deliver')>();
  return {
    ...original,
    deliver: (...args: Parameters<typeof original.deliver>) => {
      if (!outbox.real) return original.deliver(...args);
      outbox.events.push('deliver');
      outbox.delivered.push(args[0]);
      return Promise.resolve({ txid: 'ef'.repeat(32), channel: 'direct' as const });
    },
  };
});

// Whether the Mayor is here is what the backend's presence route says; a test sets it.
const mayor = vi.hoisted(() => ({ here: undefined as boolean | undefined }));
vi.mock('../../src/services/presence', () => ({ fetchMayorHere: () => Promise.resolve(mayor.here) }));

// The browser's speech, vibration and wake lock, as fakes.
interface FakeRecognizer {
  lang: string;
  processLocally: boolean;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onresult: ((event: { results: unknown[] }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  started: boolean;
  stopped: boolean;
  startedWith: unknown;
}
let recognizers: FakeRecognizer[] = [];
// How the next recognisers behave: a real one says it started, and ends when stopped.
const behaviour = { opensMic: true, endsOnStop: true };
class Recognizer implements FakeRecognizer {
  lang = '';
  continuous = false;
  interimResults = false;
  processLocally = false;
  onstart: FakeRecognizer['onstart'] = null;
  onaudiostart: FakeRecognizer['onaudiostart'] = null;
  onresult: FakeRecognizer['onresult'] = null;
  onend: FakeRecognizer['onend'] = null;
  onerror: FakeRecognizer['onerror'] = null;
  started = false;
  stopped = false;
  startedWith: unknown = undefined;
  start(track?: unknown) {
    this.started = true;
    this.startedWith = track;
    recognizers.push(this);
    if (behaviour.opensMic) queueMicrotask(() => this.onaudiostart?.());
  }
  stop() {
    this.stopped = true;
    if (behaviour.endsOnStop) queueMicrotask(() => this.onend?.());
  }
  abort() {
    this.stopped = true;
  }
}
// The phone's voice is voice-kit's honest speech synthesiser (mw-it6qk5.4): installBrowser puts it on the window and
// speak/cancel watch its calls (the real ones still run, so every start, word and end fires in time).
let speech: HonestSpeech | null = null;
let speak: MockInstance<(utterance: Utterance) => void> = vi.fn();
let cancel: MockInstance<() => void> = vi.fn();
const vibrate = vi.fn(() => true);
// mw-j0f2d.29: whether the page is showing, and the notifications the service worker was asked to show.
let pageShowing = true;
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (pageShowing ? 'visible' : 'hidden') });
const showNotification = vi.fn<(title: string, options?: unknown) => Promise<void>>(() => Promise.resolve());
const getNotifications = vi.fn(() => Promise.resolve([] as { close(): void }[]));
const release = vi.fn(() => Promise.resolve());
const request = vi.fn(() => Promise.resolve({ release }));
// mw-j0f2d.37: the talk's silent loop (src/services/silentLoop.ts), as audio elements that say whether they are playing.
let audios: FakeAudio[] = [];
class FakeAudio {
  loop = false;
  playing = false;
  constructor(public src: string) {
    audios.push(this);
  }
  play() {
    this.playing = true;
    return Promise.resolve();
  }
  pause() {
    this.playing = false;
  }
}
const loopPlaying = () => audios.some((audio) => audio.playing);
// mw-q6n8m0.2: the Web Audio context the chime would sound its note on; any construction is a sound the app made.
let audioContexts = 0;
class FakeAudioContext {
  constructor() {
    audioContexts += 1;
  }
}

function installBrowser(listens: boolean): void {
  recognizers = [];
  behaviour.opensMic = true;
  behaviour.endsOnStop = true;
  if (listens) vi.stubGlobal('webkitSpeechRecognition', Recognizer);
  else vi.stubGlobal('webkitSpeechRecognition', undefined);
  Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true, writable: true });
  (window as unknown as { webkitSpeechRecognition: unknown }).webkitSpeechRecognition = listens ? Recognizer : undefined;
  speech?.uninstall();
  speech = installHonestSpeech();
  speak = vi.spyOn(speech.synth, 'speak');
  cancel = vi.spyOn(speech.synth, 'cancel');
  Object.defineProperty(navigator, 'vibrate', { value: vibrate, configurable: true, writable: true });
  vi.stubGlobal('Notification', { permission: 'granted' });
  Object.defineProperty(navigator, 'serviceWorker', {
    value: { getRegistration: () => Promise.resolve({ showNotification, getNotifications }) },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true, writable: true });
  audios = [];
  vi.stubGlobal('Audio', FakeAudio);
  audioContexts = 0;
  vi.stubGlobal('AudioContext', FakeAudioContext);
}

/** The phone's audio inputs: none listed (a browser that cannot choose), or these, whose tracks are returned when opened. */
const inputTrack = { label: '', stop: vi.fn() };
function setInputs(inputs: { deviceId: string; label: string }[] | undefined): void {
  inputTrack.stop.mockClear();
  const mediaDevices = inputs && {
    enumerateDevices: () => Promise.resolve(inputs.map((input) => ({ ...input, kind: 'audioinput' }))),
    getUserMedia: (constraints: { audio: { deviceId?: { exact: string } } | boolean }) => {
      const wanted = typeof constraints.audio === 'object' ? constraints.audio.deviceId?.exact : undefined;
      const track = { ...inputTrack, label: inputs.find((input) => input.deviceId === wanted)?.label ?? 'default' };
      return Promise.resolve({ getAudioTracks: () => [track], getTracks: () => [track] });
    },
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true, writable: true });
}

const recogniserFails = (code: string) =>
  act(() => {
    recognizers.at(-1)?.onerror?.({ error: code });
  });

const hear = (text: string) =>
  act(() => {
    recognizers.at(-1)?.onresult?.({ results: [[{ transcript: text }]] });
  });

/** Android Chrome: every growing hypothesis is a new result, each the whole phrase so far. */
const hearGrowing = (phrase: string) =>
  act(() => {
    const words = phrase.split(' ');
    const results: unknown[] = [];
    for (let i = 1; i <= words.length; i++) {
      results.push([{ transcript: words.slice(0, i).join(' ') }]);
      recognizers.at(-1)?.onresult?.({ results: [...results] });
    }
  });

function screenIs(widthPx: number): void {
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    return { matches: min ? widthPx >= Number(min[1]) : false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined };
  });
}

// A stand-in for App's routing.
// eslint-disable-next-line react-refresh/only-export-components
function Harness() {
  const route = useRoute();
  let place;
  if (route.view === 'line') place = <TalkLineScreen />;
  else if (route.view === 'talk') place = <TalkScreen thread={route.thread} root={route.root} />;
  else place = <div>Needs place</div>;
  return <Shell route={route}>{place}</Shell>;
}

let sequence = 0;
async function mayorSays(text: string, role: TalkTurn['role'], model?: string, links?: string[], turnNumber?: number): Promise<void> {
  const sent = sendTurn.mock.calls.at(-1)?.[0] as TalkTurn;
  const talk = turnNumber === undefined ? sent.talk : { id: sent.talk.id, turn: turnNumber };
  sequence += 1;
  const txid = `direct:${String(sequence).padStart(64, '0')}`;
  await messagesRepo.put({
    id: `${txid}:0`,
    txid,
    vout: 0,
    seq: sequence,
    class: 'talk',
    to: '03'.padEnd(66, '0'),
    from: '02'.padEnd(66, '0'),
    ts: 1_760_000_000 + sequence,
    ciphertext: '',
    plaintext: encodeTurn({ talk, text, role, ...(model ? { model } : {}), ...(links ? { links } : {}) }),
    direction: 'received',
    read: true,
  });
}

/** A call record as the phone stores it, sent by him or received from the Mayor, with its time in seconds. */
let callSequence = 0;
async function storeCall(call: CallRecord, direction: 'sent' | 'received', ts: number): Promise<void> {
  callSequence += 1;
  const txid = `direct:call${callSequence}`;
  await messagesRepo.put({
    id: `${txid}:0`,
    txid,
    vout: 0,
    seq: direction === 'sent' ? Number.MAX_SAFE_INTEGER : callSequence,
    class: 'call',
    to: '03'.padEnd(66, '0'),
    from: '02'.padEnd(66, '0'),
    ts,
    ciphertext: '',
    plaintext: encodeCall(call),
    direction,
    read: true,
  });
}

/** Seconds since the epoch of 14:`minute` UTC on 2026-10-01 (the tests run with TZ=UTC). */
const at1405 = Date.UTC(2026, 9, 1, 14, 5) / 1000;
const atMinute = (hhmm: string) => at1405 + (Number(hhmm.slice(3)) - 5) * 60;

/** A talk's rows as the phone keeps them: each turn of his and the Mayor's answer to it, a minute apart from `startTs` (seconds). */
let talkRowSequence = 0;
async function storeTalk(id: string, startTs: number, turns: { said: string; answer: string }[]): Promise<void> {
  const put = async (turn: TalkTurn, direction: 'sent' | 'received', ts: number) => {
    talkRowSequence += 1;
    const txid = `direct:stored${String(talkRowSequence).padStart(4, '0')}`;
    await messagesRepo.put({
      id: `${txid}:0`,
      txid,
      vout: 0,
      seq: talkRowSequence,
      class: 'talk',
      to: '03'.padEnd(66, '0'),
      from: '02'.padEnd(66, '0'),
      ts,
      ciphertext: '',
      plaintext: encodeTurn(turn),
      direction,
      read: true,
      ...(direction === 'received' ? { heard: true } : {}),
    });
  };
  for (const [index, { said, answer }] of turns.entries()) {
    const at = startTs + index * 60;
    await put({ talk: { id, turn: index + 1 }, text: said, role: 'turn' }, 'sent', at);
    await put({ talk: { id, turn: index + 1 }, text: answer, role: 'answer', model: 'sonnet' }, 'received', at + 5);
  }
}

// A silence the recogniser lives through: the page's clock, moved on without waiting.
let silentFor = 0;
const realNow = Date.now.bind(Date);
const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + silentFor);

const seamSpies: { mockRestore(): void }[] = [];

async function fresh(): Promise<void> {
  cleanup();
  shareDoubles.share.mockClear();
  shareDoubles.writeText.mockClear();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: shareDoubles.writeText }, configurable: true });
  stopSpeaking(); // a speech paused by a screen left in the last scenario must not be resumed by this one
  silentFor = 0;
  quiet.reset();
  mayor.here = undefined;
  lock();
  dismissAnswerWaiting();
  vi.unstubAllGlobals();
  dismissAllToasts();
  sequence = 0;
  clock.at = 1_000_000;
  outbox.events = [];
  outbox.delivered = [];
  for (const spy of seamSpies.splice(0)) spy.mockRestore();
  outbox.real = false;
  sendTurn.mockReset();
  sendTurn.mockResolvedValue({ txid: 'direct:x', channel: 'direct' });
  // Delivering a request keeps a sent copy, as the real deliver does.
  sendCallRequest.mockReset();
  sendCallRequest.mockImplementation(async (text: string, at: number) => {
    await storeCall({ role: 'request', text, at }, 'sent', at);
    return { txid: 'direct:call', channel: 'direct' };
  });
  for (const fake of [speak, cancel, vibrate, release, request, showNotification, getNotifications]) fake.mockClear();
  pageShowing = true;
  await settlePhone();
  await Promise.all([db.settings.clear(), db.messages.clear(), db.view.clear(), db.beadDetails.clear()]);
  document.documentElement.lang = '';
  setInputs(undefined);
  forgetSilentInputs();
  window.history.replaceState(null, '', '/?v=line');
  screenIs(390);
}

afterAll(() => {
  nowSpy.mockRestore();
  cleanup();
  speech?.uninstall();
  vi.unstubAllGlobals();
  window.history.pushState({}, '', '/');
});

const talkButton = (name: string) => screen.findByRole('button', { name });

/** A hold that says `words` and lets go; it waits for the turn to be queued (its first part, when `parts`: a long turn's parts
 * are queued in one go, and the scenario's Then counts them). */
async function holdAndSay(words: string, parts = false): Promise<void> {
  const before = sendTurn.mock.calls.length;
  const button = await talkButton('Hold to talk');
  fireEvent.pointerDown(button);
  await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
  await hear(words);
  fireEvent.pointerUp(button);
  if (parts) await waitFor(() => expect(sendTurn.mock.calls.length).toBeGreaterThan(before));
  else await waitFor(() => expect(sendTurn.mock.calls.length).toBe(before + 1));
}

const longSpeech = (n: number) => Array.from({ length: n }, (_, i) => `word${i % 97}`).join(' ');

const lastSent = () => sendTurn.mock.calls.at(-1)?.[0] as TalkTurn;

const places = async () => {
  const nav = await screen.findByRole('navigation', { name: 'Places' });
  expect(within(nav).getAllByRole('link').map((link) => link.textContent?.replace(/^\d+/, ''))).toEqual(['Needs you', 'To do', 'Map', 'Channels', 'Search', 'Me']);
};

/** The Mayor's answer as the message sync pages it, with the `events` record that names it (§22), and nothing else a backend serves. */
async function syncAnswer(text: string): Promise<void> {
  const sent = lastSent();
  const gov = PrivateKey.fromHex('44'.repeat(32));
  const turn = encryptMessage({ text: encodeTurn({ talk: sent.talk, text, role: 'answer', model: 'sonnet' }), class: 'talk', senderPrivateKeyHex: MAYOR.toHex(), recipientPublicKeyHex: gov.toPublicKey().toString() });
  const txid = '5a'.repeat(32);
  const talkTurn = { seq: 1, ts: '2026-10-01T12:01:00Z', kind: 'talk_turn', bead: '', actor: 'mw@laptop', from: 'turn', to: 'answer', detail: txid, lane: 'normal' };
  const events = encryptMessage({ text: JSON.stringify({ from: 1, to: 1, lane: 'normal', events: [talkTurn] }), class: 'events', senderPrivateKeyHex: MAYOR.toHex(), recipientPublicKeyHex: gov.toPublicKey().toString() });
  const records = [
    { seq: 1, txid, vout: 0, payload: turn },
    { seq: 2, txid: '5b'.repeat(32), vout: 0, payload: events },
  ];
  const backend = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (isChallengeRequest(url)) return challengeResponse();
    if (url.includes('/messages')) return new Response(JSON.stringify({ records, next: 2 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('not found', { status: 404 });
  };
  await syncMessagesAndEvents({ publicKeyHex: gov.toPublicKey().toString(), unlockedKey: new Uint8Array(Utils.toArray(gov.toHex(), 'hex')), mayorKey: MAYOR.toPublicKey().toString(), live: false, fetchImpl: backend });
}

// mw-q6n8m0.17: Share under a turn — navigator.share and the clipboard are doubles.
const shareDoubles = { share: vi.fn().mockResolvedValue(undefined), writeText: vi.fn().mockResolvedValue(undefined) };
function phoneShares(): void {
  Object.defineProperty(navigator, 'share', { value: shareDoubles.share, configurable: true });
}
function phoneHasNoShare(): void {
  Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
}
async function tapShareUnderHisTurn(): Promise<void> {
  const his = (await screen.findByTestId('talk-said')).parentElement as HTMLElement;
  await userEvent.click(within(his).getByRole('button', { name: 'Share' }));
}
async function tapShareUnderAnswer(): Promise<void> {
  await userEvent.click(within(await screen.findByTestId('talk-answer')).getByRole('button', { name: 'Share' }));
}
async function expectShared(_c: unknown, text: string, title: string): Promise<void> {
  await waitFor(() => expect(shareDoubles.share).toHaveBeenCalledWith({ title, text }));
  shareDoubles.share.mockClear();
}

const feature = await loadFeature('features/talk-screen.feature');

describeFeature(feature, ({ Scenario, BeforeEachScenario }) => {
  BeforeEachScenario(fresh);

  const lineOpen = async () => {
    installBrowser(true);
    render(<Harness />);
    await talkButton('Hold to talk');
  };
  const shellOpen = async () => {
    installBrowser(true);
    window.history.replaceState(null, '', '/?v=talk');
    render(<Harness />);
    await screen.findByRole('navigation', { name: 'Places' });
  };
  const holdsButton = async () => {
    fireEvent.pointerDown(await talkButton('Hold to talk'));
    await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
  };
  const micOpens = () =>
    act(() => {
      recognizers.at(-1)?.onaudiostart?.();
    });
  const holdsAndSays = async (_c: unknown, words: string) => holdAndSay(words);
  const mayorAnswers = async (_c: unknown, text: string, model: string) => mayorSays(text, 'answer', model);
  const tapButton = async (_c: unknown, name: string) => {
    fireEvent.click(await talkButton(name));
  };
  const channelsTab = () => within(screen.getByRole('navigation', { name: 'Places' })).getByRole('link', { name: /Channels/ });
  const openAt = async (_c: unknown, search: string) => {
    await waitFor(() => expect(window.location.search).toBe(search));
  };

  Scenario('AC-1: holding the button vibrates, listens and shows what he says as he says it', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    Then('the phone vibrates once and the recogniser is listening', async () => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      expect(vibrate).toHaveBeenCalledTimes(1);
      expect(recognizers.at(-1)?.stopped).toBe(false);
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
    When('the recogniser hears {string} so far', async (_c, words: string) => hear(words));
    Then('the live transcript reads {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('live-transcript')).toHaveTextContent(words));
    });
  });

  Scenario('AC-1: with his car\'s Bluetooth microphone among the inputs the hold listens on it and the screen names it (mw-j0f2d.26)', ({ Given, When, Then, And }) => {
    Given('the phone has the inputs {string} and {string}', (_c, a: string, b: string) => {
      setInputs([
        { deviceId: 'phone', label: a },
        { deviceId: 'car', label: b },
      ]);
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    Then('the recogniser listens on the {string} input', async (_c, label: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      expect((recognizers.at(-1)?.startedWith as { label: string }).label).toBe(label);
    });
    And('the screen says it is listening on {string}', async (_c, label: string) => {
      await waitFor(() => expect(screen.getByTestId('mic-name')).toHaveTextContent(`Bluetooth microphone: ${label}`));
    });
    When('he says {string} and lets go', async (_c, words: string) => {
      await hear(words);
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('the turn sent is {string}', (_c, words: string) => {
      expect(lastSent().text).toBe(words);
    });
    And('the car\'s microphone is let go', () => {
      expect(inputTrack.stop).toHaveBeenCalled();
    });
  });

  Scenario('AC-1: Android\'s own Headset earpiece is not taken for a Bluetooth input, so the hold uses the default microphone (mw-j0f2d.33)', ({ Given, When, Then, And }) => {
    Given('the phone has the inputs {string} and {string}', (_c, a: string, b: string) => {
      setInputs([
        { deviceId: 'a', label: a },
        { deviceId: 'b', label: b },
      ]);
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    Then('the recogniser listens on the default input', async () => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      expect(recognizers.at(-1)?.startedWith).toBeUndefined();
    });
    And('the screen says it is listening on the phone\'s own microphone', async () => {
      await waitFor(() => expect(screen.getByTestId('mic-name')).toHaveTextContent("Listening on the phone's own microphone."));
    });
  });

  Scenario('AC-1: with only the phone\'s own inputs the hold uses the default microphone and the screen says so (mw-j0f2d.26)', ({ Given, When, Then, And }) => {
    Given('the phone has the inputs {string} and {string}', (_c, a: string, b: string) => {
      setInputs([
        { deviceId: 'a', label: a },
        { deviceId: 'b', label: b },
      ]);
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    Then('the recogniser listens on the default input', async () => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      expect(recognizers.at(-1)?.startedWith).toBeUndefined();
    });
    And('the screen says it is listening on the phone\'s own microphone', async () => {
      await waitFor(() => expect(screen.getByTestId('mic-name')).toHaveTextContent("Listening on the phone's own microphone."));
    });
  });

  Scenario('AC-1: a car input the recogniser cannot capture from falls back to the phone\'s own microphone (mw-j0f2d.26)', ({ Given, When, Then, And }) => {
    Given('the phone has the inputs {string} and {string}', (_c, a: string, b: string) => {
      setInputs([
        { deviceId: 'phone', label: a },
        { deviceId: 'car', label: b },
      ]);
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    And('the recogniser finds no capture device on the car input', async () => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      await recogniserFails('audio-capture');
    });
    Then('the recogniser is started again on the default input', async () => {
      await waitFor(() => expect(recognizers).toHaveLength(2));
      expect(recognizers.at(-1)?.startedWith).toBeUndefined();
    });
    And('the screen says it is listening on the phone\'s own microphone', async () => {
      await micOpens();
      await waitFor(() => expect(screen.getByTestId('mic-name')).toHaveTextContent("Listening on the phone's own microphone."));
    });
  });

  Scenario('AC-1: earbuds whose microphone hears nothing are given up on, and the hold goes on on the phone\'s own microphone (mw-j0f2d.34)', ({ Given, When, Then, And }) => {
    Given('the phone has the inputs {string} and {string}', (_c, a: string, b: string) => {
      setInputs([
        { deviceId: 'phone', label: a },
        { deviceId: 'buds', label: b },
      ]);
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    Then('the recogniser listens on the {string} input', async (_c, label: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      expect((recognizers.at(-1)?.startedWith as { label: string }).label).toBe(label);
    });
    When('the recogniser ends with no speech and no words', async () => {
      await recogniserFails('no-speech');
      act(() => {
        recognizers.at(-1)?.onend?.();
      });
    });
    Then('the recogniser is started again on the default input', async () => {
      await waitFor(() => expect(recognizers).toHaveLength(2));
      expect(recognizers.at(-1)?.startedWith).toBeUndefined();
    });
    And('the screen says it is listening on the phone\'s own microphone', async () => {
      await micOpens();
      await waitFor(() => expect(screen.getByTestId('mic-name')).toHaveTextContent("Listening on the phone's own microphone."));
    });
    When('he says {string} and lets go', async (_c, words: string) => {
      await hear(words);
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('the turn sent is {string}', (_c, words: string) => {
      expect(lastSent().text).toBe(words);
    });
  });

  Scenario('AC-1: earbuds whose microphone gives no words within 2.5 s of the hold are let go while he still holds, and his words after that are sent (mw-f7gmps.1)', ({ Given, When, Then, And }) => {
    Given('the phone has the inputs {string} and {string}', (_c, a: string, b: string) => {
      setInputs([
        { deviceId: 'phone', label: a },
        { deviceId: 'buds', label: b },
      ]);
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    Then('the recogniser listens on the {string} input', async (_c, label: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      expect((recognizers.at(-1)?.startedWith as { label: string }).label).toBe(label);
    });
    When('2.5 seconds pass with no words, his finger still on the button', async () => {
      // Real time, not a fake clock: the hold's own timers run as they do on the phone.
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 2600)));
    });
    Then('the recogniser is started again on the default input', async () => {
      await waitFor(() => expect(recognizers.at(-1)?.startedWith).toBeUndefined());
      expect(recognizers.length).toBeGreaterThan(1);
      expect(inputTrack.stop).toHaveBeenCalled();
    });
    And('the screen says it is listening on the phone\'s own microphone', async () => {
      await micOpens();
      await waitFor(() => expect(screen.getByTestId('mic-name')).toHaveTextContent("Listening on the phone's own microphone."));
    });
    When('he says {string} and lets go', async (_c, words: string) => {
      await hear(words);
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('the turn sent is {string}', (_c, words: string) => {
      expect(lastSent().text).toBe(words);
    });
  });

  Scenario('AC-1: an Android phone that sends each growing hypothesis as a new result shows and sends the phrase once (mw-j0f2d.12)', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    And('the recogniser hears each growing hypothesis of {string} as a new result', async (_c, phrase: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      await hearGrowing(phrase);
    });
    Then('the live transcript reads exactly {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('live-transcript').textContent?.trim()).toBe(words));
    });
    When('he lets go of the talk button', async () => {
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('one turn is sent saying {string} as turn 1', (_c, words: string) => {
      expect(sendTurn).toHaveBeenCalledTimes(1);
      expect(lastSent()).toMatchObject({ text: words, role: 'turn', talk: { turn: 1 } });
    });
  });

  Scenario('AC-1: a no-speech error from the recogniser while he is still holding does not end the hold (mw-j0f2d.19)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    Then('the talk button reads {string}', async (_c, name: string) => {
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeInTheDocument());
    });
    And('the screen does not say {string}', (_c, text: string) => {
      expect(screen.queryByText(text)).toBeNull();
    });
  });

  Scenario('AC-1: a recogniser that ends by itself while he holds is started again and his earlier words are kept (mw-j0f2d.19)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    And('the recogniser hears {string} so far', async (_c, words: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      await hear(words);
    });
    And('the recogniser ends by itself', async () => {
      const before = recognizers.length;
      act(() => {
        recognizers.at(-1)?.onend?.();
      });
      await waitFor(() => expect(recognizers.length).toBe(before + 1));
    });
    And('the recogniser then hears {string} so far', async (_c, words: string) => {
      await hear(words);
    });
    Then('the talk button reads {string}', async (_c, name: string) => {
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeInTheDocument());
    });
    And('the live transcript reads exactly {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('live-transcript').textContent?.trim()).toBe(words));
    });
    When('he lets go of the talk button', async () => {
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('one turn is sent saying {string} as turn 1', (_c, words: string) => {
      expect(sendTurn).toHaveBeenCalledTimes(1);
      expect(lastSent()).toMatchObject({ text: words, role: 'turn', talk: { turn: 1 } });
    });
  });

  Scenario('AC-1: a pause of many seconds while he holds does not end the turn, and both halves go as one turn (mw-j0f2d.27)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    And('the recogniser hears {string} so far', async (_c, words: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      await hear(words);
    });
    And('he stays silent for {int} seconds, {int} times over, the recogniser ending itself each time', async (_c, seconds: number, times: number) => {
      for (let i = 0; i < times; i++) {
        const before = recognizers.length;
        silentFor += seconds * 1000;
        act(() => {
          recognizers.at(-1)?.onerror?.({ error: 'no-speech' });
          recognizers.at(-1)?.onend?.();
        });
        await waitFor(() => expect(recognizers.length).toBe(before + 1));
      }
    });
    And('the recogniser then hears {string} so far', async (_c, words: string) => {
      await hear(words);
    });
    Then('the talk button reads {string}', async (_c, name: string) => {
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeInTheDocument());
    });
    And('the screen does not say {string}', (_c, text: string) => {
      expect(screen.queryByText(text)).toBeNull();
    });
    And('the live transcript reads exactly {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('live-transcript').textContent?.trim()).toBe(words));
    });
    When('he lets go of the talk button', async () => {
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('one turn is sent saying {string} as turn 1', (_c, words: string) => {
      expect(sendTurn).toHaveBeenCalledTimes(1);
      expect(lastSent()).toMatchObject({ text: words, role: 'turn', talk: { turn: 1 } });
    });
  });

  Scenario('AC-1: a pause where the recogniser ends at once with no words, over and over, on his earbuds does not cut the turn, and no silent loop plays while he holds (mw-j0f2d.37)', ({ Given, When, And, Then }) => {
    Given('the phone has the inputs {string} and {string}', (_c, a: string, b: string) => {
      setInputs([
        { deviceId: 'phone', label: a },
        { deviceId: 'buds', label: b },
      ]);
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    Then('the recogniser listens on the {string} input', async (_c, label: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      expect((recognizers.at(-1)?.startedWith as { label: string }).label).toBe(label);
    });
    And('no silent loop is playing', () => {
      expect(loopPlaying()).toBe(false);
    });
    When('the recogniser hears {string} so far', async (_c, words: string) => hear(words));
    And('he pauses, the recogniser ending at once with no words {int} times over', async (_c, times: number) => {
      for (let i = 0; i < times; i++) {
        const before = recognizers.length;
        act(() => {
          if (i % 2 === 0) recognizers.at(-1)?.onerror?.({ error: 'no-speech' });
          recognizers.at(-1)?.onend?.();
        });
        await waitFor(() => expect(recognizers.length).toBe(before + 1));
      }
    });
    And('the recogniser then hears {string} so far', async (_c, words: string) => hear(words));
    Then('the talk button reads {string}', async (_c, name: string) => {
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeInTheDocument());
    });
    And('the live transcript reads exactly {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('live-transcript').textContent?.trim()).toBe(words));
    });
    And('the recogniser still listens on the {string} input, which was not let go', (_c, label: string) => {
      expect((recognizers.at(-1)?.startedWith as { label: string }).label).toBe(label);
      expect(inputTrack.stop).not.toHaveBeenCalled();
    });
    And('still no silent loop is playing', () => {
      expect(loopPlaying()).toBe(false);
    });
    When('he lets go of the talk button', async () => {
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('one turn is sent saying {string} as turn 1', (_c, words: string) => {
      expect(sendTurn).toHaveBeenCalledTimes(1);
      expect(lastSent()).toMatchObject({ text: words, role: 'turn', talk: { turn: 1 } });
    });
    And('a silent loop plays once he has let go', async () => {
      await waitFor(() => expect(loopPlaying()).toBe(true));
    });
  });

  Scenario('AC-1: releasing vibrates and sends his words as a turn', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the phone vibrates twice', () => {
      expect(vibrate).toHaveBeenCalledTimes(2);
    });
    And('one turn is sent saying {string} as turn 1', (_c, words: string) => {
      expect(sendTurn).toHaveBeenCalledTimes(1);
      expect(lastSent()).toMatchObject({ text: words, role: 'turn', talk: { turn: 1 } });
    });
    And('the screen shows {string} as what he said', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-said')).toHaveTextContent(words));
    });
  });

  Scenario('AC-1: the thinking state shows from 8 s after his release while the Mayor is here (mw-j0f2d.30)', ({ Given, And, When, Then }) => {
    Given('the Mayor is here', () => {
      mayor.here = true;
      setKey(new Uint8Array(32));
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go with the Mayor shown here', async (_c, words: string) => {
      await screen.findByText('Mayor here');
      await holdsAndSays(_c, words);
    });
    Then('the screen says the turn was sent and does not yet say the Mayor is thinking', async () => {
      expect(await screen.findByText('Sent.')).toBeInTheDocument();
      expect(screen.queryByText('The Mayor is thinking…')).not.toBeInTheDocument();
    });
    When('{number} seconds pass with no answer', (_c, seconds: number) => {
      clock.at += Number(seconds) * 1000;
    });
    Then('the screen says the Mayor is thinking', async () => {
      expect(await screen.findByText('The Mayor is thinking…')).toBeInTheDocument();
    });
    When('{number} seconds pass with no answer too', (_c, seconds: number) => {
      clock.at += Number(seconds) * 1000;
    });
    Then('the screen still says the Mayor is thinking', async () => {
      await new Promise((r) => setTimeout(r, 1200));
      expect(screen.getByText('The Mayor is thinking…')).toBeInTheDocument();
    });
  });

  Scenario('AC-1: with the Mayor away the line gives up at 60 s and says nothing of thinking (mw-j0f2d.30, mw-am3yjh.5)', ({ Given, And, When, Then }) => {
    Given('the Mayor is away', () => {
      mayor.here = false;
      setKey(new Uint8Array(32));
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go with the Mayor shown away', async (_c, words: string) => {
      await screen.findByText('Mayor away');
      await holdsAndSays(_c, words);
    });
    Then('the screen says the turn was sent and does not yet say the Mayor is thinking', async () => {
      expect(await screen.findByText('Sent.')).toBeInTheDocument();
      expect(screen.queryByText('The Mayor is thinking…')).not.toBeInTheDocument();
    });
    When('{number} seconds pass with no answer', (_c, seconds: number) => {
      clock.at += Number(seconds) * 1000;
    });
    Then('the screen does not say the Mayor is thinking', async () => {
      await new Promise((r) => setTimeout(r, 1200));
      expect(screen.queryByText('The Mayor is thinking…')).not.toBeInTheDocument();
    });
    When('{number} seconds pass with no answer too', (_c, seconds: number) => {
      clock.at += Number(seconds) * 1000;
    });
    Then('the screen says {string}', async (_c, words: string) => {
      expect(await screen.findByText(words)).toBeInTheDocument();
    });
  });

  const GAVE_UP = 'The Mayor has not answered yet. If it lands, it will play.';
  const awayLineOpen = async () => {
    mayor.here = false;
    setKey(new Uint8Array(32));
  };
  const heldAway = async (_c: unknown, words: string) => {
    await screen.findByText('Mayor away');
    await holdsAndSays(_c, words);
  };
  const secondsPass = (_c: unknown, seconds: number) => {
    clock.at += Number(seconds) * 1000;
  };
  const turnShows = (index: number) => within(screen.getAllByTestId('talk-turn')[index]);

  Scenario('AC-1: an answer that lands after the wait window is shown, spoken, and says how long it took (mw-am3yjh.5)', ({ Given, And, When, Then }) => {
    Given('the Mayor is away', awayLineOpen);
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go with the Mayor shown away', heldAway);
    And('{number} seconds pass with no answer', secondsPass);
    Then('the screen says {string}', async (_c, words: string) => {
      expect(await screen.findByText(words)).toBeInTheDocument();
    });
    When('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('the screen shows {string} as the answer', async (_c, text: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent(text));
    });
    And('the phone speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
    And('the answer says it took {number} seconds', async (_c, seconds: number) => {
      await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent(new RegExp(`answer took ${Number(seconds)}\\.\\d s`)));
    });
    And('the screen no longer says the Mayor has not answered', () => {
      expect(screen.queryByText(GAVE_UP)).not.toBeInTheDocument();
    });
  });

  Scenario('AC-1: an answer that lands while he is already on his next turn is shown under the turn it answers, marked not heard yet (mw-am3yjh.5)', ({ Given, And, When, Then }) => {
    Given('the Mayor is away', awayLineOpen);
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go with the Mayor shown away', heldAway);
    And('{number} seconds pass with no answer', secondsPass);
    And('he then holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers his turn {number} with {string}', async (_c, n: number, text: string) => mayorSays(text, 'answer', 'sonnet', undefined, Number(n)));
    Then('the first turn shows the answer {string}', async (_c, text: string) => {
      await waitFor(() => expect(turnShows(0).getByTestId('talk-answer')).toHaveTextContent(text));
    });
    And('the first turn is marked {string}', (_c, mark: string) => {
      expect(turnShows(0).getByText(mark)).toBeInTheDocument();
    });
    And("the first turn's answer says it took {number} seconds", (_c, seconds: number) => {
      expect(turnShows(0).getByTestId('talk-answer')).toHaveTextContent(new RegExp(`answer took ${Number(seconds)}\\.\\d s`));
    });
    And('the phone has not spoken', () => {
      expect(speak).not.toHaveBeenCalled();
    });
  });

  Scenario('AC-1: an answer to his last turn that lands after he held the button and said nothing is shown, and spoken (mw-am3yjh.6)', ({ Given, And, When, Then }) => {
    Given('the Mayor is away', awayLineOpen);
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go with the Mayor shown away', heldAway);
    And('{number} seconds pass with no answer', secondsPass);
    And('he holds the talk button and says nothing and lets go', async () => {
      const button = await talkButton('Hold to talk');
      fireEvent.pointerDown(button);
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      fireEvent.pointerUp(button);
      expect(await screen.findByText('No speech was heard.')).toBeInTheDocument();
    });
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('the screen shows {string} as the answer', async (_c, text: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent(text));
    });
    And('the phone speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
  });

  Scenario('AC-1: an answer to his last turn that lands while he holds the button is shown on its turn, marked not heard yet, and not spoken over him (mw-am3yjh.6)', ({ Given, And, When, Then }) => {
    Given('the Mayor is away', awayLineOpen);
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go with the Mayor shown away', heldAway);
    And('{number} seconds pass with no answer', secondsPass);
    And('he holds the talk button down', holdsButton);
    And('the Mayor answers his turn {number} with {string}', async (_c, n: number, text: string) => mayorSays(text, 'answer', 'sonnet', undefined, Number(n)));
    Then('the first turn shows the answer {string}', async (_c, text: string) => {
      await waitFor(() => expect(turnShows(0).getByTestId('talk-answer')).toHaveTextContent(text));
    });
    And('the first turn is marked {string}', (_c, mark: string) => {
      expect(turnShows(0).getByText(mark)).toBeInTheDocument();
    });
    And('the phone has not spoken', () => {
      expect(speak).not.toHaveBeenCalled();
    });
  });

  Scenario('AC-6: an answer that arrives by the sync with its talk turn event shows on the open line (mw-jrx0s.8)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('a sync pages the Mayor\'s answer {string} and the event for that talk turn', async (_c, text: string) => {
      await syncAnswer(text);
    });
    Then('the screen shows {string} as the answer', async (_c, text: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent(text));
    });
  });

  Scenario('AC-1: an answer is shown and spoken aloud', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('the screen shows {string} as the answer', async (_c, text: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent(text));
    });
    And('the phone speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
  });

  Scenario('mw-44omaq.7 AC-1: a spoken answer names its language, so another app\'s voice is not used', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('the phone speaks {string} in {string}', async (_c, text: string, lang: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      const utterance = speak.mock.calls.at(-1)?.[0] as Utterance;
      expect(utterance.text).toBe(text);
      expect(utterance.lang).toBe(lang);
    });
  });

  Scenario('AC-2: an answer that comes while he has left the app is announced, and spoken when he returns (mw-j0f2d.29)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('he switches to another app', () => {
      pageShowing = false;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    });
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('a notification says {string} and carries none of the answer\'s words', async (_c, title: string) => {
      await waitFor(() => expect(showNotification).toHaveBeenCalledTimes(1));
      expect(showNotification.mock.calls[0][0]).toBe(title);
      expect(JSON.stringify(showNotification.mock.calls[0])).not.toContain('Three things landed');
    });
    And('the phone has not spoken', () => {
      expect(speak).not.toHaveBeenCalled();
    });
    When('he returns to the app', () => {
      pageShowing = true;
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    });
    Then('the phone speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
  });

  Scenario("AC-1: an answer's bead links show as chips under its text and tapping one opens the bead page (mw-j0f2d.18)", ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string} with the link {string}', async (_c, text: string, model: string, link: string) => mayorSays(text, 'answer', model, [link]));
    Then('the answer shows one link chip {string} under its text', async (_c, id: string) => {
      await waitFor(() => expect(within(screen.getByTestId('talk-answer')).getAllByRole('link')).toHaveLength(1));
      const chip = within(screen.getByTestId('talk-answer')).getByRole('link');
      expect(chip).toHaveTextContent(id);
      expect(chip).toHaveAttribute('href', formatRoute({ view: 'bead', id }));
      const text = screen.getByTestId('talk-answer').querySelector('p');
      expect(text?.compareDocumentPosition(chip)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
    And('the phone speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
    When('he taps the link chip {string}', (_c, id: string) => {
      fireEvent.click(within(screen.getByTestId('talk-answer')).getByRole('link', { name: id }));
    });
    Then('the bead page of {string} is open', async (_c, id: string) => {
      await waitFor(() => expect(parseRoute(window.location.search)).toEqual({ view: 'bead', id }));
    });
  });

  Scenario('AC-3: an answer without links shows no chips (mw-j0f2d.18)', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('the answer shows no link chips', async () => {
      await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent('Three things landed.'));
      expect(within(screen.getByTestId('talk-answer')).queryAllByRole('link')).toHaveLength(0);
    });
  });

  /** jsdom has no layout: give the turn list a height and a place in it, and watch its scrollTo. */
  const scroller = () => screen.getByTestId('talk-scroll') as HTMLElement & { scrollTo: ReturnType<typeof vi.fn> };
  const listIsLong = () => {
    const el = scroller();
    let top = 600;
    Object.defineProperty(el, 'scrollHeight', { value: 1000, configurable: true });
    Object.defineProperty(el, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(el, 'scrollTop', { get: () => top, set: (v: number) => void (top = v), configurable: true });
    el.scrollTo = vi.fn();
    fireEvent.scroll(el);
  };
  const scrollsToEnd = async () => {
    await waitFor(() => expect(scroller().scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 1000, behavior: 'smooth' })));
  };
  const noNewAnswerButton = () => expect(screen.queryByRole('button', { name: 'New answer' })).toBeNull();
  const mayorAnswersInView = async (_c: unknown, text: string, model: string) => {
    scroller().scrollTo.mockClear();
    await mayorAnswers(_c, text, model);
    await screen.findByText(text);
  };

  Scenario('AC-1: an answer scrolls the turn list down to the newest item (mw-j0f2d.13)', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the turn list is longer than the screen and he is reading its end', listIsLong);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswersInView);
    Then('the turn list scrolls down to the end', scrollsToEnd);
    And('there is no {string} button', noNewAnswerButton);
  });

  /** jsdom has no ResizeObserver: a fake whose callbacks the scenario can fire. */
  const resizeCallbacks: Array<() => void> = [];
  const browserReportsResizes = () => {
    resizeCallbacks.length = 0;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resizeCallbacks.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
  };
  const controlsGrow = () => {
    const el = scroller();
    Object.defineProperty(el, 'clientHeight', { value: 300, configurable: true });
    for (const callback of resizeCallbacks) callback();
  };
  const scrollsUp = () => {
    const el = scroller();
    el.scrollTop = 0;
    fireEvent.scroll(el);
  };

  Scenario('AC-1: the turn list stays on its newest answer when the controls below it change height (mw-j0f2d.23)', ({ Given, When, Then, And }) => {
    Given('the browser reports when the turn list changes size', browserReportsResizes);
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the turn list is longer than the screen and he is reading its end', listIsLong);
    When('the turn list gets shorter because the controls below it grew', controlsGrow);
    Then('the turn list is moved to the end again', () => {
      expect(scroller().scrollTop).toBe(1000);
    });
  });

  Scenario('AC-1: the turn list does not follow a resize once he has scrolled up to older turns (mw-j0f2d.23)', ({ Given, When, Then, And }) => {
    Given('the browser reports when the turn list changes size', browserReportsResizes);
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the turn list is longer than the screen and he is reading its end', listIsLong);
    When('he scrolls the turn list up to older turns', scrollsUp);
    And('the turn list gets shorter because the controls below it grew', controlsGrow);
    Then('the turn list is left where it is', () => {
      expect(scroller().scrollTop).toBe(0);
    });
  });

  Scenario('AC-1: an answer that comes while he has scrolled up does not move him, and a New answer button takes him down (mw-j0f2d.13)', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the turn list is longer than the screen and he is reading its end', listIsLong);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('he scrolls the turn list up to older turns', () => {
      const el = scroller();
      el.scrollTop = 0;
      fireEvent.scroll(el);
    });
    And('the Mayor answers {string} on model {string}', mayorAnswersInView);
    Then('the turn list does not scroll', () => {
      expect(scroller().scrollTo).not.toHaveBeenCalled();
    });
    And('there is a {string} button', async (_c, name: string) => {
      expect(await screen.findByRole('button', { name })).toBeInTheDocument();
    });
    When('he taps {string}', async (_c, name: string) => {
      fireEvent.click(await screen.findByRole('button', { name }));
    });
    Then('the turn list scrolls down to the end', scrollsToEnd);
    And('there is no {string} button', noNewAnswerButton);
  });

  Scenario('AC-1: a tap cuts the answer and his next turn says so', ({ Given, When, Then, And }) => {
    let cancelledBefore = 0;
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('he taps {string}', async (_c, name: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      cancelledBefore = cancel.mock.calls.length;
      fireEvent.click(await talkButton(name));
    });
    Then('the speech is cancelled', async () => {
      await waitFor(() => expect(cancel.mock.calls.length).toBeGreaterThan(cancelledBefore));
    });
    When('he then holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the last turn sent is turn 2 saying {string} with a cut', (_c, words: string) => {
      expect(lastSent()).toMatchObject({ text: words, talk: { turn: 2 }, cut: true });
    });
  });

  Scenario("AC-1: the cut tag stays on his turn only until the Mayor's next answer arrives (mw-j0f2d.22)", ({ Given, When, Then, And }) => {
    const turnOf = async (words: string) => (await screen.findByText(words)).closest('[data-testid="talk-turn"]') as HTMLElement;
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('he taps {string}', async (_c, name: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      fireEvent.click(await talkButton(name));
    });
    And('he then holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the turn {string} shows the tag {string}', async (_c, words: string, tag: string) => {
      const turn = await turnOf(words);
      await waitFor(() => expect(within(turn).getByText(tag)).toBeInTheDocument());
    });
    When('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('the turn {string} no longer shows the tag {string}', async (_c, words: string, tag: string) => {
      const turn = await turnOf(words);
      await within(turn).findByText('Skipped.');
      expect(within(turn).queryByText(tag)).not.toBeInTheDocument();
    });
  });

  Scenario('AC-1: the model chip goes into the turn', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he picks the {string} chip', async (_c, name: string) => {
      fireEvent.click(await talkButton(name));
    });
    And('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the last turn sent is turn 1 saying {string} on model {string}', (_c, words: string, model: string) => {
      expect(lastSent()).toMatchObject({ text: words, talk: { turn: 1 }, model });
    });
  });

  Scenario('AC-1: each answered turn shows how soon the first words came', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} 2.4 seconds later', async (_c, text: string) => {
      clock.at += 2400;
      await mayorSays(text, 'answer', 'sonnet');
    });
    Then('the answer shows {string}', async (_c, text: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent(text));
    });
  });

  Scenario('AC-1: a talk holds the screen awake, and End sends end and lets it go', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    Then('the screen is not held awake', () => {
      expect(request).not.toHaveBeenCalled();
    });
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the screen is held awake', async () => {
      await waitFor(() => expect(request).toHaveBeenCalledWith('screen'));
      expect(release).not.toHaveBeenCalled();
    });
    When('he taps {string}', tapButton);
    Then('the last turn sent has the role end', async () => {
      await waitFor(() => expect(lastSent().role).toBe('end'));
    });
    And('the screen is no longer held awake', async () => {
      await waitFor(() => expect(release).toHaveBeenCalled());
    });
  });

  Scenario('AC-1: a send that fails is said plainly and the button works again', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn will fail', () => {
      sendTurn.mockRejectedValue(new Error('boom'));
    });
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await screen.findByText(text)).toBeInTheDocument();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: a failed send keeps his words on the screen and Try again resends them', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn will fail', () => {
      sendTurn.mockRejectedValue(new Error('boom'));
    });
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await screen.findByText(text)).toBeInTheDocument();
    });
    And('his words {string} are still on the screen', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-said')).toHaveTextContent(words));
    });
    When('sending a turn works again', () => {
      sendTurn.mockResolvedValue({ txid: 'direct:x', channel: 'direct' });
    });
    And('he taps {string}', tapButton);
    Then('the last turn sent says {string} as turn {number}', async (_c, words: string, n: number) => {
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(2));
      expect(lastSent().text).toBe(words);
      expect(lastSent().talk.turn).toBe(Number(n));
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: a hold of about 2,000 words is sent in parts, none cut (mw-8ifimx.16)', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {number} words and lets go', async (_c, n: number) => holdAndSay(longSpeech(Number(n)), true));
    Then('the turn is sent as parts that join to every word he said', async () => {
      await waitFor(() => expect(sendTurn.mock.calls.length).toBeGreaterThan(1));
      const sent = sendTurn.mock.calls.map((call) => call[0] as TalkTurn);
      expect(sent.map((turn) => [turn.part, turn.parts])).toEqual(sent.map((_, i) => [i + 1, sent.length]));
      for (const turn of sent) expect(new TextEncoder().encode(turn.text).length).toBeLessThanOrEqual(TURN_TEXT_MAX_BYTES);
      expect(sent.map((turn) => turn.text).join('')).toBe(longSpeech(2000));
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: a browser that cannot listen says so instead of a dead button', ({ Given, Then }) => {
    Given('the Talk line is open with no speech recogniser', async () => {
      installBrowser(false);
      render(<Harness />);
      await talkButton('Hold to talk');
    });
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await screen.findByText(text)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: the screen says Listening only once the recogniser says the mic is open', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a speech recogniser that has not opened the mic yet', async () => {
      await lineOpen();
      behaviour.opensMic = false;
    });
    When('he presses and holds the talk button', async () => {
      fireEvent.pointerDown(await talkButton('Hold to talk'));
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
    });
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    And('the screen does not say {string}', (_c, text: string) => {
      expect(within(screen.getByRole('status')).queryByText(text)).toBeNull();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
    When('the recogniser says the mic is open', () => micOpens());
    Then('the screen now says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    And('the talk button now reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: an error from the recogniser during the hold ends it in words and the button works again', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
    And('nothing is sent', () => {
      expect(sendTurn).not.toHaveBeenCalled();
    });
  });

  Scenario('AC-1: the recogniser is asked for a full language tag, en-US when the page names none (mw-j0f2d.24)', ({ Given, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', holdsButton);
    Then('the recogniser was asked for {string}', (_c, lang: string) => {
      expect(recognizers.at(-1)?.lang).toBe(lang);
    });
  });

  Scenario('AC-1: a language-not-supported error is retried on every route, en-US among them, before the message shows (mw-j0f2d.24, mw-hgtlf5.1)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser and the page language is {string}', async (_c, lang: string) => {
      document.documentElement.lang = lang;
      await lineOpen();
    });
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    And('the recogniser fails again with {string}', async (_c, code: string) => recogniserFails(code));
    Then('the latest recogniser was asked for {string}', (_c, lang: string) => {
      expect(recognizers).toHaveLength(3);
      expect(recognizers.at(-1)?.lang).toBe(lang);
    });
    And('the screen does not say the speech service failed', () => {
      expect(screen.queryByText(/speech service failed/)).toBeNull();
    });
    When('the recogniser fails once more with {string}', async (_c, code: string) => recogniserFails(code));
    And('the recogniser fails yet again with {string}', async (_c, code: string) => recogniserFails(code));
    Then('the screen does not say the speech service failed', () => {
      expect(screen.queryByText(/speech service failed/)).toBeNull();
    });
    When('the recogniser fails for the last time with {string}', async (_c, code: string) => recogniserFails(code));
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: a language-not-supported that the next route recovers from shows no message (mw-hgtlf5.2)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    And('the recogniser hears {string}', async (_c, text: string) => hear(text));
    Then('the live transcript reads {string}', async (_c, text: string) => {
      expect(await screen.findByText(text)).toBeInTheDocument();
    });
    And('the screen does not say the speech service failed', () => {
      expect(screen.queryByText(/speech service failed/)).toBeNull();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: the talk button says Try again under a message, and a hold on it starts afresh on the first route (mw-hgtlf5.2)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    And('the recogniser fails again with {string}', async (_c, code: string) => recogniserFails(code));
    And('the recogniser fails once more with {string}', async (_c, code: string) => recogniserFails(code));
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
    When('he presses and holds the talk button that reads {string}', async (_c, name: string) => {
      fireEvent.pointerDown(await talkButton(name));
    });
    Then('a fresh recogniser is listening on the device', async () => {
      await waitFor(() => expect(recognizers).toHaveLength(4));
      expect(recognizers.at(-1)?.processLocally).toBe(true);
    });
    And('the talk button now reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-2: End talk is not greyed after a failed hold, and tapping it clears the message (mw-j0f2d.24)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    And('the recogniser fails again with {string}', async (_c, code: string) => recogniserFails(code));
    And('the recogniser fails once more with {string}', async (_c, code: string) => recogniserFails(code));
    Then('the screen says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    And('the {string} button is not greyed', async (_c, name: string) => {
      await waitFor(() => expect(screen.getByRole('button', { name })).toBeEnabled());
    });
    When('he taps {string}', tapButton);
    Then('the screen now says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: a microphone that is not allowed says how to allow it', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    Then("the screen says how to allow the microphone in the phone's Settings", async () => {
      const said = await screen.findByText(/microphone is not allowed/i);
      await waitFor(() => expect(said).toHaveTextContent(/Settings.*Permissions.*Microphone.*Allow/));
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-1: a release the recogniser never answers gives up after three seconds', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a speech recogniser that never ends', async () => {
      await lineOpen();
      behaviour.endsOnStop = false;
    });
    When('he presses and holds the talk button', holdsButton);
    And('he lets go of the talk button', async () => {
      fireEvent.pointerUp(await screen.findByRole('button', { name: 'Release to send' }));
    });
    Then('within 4 seconds the screen says {string}', async (_c, text: string) => {
      expect(await screen.findByText(text, undefined, { timeout: 4000 })).toBeInTheDocument();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
    And('nothing is sent', () => {
      expect(sendTurn).not.toHaveBeenCalled();
    });
  });

  Scenario('AC-1: on-device recognition that fails is retried once in network mode, and the screen says so', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', async () => {
      await lineOpen();
      behaviour.opensMic = false;
    });
    When('he presses and holds the talk button', holdsButton);
    And('the recogniser fails with {string}', async (_c, code: string) => recogniserFails(code));
    Then('a second recogniser is listening in network mode', async () => {
      await waitFor(() => expect(recognizers).toHaveLength(2));
      expect(recognizers[0].processLocally).toBe(true);
      expect(recognizers[1].processLocally).toBe(false);
    });
    And('the screen says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    When('the recogniser says the mic is open', () => micOpens());
    Then('the screen now says {string}', async (_c, text: string) => {
      expect(await within(await screen.findByRole('status')).findByText(text)).toBeInTheDocument();
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-3: the bottom tab that lists the channels is called Channels', ({ Given, Then, And }) => {
    Given('the cockpit shell on a phone with the Channels place open', shellOpen);
    Then('the bottom menu offers {string}, {string}, {string}, {string}, {string} and {string}', places);
    And('no screen calls the channel list {string}', async (_c, word: string) => {
      expect(await screen.findByRole('heading', { name: 'Channels' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: word })).toBeNull();
      expect(within(screen.getByRole('navigation', { name: 'Places' })).queryByText(word)).toBeNull();
    });
  });

  Scenario('AC-3: the Channels place offers a Talk to the Mayor button', ({ Given, When, Then }) => {
    Given('the cockpit shell on a phone with the Channels place open', shellOpen);
    When('he taps {string}', async (_c, name: string) => {
      fireEvent.click(await screen.findByRole('button', { name }));
    });
    Then('the Talk line is open at ?v=line', async () => {
      await openAt(undefined, '?v=line');
      expect(await talkButton('Hold to talk')).toBeInTheDocument();
    });
  });

  Scenario('AC-3: The Talk to the Mayor bar is at the foot of Channels', ({ Given, When, Then }) => {
    Given('the cockpit shell on a phone with the Channels place open', shellOpen);
    Then('the {string} button comes after the search box and the channel list', async (_c, name: string) => {
      const button = await screen.findByRole('button', { name });
      const search = await screen.findByRole('searchbox', { name: 'Find a channel' });
      const list = await screen.findByTestId('thread-list');
      expect(search.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(list.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
    When('he taps {string}', async (_c, name: string) => {
      fireEvent.click(await screen.findByRole('button', { name }));
    });
    Then('the Talk line is open at ?v=line', async () => {
      await openAt(undefined, '?v=line');
      expect(await talkButton('Hold to talk')).toBeInTheDocument();
    });
  });

  Scenario('AC-3: a long press on the Channels tab vibrates and opens the Talk line', ({ Given, When, Then, And }) => {
    Given('the cockpit shell on a phone with the Channels place open', shellOpen);
    When('he long presses the {string} tab', async () => {
      const tab = channelsTab();
      fireEvent.pointerDown(tab);
      await new Promise((resolve) => setTimeout(resolve, 650));
      fireEvent.pointerUp(tab);
      fireEvent.click(tab);
    });
    Then('the phone vibrates once', () => {
      expect(vibrate).toHaveBeenCalledTimes(1);
    });
    And('the Talk line is open at ?v=line', async () => {
      await openAt(undefined, '?v=line');
      expect(await talkButton('Hold to talk')).toBeInTheDocument();
    });
  });

  Scenario('AC-3: a short tap on the Channels tab opens the channel list as before', ({ Given, And, When, Then }) => {
    Given('the cockpit shell on a phone with the Channels place open', shellOpen);
    And('he is on the Needs place', async () => {
      act(() => navigate({ view: 'needs' }));
      await screen.findByText('Needs place');
    });
    When('he taps the {string} tab', () => {
      const tab = channelsTab();
      fireEvent.pointerDown(tab);
      fireEvent.pointerUp(tab);
      fireEvent.click(tab);
    });
    Then('the channel list is open at ?v=talk', async () => {
      await openAt(undefined, '?v=talk');
      expect(await screen.findByRole('heading', { name: 'Channels' })).toBeInTheDocument();
    });
    And('the phone has not vibrated', () => {
      expect(vibrate).not.toHaveBeenCalled();
    });
  });

  Scenario('AC-3: the Talk line is a place of its own under the Channels tab', ({ Then }) => {
    Then('the route ?v=line is the Talk line and belongs to the Channels tab', () => {
      expect(parseRoute('?v=line')).toEqual({ view: 'line' });
      expect(formatRoute({ view: 'line' })).toBe('?v=line');
      expect(topViewOf({ view: 'line' })).toBe('talk');
    });
  });

  // mw-j0f2d.28: the presence mark and the chime.
  let buzzesBefore = 0;
  const mayorIs = (here: boolean) => () => {
    mayor.here = here;
    setKey(new Uint8Array(32));
  };
  const comesBackToTheForeground = () => {
    buzzesBefore = vibrate.mock.calls.length;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };
  const markShows = async (_c: unknown, words: string, colour: string) => {
    const mark = await screen.findByTestId('mayor-presence');
    await waitFor(() => expect(mark).toHaveTextContent(words));
    const dot = mark.querySelector('span')!;
    if (colour === 'grey') expect(dot).toHaveClass('bg-faint/50');
    else expect(dot).toHaveClass('bg-done');
  };

  Scenario('AC-2: a small mark says whether the Mayor is here, and grey when no wait of his is connected (mw-j0f2d.28)', ({ Given, And, When, Then }) => {
    Given('the Mayor is away', mayorIs(false));
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    Then('the Talk line shows {string} in grey', (c, words: string) => markShows(c, words, 'grey'));
    When('the Mayor is here and the phone comes back to the foreground', () => {
      mayor.here = true;
      comesBackToTheForeground();
    });
    Then('the Talk line shows {string} in colour', (c, words: string) => markShows(c, words, 'colour'));
    And('the phone has not buzzed for it', () => {
      expect(vibrate.mock.calls.length).toBe(buzzesBefore);
    });
  });

  Scenario('AC-2: the phone buzzes once when the Mayor is back after a missed turn (mw-j0f2d.28)', ({ Given, And, When, Then }) => {
    Given('the Mayor is here', mayorIs(true));
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the button, says {string} and lets go', async (_c, words: string) => {
      await screen.findByText('Mayor here');
      await holdAndSay(words);
    });
    And('the wait runs out', async () => {
      await screen.findByText('Sent.');
      clock.at += 91_000;
    });
    Then('the line says {string}', async (_c, words: string) => {
      expect(await screen.findByText(words)).toBeInTheDocument();
    });
    When('the Mayor is away and the phone comes back to the foreground', () => {
      mayor.here = false;
      comesBackToTheForeground();
    });
    Then('the Talk line shows {string} in grey', (c, words: string) => markShows(c, words, 'grey'));
    And('the phone has not buzzed for it', () => {
      expect(vibrate.mock.calls.length).toBe(buzzesBefore);
    });
    When('the Mayor is here and the phone comes back to the foreground', () => {
      mayor.here = true;
      comesBackToTheForeground();
    });
    Then('the Talk line shows {string} in colour', (c, words: string) => markShows(c, words, 'colour'));
    And('the phone buzzes once for it', async () => {
      await waitFor(() => expect(vibrate.mock.calls.length).toBe(buzzesBefore + 1));
    });
  });

  Scenario('AC-1: the Talk line makes no chime or other sound of its own while he holds, pauses inside a turn, or the Mayor comes back meanwhile (mw-q6n8m0.2)', ({ Given, And, When, Then }) => {
    Given('the Mayor is away', mayorIs(false));
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he presses and holds the talk button', async () => {
      vibrate.mockClear();
      fireEvent.pointerDown(await talkButton('Hold to talk'));
    });
    And('the recogniser hears {string} so far', async (_c, words: string) => {
      await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
      await hear(words);
    });
    And('he stays silent for {int} seconds, {int} times over, the recogniser ending itself each time', async (_c, seconds: number, times: number) => {
      for (let i = 0; i < times; i++) {
        const before = recognizers.length;
        silentFor += seconds * 1000;
        act(() => {
          recognizers.at(-1)?.onerror?.({ error: 'no-speech' });
          recognizers.at(-1)?.onend?.();
        });
        await waitFor(() => expect(recognizers.length).toBe(before + 1));
      }
    });
    And('the Mayor comes back and the phone returns to the foreground', async () => {
      mayor.here = true;
      comesBackToTheForeground();
      await screen.findByText('Mayor here');
    });
    And('the recogniser then hears {string} so far', async (_c, words: string) => {
      await hear(words);
    });
    Then('the app has made no chime or other sound', () => {
      expect(audioContexts).toBe(0);
    });
    And('no silent loop is playing', () => {
      expect(loopPlaying()).toBe(false);
    });
    And('the phone has only buzzed for the press', () => {
      expect(vibrate.mock.calls).toEqual([[30]]);
    });
    When('he lets go of the talk button', async () => {
      fireEvent.pointerUp(await talkButton('Release to send'));
      await waitFor(() => expect(sendTurn).toHaveBeenCalledTimes(1));
    });
    Then('one turn is sent saying {string} as turn 1', (_c, words: string) => {
      expect(lastSent()).toMatchObject({ text: words, role: 'turn', talk: { turn: 1 } });
    });
  });

  // mw-a0ih0.1: Call me.
  Scenario('AC-1: Call me sends a call request and the screen reads Call sent HH:MM (mw-a0ih0.1)', ({ Given, When, Then, And }) => {
    Given('the time is 14:05 and the Talk line is open with a believable speech recogniser', async () => {
      clock.at = at1405 * 1000;
      await lineOpen();
      setKey(new Uint8Array(32));
    });
    When('he taps the {string} button', async (_c, name: string) => {
      fireEvent.click(await talkButton(name));
    });
    Then('the call field reads {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'What to tell the Mayor' })).toHaveValue(words));
    });
    When('he then taps the {string} button', async (_c, name: string) => {
      fireEvent.click(await talkButton(name));
    });
    Then('one call request saying {string} at {string} was sent', async (_c, words: string, time: string) => {
      await waitFor(() => expect(sendCallRequest).toHaveBeenCalledTimes(1));
      expect(sendCallRequest).toHaveBeenCalledWith(words, atMinute(time));
    });
    And('the screen reads {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('call-sent')).toHaveTextContent(words));
    });
    And('the call field is gone', () => {
      expect(screen.queryByRole('textbox', { name: 'What to tell the Mayor' })).not.toBeInTheDocument();
    });
  });

  Scenario('AC-2: Call sent stays until the Mayor rings or answers, and then goes (mw-a0ih0.1)', ({ Given, Then, When }) => {
    Given('a call request was sent at 14:05 and the Talk line is open with a believable speech recogniser', async () => {
      clock.at = at1405 * 1000;
      await storeCall({ role: 'request', text: 'Call me', at: at1405 }, 'sent', at1405);
      await lineOpen();
    });
    Then('the screen reads {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('call-sent')).toHaveTextContent(words));
    });
    When('the Mayor rings saying {string} at {string}', async (_c, words: string, time: string) => {
      await storeCall({ role: 'ring', text: words, at: atMinute(time) }, 'received', atMinute(time));
    });
    Then('the screen no longer reads Call sent', async () => {
      await waitFor(() => expect(screen.queryByTestId('call-sent')).not.toBeInTheDocument());
    });
  });

  // mw-a0ih0.3: the Mayor's ring.
  const ringTxid = 'direct:ring-a';
  const ringRang = async (words: string, time: string, answered: boolean) => {
    await messagesRepo.put({
      id: `${ringTxid}:0`,
      txid: ringTxid,
      vout: 0,
      seq: 1,
      class: 'call',
      to: '03'.padEnd(66, '0'),
      from: '02'.padEnd(66, '0'),
      ts: atMinute(time),
      ciphertext: '',
      plaintext: encodeCall({ role: 'ring', text: words, at: atMinute(time) }),
      direction: 'received',
      read: true,
    });
    installBrowser(true);
    window.history.replaceState(null, '', answered ? `/?v=line&call=${encodeURIComponent(ringTxid)}` : '/?v=line');
    render(<Harness />);
    await talkButton('Hold to talk');
  };
  const noteAboveTheButton = async (_c: unknown, words: string) => {
    const note = await screen.findByTestId('ring-note');
    await waitFor(() => expect(note).toHaveTextContent(words));
    const button = await talkButton('Hold to talk');
    expect(note.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  };

  Scenario("AC-4: a ring shows the Mayor's reason (mw-a0ih0.3)", ({ Given, Then, When }) => {
    Given('the Mayor rang at 14:06 saying {string} and the Talk line is opened from its Answer tap', async (_c, words: string) => ringRang(words, '14:06', true));
    Then('the screen reads {string} above the hold button', noteAboveTheButton);
    When('he leaves the Talk line and comes back', async () => {
      act(() => navigate('?v=talk'));
      await screen.findByRole('navigation', { name: 'Places' });
      act(() => navigate('?v=line'));
      await talkButton('Hold to talk');
    });
    Then('the screen still reads {string} above the hold button', noteAboveTheButton);
  });

  Scenario('AC-5: a missed call stays on the line until the next turn is sent (mw-a0ih0.3)', ({ Given, Then, When }) => {
    Given('the Mayor rang at 14:06 saying {string} and the Talk line is opened without answering', async (_c, words: string) => ringRang(words, '14:06', false));
    Then('the screen reads {string} above the hold button', noteAboveTheButton);
    When('he holds the button, says {string} and lets go', async (_c, words: string) => {
      await holdAndSay(words);
      // Delivering a turn keeps a sent copy, as the real deliver does.
      await messagesRepo.put({ id: 'direct:turn1:0', txid: 'direct:turn1', vout: 0, seq: Number.MAX_SAFE_INTEGER, class: 'talk', to: '03'.padEnd(66, '0'), from: '02'.padEnd(66, '0'), ts: atMinute('14:07'), ciphertext: '', plaintext: '{}', direction: 'sent', read: true });
    });
    Then('the ring note is gone', async () => {
      await waitFor(() => expect(screen.queryByTestId('ring-note')).not.toBeInTheDocument());
    });
  });

  // mw-a0ih0.4: Call me with the backend out of reach goes on chain.
  Scenario('AC-3: Call me while the phone knows the backend is unreachable goes on chain and the screen says On chain, not yet received (mw-a0ih0.4, the phone must know it since mw-o14xubc)', ({ Given, When, Then, And }) => {
    let down: BackendDownWoc;
    Given('the time is 14:05 and the Talk line is open with a believable speech recogniser', async () => {
      clock.at = at1405 * 1000;
      await lineOpen();
      setKey(new Uint8Array(32));
    });
    And('the phone knows the backend cannot be reached and WhatsOnChain lists one coin', () => {
      down = backendDownWoc();
      sendCallRequest.mockImplementation((text: string, at: number) =>
        deliverCallRequest(text, at, {
          key: new Uint8Array(Utils.toArray('45'.repeat(32), 'hex')),
          mayorKey: PrivateKey.fromHex('77'.repeat(32)).toPublicKey().toString(),
          direct: true,
          // The live status reads offline: since mw-o14xubc the chain road is taken only then, never on a failed post.
          offline: true,
          fetchImpl: down.fetchImpl,
        }),
      );
    });
    When('he taps the {string} button', async (_c, name: string) => {
      fireEvent.click(await talkButton(name));
    });
    And('he then taps the {string} button', async (_c, name: string) => {
      fireEvent.click(await talkButton(name));
    });
    Then('the screen reads {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('call-sent')).toHaveTextContent(words));
    });
    And('the call went to WhatsOnChain as one broadcast', () => {
      expect(down.broadcasts).toHaveLength(1);
    });
    And('the call field is gone', () => {
      expect(screen.queryByRole('textbox', { name: 'What to tell the Mayor' })).not.toBeInTheDocument();
    });
  });
  // mw-gq6.464: the call field keeps a long paste whole; past 500 it counts in red and Send is off with the reason.
  Scenario('mw-gq6.464 AC-3: a call request pasted past 500 characters is kept whole, counted in red, and Send is off with the reason', ({ Given, When, Then, And }) => {
    const pasted = Array.from({ length: 620 }, (_, i) => 'abcdefghij'[i % 10]).join('');
    const callField = () => screen.getByRole('textbox', { name: 'What to tell the Mayor' });
    const sendButton = () => within(screen.getByTestId('call-me-form')).getByRole('button', { name: 'Send' });
    Given('the time is 14:05 and the Talk line is open with a believable speech recogniser', async () => {
      clock.at = at1405 * 1000;
      await lineOpen();
      setKey(new Uint8Array(32));
    });
    When('he taps the {string} button', async (_c, name: string) => {
      fireEvent.click(await talkButton(name));
    });
    And('he clears the call field and pastes {int} characters into it', async (_c, count: number) => {
      const field = await screen.findByRole('textbox', { name: 'What to tell the Mayor' });
      await userEvent.clear(field);
      await userEvent.paste(pasted.slice(0, count));
    });
    Then('the call field holds all {int} characters', async (_c, count: number) => {
      await waitFor(() => expect(callField()).toHaveValue(pasted.slice(0, count)));
    });
    And('under it a red line reads {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('call-length')).toHaveTextContent(words));
      expect(screen.getByTestId('call-length')).toHaveClass('text-danger');
    });
    And('the {string} button is off and says why', async (_c, name: string) => {
      const button = within(screen.getByTestId('call-me-form')).getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(/the call request is too long to send\. Shorten it; nothing has been cut\./);
    });
    When('he deletes the last {int} characters', (_c, count: number) => {
      const field = callField() as HTMLInputElement;
      fireEvent.change(field, { target: { value: field.value.slice(0, field.value.length - count) } });
    });
    Then('the line under it turns grey and reads {string}', async (_c, words: string) => {
      await waitFor(() => expect(screen.getByTestId('call-length')).toHaveTextContent(new RegExp(`^${words}$`)));
      expect(screen.getByTestId('call-length')).not.toHaveClass('text-danger');
    });
    And('the {string} button is on again', async (_c, name: string) => {
      await waitFor(() => expect(within(screen.getByTestId('call-me-form')).getByRole('button', { name })).toBeEnabled());
      expect(sendButton()).not.toHaveAccessibleDescription(/too long/);
    });
    When('he then taps the {string} button', (_c, name: string) => {
      fireEvent.click(within(screen.getByTestId('call-me-form')).getByRole('button', { name }));
    });
    Then('one call request with all {int} characters was sent', async (_c, count: number) => {
      await waitFor(() => expect(sendCallRequest).toHaveBeenCalledTimes(1));
      expect(sendCallRequest).toHaveBeenCalledWith(pasted.slice(0, count), at1405);
    });
  });
  // mw-am3yjh.1: the open talk is rebuilt from its stored rows.
  const keepsSentCopy = () => {
    sendTurn.mockImplementation(async (turn: TalkTurn) => {
      sequence += 1;
      const txid = `direct:sent${sequence}`;
      await messagesRepo.put({
        id: `${txid}:0`,
        txid,
        vout: 0,
        seq: Number.MAX_SAFE_INTEGER,
        class: 'talk',
        to: '02'.padEnd(66, '0'),
        from: '03'.padEnd(66, '0'),
        ts: 1_759_990_000 + sequence,
        ciphertext: '',
        plaintext: encodeTurn(turn),
        direction: 'sent',
        read: true,
      });
      return { txid, channel: 'direct' };
    });
  };
  const voiceFinishes = async () => {
    await waitFor(() => expect(speak).toHaveBeenCalled());
    act(() => speech!.finishAll());
  };
  const leavesTheLine = async () => {
    act(() => navigate('?v=talk'));
    await screen.findByRole('navigation', { name: 'Places' });
    await waitFor(() => expect(screen.queryByRole('button', { name: /Hold to talk|Waiting for the Mayor/ })).not.toBeInTheDocument());
  };
  const comesBack = async () => {
    act(() => navigate('?v=line'));
    await talkButton('Hold to talk');
  };
  const showsTurnAndAnswer = async (_c: unknown, said: string, answer: string) => {
    await waitFor(() => expect(screen.getByTestId('talk-said')).toHaveTextContent(said));
    await waitFor(() => expect(screen.getByTestId('talk-answer')).toHaveTextContent(answer));
    expect(screen.getAllByTestId('talk-turn')).toHaveLength(1);
  };
  const spokenOnce = () => {
    expect(speak).toHaveBeenCalledTimes(1);
  };

  Scenario('AC-7: the open talk is on the screen again when he leaves and comes back, and its answer is not spoken again (mw-am3yjh.1)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the voice finishes speaking', voiceFinishes);
    And('he leaves the Talk line and comes back', async () => {
      await leavesTheLine();
      await comesBack();
    });
    Then('the screen shows his turn {string} and the answer {string}', showsTurnAndAnswer);
    And('the phone has spoken only once', spokenOnce);
  });

  Scenario('AC-8: an answer that came while the screen was closed is marked unheard, plays once on his return and is then heard (mw-am3yjh.1)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('he leaves the Talk line', leavesTheLine);
    And("a sync pages the Mayor's answer {string} and the event for that talk turn", async (_c, text: string) => {
      await syncAnswer(text);
    });
    And('he comes back to the Talk line', comesBack);
    Then('the screen shows his turn {string} and the answer {string}', showsTurnAndAnswer);
    And('the answer is marked {string}', async (_c, mark: string) => {
      expect(await within(screen.getByTestId('talk-answer')).findByText(mark)).toBeInTheDocument();
    });
    And('the phone has spoken {string} once', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
    When('the voice finishes speaking', voiceFinishes);
    Then('the answer is no longer marked {string}', async (_c, mark: string) => {
      await waitFor(() => expect(within(screen.getByTestId('talk-answer')).queryByText(mark)).not.toBeInTheDocument());
    });
    And('the stored answer is heard', async () => {
      await waitFor(async () => {
        const answers = (await messagesRepo.talkTurns()).filter((row) => row.direction === 'received');
        expect(answers).toHaveLength(1);
        expect(answers[0].heard).toBe(true);
      });
    });
    When('he leaves the Talk line and comes back', async () => {
      await leavesTheLine();
      await comesBack();
    });
    Then('the screen again shows his turn {string} and the answer {string}', showsTurnAndAnswer);
    And('the phone has spoken only once', spokenOnce);
  });

  Scenario('AC-9: a hold after he comes back continues the same talk (mw-am3yjh.1)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the voice finishes speaking', voiceFinishes);
    And('he leaves the Talk line and comes back', async () => {
      await leavesTheLine();
      await comesBack();
      // the talk is read back from its rows a moment after the screen opens
      await screen.findByTestId('talk-turn');
    });
    And('he holds the talk button again and says {string} and lets go', holdsAndSays);
    Then('the last turn sent is turn 2 of the same talk as the first', () => {
      const [first, second] = sendTurn.mock.calls.map((call) => call[0] as TalkTurn);
      expect(second.talk).toEqual({ id: first.talk.id, turn: 2 });
    });
  });

  Scenario('AC-10: a talk he ended is not on the screen when he comes back (mw-am3yjh.1)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('he taps {string}', async (_c, name: string) => {
      fireEvent.click(await talkButton(name));
      await waitFor(() => expect(sendTurn.mock.calls.at(-1)?.[0]).toMatchObject({ role: 'end' }));
    });
    And('he leaves the Talk line and comes back', async () => {
      await leavesTheLine();
      await comesBack();
    });
    Then('the screen shows no turns', async () => {
      await talkButton('Hold to talk');
      expect(screen.queryAllByTestId('talk-turn')).toHaveLength(0);
    });
  });

  Scenario("AC-11: a Talk button's about starts a new talk rather than continuing the open one (mw-am3yjh.1)", ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('he opens the line about the bead {string} titled {string}', async (_c, id: string, title: string) => {
      await leavesTheLine();
      act(() => navigate(formatRoute({ view: 'line', about: { kind: 'bead', id, title } })));
      await talkButton('Hold to talk');
    });
    Then('the screen shows no turns', async () => {
      await waitFor(() => expect(screen.getByTestId('talk-about')).toHaveTextContent('Nine'));
      expect(screen.queryAllByTestId('talk-turn')).toHaveLength(0);
    });
  });

  // mw-am3yjh.2: the earlier talks above the open one.
  const DAY = 24 * 60 * 60;
  const storesTalks = async (earlier: number) => {
    const first = at1405 - 3 * DAY;
    const known = [
      { said: 'Why did the build fail?', answer: 'A cache went stale.' },
      { said: 'What is next?', answer: 'The Talk screen.' },
    ];
    for (let i = 0; i < earlier; i++) {
      const turn = earlier === 2 ? known[i] : { said: `Earlier question ${i + 1}`, answer: `Earlier answer ${i + 1}` };
      await storeTalk(`earlier-${i + 1}`, first + i * DAY, [turn]);
    }
    await storeTalk('open', at1405, [{ said: 'Any news?', answer: 'Not yet.' }]);
  };
  const earlierSections = () => screen.queryAllByTestId('talk-earlier');
  const lastSpoken = () => (speak.mock.calls.at(-1)?.[0] as Utterance | undefined)?.text;
  let tapped: HTMLElement | undefined;
  const tapsSpeaker = async (_c: unknown, answer: string) => {
    const section = (await screen.findAllByTestId('talk-earlier-answer')).find((node) => node.textContent?.includes(answer));
    tapped = within(section!).getByRole('button', { name: /Read the answer aloud|Stop reading/ });
    fireEvent.click(tapped);
  };

  Scenario('AC-12: his earlier talks are listed above the open one, oldest first, each under a divider with its day and time (mw-am3yjh.2)', ({ Given, When, Then, And }) => {
    Given('two earlier talks and an open talk are stored', () => storesTalks(2));
    When('the Talk line is opened', lineOpen);
    Then('the screen lists the earlier talks {string} then {string} above the open talk {string}', async (_c, first: string, second: string, open: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-said')).toHaveTextContent(open));
      const said = screen.getAllByTestId('talk-earlier-said');
      expect(said.map((node) => node.textContent)).toEqual([first, second]);
      const openTurn = screen.getByTestId('talk-said');
      for (const node of said) expect(node.compareDocumentPosition(openTurn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
    And('each earlier talk is under a divider with its day and time', () => {
      const sections = earlierSections();
      expect(sections).toHaveLength(2);
      const labels = sections.map((section) => within(section).getByTestId('talk-divider').textContent);
      // started three and two days before 14:05 on 1 October (the tests run with TZ=UTC)
      expect(labels[0]).toMatch(/Mon.*Sep 28.*14:05/);
      expect(labels[1]).toMatch(/Tue.*Sep 29.*14:05/);
      for (const section of sections) expect(section.firstElementChild).toBe(within(section).getByTestId('talk-divider'));
    });
    And('the talk button reads {string}', async (_c, name: string) => {
      expect(await talkButton(name)).toBeInTheDocument();
    });
  });

  Scenario('AC-13: every Mayor answer, earlier or open, has a speaker button that reads it and, tapped again, stops it (mw-am3yjh.2)', ({ Given, When, Then, And }) => {
    Given('two earlier talks and an open talk are stored', () => storesTalks(2));
    When('the Talk line is opened', lineOpen);
    And('he taps the speaker button of the earlier answer {string}', tapsSpeaker);
    Then('the phone speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(lastSpoken()).toBe(text));
    });
    And('that speaker button reads {string}', async (_c, name: string) => {
      await waitFor(() => expect(tapped).toHaveAccessibleName(name));
    });
    When('he taps that speaker button again', () => {
      fireEvent.click(tapped!);
    });
    Then('speech is stopped', async () => {
      await waitFor(() => expect(cancel).toHaveBeenCalled());
    });
    And('that speaker button now reads {string}', async (_c, name: string) => {
      await waitFor(() => expect(tapped).toHaveAccessibleName(name));
    });
    When('he taps the speaker button of the open answer {string}', async (_c, answer: string) => {
      const open = (await screen.findAllByTestId('talk-answer')).find((node) => node.textContent?.includes(answer));
      fireEvent.click(within(open!).getByRole('button', { name: 'Read the answer aloud' }));
    });
    Then('the phone then speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(lastSpoken()).toBe(text));
    });
  });

  Scenario('AC-14: a long history loads a page of talks at a time as he scrolls up (mw-am3yjh.2)', ({ Given, When, Then, And }) => {
    Given('7 earlier talks and an open talk are stored', () => storesTalks(7));
    When('the Talk line is opened', lineOpen);
    Then('the screen lists {int} earlier talks', async (_c, count: number) => {
      await waitFor(() => expect(earlierSections()).toHaveLength(count));
    });
    When('he scrolls up to the top of the talk', async () => {
      await screen.findByTestId('talk-said');
      const scroller = screen.getByTestId('talk-scroll');
      scroller.scrollTop = 0;
      fireEvent.scroll(scroller);
    });
    Then('the screen now lists {int} earlier talks', async (_c, count: number) => {
      await waitFor(() => expect(earlierSections()).toHaveLength(count));
    });
    And('the oldest earlier talk is at the top', () => {
      expect(within(earlierSections()[0]).getByTestId('talk-earlier-said')).toHaveTextContent('Earlier question 1');
    });
  });

  Scenario('AC-15: the earlier talks leave the open talk and the controls as they were (mw-am3yjh.2)', ({ Given, When, Then, And }) => {
    Given('two earlier talks and an open talk are stored', () => storesTalks(2));
    When('the Talk line is opened', lineOpen);
    And('the open talk {string} has been read back', async (_c, said: string) => {
      await waitFor(() => expect(screen.getByTestId('talk-said')).toHaveTextContent(said));
    });
    And('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the last turn sent is turn 2 of the open talk', () => {
      expect(lastSent().talk).toEqual({ id: 'open', turn: 2 });
    });
    And('the screen lists {int} earlier talks', async (_c, count: number) => {
      await waitFor(() => expect(earlierSections()).toHaveLength(count));
    });
    And('the open talk shows {int} turns', async (_c, count: number) => {
      await waitFor(() => expect(screen.getAllByTestId('talk-turn')).toHaveLength(count));
    });
  });

  // mw-am3yjh.3: the bar that says an answer is waiting, on every screen but the Talk line.
  const switchesAway = () => {
    pageShowing = false;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };
  const barIsShown = async (_c: unknown, name: string) => {
    expect(await screen.findByRole('button', { name })).toBeInTheDocument();
  };
  const barIsGone = async (_c: unknown, name: string) => {
    await waitFor(() => expect(screen.queryByRole('button', { name })).not.toBeInTheDocument());
  };
  const syncsTheAnswer = async (_c: unknown, text: string) => {
    await syncAnswer(text);
  };

  Scenario('AC-16: an answer that arrives while he is on Channels shows a bar, and a tap opens the Talk line and plays it once (mw-am3yjh.3)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('he leaves the Talk line', leavesTheLine);
    And("a sync pages the Mayor's answer {string} and the event for that talk turn", syncsTheAnswer);
    Then('the bar {string} is shown', barIsShown);
    And('the phone has not spoken', () => {
      expect(speak).not.toHaveBeenCalled();
    });
    When('he taps the bar {string}', async (_c, name: string) => {
      fireEvent.click(await screen.findByRole('button', { name }));
    });
    Then('the Talk line is open', async () => {
      await talkButton('Hold to talk');
      expect(window.location.search).toBe('?v=line');
    });
    And('the screen shows his turn {string} and the answer {string}', showsTurnAndAnswer);
    And('the phone has spoken {string} once', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
    And('the bar {string} is gone', barIsGone);
  });

  Scenario('AC-17: opening the Talk line any other way takes the bar away (mw-am3yjh.3)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('he leaves the Talk line', leavesTheLine);
    And("a sync pages the Mayor's answer {string} and the event for that talk turn", syncsTheAnswer);
    Then('the bar {string} is shown', barIsShown);
    When('he comes back to the Talk line', comesBack);
    Then('the bar {string} is gone', barIsGone);
  });

  Scenario('AC-18: an answer that arrives while he is on the Talk line shows no bar (mw-am3yjh.3)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And("a sync pages the Mayor's answer {string} and the event for that talk turn", syncsTheAnswer);
    Then('the phone speaks {string}', async (_c, text: string) => {
      await waitFor(() => expect(speak).toHaveBeenCalled());
      expect((speak.mock.calls.at(-1)?.[0] as Utterance).text).toBe(text);
    });
    And('the bar {string} is gone', barIsGone);
  });

  Scenario('AC-19: an answer that arrives while the app is hidden shows no bar and is announced as before (mw-am3yjh.3)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('he switches to another app', switchesAway);
    And("a sync pages the Mayor's answer {string} and the event for that talk turn", syncsTheAnswer);
    Then('a notification says {string} and carries none of the answer\'s words', async (_c, title: string) => {
      await waitFor(() => expect(showNotification).toHaveBeenCalledTimes(1));
      expect(showNotification.mock.calls[0][0]).toBe(title);
      expect(JSON.stringify(showNotification.mock.calls[0])).not.toContain('Three things landed');
    });
    And('the bar {string} is gone', barIsGone);
  });

  Scenario('AC-20: an answer that arrives while the app is hidden on Channels shows no bar (mw-am3yjh.3)', ({ Given, When, And, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('he leaves the Talk line', leavesTheLine);
    And('he switches to another app', switchesAway);
    And("a sync pages the Mayor's answer {string} and the event for that talk turn", syncsTheAnswer);
    Then('the bar {string} is gone', barIsGone);
  });

  // mw-1ox07o.1: an open talk ends by itself.
  const heldAwakeWithLoop = async () => {
    await waitFor(() => expect(request.mock.calls.length).toBeGreaterThan(releasedAwake));
    await waitFor(() => expect(loopPlaying()).toBe(true));
  };
  let releasedAwake = 0;
  const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** Moves the quiet clock on by `share` of the limit, once what he did last has reached the screen. */
  const quietPasses = async (share: number) => {
    await act(async () => {});
    act(() => quiet.pass(TALK_IDLE_MS * share));
  };

  Scenario('AC-12: with nothing happening for 5 minutes the screen and the silent loop are let go, and a hold takes them back (mw-1ox07o.1)', ({ Given, And, When, Then }) => {
    Given('the 5 minutes of quiet run on a clock the scenario moves', () => {
      quiet.byHand = true;
      releasedAwake = 0;
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the screen is held awake and a silent loop plays', async () => {
      await heldAwakeWithLoop();
      releasedAwake = request.mock.calls.length;
    });
    When('the quiet limit passes with nothing happening', () => quietPasses(1));
    Then('the screen is let go and the silent loop has stopped', async () => {
      await waitFor(() => expect(release).toHaveBeenCalledTimes(1));
      expect(loopPlaying()).toBe(false);
    });
    When('the Mayor answers {string} on model {string}', mayorAnswers);
    Then('the screen is held awake again and the silent loop plays again', async () => {
      await heldAwakeWithLoop();
    });
  });

  Scenario('AC-12: each hold, answer or tap starts the quiet limit again (mw-1ox07o.1)', ({ Given, And, When, Then }) => {
    Given('the 5 minutes of quiet run on a clock the scenario moves', () => {
      quiet.byHand = true;
    });
    And('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('most of the quiet limit passes', () => quietPasses(0.4));
    And('the Mayor answers {string} on model {string}', async (c: unknown, text: string, model: string) => {
      await mayorAnswers(c, text, model);
      // The answer is being read: it has reached the screen, and started the quiet limit again.
      await talkButton('Stop reading');
    });
    And('most of the quiet limit passes again', () => quietPasses(0.4));
    And('he taps {string}', tapButton);
    And('most of the quiet limit passes once more', () => quietPasses(0.4));
    Then('the screen is still held awake and the silent loop still plays', () => {
      expect(request).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
      expect(loopPlaying()).toBe(true);
    });
  });

  const talkLastHeard = async (_c: unknown, minutes: number) => {
    const T = 1_760_000_000;
    await storeTalk('left-open', T, [{ said: 'What landed?', answer: 'Three things.' }]);
    clock.at = (T + 5) * 1000 + Number(minutes) * 60_000;
  };
  const notHeldAwake = () => {
    expect(request).not.toHaveBeenCalled();
    expect(loopPlaying()).toBe(false);
  };

  Scenario('AC-13: a talk whose last row is 31 minutes old is over when he comes back, with no lock and no loop (mw-1ox07o.1)', ({ Given, When, Then, And }) => {
    Given('a talk was last heard {number} minutes ago', talkLastHeard);
    When('the Talk line is open with a believable speech recogniser', lineOpen);
    Then('the screen shows no turns', async () => {
      await talkButton('Hold to talk');
      expect(screen.queryAllByTestId('talk-turn')).toHaveLength(0);
    });
    And('the screen is not held awake and no silent loop plays', async () => {
      await wait(200);
      notHeldAwake();
    });
  });

  Scenario('AC-13: a talk whose last row is 10 minutes old is still open when he comes back (mw-1ox07o.1)', ({ Given, When, Then, And }) => {
    Given('a talk was last heard {number} minutes ago', talkLastHeard);
    When('the Talk line is open with a believable speech recogniser', lineOpen);
    Then('the screen shows the stored turn', async () => {
      await showsTurnAndAnswer(undefined, 'What landed?', 'Three things.');
    });
    And('the screen is held awake and a silent loop plays', async () => {
      await waitFor(() => expect(request).toHaveBeenCalledWith('screen'));
      await waitFor(() => expect(loopPlaying()).toBe(true));
    });
  });

  // mw-q6n8m0.9: the speaking bar. The answer's sentences are queued on the (fake) synthesiser at once, one utterance each.
  let spokenMark = 0;
  const spokenSince = (from: number) => speak.mock.calls.slice(from).map((call) => (call[0] as Utterance).text);
  const begunSecondSentence = async () => {
    await waitFor(() => expect(speak.mock.calls.length).toBeGreaterThanOrEqual(3));
    act(() => {
      speech!.advance(0); // the engine begins the first sentence
      speech!.finish(); // it ends and the engine begins the second
    });
  };
  const holdsAndSaysNothing = async () => {
    const button = await talkButton('Hold to talk');
    fireEvent.pointerDown(button);
    await waitFor(() => expect(recognizers.at(-1)?.started).toBe(true));
    fireEvent.pointerUp(button);
    expect(await screen.findByText('No speech was heard.')).toBeInTheDocument();
  };
  const tapsBar = async (_c: unknown, name: string) => {
    spokenMark = speak.mock.calls.length;
    fireEvent.click(await screen.findByRole('button', { name }));
  };
  const barOffers = async (_c: unknown, a: string, b: string, c: string) => {
    const bar = await screen.findByRole('region', { name: 'Speaking' });
    await waitFor(() => expect(within(bar).getAllByRole('button').map((button) => button.textContent)).toEqual([a, b, c]));
    for (const button of within(bar).getAllByRole('button')) expect(button.className).toContain('bk-speech__button'); // 44 px: voice-kit's rule for that class, measured in tests/e2e/talk-line.spec.ts (jsdom has no layout)
  };
  // mw-q6n8m0.11: the Talk line's answer carries its own buttons (no bar): the speaker, Pause or Resume, and Restart while paused.
  // the speech buttons wear an aria-label; Share (mw-q6n8m0.17) is named by its text and has its own scenarios
  const answerButtons = () =>
    within(screen.getByTestId('talk-answer'))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
      .filter((label) => label !== null);
  const answerButtonsAre = async (_c: unknown, list: string) => {
    await waitFor(() => expect(answerButtons().join(', ')).toBe(list));
  };
  const barGone = async () => {
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Speaking' })).not.toBeInTheDocument());
  };
  const answerRows = () => db.messages.filter((row) => row.class === 'talk' && row.direction === 'received').toArray();
  const toldToSpeak = async (_c: unknown, ...texts: string[]) => {
    await waitFor(() => expect(spokenSince(spokenMark)).toEqual(texts));
  };

  Scenario('mw-q6n8m0.9 AC-2: Pause stops the answer where it is and Resume speaks on from that sentence', ({ Given, When, Then, And }) => {
    let cancelledBefore = 0;
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he taps {string}', async (_c, name: string) => {
      cancelledBefore = cancel.mock.calls.length;
      await tapsBar(_c, name);
    });
    Then('the speech is cancelled', async () => {
      await waitFor(() => expect(cancel.mock.calls.length).toBeGreaterThan(cancelledBefore));
    });
    And("the answer's buttons are {string}", answerButtonsAre);
    And('the answer is marked not heard yet', async () => {
      expect((await answerRows()).every((row) => row.heard !== true)).toBe(true);
    });
    When('he taps {string} to carry on', tapsBar);
    Then('the phone is told to speak {string} and then {string}', toldToSpeak);
    And("the answer's buttons are now {string}", answerButtonsAre);
  });

  Scenario('mw-q6n8m0.9 AC-2: holding the button over an answer pauses it, and Resume speaks on afterwards', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he holds the talk button and says nothing and lets go', holdsAndSaysNothing);
    Then("the answer's buttons are {string}", answerButtonsAre);
    And('the answer is marked not heard yet', async () => {
      expect(await screen.findByTestId('talk-unheard')).toBeInTheDocument();
      expect((await answerRows()).every((row) => row.heard !== true)).toBe(true);
    });
    When('he taps {string}', tapsBar);
    Then('the phone is told to speak {string} and then {string}', toldToSpeak);
    When('the phone finishes the last sentence', () => {
      act(() => speech!.finishAll());
    });
    Then("the answer's buttons are down to {string}", answerButtonsAre);
    And('the answer is marked heard', async () => {
      await waitFor(async () => expect((await answerRows()).every((row) => row.heard === true)).toBe(true));
      expect(screen.queryByTestId('talk-unheard')).not.toBeInTheDocument();
    });
  });

  Scenario('mw-q6n8m0.9 AC-2: Restart after a hold replays the answer from its first sentence', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he holds the talk button and says nothing and lets go', holdsAndSaysNothing);
    And('he taps {string}', tapsBar);
    Then('the phone is told to speak {string} and then {string} and then {string}', toldToSpeak);
    And("the answer's buttons are {string}", answerButtonsAre);
  });

  Scenario('mw-q6n8m0.9 AC-2: Stop ends the answer, marks it heard and leaves nothing to resume', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he taps {string}', tapsBar);
    Then("the answer's buttons are down to {string}", answerButtonsAre);
    And('the answer is marked heard', async () => {
      await waitFor(async () => expect((await answerRows()).every((row) => row.heard === true)).toBe(true));
    });
    When('he then holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the last turn sent is turn 2 saying {string} with a cut', (_c, words: string) => {
      expect(lastSent()).toMatchObject({ text: words, talk: { turn: 2 }, cut: true });
    });
  });

  Scenario('mw-q6n8m0.9 AC-2: a new question over a paused answer ends it and says it was cut', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the last turn sent is turn 2 saying {string} with a cut', (_c, words: string) => {
      expect(lastSent()).toMatchObject({ text: words, talk: { turn: 2 }, cut: true });
    });
    And("the answer's buttons are down to {string}", answerButtonsAre);
  });

  Scenario('mw-q6n8m0.9 AC-2: the page going hidden pauses the answer, and coming back offers Resume at the same place', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('the page goes hidden and shows again', () => {
      act(() => {
        pageShowing = false;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      act(() => {
        pageShowing = true;
        document.dispatchEvent(new Event('visibilitychange'));
      });
    });
    Then("the answer's buttons are {string}", answerButtonsAre);
    When('he taps {string}', tapsBar);
    Then('the phone is told to speak {string} and then {string}', toldToSpeak);
  });

  // mw-q6n8m0.10: leaving the screen pauses the answer.
  // The real inbox stores a Mayor answer with heard: false (src/services/inbox.ts); the helper that stores one here leaves it unset.
  const storedUnheard = async () => {
    await waitFor(async () => expect(await answerRows()).toHaveLength(1));
    await db.messages.filter((row) => row.class === 'talk' && row.direction === 'received').modify({ heard: false });
  };
  const answerPausedAfterLeaving = () => {
    expect(getSpeech()).toMatchObject({ status: 'paused', key: TALK_ANSWER_KEY, index: 1 });
  };

  Scenario('mw-q6n8m0.10 AC1: leaving the Talk line pauses the answer, and the bar on the next screen offers Resume at the same sentence', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the stored answer is unheard, as the real inbox stores it', storedUnheard);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he leaves the Talk line', leavesTheLine);
    Then('the speech is paused, not stopped', answerPausedAfterLeaving);
    And('the speaking bar offers {string}, {string} and {string}', barOffers);
    And('the answer is not marked heard in the store', async () => {
      expect((await answerRows()).every((row) => row.heard !== true)).toBe(true);
    });
    When('he taps {string}', tapsBar);
    Then('the phone is told to speak {string} and then {string}', toldToSpeak);
  });

  Scenario('mw-q6n8m0.10 AC1: back on the Talk line the paused answer is still not heard yet and Resume carries on from the same sentence', ({ Given, When, Then, And }) => {
    let spokenBefore = 0;
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the stored answer is unheard, as the real inbox stores it', storedUnheard);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he leaves the Talk line and comes back', async () => {
      spokenBefore = speak.mock.calls.length;
      await leavesTheLine();
      await comesBack();
    });
    Then('the answer is marked {string}', async (_c, mark: string) => {
      expect(await within(await screen.findByTestId('talk-answer')).findByText(mark)).toBeInTheDocument();
    });
    And("the answer's buttons are {string}", answerButtonsAre);
    And('the phone has not spoken since', async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(speak.mock.calls.length).toBe(spokenBefore);
    });
    When('he taps {string}', tapsBar);
    Then('the phone is told to speak {string} and then {string}', toldToSpeak);
    When('the phone finishes the last sentence', () => {
      act(() => {
        (speak.mock.calls.at(-1)?.[0] as Utterance).onend?.();
      });
    });
    Then("the answer's buttons are down to {string}", answerButtonsAre);
    And('the answer is marked heard', async () => {
      await waitFor(async () => expect((await answerRows()).every((row) => row.heard === true)).toBe(true));
      expect(screen.queryByTestId('talk-unheard')).not.toBeInTheDocument();
    });
  });

  Scenario('mw-q6n8m0.10 AC1: a paused answer resumed on another screen and played to its end is heard', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the stored answer is unheard, as the real inbox stores it', storedUnheard);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he leaves the Talk line', leavesTheLine);
    And('he taps {string}', tapsBar);
    And('the phone finishes the last sentence', async () => {
      await waitFor(() => expect(spokenSince(spokenMark).length).toBeGreaterThan(0));
      act(() => {
        (speak.mock.calls.at(-1)?.[0] as Utterance).onend?.();
      });
    });
    Then('the speaking bar is gone', barGone);
    And('the answer is marked heard', async () => {
      await waitFor(async () => expect((await answerRows()).every((row) => row.heard === true)).toBe(true));
    });
    When('he comes back to the Talk line', comesBack);
    Then('the answer is no longer marked {string}', async (_c, mark: string) => {
      await screen.findByTestId('talk-answer');
      await waitFor(() => expect(within(screen.getByTestId('talk-answer')).queryByText(mark)).not.toBeInTheDocument());
    });
  });

  Scenario('mw-q6n8m0.10 AC2: Stop on another screen ends the paused answer, and back on the line it is heard and silent', ({ Given, When, Then, And }) => {
    let spokenBefore = 0;
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the stored answer is unheard, as the real inbox stores it', storedUnheard);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he leaves the Talk line', leavesTheLine);
    And('he taps {string}', async (_c, name: string) => {
      spokenBefore = speak.mock.calls.length;
      await tapsBar(_c, name);
    });
    Then('the speaking bar is gone', barGone);
    And('the answer is marked heard', async () => {
      await waitFor(async () => expect((await answerRows()).every((row) => row.heard === true)).toBe(true));
    });
    When('he comes back to the Talk line', comesBack);
    Then('the answer is no longer marked {string}', async (_c, mark: string) => {
      await screen.findByTestId('talk-answer');
      await waitFor(() => expect(within(screen.getByTestId('talk-answer')).queryByText(mark)).not.toBeInTheDocument());
    });
    And('the phone has not spoken since', async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(speak.mock.calls.length).toBe(spokenBefore);
    });
  });

  Scenario('mw-q6n8m0.10 AC2: a new question over an answer paused by leaving ends it and says it was cut', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('sending a turn keeps a sent copy, as the real deliver does', keepsSentCopy);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the stored answer is unheard, as the real inbox stores it', storedUnheard);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he leaves the Talk line and comes back', async () => {
      await leavesTheLine();
      await comesBack();
    });
    And('the answer is marked {string}', async (_c, mark: string) => {
      expect(await within(await screen.findByTestId('talk-answer')).findByText(mark)).toBeInTheDocument();
    });
    And('he holds the talk button and says {string} and lets go', holdsAndSays);
    Then('the last turn sent is turn 2 saying {string} with a cut', (_c, words: string) => {
      expect(lastSent()).toMatchObject({ text: words, talk: { turn: 2 }, cut: true });
    });
    And("the answer's buttons are down to {string}", answerButtonsAre);
  });

  Scenario('mw-q6n8m0.10 AC1: leaving the Talk line pauses an answer read from its speaker button, and the bar on the next screen offers Resume', ({ Given, When, Then, And }) => {
    Given('two earlier talks and an open talk are stored', () => storesTalks(2));
    When('the Talk line is opened', lineOpen);
    And('he taps the speaker button of the earlier answer {string}', tapsSpeaker);
    And('he leaves the Talk line', leavesTheLine);
    Then('the speech is paused, not stopped', () => {
      expect(getSpeech()).toMatchObject({ status: 'paused' });
      expect(getSpeech().key).toMatch(/^talk-read:/);
    });
    And('the speaking bar offers {string}, {string} and {string}', barOffers);
  });

  // mw-q6n8m0.11: the answer's own speaker button knows it is playing.
  const label = (name: string) => within(screen.getByTestId('talk-answer')).queryByText(name);
  const markedAnd = async (_c: unknown, shown: string, hidden: string) => {
    await waitFor(() => {
      expect(label(shown)).toBeInTheDocument();
      expect(label(hidden)).not.toBeInTheDocument();
    });
  };

  Scenario('mw-q6n8m0.11 AC1: while the answer speaks its speaker button is a Stop, and tapping it stops without restarting', ({ Given, When, Then, And }) => {
    let spokenBefore = 0;
    let cancelledBefore = 0;
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    Then("the answer's buttons are {string}", answerButtonsAre);
    When('he taps {string}', async (_c, name: string) => {
      spokenBefore = speak.mock.calls.length;
      cancelledBefore = cancel.mock.calls.length;
      await tapsBar(_c, name);
    });
    Then('the phone is not told to speak again', async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(speak.mock.calls.length).toBe(spokenBefore);
    });
    And('the speech is cancelled', async () => {
      await waitFor(() => expect(cancel.mock.calls.length).toBeGreaterThan(cancelledBefore));
    });
    And("the answer's buttons are now {string}", answerButtonsAre);
    When('he plays the answer again from its speaker button', async () => {
      spokenMark = speak.mock.calls.length;
      fireEvent.click(await screen.findByRole('button', { name: 'Read the answer aloud' }));
    });
    Then('the phone is told to speak {string} and then {string} and then {string}', toldToSpeak);
    And("the answer's buttons then are {string}", answerButtonsAre);
  });

  Scenario('mw-q6n8m0.11 AC1: Pause turns the speaker into a Play that resumes from the same sentence', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he taps {string}', tapsBar);
    Then("the answer's buttons are {string}", answerButtonsAre);
    When('he taps {string} to carry on', tapsBar);
    Then('the phone is told to speak {string} and then {string}', toldToSpeak);
    And("the answer's buttons are now {string}", answerButtonsAre);
  });

  Scenario('mw-q6n8m0.11 AC1: an answer paused by a hold is resumed by its speaker button from the same sentence', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    And('he holds the talk button and says nothing and lets go', holdsAndSaysNothing);
    Then("the answer's buttons are {string}", answerButtonsAre);
    When('he taps {string}', tapsBar);
    Then('the phone is told to speak {string} and then {string}', toldToSpeak);
  });

  Scenario('mw-q6n8m0.11 AC2: the label says Speaking while the answer speaks, and Not heard yet while it waits paused', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the stored answer is unheard, as the real inbox stores it', storedUnheard);
    And('the phone has begun the second sentence', begunSecondSentence);
    Then('the answer is marked {string} and not {string}', markedAnd);
    When('he taps {string}', tapsBar);
    Then('the answer now is marked {string} and not {string}', markedAnd);
    When('he taps {string} to carry on', tapsBar);
    Then('the answer once more is marked {string} and not {string}', markedAnd);
    When('he taps {string} to end it', tapsBar);
    Then('the answer ends up marked neither {string} nor {string}', async (_c, a: string, b: string) => {
      await waitFor(() => {
        expect(label(a)).not.toBeInTheDocument();
        expect(label(b)).not.toBeInTheDocument();
      });
    });
  });

  Scenario("mw-q6n8m0.11 AC3: the Talk line has no separate speaking bar, and the answer's buttons are 44 px targets", ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('the phone has begun the second sentence', begunSecondSentence);
    Then('the Talk line shows no speaking bar', async () => {
      await waitFor(() => expect(answerButtons().length).toBeGreaterThan(0));
      expect(screen.queryByRole('region', { name: 'Speaking' })).not.toBeInTheDocument();
    });
    And("the answer's buttons are {string}", answerButtonsAre);
    And("each of the answer's buttons is at least 44 px", () => {
      for (const button of within(screen.getByTestId('talk-answer')).getAllByRole('button')) {
        expect(button.className).toMatch(/\bh-11\b/);
        expect(button.className).toMatch(/\bmin-w-11\b/);
      }
    });
  });

  // mw-q6n8m0.14: a picture on a turn.
  let encode: ReturnType<typeof vi.fn> | undefined;
  const attachInput = () => document.querySelector('input[type="file"]:not([capture])') as HTMLInputElement;
  const attaches = async (_c: unknown, name: string) => {
    await act(async () => fireEvent.change(attachInput(), { target: { files: [new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' })] } }));
    await screen.findAllByRole('button', { name: /^Remove / });
  };
  const choose = async (input: HTMLInputElement, files: File[], chips: number) => {
    await act(async () => fireEvent.change(input, { target: { files } }));
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /^Remove / })).toHaveLength(chips));
  };
  const anyFile = (name: string, type: string, bytes = 4) => new File([new Uint8Array(bytes)], name, { type });
  const cameraInput = () => document.querySelector('input[type="file"][capture]') as HTMLInputElement;
  const nothingChosen = () => expect(screen.queryAllByRole('button', { name: /^Remove / })).toHaveLength(0);
  const thumbnails = () => screen.queryAllByRole('img', { name: 'Attached picture' });
  const delivered = () => outbox.delivered.map((plaintext) => JSON.parse(plaintext) as TalkTurn & { attachment?: Record<string, unknown> });
  const readsPicturesAs = (_c: unknown, width: number, height: number) => {
    URL.createObjectURL = () => 'blob:preview';
    URL.revokeObjectURL = () => {};
    seamSpies.push(vi.spyOn(imageSeam, 'decode').mockResolvedValue({ width, height, source: null }));
    encode = vi.fn(async () => new Blob([new Uint8Array(2)], { type: 'image/jpeg' }));
    seamSpies.push(vi.spyOn(imageSeam, 'encode').mockImplementation(encode as unknown as typeof imageSeam.encode));
  };
  const throughTheRealOutbox = async () => {
    URL.createObjectURL = () => 'blob:preview';
    URL.revokeObjectURL = () => {};
    outbox.real = true;
    setKey(outbox.key);
    await settlePhone();
    forgetOutboxState();
    await db.outbox.clear();
    let uploads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (isChallengeRequest(url)) return challengeResponse();
        if (url.endsWith('/blobs')) {
          uploads += 1;
          outbox.events.push('upload');
          return new Response(JSON.stringify({ hash: String(uploads).padStart(2, 'a').repeat(32), size: 100 + uploads }), { status: 201, headers: { 'Content-Type': 'application/json' } });
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );
    sendTurn.mockImplementation((...args: unknown[]) => outbox.sendTurn!(...args));
  };
  const outboxDone = async () => {
    await act(async () => settledOutbox());
  };
  const deliveredOne = async (_c: unknown, words: string) => {
    await waitFor(() => expect(outbox.delivered).toHaveLength(1));
    expect(delivered()[0]).toMatchObject({ text: words, role: 'turn' });
  };

  Scenario('mw-q6n8m0.14 AC1: the Talk screen offers Attach and Take a photo beside the hold button', ({ Given, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    Then('the Talk screen has the buttons {string} and {string}', (_c, attach: string, camera: string) => {
      expect(screen.getByRole('button', { name: attach })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: camera })).toBeInTheDocument();
      // the paperclip takes any number of files of any kind; the camera adds the photo it takes
      expect(attachInput().multiple).toBe(true);
      expect(attachInput().hasAttribute('accept')).toBe(false);
      expect(cameraInput().getAttribute('accept')).toBe('image/*');
      expect(cameraInput().getAttribute('capture')).toBe('environment');
    });
    And('no picture is attached and there is no Send button', () => {
      expect(thumbnails()).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    });
  });

  Scenario('mw-q6n8m0.14 AC1: choosing a 3000 px PNG shows a thumbnail with Remove, cut to 2400 px', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the phone reads pictures as {int} by {int} pixels', readsPicturesAs);
    When('he attaches the screenshot {string}', attaches);
    Then('a thumbnail of the picture is shown with a {string} button', (_c, remove: string) => {
      expect(thumbnails()).toHaveLength(1);
      expect(screen.getByRole('button', { name: remove })).toBeInTheDocument();
    });
    And('the picture was drawn at {int} by {int} pixels', (_c, width: number, height: number) => {
      expect(encode).toHaveBeenCalledWith(expect.anything(), width, height, 0.85);
    });
  });

  Scenario('mw-q6n8m0.14 AC1: releasing hold-to-talk with words sends one turn with the picture, uploaded first', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('turns reach the Mayor through the real outbox', throughTheRealOutbox);
    And('the phone reads pictures as {int} by {int} pixels', readsPicturesAs);
    When('he attaches the screenshot {string}', attaches);
    And('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the outbox has done its work', outboxDone);
    Then('the picture was uploaded before the turn was delivered', async () => {
      await waitFor(() => expect(outbox.events).toEqual(['upload', 'deliver']));
    });
    And('one turn was delivered saying {string} with role {string} and a JPEG picture named {string}', async (_c, words: string, role: string, name: string) => {
      await waitFor(() => expect(outbox.delivered).toHaveLength(1));
      expect(delivered()[0]).toMatchObject({ text: words, role, attachment: { mime: 'image/jpeg', name, size: 101 } });
      expect(delivered()[0].attachment?.hash).toMatch(/^[0-9a-f]{64}$/);
    });
    And("the sent turn's bubble shows the thumbnail", () => {
      expect(within(screen.getByTestId('talk-turn')).getByRole('img', { name: 'Attached picture' })).toBeInTheDocument();
    });
    And('no picture is attached any more', async () => {
      await waitFor(nothingChosen);
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    });
  });

  Scenario('mw-q6n8m0.14 AC1: with a picture and nothing said, Send sends a turn with empty text and the picture', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('turns reach the Mayor through the real outbox', throughTheRealOutbox);
    And('the phone reads pictures as {int} by {int} pixels', readsPicturesAs);
    When('he attaches the screenshot {string}', attaches);
    And('he taps {string}', tapButton);
    And('the outbox has done its work', outboxDone);
    Then('one turn was delivered saying {string} with role {string} and a JPEG picture named {string}', async (_c, words: string, role: string, name: string) => {
      await waitFor(() => expect(outbox.delivered).toHaveLength(1));
      expect(delivered()[0]).toMatchObject({ text: words, role, attachment: { mime: 'image/jpeg', name } });
    });
    And('no picture is attached any more', async () => {
      await waitFor(nothingChosen);
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    });
  });

  Scenario('mw-q6n8m0.14 AC1: Remove before sending sends no picture', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('turns reach the Mayor through the real outbox', throughTheRealOutbox);
    When('he attaches the screenshot {string}', attaches);
    And('he taps {string}', tapButton);
    And('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the outbox has done its work', outboxDone);
    Then('one turn was delivered saying {string} with no attachment key at all', async (_c, words: string) => {
      await deliveredOne(_c, words);
      expect(Object.keys(delivered()[0])).not.toContain('attachment');
    });
    And('nothing was uploaded', async () => {
      await waitFor(() => expect(outbox.events).toEqual(['deliver']));
    });
  });

  Scenario('mw-q6n8m0.14 AC1: a turn with no picture has no attachment key at all', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('turns reach the Mayor through the real outbox', throughTheRealOutbox);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the outbox has done its work', outboxDone);
    Then('one turn was delivered saying {string} with no attachment key at all', async (_c, words: string) => {
      await deliveredOne(_c, words);
      expect(Object.keys(delivered()[0])).not.toContain('attachment');
    });
  });

  const thumbnailsAre = (_c: unknown, count: number) => {
    expect(thumbnails()).toHaveLength(count);
  };
  const messageIs = (_c: unknown, words: string) => {
    expect(currentToasts().map((t) => t.text)).toContain(words);
  };

  Scenario('mw-6j8xmr AC1: choosing a second picture adds it beside the first, each with its own Remove', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('turns reach the Mayor through the real outbox', throughTheRealOutbox);
    And('the phone reads pictures as {int} by {int} pixels', readsPicturesAs);
    When('he attaches the screenshot {string}', attaches);
    And('he then attaches the screenshot {string}', attaches);
    Then('{int} thumbnails are shown', thumbnailsAre);
    And('the chips have the buttons {string} and {string}', (_c, first: string, second: string) => {
      expect(screen.getByRole('button', { name: first })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: second })).toBeInTheDocument();
    });
    When('he removes {string}', async (_c, name: string) => tapButton(_c, `Remove ${name}`));
    Then('{int} thumbnails remain', thumbnailsAre);
    When('he taps {string}', tapButton);
    And('the outbox has done its work', outboxDone);
    Then('one turn was delivered saying {string} with role {string} and a JPEG picture named {string}', async (_c, words: string, role: string, name: string) => {
      await waitFor(() => expect(outbox.delivered).toHaveLength(1));
      expect(delivered()[0]).toMatchObject({ text: words, role, attachment: { mime: 'image/jpeg', name } });
      expect(Object.keys(delivered()[0])).not.toContain('attachments');
    });
  });

  Scenario('mw-6j8xmr AC1: the paperclip picks 3 pictures and 2 files at once, one Send carries all five in order', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('turns reach the Mayor through the real outbox', throughTheRealOutbox);
    And('the phone reads pictures as {int} by {int} pixels', readsPicturesAs);
    When('he picks 3 pictures and 2 files at once with Attach', async () => {
      await choose(attachInput(), [anyFile('one.png', 'image/png'), anyFile('two.png', 'image/png'), anyFile('three.png', 'image/png'), anyFile('notes.pdf', 'application/pdf'), anyFile('log.txt', 'text/plain')], 5);
    });
    Then('{int} thumbnails are shown', thumbnailsAre);
    And('the chips name {string} and {string}', (_c, first: string, second: string) => {
      expect(screen.getByRole('button', { name: `Remove ${first}` })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: `Remove ${second}` })).toBeInTheDocument();
    });
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the outbox has done its work', outboxDone);
    Then('the 5 files were uploaded before the turn was delivered', async () => {
      await waitFor(() => expect(outbox.events).toEqual(['upload', 'upload', 'upload', 'upload', 'upload', 'deliver']));
    });
    And('one turn was delivered saying {string} with 5 files named {string}', async (_c, words: string, names: string) => {
      await waitFor(() => expect(outbox.delivered).toHaveLength(1));
      const turn = delivered()[0] as TalkTurn & { attachments?: { name: string; mime: string }[] };
      expect(turn).toMatchObject({ text: words, role: 'turn' });
      expect(turn.attachments?.map((file) => file.name)).toEqual(names.split(', '));
      expect(turn.attachments?.map((file) => file.mime)).toEqual(['image/jpeg', 'image/jpeg', 'image/jpeg', 'application/pdf', 'text/plain']);
      expect(Object.keys(turn)).not.toContain('attachment');
    });
    And("the sent turn's bubble shows {int} thumbnails and the files {string} and {string}", (_c, count: number, first: string, second: string) => {
      const bubble = within(screen.getByTestId('talk-turn'));
      expect(bubble.getAllByRole('img', { name: 'Attached picture' })).toHaveLength(count);
      expect(bubble.getByText(first)).toBeInTheDocument();
      expect(bubble.getByText(second)).toBeInTheDocument();
    });
    And('no picture is attached any more', async () => {
      await waitFor(nothingChosen);
      expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    });
  });

  Scenario('mw-6j8xmr AC1: the camera adds each photo it takes to the ones already chosen', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the phone reads pictures as {int} by {int} pixels', readsPicturesAs);
    When('he attaches the screenshot {string}', attaches);
    And('he takes the photo {string} with Take a photo', async (_c, name: string) => {
      await choose(cameraInput(), [anyFile(name, 'image/jpeg')], 2);
    });
    Then('{int} thumbnails are shown', thumbnailsAre);
  });

  Scenario('mw-6j8xmr AC1: one file over 8 MB is refused and the others stay', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he picks {string} and the 9 MiB file {string} at once with Attach', async (_c, small: string, huge: string) => {
      await choose(attachInput(), [anyFile(small, 'application/pdf'), anyFile(huge, 'application/pdf', 9 * 1024 * 1024)], 1);
    });
    Then('the chips name {string} and no other', (_c, name: string) => {
      expect(screen.getAllByRole('button', { name: /^Remove / }).map((b) => b.getAttribute('aria-label'))).toEqual([`Remove ${name}`]);
    });
    And('a message says {string}', messageIs);
  });

  Scenario('mw-6j8xmr AC1: a turn takes at most 10 files', ({ Given, When, Then, And }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    When('he picks 12 files at once with Attach', async () => {
      await choose(attachInput(), Array.from({ length: 12 }, (_, i) => anyFile(`f${i}.pdf`, 'application/pdf')), 10);
    });
    Then('10 chips are shown', () => {
      expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(10);
    });
    And('a message says {string}', messageIs);
  });

  Scenario("mw-q6n8m0.17 AC1: Share under his turn and under the Mayor's answer opens the phone's share sheet with that turn's words and the talk's title", ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the phone has a share sheet', phoneShares);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And('he taps Share under his turn', tapShareUnderHisTurn);
    Then('the share sheet gets {string} with the title {string}', expectShared);
    When("he taps Share under the Mayor's answer", tapShareUnderAnswer);
    Then('the share sheet is then given {string} with the title {string}', expectShared);
  });

  Scenario('mw-q6n8m0.17 AC2: Without a share sheet Share under a turn copies its words and says Copied', ({ Given, And, When, Then }) => {
    Given('the Talk line is open with a believable speech recogniser', lineOpen);
    And('the phone has no share sheet', phoneHasNoShare);
    When('he holds the talk button and says {string} and lets go', holdsAndSays);
    And('the Mayor answers {string} on model {string}', mayorAnswers);
    And("he taps Share under the Mayor's answer", tapShareUnderAnswer);
    Then('the clipboard holds {string}', async (_c, words: string) => {
      await waitFor(() => expect(shareDoubles.writeText).toHaveBeenCalledWith(words));
    });
    And("the Share button under the Mayor's answer says Copied", async () => {
      await waitFor(() => expect(within(screen.getByTestId('talk-answer')).getByRole('button', { name: 'Copied' })).toBeInTheDocument());
    });
  });

  // mw-06ggew.57: a send that ends after he has left the line.
  const held = { succeed: () => {}, fail: () => {} };
  const holdsTheSend = () => {
    const sent = new Promise((resolve, reject) => {
      held.succeed = () => resolve({ txid: 'direct:x', channel: 'direct' });
      held.fail = () => reject(new Error('boom'));
    });
    sendTurn.mockReturnValue(sent);
    sendCallRequest.mockReturnValue(sent);
  };
  const typesIntoCallField = async (_c: unknown, words: string) => {
    fireEvent.change(await screen.findByRole('textbox', { name: 'What to tell the Mayor' }), { target: { value: words } });
  };
  // The send ends and whatever waits on it has run before the next step reads the toasts.
  const ends = (how: 'succeed' | 'fail') => async () => {
    await act(async () => {
      held[how]();
      await new Promise((resolve) => setImmediate(resolve));
    });
  };
  const toastShows = (_c: unknown, words: string) => {
    expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text: expect.stringMatching(new RegExp(`not sent.*${words}`, 'i')) })]);
  };
  const noToast = () => {
    expect(currentToasts()).toEqual([]);
  };

  for (const [name, words, how] of [
    ['mw-06ggew.57 AC-1: a Call me that fails after he has left the screen is said in a toast with his words', 'call', 'fail'],
    ['mw-06ggew.57 AC-2: a spoken turn that fails after he has closed the line is said in a toast with his words', 'turn', 'fail'],
    ['mw-06ggew.57 AC-3: a Call me that goes through after he has left the screen shows no toast', 'call', 'succeed'],
    ['mw-06ggew.57 AC-3: a spoken turn that goes through after he has closed the line shows no toast', 'turn', 'succeed'],
  ] as const) {
    Scenario(name, ({ Given, And, When, Then }) => {
      Given('the Talk line is open with a believable speech recogniser', lineOpen);
      And('a send is held on its way', holdsTheSend);
      if (words === 'call') {
        When('he taps the {string} button', tapButton);
        And('he types {string} into the call field', typesIntoCallField);
        And('he then taps the {string} button', tapButton);
      } else When('he holds the talk button and says {string} and lets go', holdsAndSays);
      And('he leaves the Talk line', leavesTheLine);
      if (how === 'fail') {
        And('the held send fails', ends('fail'));
        Then('one toast says it was not sent and shows {string}', toastShows);
      } else {
        And('the held send goes through', ends('succeed'));
        Then('no toast is shown', noToast);
      }
    });
  }

  // mw-06ggew.67: an End talk that fails is said on the line while it is open, and in a toast once he has left it.
  const notTold = 'Could not tell the Mayor the talk is over.';
  for (const [name, leaves, how] of [
    ['mw-06ggew.67 AC-1: an End talk that fails after he has left the Talk line is said in a toast', true, 'fail'],
    ['mw-06ggew.67 AC-4: an End talk that fails with the Talk line open is said on the line and in no toast', false, 'fail'],
    ['mw-06ggew.67 AC-4: an End talk that goes through after he has left the Talk line shows no toast', true, 'succeed'],
  ] as const) {
    Scenario(name, ({ Given, And, When, Then }) => {
      Given('the Talk line is open with a believable speech recogniser', lineOpen);
      When('he holds the talk button and says {string} and lets go', holdsAndSays);
      And('a send is held on its way', holdsTheSend);
      And('he taps the {string} button', tapButton);
      if (leaves) And('he leaves the Talk line', leavesTheLine);
      if (how === 'succeed') {
        And('the held send goes through', ends('succeed'));
        Then('no toast is shown', noToast);
        return;
      }
      And('the held send fails', ends('fail'));
      if (leaves)
        Then('one toast says the Mayor could not be told the talk is over', () => {
          expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text: notTold })]);
        });
      else {
        Then('the line says the Mayor could not be told the talk is over', async () => {
          expect(await screen.findByText(notTold)).toBeTruthy();
        });
        And('no toast is shown', noToast);
      }
    });
  }
});
