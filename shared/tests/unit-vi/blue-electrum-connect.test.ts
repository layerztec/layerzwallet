import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/** A server that opens the socket after a moment and answers what a connection asks for. */
class FakeSocket {
  static created: FakeSocket[] = [];
  private listeners: Record<string, ((event: unknown) => void)[]> = {};
  closed = false;

  constructor(public url: string) {
    FakeSocket.created.push(this);
    // a socket closed while it connects never opens
    setTimeout(() => !this.closed && this.emit('open', {}), 20);
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    (this.listeners[type] ??= []).push(listener);
  }

  private emit(type: string, event: unknown) {
    for (const listener of this.listeners[type] ?? []) listener(event);
  }

  send(data: string) {
    if (this.closed) return;
    const { id, method } = JSON.parse(data);
    const result = method === 'server.version' ? ['ElectrumX 2.0.0', '1.4'] : method === 'blockchain.headers.subscribe' ? { height: 1, hex: '' } : null;
    setTimeout(() => !this.closed && this.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', result, id }) }), 1);
  }

  close() {
    this.closed = true;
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
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('callers that arrive while a connection is being made share it', async () => {
  const BlueElectrum = await freshBlueElectrum();

  await Promise.all([BlueElectrum.connectMain(), BlueElectrum.connectMain(), BlueElectrum.connectMain()]);

  expect(FakeSocket.created.length).toBe(1);
  expect(FakeSocket.created[0].closed).toBe(false);
  expect(BlueElectrum.mainConnected).toBe(true);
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
