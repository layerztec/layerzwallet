import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WsElectrumClient } from '../../class/ws-electrum-client';

/** A server that opens the socket after a moment and answers what a connection asks for, unless a test says otherwise. */
class FakeSocket {
  static created: FakeSocket[] = [];
  /** How many of the next sockets never open. */
  static neverOpen = 0;
  /** How many of the next sockets open only when the test opens them. */
  static openByHand = 0;
  /** How many of the next sockets get no reply to this method. */
  static silentOn: { method: string; sockets: number } = { method: '', sockets: 0 };

  private listeners: Record<string, ((event: unknown) => void)[]> = {};
  private silentMethod = '';
  closed = false;
  sent: string[] = [];

  constructor(public url: string) {
    FakeSocket.created.push(this);
    if (FakeSocket.silentOn.sockets > 0) {
      FakeSocket.silentOn.sockets--;
      this.silentMethod = FakeSocket.silentOn.method;
    }
    if (FakeSocket.neverOpen > 0) FakeSocket.neverOpen--;
    else if (FakeSocket.openByHand > 0) FakeSocket.openByHand--;
    else setTimeout(() => this.open(), 20);
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    (this.listeners[type] ??= []).push(listener);
  }

  emit(type: string, event: unknown = {}) {
    for (const listener of this.listeners[type] ?? []) listener(event);
  }

  open() {
    // a socket closed while it connects never opens
    if (!this.closed) this.emit('open');
  }

  send(data: string) {
    if (this.closed) return;
    const { id, method } = JSON.parse(data);
    this.sent.push(method);
    if (method === this.silentMethod) return;
    const result = method === 'server.version' ? ['ElectrumX 2.0.0', '1.4'] : method === 'blockchain.headers.subscribe' ? { height: 1, hex: '' } : null;
    setTimeout(() => !this.closed && this.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', result, id }) }), 1);
  }

  /** As a browser does it: the event comes later. */
  close() {
    if (this.closed) return;
    this.closed = true;
    setTimeout(() => this.emit('close'), 1);
  }

  /** The network drops the connection. */
  fail() {
    this.emit('error');
    this.closed = true;
    this.emit('close');
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The module keeps its connection in module variables: every test gets a fresh copy.
async function freshBlueElectrum() {
  vi.resetModules();
  return await import('../../blue_modules/BlueElectrum');
}

beforeEach(() => {
  FakeSocket.created = [];
  FakeSocket.neverOpen = 0;
  FakeSocket.openByHand = 0;
  FakeSocket.silentOn = { method: '', sockets: 0 };
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('a caller that arrives while a connection is being made waits for that connection', async () => {
  const BlueElectrum = await freshBlueElectrum();
  FakeSocket.openByHand = 1;

  let firstDone = false;
  let secondDone = false;
  let connectedWhenSecondReturned: boolean | undefined;
  const first = BlueElectrum.connectMain().then(() => (firstDone = true));
  const second = BlueElectrum.connectMain().then(() => {
    secondDone = true;
    connectedWhenSecondReturned = BlueElectrum.mainConnected;
  });

  // More than one round of the client's wait for its socket: nobody has a connection yet, nobody may return.
  await sleep(250);
  expect(FakeSocket.created.length).toBe(1);
  expect([firstDone, secondDone]).toEqual([false, false]);

  FakeSocket.created[0].open();
  await Promise.all([first, second]);

  expect(connectedWhenSecondReturned).toBe(true);
  expect(FakeSocket.created.length).toBe(1);
  expect(FakeSocket.created[0].closed).toBe(false);
});

// What the desktop app did: the home screen connects, and a moment later the send screen asks for a connection too.
// The second call replaced the client the first one was about to use, the first then closed it as "not connected",
// and the second waited for a socket that was already closed.
test('a caller that arrives a moment later does not break the connection of the first', async () => {
  const BlueElectrum = await freshBlueElectrum();

  const first = BlueElectrum.connectMain();
  await sleep(90);
  const second = BlueElectrum.connectMain();
  await Promise.all([first, second]);

  expect(FakeSocket.created.length).toBe(1);
  expect(FakeSocket.created[0].closed).toBe(false);
  expect(BlueElectrum.mainConnected).toBe(true);
}, 30_000);

test('a call after the connection was made, and lost, connects again', async () => {
  const BlueElectrum = await freshBlueElectrum();

  await BlueElectrum.connectMain();
  BlueElectrum.forceDisconnect();
  expect(BlueElectrum.mainConnected).toBe(false);

  await BlueElectrum.connectMain();

  expect(FakeSocket.created.length).toBe(2);
  expect(FakeSocket.created[1].closed).toBe(false);
  expect(BlueElectrum.mainConnected).toBe(true);
});

// The retry is part of the attempt. If it asked connectMain() for a connection, it would wait for itself.
test('an attempt whose socket never opens tries again and connects', async () => {
  const BlueElectrum = await freshBlueElectrum();
  vi.useFakeTimers();
  FakeSocket.neverOpen = 1;

  const connected = BlueElectrum.connectMain();
  // the wait for the socket gives up after 9 seconds
  await vi.advanceTimersByTimeAsync(12_000);
  await connected;

  expect(FakeSocket.created.length).toBe(2);
  expect(FakeSocket.created[0].closed).toBe(true);
  expect(BlueElectrum.mainConnected).toBe(true);
});

// The reconnect that the error handler asks for joins the attempt in progress. That attempt was waiting for a
// reply on the socket that had just failed, and would wait 15 seconds for it.
test('a socket that fails in the middle of the handshake is replaced at once', async () => {
  const BlueElectrum = await freshBlueElectrum();
  vi.useFakeTimers();
  FakeSocket.silentOn = { method: 'blockchain.headers.subscribe', sockets: 1 };

  const connected = BlueElectrum.connectMain();
  await vi.advanceTimersByTimeAsync(300);
  expect(FakeSocket.created[0].sent).toEqual(['server.version', 'blockchain.headers.subscribe']);

  FakeSocket.created[0].fail();
  await vi.advanceTimersByTimeAsync(2_000);

  expect(BlueElectrum.mainConnected).toBe(true);
  expect(FakeSocket.created.length).toBe(2);
  expect(FakeSocket.created[1].closed).toBe(false);
  await connected;
});

test('a late event of an old socket does not touch the connection that replaced it', async () => {
  const BlueElectrum = await freshBlueElectrum();

  await BlueElectrum.connectMain();
  BlueElectrum.forceDisconnect();
  await BlueElectrum.connectMain();
  expect(BlueElectrum.mainConnected).toBe(true);

  const [old, current] = FakeSocket.created;
  old.emit('close');
  expect(BlueElectrum.mainConnected).toBe(true);
  old.emit('error');
  expect(BlueElectrum.mainConnected).toBe(true);
  expect(current.closed).toBe(false);
});

test('a closed client fails the requests that wait for a reply', async () => {
  FakeSocket.silentOn = { method: 'server.ping', sockets: 1 };
  const client = new WsElectrumClient('host', 1);
  await client.waitTillConnected();

  const reply = client.server_ping();
  client.close();

  await expect(reply).rejects.toThrow('Electrum socket closed');
});
