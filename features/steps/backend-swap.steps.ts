// @vitest-environment node
//
// features/steps/backend-swap.steps.ts — runs features/backend-swap.feature under vitest via
// @amiceli/vitest-cucumber: the real `postern` binary (built once from server/) on its own data
// directory, a stand-in for WhatsOnChain that holds one message record, and a push service that answers
// only when the step says so (mw-ev7oyy.118).
import { afterAll, beforeAll, expect } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const run = promisify(execFile);
const feature = await loadFeature('features/backend-swap.feature');

const ANCHOR = 'mt6vaAWeFxu2qC6pPs7bsqTNvv87dCwMW5';
const PHONE = 'recipient-key';
const TXID = 'a'.repeat(64);
// A real (but otherwise meaningless) subscription key pair, from webpush-go's own tests.
const P256DH = 'BNNL5ZaTfK81qhXOx23-wewhigUeFb632jN6LvRWCFH1ubQr77FE_9qV1FuojuRmHP42zmf34rXgW80OvUVDgTk';
const AUTH = 'zqbxT6JKstKSY9JKibZLSQ';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'postern-backend-swap-'));
const binary = path.join(tmp, 'postern');
const children: ChildProcess[] = [];
const servers: http.Server[] = [];

beforeAll(async () => {
  await run('go', ['build', '-o', binary, './cmd/postern'], { cwd: path.resolve('server') });
}, 180_000);

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  rmSync(tmp, { recursive: true, force: true });
});

function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
}

// messageTx is a raw transaction whose one output is the 'nftgate' record of a message to PHONE.
function messageTx(): string {
  const push = (data: Buffer) =>
    data.length < 0x4c
      ? Buffer.concat([Buffer.from([data.length]), data])
      : Buffer.concat([Buffer.from([0x4c, data.length]), data]);
  const payload = Buffer.from(JSON.stringify({ v: 1, class: 'message', to: PHONE, from: 'mayor', ts: 1, ct: 'x' }));
  const script = Buffer.concat([Buffer.from([0x00, 0x6a]), push(Buffer.from('nftgate')), push(Buffer.from([1])), push(payload)]);
  return Buffer.concat([
    Buffer.from('0100000001', 'hex'),
    Buffer.alloc(36), // the spent outpoint
    Buffer.from('00ffffffff01', 'hex'), // no unlocking script, sequence, one output
    Buffer.alloc(8), // no value
    Buffer.from([script.length]),
    script,
    Buffer.alloc(4),
  ]).toString('hex');
}

interface Backend {
  data: string;
  marker: string;
  child?: ChildProcess;
  addr: string;
  output: string;
  exit?: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

function newBackend(): Backend {
  const dir = mkdtempSync(path.join(tmp, 'backend-'));
  const data = path.join(dir, 'data');
  mkdirSync(data);
  return { data, marker: path.join(dir, 'hook-runs'), addr: '', output: '' };
}

async function start(backend: Backend, env: Record<string, string>): Promise<void> {
  const free = await listen(() => {});
  backend.addr = free.slice('http://'.length);
  const holder = servers.pop()!;
  await new Promise((resolve) => holder.close(resolve));
  const child = spawn(binary, [], {
    env: {
      PATH: process.env.PATH,
      POSTERN_ADDR: backend.addr,
      POSTERN_ANCHOR: ANCHOR,
      POSTERN_DATA: backend.data,
      ...env,
    },
  });
  children.push(child);
  child.stdout.on('data', (d) => (backend.output += d));
  child.stderr.on('data', (d) => (backend.output += d));
  backend.child = child;
  backend.exit = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  await expect
    .poll(() => fetch(`http://${backend.addr}/healthz`).then((r) => r.status, () => 0), { timeout: 30_000 })
    .toBe(200);
}

const runs = (backend: Backend) => (existsSync(backend.marker) ? readFileSync(backend.marker, 'utf-8').split('\n').length - 1 : 0);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)); // a real-time wait: for the real backend, where nothing must happen

async function storeWithAMessage(): Promise<Backend> {
  const backend = newBackend();
  const record = { seq: 1, txid: TXID, vout: 0, scriptHex: '006a', height: 0, firstSeen: '2026-12-01T00:00:00Z' };
  writeFileSync(path.join(backend.data, 'postern-index.jsonl'), `${JSON.stringify(record)}\n`);
  return backend;
}

// startOnStore starts a backend whose chain cannot be reached, so no new message ever arrives.
async function startOnStore(backend: Backend, homeCmd: string): Promise<void> {
  await start(backend, {
    POSTERN_WOC_BASE: 'http://127.0.0.1:1',
    POSTERN_HOME_CMD: homeCmd,
    POSTERN_ON_MESSAGE: `echo ran >> ${backend.marker}`,
  });
}

interface InFlight {
  backend: Backend;
  answer: () => void;
}

async function startWithPushInFlight(): Promise<InFlight> {
  let arrived = false;
  let held: http.ServerResponse | undefined;
  const push = await listen((_req, res) => {
    held = res;
    arrived = true;
  });
  const chain = await listen((req, res) => {
    if (req.url === `/address/${ANCHOR}/unconfirmed/history`) {
      res.end(JSON.stringify({ result: [{ tx_hash: TXID, height: 0 }] }));
    } else if (req.url === `/address/${ANCHOR}/confirmed/history`) {
      res.end(JSON.stringify({ result: [] }));
    } else if (req.url === `/tx/${TXID}/hex`) {
      res.end(messageTx());
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  const backend = newBackend();
  const subscription = { pubkey: PHONE, endpoint: `${push}/phone`, keys: { p256dh: P256DH, auth: AUTH } };
  writeFileSync(path.join(backend.data, 'postern-push-subscriptions.json'), JSON.stringify([subscription]));
  await start(backend, { POSTERN_WOC_BASE: chain });
  await expect.poll(() => arrived, { timeout: 30_000, message: backend.output }).toBe(true);
  return {
    backend,
    answer: () => {
      held!.statusCode = 201;
      held!.end();
    },
  };
}

describeFeature(feature, ({ Scenario }) => {
  Scenario('mw-ev7oyy.118 AC1: a backend started on a store that holds a message runs the on-message hook once', ({ Given, When, Then }) => {
    let backend: Backend;
    Given('a store that holds a message', async () => {
      backend = await storeWithAMessage();
    });
    When('a backend starts on it at home', async () => {
      await startOnStore(backend, 'exit 0');
    });
    Then('the on-message hook runs once, with no new message', async () => {
      await expect.poll(() => runs(backend), { timeout: 10_000, message: backend.output }).toBe(1);
      await pause(1500); // a real-time wait: past one more debounce, no second run may come
      expect(runs(backend)).toBe(1);
    });
  });

  Scenario('mw-ev7oyy.118 AC1: a backend started as a standby does not run the hook at start', ({ Given, When, Then }) => {
    let backend: Backend;
    Given('a store that holds a message', async () => {
      backend = await storeWithAMessage();
    });
    When('a backend starts on it as a standby', async () => {
      await startOnStore(backend, 'exit 1');
    });
    Then('the on-message hook does not run', async () => {
      await pause(2500); // a real-time wait: the hook runs a second after a trigger, and none may run
      expect(runs(backend), backend.output).toBe(0);
    });
  });

  Scenario('mw-ev7oyy.118 AC2: a backend told to stop waits for the push in flight', ({ Given, When, Then, And }) => {
    let flight: InFlight;
    Given('a backend with a push in flight to a subscribed phone', async () => {
      flight = await startWithPushInFlight();
    });
    When('the backend is told to stop', () => {
      flight.backend.child!.kill('SIGTERM');
    });
    Then('it is still running while the push service has not answered', async () => {
      await pause(700); // a real-time wait: the backend must not end in it
      expect(flight.backend.child!.exitCode, flight.backend.output).toBeNull();
      expect(flight.backend.child!.signalCode, flight.backend.output).toBeNull();
    });
    And('it ends cleanly once the push service answers', async () => {
      flight.answer();
      expect(await flight.backend.exit).toEqual({ code: 0, signal: null });
      expect(flight.backend.output).toContain('sent to 1 device(s)');
    });
  });

  Scenario('mw-ev7oyy.118 AC2: a backend told to stop does not wait for ever on a push that never ends', ({ Given, When, Then }) => {
    let flight: InFlight;
    let told = 0;
    Given('a backend with a push in flight to a subscribed phone', async () => {
      flight = await startWithPushInFlight();
    });
    When('the backend is told to stop', () => {
      told = performance.now();
      flight.backend.child!.kill('SIGTERM');
    });
    Then('it ends cleanly after about 5 seconds with the push still unanswered', async () => {
      expect(await flight.backend.exit).toEqual({ code: 0, signal: null });
      const took = performance.now() - told;
      expect(took).toBeGreaterThan(4_000);
      // The push's own limit is 15 s: well under it says the backend's limit ended the wait.
      expect(took).toBeLessThan(12_000);
    });
  });
});
